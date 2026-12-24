const IJLES_CONFIG = {
  notificationEmail: "ijlescontact@gmail.com",
  rootFolderName: "IJLES Editorial Office",
  logsFolderName: "00 Logs",
  authorSubmissionsFolderName: "01 Author Submissions",
  reviewerReportsFolderName: "02 Reviewer Reports",
  authorSubmissionLogName: "IJLES Submission Log",
  reviewerReportLogName: "IJLES Reviewer Report Log"
};

// The reviewer access code lives only in Script Properties under this key.
// Set it in the Apps Script editor: Project Settings > Script Properties.
const REVIEWER_ACCESS_CODE_PROPERTY = "REVIEWER_ACCESS_CODE";
const REVIEWER_MAX_FAILED_ATTEMPTS = 20;
const REVIEWER_LOCKOUT_SECONDS = 600;

// Protection for the public author submission form.
const SUBMISSION_LIMITS = {
  maxFileBytes: 20 * 1024 * 1024,          // 20 MB per uploaded file
  maxRequestChars: 30 * 1024 * 1024,        // whole request, file included (base64)
  authorFileExtensions: [".doc", ".docx", ".pdf", ".zip"],
  reviewerFileExtensions: [".doc", ".docx", ".pdf"],
  maxZipEntries: 500,
  maxZipUncompressedBytes: 300 * 1024 * 1024,
  // Bot check: the page asks for a signed form token when it opens and sends it back.
  minFillSeconds: 3,
  maxTokenAgeSeconds: 6 * 60 * 60,
  // Pages opened before this protection went live do not send a token yet.
  // Until this moment a missing token is tolerated; every other check still applies.
  tokenGraceUntil: "2026-12-25T03:00:00Z",
  // Flood limits for accepted author submissions.
  perEmailPerHour: 3,
  allPerHour: 10,
  allPerSixHours: 25
};
const FORM_TOKEN_SECRET_PROPERTY = "FORM_TOKEN_SECRET";
const ARTICLE_TYPES = ["Original research article", "Review article", "Book review"];
const BLOCKED_ARCHIVE_ENTRY_EXTENSIONS = [
  "exe", "com", "scr", "pif", "bat", "cmd", "msi", "msp", "msix", "appx", "vbs", "vbe",
  "js", "jse", "mjs", "wsf", "wsh", "ps1", "psm1", "hta", "jar", "lnk", "url", "scf",
  "dll", "sys", "cpl", "reg", "inf", "chm", "gadget", "iso", "img", "vhd", "vhdx",
  "apk", "app", "dmg", "pkg", "sh", "command", "docm", "dotm", "xlsm", "xltm", "xlam",
  "pptm", "potm", "ppam", "ppsm", "sldm", "zip", "rar", "7z", "gz", "tgz", "tar", "cab"
];

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) || "";
    if (raw.length > SUBMISSION_LIMITS.maxRequestChars) {
      throw clientError_("FILE_TOO_LARGE", `The file is too large. Please upload a file of at most ${formatMb_(SUBMISSION_LIMITS.maxFileBytes)} or send it by email.`);
    }

    let payload;
    try {
      payload = JSON.parse(raw || "{}");
    } catch (parseError) {
      throw clientError_("BAD_REQUEST", "The submission could not be read. Please reload the page and try again.");
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw clientError_("BAD_REQUEST", "The submission could not be read. Please reload the page and try again.");
    }
    const formType = payload.formType;

    if (formType === "verify-reviewer-access") {
      checkReviewerAccess_(payload.accessCode);
      return jsonResponse_({ success: true, valid: true });
    }

    if (formType === "reviewer-evaluation") {
      checkReviewerAccess_(payload.accessCode);
      delete payload.accessCode;
      if (payload.file && payload.file.data) {
        payload.file = validateUploadedFile_(payload.file, SUBMISSION_LIMITS.reviewerFileExtensions);
      } else {
        delete payload.file;
      }
      return jsonResponse_({ success: true, result: saveReviewerEvaluation_(payload) });
    }

    if (formType === "author-submission") {
      delete payload.accessCode;
      const clean = validateAuthorSubmission_(payload);
      return jsonResponse_({ success: true, result: saveAuthorSubmission_(clean) });
    }

    return jsonResponse_({ success: false, code: "UNKNOWN_FORM", message: "Unknown form type." });
  } catch (error) {
    if (!error.code) console.error(error && error.stack ? error.stack : error);
    return jsonResponse_({
      success: false,
      code: error.code || "ERROR",
      message: error.code ? error.message : "The submission could not be saved because of a server error. Please try again later or use the Email Backup button."
    });
  }
}

