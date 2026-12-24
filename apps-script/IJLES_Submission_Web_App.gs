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

function doPost(e) {
  try {
    const payload = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    const formType = payload.formType || "author-submission";

    if (formType === "verify-reviewer-access") {
      checkReviewerAccess_(payload.accessCode);
      return jsonResponse_({ success: true, valid: true });
    }

    if (formType === "reviewer-evaluation") {
      checkReviewerAccess_(payload.accessCode);
      delete payload.accessCode;
      return jsonResponse_({ success: true, result: saveReviewerEvaluation_(payload) });
    }

    if (formType === "author-submission") {
      delete payload.accessCode;
      return jsonResponse_({ success: true, result: saveAuthorSubmission_(payload) });
    }

    return jsonResponse_({ success: false, code: "UNKNOWN_FORM", message: "Unknown form type." });
  } catch (error) {
    return jsonResponse_({
      success: false,
      code: error.code || "ERROR",
      message: error.message
    });
  }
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

function doGet() {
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
    .appendRow(row);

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
    .appendRow(row);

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

function saveUploadedFile_(folder, filePayload, preferredBaseName) {
  if (!filePayload || !filePayload.data) return null;
  const bytes = Utilities.base64Decode(filePayload.data);
  const originalName = cleanName_(filePayload.name || "uploaded-file");
  const targetName = preferredBaseName
    ? `${preferredBaseName}${getFileExtension_(originalName)}`
    : originalName;
  const blob = Utilities.newBlob(
    bytes,
    filePayload.mimeType || "application/octet-stream",
    cleanName_(targetName)
  );
  return folder.createFile(blob);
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
