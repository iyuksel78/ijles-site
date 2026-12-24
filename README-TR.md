# IJLES statik web sitesi

Bu klasör, WordPress'e ihtiyaç duymadan çalışan bağımsız IJLES web sitesidir.

## Bilgisayarda çalıştırma

En kolay yöntem:

1. `ijles-site` klasörünü açın.
2. `index.html` dosyasına çift tıklayın.

Alternatif olarak yerel sunucuda çalıştırmak için:

```powershell
cd C:\VCode\ijles-site
python -m http.server 8000
```

Sonra tarayıcıda şu adresi açın:

```text
http://localhost:8000
```

## Dosya yapısı

- `index.html`: Sayfa içeriği ve bölümler
- `styles.css`: Tüm görsel tasarım
- `script.js`: Mobil menü davranışı
- `assets/ijles-hero.png`: Ana sayfa görseli

## Alan adına yükleme

Name.com üzerinden hosting veya statik dosya barındırma hizmeti bağladığınızda, `ijles-site` klasörünün içindeki dosyaları sitenin ana dizinine yüklemeniz yeterlidir.

Gerçek editör adları, ISSN, DOI, indeks kayıtları ve güncel sayı bilgileri kesinleştiğinde `index.html` içindeki ilgili metinler değiştirilebilir.

## Başvuru Formu Koruması

Yazar başvuru formu Apps Script tarafında şu kontrollerden geçer. Ayarlar `IJLES_Submission_Web_App.gs` dosyasının başındaki `SUBMISSION_LIMITS` bölümündedir.

- Yalnızca DOC, DOCX, PDF ve ZIP dosyaları kabul edilir. Dosya uzantısı, tarayıcının bildirdiği tür ve dosyanın içeriği (ilk baytları) kontrol edilir. Makro içeren Word dosyaları ve içinde program, betik ya da iç içe arşiv bulunan ZIP dosyaları reddedilir.
- Dosya boyutu en fazla 20 MB olabilir.
- Bot kontrolü: Sayfa açılırken Apps Script'ten imzalı bir form anahtarı alır ve gönderimde geri yollar. Anahtar en az birkaç saniye beklemiş, en fazla 6 saat önce alınmış ve daha önce kullanılmamış olmalıdır. Formda görünmeyen boş bir alan da vardır; bu alanı dolduran gönderim reddedilir. Anahtarın imzası için gereken `FORM_TOKEN_SECRET` Script Property'si ilk kullanımda otomatik oluşturulur; silinirse yenisi oluşur.
- Sık gönderim sınırı: Aynı e-posta adresinden saatte en fazla 3, toplamda saatte en fazla 10 ve 6 saatte en fazla 25 başvuru kabul edilir. Apps Script gönderenin IP adresini göremediği için sınır e-posta adresine ve toplam sayıya göre uygulanır.
- Log sayfasına yazılan metinler formül olarak çalışmaz.
- Sayfa artık sunucunun gerçek cevabını gösterir: başarılı gönderimde başvuru numarasını, hatada sebebini yazar.

Web uygulaması adresi tarayıcıda açılınca artık Drive klasör ve tablo bağlantılarını göstermez. Bağlantıları görmek için Apps Script editöründe `showWorkspaceLinks` işlevini çalıştırıp Yürütme günlüğüne bak.

Hakem formundaki dosya da (isteğe bağlı) yalnızca DOC, DOCX ya da PDF olabilir ve aynı içerik ve boyut kontrolünden geçer.