function validateAuthorSubmission_(payload) {
  // 1. Bot checks: hidden fields must stay empty, and the form token must be valid.
  if (String(payload.website || "").trim() || payload.botcheck === true || payload.botcheck === "on") {
    throw clientError_("BOT_CHECK", "The submission could not be verified. Please reload the page and try again, or use the Email Backup button.");
  }
  const tokenInfo = checkFormToken_(payload.formToken);

  // 2. Fields.
  const clean = {
    manuscriptTitle: requireText_(payload.manuscriptTitle, "Manuscript Title", 400),
    correspondingAuthor: requireText_(payload.correspondingAuthor, "Corresponding Author", 200),
    authorEmail: requireText_(payload.authorEmail, "Author Email", 254),
    affiliation: optionalText_(payload.affiliation, "Affiliation", 400),
    articleType: requireText_(payload.articleType, "Article Type", 100),
    authorNote: optionalText_(payload.authorNote, "Author Note", 5000),
    originalityDeclaration: payload.originalityDeclaration,
    ethicsDeclaration: payload.ethicsDeclaration,
    correspondenceConsent: payload.correspondenceConsent
  };
  if (!/^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[A-Za-z]{2,}$/.test(clean.authorEmail)) {
    throw clientError_("INVALID_FIELD", "Please enter a valid author email address.");
  }
  if (ARTICLE_TYPES.indexOf(clean.articleType) === -1) {
    throw clientError_("INVALID_FIELD", "Please select an article type.");
  }
  ["originalityDeclaration", "ethicsDeclaration", "correspondenceConsent"].forEach((key) => {
    if (clean[key] !== "Confirmed") {
      throw clientError_("INVALID_FIELD", "Please confirm all three declarations.");
    }
  });

  // 3. File.
  if (!payload.file || !payload.file.data) {
    throw clientError_("FILE_MISSING", "Please select a manuscript file.");
  }
  clean.file = validateUploadedFile_(payload.file, SUBMISSION_LIMITS.authorFileExtensions);

  // 4. Flood limits (counted only for submissions that passed every check above).
  reserveSubmissionSlot_(clean.authorEmail.toLowerCase(), tokenInfo);
  return clean;
}

function requireText_(value, label, maxLength) {
  const text = optionalText_(value, label, maxLength);
  if (!text) throw clientError_("INVALID_FIELD", `Please fill in the ${label} field.`);
  return text;
}

function optionalText_(value, label, maxLength) {
  if (value !== undefined && value !== null && typeof value !== "string") {
    throw clientError_("INVALID_FIELD", `The ${label} field is not valid.`);
  }
  const text = String(value || "").trim();
  if (text.length > maxLength) {
    throw clientError_("INVALID_FIELD", `The ${label} field is too long (at most ${maxLength} characters).`);
  }
  return text;
}

// ---------- Form token (simple bot check) ----------

function issueFormToken_() {
  const issuedAt = Date.now();
  const nonce = Utilities.getUuid().replace(/-/g, "");
  const body = `${issuedAt}.${nonce}`;
  return `${body}.${signTokenBody_(body)}`;
}

function signTokenBody_(body) {
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty(FORM_TOKEN_SECRET_PROPERTY);
  if (!secret) {
    secret = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty(FORM_TOKEN_SECRET_PROPERTY, secret);
  }
  const signature = Utilities.computeHmacSha256Signature(body, secret);
  return Utilities.base64EncodeWebSafe(signature).replace(/=+$/, "");
}

function checkFormToken_(token) {
  const reload = "Your session on the submission page has expired or could not be verified. Please reload the page and submit again.";
  if (!token) {
    if (Date.now() < new Date(SUBMISSION_LIMITS.tokenGraceUntil).getTime()) return null;
    throw clientError_("TOKEN_MISSING", reload);
  }
  const parts = String(token).split(".");
  if (parts.length !== 3 || !/^\d{10,16}$/.test(parts[0]) || !/^[0-9a-f]{32}$/.test(parts[1])) {
    throw clientError_("TOKEN_INVALID", reload);
  }
  const body = `${parts[0]}.${parts[1]}`;
  if (!safeEquals_(parts[2], signTokenBody_(body))) {
    throw clientError_("TOKEN_INVALID", reload);
  }
  const ageSeconds = (Date.now() - Number(parts[0])) / 1000;
  if (ageSeconds > SUBMISSION_LIMITS.maxTokenAgeSeconds || ageSeconds < -60) {
    throw clientError_("TOKEN_EXPIRED", reload);
  }
  if (ageSeconds < SUBMISSION_LIMITS.minFillSeconds) {
    throw clientError_("TOO_FAST", "The form was submitted too quickly. Please wait a few seconds and press Submit again.");
  }
  if (CacheService.getScriptCache().get(`usedToken_${parts[1]}`)) {
    throw clientError_("TOKEN_USED", "This form was already submitted. Please reload the page if you want to send another manuscript.");
  }
  return { nonce: parts[1] };
}

// ---------- Flood limits ----------

function reserveSubmissionSlot_(emailKey, tokenInfo) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    throw clientError_("BUSY", "The submission system is busy. Please try again in a minute.");
  }
  try {
    const cache = CacheService.getScriptCache();
    if (tokenInfo && cache.get(`usedToken_${tokenInfo.nonce}`)) {
      throw clientError_("TOKEN_USED", "This form was already submitted. Please reload the page if you want to send another manuscript.");
    }
    const now = Date.now();
    const hour = Math.floor(now / 3600000);
    const sixHours = Math.floor(now / 21600000);
    const emailHash = Utilities.base64EncodeWebSafe(
      Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, emailKey)
    ).slice(0, 32);
    const counters = [
      { key: `rlEmail_${emailHash}_${hour}`, limit: SUBMISSION_LIMITS.perEmailPerHour, ttl: 3700,
        message: "Several submissions were already received from this email address in the last hour. Please wait an hour or contact the editorial office by email." },
      { key: `rlAll1h_${hour}`, limit: SUBMISSION_LIMITS.allPerHour, ttl: 3700,
        message: "The submission system has received many manuscripts in the last hour and is paused for a short while. Please try again later or use the Email Backup button." },
      { key: `rlAll6h_${sixHours}`, limit: SUBMISSION_LIMITS.allPerSixHours, ttl: 21600,
        message: "The submission system has received many manuscripts recently and is paused for a short while. Please try again later or use the Email Backup button." }
    ];
    const values = cache.getAll(counters.map((c) => c.key));
    counters.forEach((c) => {
      if (Number(values[c.key] || 0) >= c.limit) throw clientError_("RATE_LIMITED", c.message);
    });
    counters.forEach((c) => cache.put(c.key, String(Number(values[c.key] || 0) + 1), c.ttl));
    if (tokenInfo) cache.put(`usedToken_${tokenInfo.nonce}`, "1", SUBMISSION_LIMITS.maxTokenAgeSeconds);
  } finally {
    lock.releaseLock();
  }
}

// ---------- File checks ----------

function validateUploadedFile_(filePayload, allowedExtensions) {
  if (!filePayload || typeof filePayload !== "object" || typeof filePayload.data !== "string") {
    throw clientError_("INVALID_FILE", "The uploaded file could not be read.");
  }
  const allowedText = allowedExtensions.map((ext) => ext.slice(1).toUpperCase()).join(", ");
  const originalName = String(filePayload.name || "").trim();
  const extension = getFileExtension_(originalName).toLowerCase();
  if (allowedExtensions.indexOf(extension) === -1) {
    throw clientError_("FILE_TYPE", `Only ${allowedText} files can be uploaded.`);
  }

  const reportedMime = String(filePayload.mimeType || "").toLowerCase();
  const acceptedMimes = [
    "", "application/octet-stream", "application/pdf", "application/x-pdf", "application/acrobat",
    "application/msword", "application/vnd.ms-word", "application/rtf", "text/rtf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/zip", "application/x-zip", "application/x-zip-compressed", "multipart/x-zip"
  ];
  if (acceptedMimes.indexOf(reportedMime) === -1) {
    throw clientError_("FILE_TYPE", `Only ${allowedText} files can be uploaded.`);
  }

  if (filePayload.data.length > Math.ceil(SUBMISSION_LIMITS.maxFileBytes / 3) * 4 + 8) {
    throw clientError_("FILE_TOO_LARGE", `The file is too large. Please upload a file of at most ${formatMb_(SUBMISSION_LIMITS.maxFileBytes)} or send it by email.`);
  }
  let bytes;
  try {
    bytes = Utilities.base64Decode(filePayload.data);
  } catch (decodeError) {
    throw clientError_("INVALID_FILE", "The uploaded file could not be read.");
  }
  if (!bytes || bytes.length < 8) {
    throw clientError_("INVALID_FILE", "The uploaded file is empty or damaged.");
  }
  if (bytes.length > SUBMISSION_LIMITS.maxFileBytes) {
    throw clientError_("FILE_TOO_LARGE", `The file is too large. Please upload a file of at most ${formatMb_(SUBMISSION_LIMITS.maxFileBytes)} or send it by email.`);
  }

  const kind = detectFileKind_(bytes);
  const mismatch = `The file does not look like a real ${extension.slice(1).toUpperCase()} file. Please check the file and upload it again.`;
  if (extension === ".pdf") {
    if (kind !== "pdf") throw clientError_("FILE_CONTENT", mismatch);
  } else if (extension === ".doc") {
    if (["ole", "rtf", "zip"].indexOf(kind) === -1) throw clientError_("FILE_CONTENT", mismatch);
    if (kind === "zip") checkWordZip_(bytes, mismatch);
  } else if (extension === ".docx") {
    if (["zip", "ole"].indexOf(kind) === -1) throw clientError_("FILE_CONTENT", mismatch);
    if (kind === "zip") checkWordZip_(bytes, mismatch);
  } else if (extension === ".zip") {
    if (kind !== "zip") throw clientError_("FILE_CONTENT", mismatch);
    checkArchive_(bytes, mismatch);
  }

  const safeMimes = {
    ".pdf": "application/pdf",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".zip": "application/zip"
  };
  return {
    name: cleanName_(originalName) || `uploaded-file${extension}`,
    extension,
    mimeType: safeMimes[extension],
    bytes
  };
}

function detectFileKind_(bytes) {
  const b = (i) => bytes[i] & 0xff;
  if (b(0) === 0x50 && b(1) === 0x4b && b(2) === 0x03 && b(3) === 0x04) return "zip";
  if ([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((v, i) => b(i) === v)) return "ole";
  if (asciiAt_(bytes, 0, 5) === "{\\rtf") return "rtf";
  const head = asciiAt_(bytes, 0, Math.min(bytes.length, 1024));
  if (head.indexOf("%PDF-") !== -1) return "pdf";
  return "unknown";
}

function checkWordZip_(bytes, mismatch) {
  const names = listZipEntries_(bytes, mismatch);
  if (names.indexOf("[Content_Types].xml") === -1 || !names.some((n) => n.indexOf("word/") === 0)) {
    throw clientError_("FILE_CONTENT", mismatch);
  }
  if (names.some((n) => /vbaProject\.bin$/i.test(n))) {
    throw clientError_("FILE_MACRO", "Word files that contain macros cannot be uploaded. Please save the manuscript as a normal DOCX or PDF file.");
  }
}

function checkArchive_(bytes, mismatch) {
  const names = listZipEntries_(bytes, mismatch);
  if (!names.length) throw clientError_("FILE_CONTENT", "The ZIP file is empty.");
  names.forEach((name) => {
    const match = name.toLowerCase().match(/\.([a-z0-9]+)$/);
    if (match && BLOCKED_ARCHIVE_ENTRY_EXTENSIONS.indexOf(match[1]) !== -1) {
      throw clientError_("FILE_ARCHIVE_CONTENT", `The ZIP file contains a file type that is not accepted (${match[1].toUpperCase()}). Please include only manuscript, figure, table, and document files.`);
    }
  });
}

// Reads file names from the ZIP central directory without unpacking anything.
function listZipEntries_(bytes, mismatch) {
  const n = bytes.length;
  const u16 = (i) => (bytes[i] & 0xff) | ((bytes[i + 1] & 0xff) << 8);
  const u32 = (i) => (u16(i) + u16(i + 2) * 65536);
  let eocd = -1;
  for (let i = n - 22; i >= Math.max(0, n - 22 - 65535); i -= 1) {
    if ((bytes[i] & 0xff) === 0x50 && (bytes[i + 1] & 0xff) === 0x4b && (bytes[i + 2] & 0xff) === 0x05 && (bytes[i + 3] & 0xff) === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw clientError_("FILE_CONTENT", mismatch);
  const total = u16(eocd + 10);
  const cdOffset = u32(eocd + 16);
  if (total > SUBMISSION_LIMITS.maxZipEntries) {
    throw clientError_("FILE_ARCHIVE_CONTENT", `The ZIP file contains too many files (at most ${SUBMISSION_LIMITS.maxZipEntries}).`);
  }
  if (cdOffset >= n) throw clientError_("FILE_CONTENT", mismatch);

  const names = [];
  let uncompressed = 0;
  let p = cdOffset;
  for (let k = 0; k < total; k += 1) {
    if (p + 46 > n || u32(p) !== 0x02014b50) throw clientError_("FILE_CONTENT", mismatch);
    uncompressed += u32(p + 24);
    const nameLen = u16(p + 28);
    const extraLen = u16(p + 30);
    const commentLen = u16(p + 32);
    if (p + 46 + nameLen > n) throw clientError_("FILE_CONTENT", mismatch);
    names.push(asciiAt_(bytes, p + 46, nameLen));
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (uncompressed > SUBMISSION_LIMITS.maxZipUncompressedBytes) {
    throw clientError_("FILE_ARCHIVE_CONTENT", "The ZIP file is too large when unpacked. Please send the files by email.");
  }
  return names;
}

function asciiAt_(bytes, start, length) {
  let out = "";
  const end = Math.min(bytes.length, start + length);
  for (let i = start; i < end; i += 1) out += String.fromCharCode(bytes[i] & 0xff);
  return out;
}

function formatMb_(bytes) {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function clientError_(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function checkReviewerAccess_(enteredCode) {
  const expected = PropertiesService.getScriptProperties().getProperty(REVIEWER_ACCESS_CODE_PROPERTY);
  if (!expected) {
    throw accessError_("ACCESS_NOT_CONFIGURED", "The reviewer area is not available at the moment. Please contact the IJLES editorial office.");
  }

  const cache = CacheService.getScriptCache();
  const failedKey = "reviewerFailedAttempts";
  const failed = Number(cache.get(failedKey) || 0);
  if (failed >= REVIEWER_MAX_FAILED_ATTEMPTS) {
    throw accessError_("ACCESS_LOCKED", "Too many incorrect attempts. Please wait a few minutes and try again.");
  }

  if (!safeEquals_(String(enteredCode || "").trim(), expected.trim())) {
    cache.put(failedKey, String(failed + 1), REVIEWER_LOCKOUT_SECONDS);
    Utilities.sleep(800);
    throw accessError_("ACCESS_DENIED", "The access code is incorrect. Please check the code sent by the editorial office.");
  }
}

function safeEquals_(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function accessError_(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function doGet(e) {
  if (e && e.parameter && e.parameter.action === "form-token") {
    try {
      return jsonResponse_({ success: true, token: issueFormToken_() });
    } catch (error) {
      console.error(error && error.stack ? error.stack : error);
      return jsonResponse_({ success: false, code: "ERROR", message: "Token could not be created." });
    }
  }
  try {
    const workspace = getWorkspace_();
    const data = {
      rootFolderUrl: workspace.rootFolder.getUrl(),
      authorFolderUrl: workspace.authorFolder.getUrl(),
      reviewerFolderUrl: workspace.reviewerFolder.getUrl(),
      logsFolderUrl: workspace.logsFolder.getUrl(),
      authorLogUrl: SpreadsheetApp.openById(workspace.authorSheetId).getUrl(),
      reviewerLogUrl: SpreadsheetApp.openById(workspace.reviewerSheetId).getUrl()
    };

    return HtmlService.createHtmlOutput([
      "<h1>IJLES Submission Portal is ready</h1>",
      "<p>The Google Drive workspace has been created or verified for this account.</p>",
      "<ul>",
      `<li><a href="${data.rootFolderUrl}" target="_blank">IJLES Editorial Office</a></li>`,
      `<li><a href="${data.logsFolderUrl}" target="_blank">00 Logs</a></li>`,
      `<li><a href="${data.authorFolderUrl}" target="_blank">01 Author Submissions</a></li>`,
      `<li><a href="${data.reviewerFolderUrl}" target="_blank">02 Reviewer Reports</a></li>`,
      `<li><a href="${data.authorLogUrl}" target="_blank">IJLES Submission Log</a></li>`,
      `<li><a href="${data.reviewerLogUrl}" target="_blank">IJLES Reviewer Report Log</a></li>`,
      "</ul>"
    ].join(""));
  } catch (error) {
    return HtmlService.createHtmlOutput(`<h1>IJLES Submission Portal Error</h1><p>${escapeHtml_(error.message)}</p>`);
  }
}

function saveAuthorSubmission_(payload) {
  const workspace = getWorkspace_();
  const submissionId = makeSubmissionId_("IJLES");
  const submissionBaseName = makeSubmissionBaseName_(
    "Submission",
    payload.correspondingAuthor || "Unknown Author",
    payload.manuscriptTitle || "Untitled Manuscript"
  );
  const folderName = cleanName_(`${submissionBaseName}_${submissionId}`);
  const yearFolder = getOrCreateChildFolder_(workspace.authorFolder, currentYear_());
  const folder = yearFolder.createFolder(folderName);
  const file = saveUploadedFile_(folder, payload.file, submissionBaseName);

  const row = [
    new Date(),
    submissionId,
    payload.manuscriptTitle || "",
    payload.correspondingAuthor || "",
    payload.authorEmail || "",
    payload.affiliation || "",
    payload.articleType || "",
    payload.authorNote || "",
    payload.originalityDeclaration || "",
    payload.ethicsDeclaration || "",
    payload.correspondenceConsent || "",
    file ? file.getName() : "",
    file ? file.getUrl() : "",
    folder.getUrl()
  ];

  SpreadsheetApp.openById(workspace.authorSheetId)
    .getSheets()[0]
    .appendRow(row.map(sheetSafe_));

  MailApp.sendEmail({
    to: IJLES_CONFIG.notificationEmail,
    subject: `${submissionBaseName} - ${submissionId}`,
    htmlBody: [
      `<p><strong>New IJLES manuscript submission received.</strong></p>`,
      `<p><strong>Submission ID:</strong> ${escapeHtml_(submissionId)}</p>`,
      `<p><strong>Title:</strong> ${escapeHtml_(payload.manuscriptTitle || "")}</p>`,
      `<p><strong>Corresponding author:</strong> ${escapeHtml_(payload.correspondingAuthor || "")}</p>`,
      `<p><strong>Author email:</strong> ${escapeHtml_(payload.authorEmail || "")}</p>`,
      `<p><strong>Article type:</strong> ${escapeHtml_(payload.articleType || "")}</p>`,
      `<p><strong>Folder:</strong> <a href="${folder.getUrl()}">${folder.getUrl()}</a></p>`,
      file ? `<p><strong>File:</strong> <a href="${file.getUrl()}">${escapeHtml_(file.getName())}</a></p>` : ""
    ].join("")
  });

  return { submissionId, folderUrl: folder.getUrl(), fileUrl: file ? file.getUrl() : "" };
}

function saveReviewerEvaluation_(payload) {
  const workspace = getWorkspace_();
  const submissionId = makeSubmissionId_("REV");
  const reviewBaseName = makeSubmissionBaseName_(
    "Review",
    payload.manuscriptNumber || "NoNumber",
    payload.manuscriptTitle || "Reviewer Report"
  );
  const folderName = cleanName_(`${reviewBaseName}_${submissionId}`);
  const yearFolder = getOrCreateChildFolder_(workspace.reviewerFolder, currentYear_());
  const folder = yearFolder.createFolder(folderName);
  const file = saveUploadedFile_(folder, payload.file, reviewBaseName);
  const reportFile = folder.createFile(
    `${reviewBaseName}_${submissionId}_review-report.txt`,
    buildReviewerReportText_(payload),
    MimeType.PLAIN_TEXT
  );

  const row = [
    new Date(),
    submissionId,
    payload.manuscriptTitle || "",
    payload.manuscriptNumber || "",
    payload.recommendation || "",
    file ? file.getName() : reportFile.getName(),
    file ? file.getUrl() : reportFile.getUrl(),
    folder.getUrl()
  ];

  SpreadsheetApp.openById(workspace.reviewerSheetId)
    .getSheets()[0]
    .appendRow(row.map(sheetSafe_));

  MailApp.sendEmail({
    to: IJLES_CONFIG.notificationEmail,
    subject: `IJLES Reviewer Evaluation - ${payload.manuscriptNumber || submissionId}`,
    htmlBody: [
      `<p><strong>New IJLES reviewer evaluation received.</strong></p>`,
      `<p><strong>Report ID:</strong> ${escapeHtml_(submissionId)}</p>`,
      `<p><strong>Manuscript title:</strong> ${escapeHtml_(payload.manuscriptTitle || "")}</p>`,
      `<p><strong>Manuscript number:</strong> ${escapeHtml_(payload.manuscriptNumber || "")}</p>`,
      `<p><strong>Recommendation:</strong> ${escapeHtml_(payload.recommendation || "")}</p>`,
      `<p><strong>Folder:</strong> <a href="${folder.getUrl()}">${folder.getUrl()}</a></p>`,
      `<p><strong>Report:</strong> <a href="${reportFile.getUrl()}">${escapeHtml_(reportFile.getName())}</a></p>`
    ].join("")
  });

  return { submissionId, folderUrl: folder.getUrl(), reportUrl: reportFile.getUrl() };
}

function getWorkspace_() {
  const props = PropertiesService.getScriptProperties();
  const rootFolder = getOrCreateFolder_(IJLES_CONFIG.rootFolderName);
  const logsFolder = getOrCreateChildFolder_(rootFolder, IJLES_CONFIG.logsFolderName);
  const authorFolder = getOrCreateChildFolder_(rootFolder, IJLES_CONFIG.authorSubmissionsFolderName);
  const reviewerFolder = getOrCreateChildFolder_(rootFolder, IJLES_CONFIG.reviewerReportsFolderName);

  const authorSheetId = getOrCreateSpreadsheet_(
    "AUTHOR_SUBMISSION_LOG_SHEET_ID",
    IJLES_CONFIG.authorSubmissionLogName,
    [
      "Timestamp",
      "Submission ID",
      "Manuscript Title",
      "Corresponding Author",
      "Author Email",
      "Affiliation",
      "Article Type",
      "Author Note",
      "Originality Declaration",
      "Ethics Declaration",
      "Correspondence Consent",
      "File Name",
      "File URL",
      "Folder URL"
    ],
    logsFolder
  );

  const reviewerSheetId = getOrCreateSpreadsheet_(
    "REVIEWER_REPORT_LOG_SHEET_ID",
    IJLES_CONFIG.reviewerReportLogName,
    [
      "Timestamp",
      "Report ID",
      "Manuscript Title",
      "Manuscript Number",
      "Recommendation",
      "File Name",
      "File URL",
      "Folder URL"
    ],
    logsFolder
  );

  props.setProperty("ROOT_FOLDER_ID", rootFolder.getId());
  props.setProperty("LOGS_FOLDER_ID", logsFolder.getId());
  props.setProperty("AUTHOR_SUBMISSIONS_FOLDER_ID", authorFolder.getId());
  props.setProperty("REVIEWER_REPORTS_FOLDER_ID", reviewerFolder.getId());

  return { rootFolder, logsFolder, authorFolder, reviewerFolder, authorSheetId, reviewerSheetId };
}

function getOrCreateFolder_(name) {
  const folders = DriveApp.getFoldersByName(name);
  return folders.hasNext() ? folders.next() : DriveApp.createFolder(name);
}

function getOrCreateChildFolder_(parent, name) {
  const folders = parent.getFoldersByName(name);
  return folders.hasNext() ? folders.next() : parent.createFolder(name);
}

function getOrCreateSpreadsheet_(propertyName, fileName, headers, parentFolder) {
  const props = PropertiesService.getScriptProperties();
  const existingId = props.getProperty(propertyName);
  if (existingId) {
    try {
      SpreadsheetApp.openById(existingId);
      return existingId;
    } catch (error) {
      props.deleteProperty(propertyName);
    }
  }

  const files = DriveApp.getFilesByName(fileName);
  if (files.hasNext()) {
    const file = files.next();
    parentFolder.addFile(file);
    props.setProperty(propertyName, file.getId());
    ensureSheetHeaders_(file.getId(), headers);
    return file.getId();
  }

  const spreadsheet = SpreadsheetApp.create(fileName);
  const file = DriveApp.getFileById(spreadsheet.getId());
  parentFolder.addFile(file);
  DriveApp.getRootFolder().removeFile(file);
  props.setProperty(propertyName, spreadsheet.getId());
  ensureSheetHeaders_(spreadsheet.getId(), headers);
  return spreadsheet.getId();
}

function ensureSheetHeaders_(spreadsheetId, headers) {
  const sheet = SpreadsheetApp.openById(spreadsheetId).getSheets()[0];
  const firstRow = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
  const hasHeaders = firstRow.some((cell) => String(cell || "").trim());
  if (!hasHeaders) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
  }
}

// filePayload must come from validateUploadedFile_.
function saveUploadedFile_(folder, filePayload, preferredBaseName) {
  if (!filePayload || !filePayload.bytes) return null;
  const targetName = preferredBaseName
    ? `${preferredBaseName}${filePayload.extension}`
    : filePayload.name;
  const blob = Utilities.newBlob(filePayload.bytes, filePayload.mimeType, cleanName_(targetName));
  return folder.createFile(blob);
}

// Stops text such as "=HYPERLINK(...)" from being run as a formula in the log sheet.
function sheetSafe_(value) {
  if (typeof value !== "string") return value;
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function buildReviewerReportText_(payload) {
  const lines = ["IJLES REVIEWER EVALUATION REPORT", ""];
  Object.keys(payload).forEach((key) => {
    if (key === "file" || key === "formType" || key === "accessCode") return;
    lines.push(`${key}:`);
    lines.push(String(payload[key] || ""));
    lines.push("");
  });
  return lines.join("\n");
}

function makeSubmissionId_(prefix) {
  const timeZone = Session.getScriptTimeZone();
  const stamp = Utilities.formatDate(new Date(), timeZone, "yyyyMMdd-HHmmss");
  return `${prefix}-${stamp}`;
}

function currentYear_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy");
}

function makeSubmissionBaseName_(prefix, authorOrNumber, title) {
  return [prefix, authorOrNumber, title]
    .map((part) => compactName_(part))
    .filter(Boolean)
    .join("_")
    .slice(0, 130);
}

function compactName_(value) {
  return String(value || "")
    .replace(/[\\/:*?"<>|#%{}~&]/g, " ")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function getFileExtension_(fileName) {
  const match = String(fileName || "").match(/\.[A-Za-z0-9]{1,8}$/);
  return match ? match[0] : "";
}

function cleanName_(value) {
  return String(value)
    .replace(/[\\/:*?"<>|#%{}~&]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

function escapeHtml_(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function jsonResponse_(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
