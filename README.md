# AFW Scraping Tool

Ekstensi browser dan alat otomatisasi yang dirancang untuk web scraping yang handal, ekstraksi data, serta pengumpulan konten di Chrome dan Firefox.

## Fitur Utama
- Dukungan multi-browser (Konfigurasi manifest untuk Chrome & Firefox)
- Crawler lanjutan & penemuan tautan (*link discovery*)
- Deteksi blokir (*block detection*) & manajemen kebijakan cache (*cache policy*)
- Pembersihan teks (*text cleaner*) & pengekspor data yang fleksibel
- Skrip build otomatis dan rangkaian pengujian E2E

## Struktur Proyek
- `src/` - Kode sumber utama (background worker, content script, core extractor, UI popup)
- `tests/` - Pengujian unit dan *end-to-end* (E2E)
- `dist/` - Paket ekstensi yang sudah di-build (`.zip` untuk Chrome & `.xpi` untuk Firefox)
- `scripts/` - Skrip build dan otomatisasi

## Langkah Pemasangan (Installation)

### 1. Kloning Repository
```bash
git clone https://github.com/arifw80/afw-scraping-tool.git
cd afw-scraping-tool
```

### 2. Install Dependensi
```bash
npm install
```

### 3. Build Ekstensi
```bash
npm run build
```
File ekstensi yang siap digunakan akan berada di dalam folder `dist/` (`dist/chrome` dan `dist/firefox`).

### 4. Memuat Ekstensi ke Browser
- **Google Chrome / Microsoft Edge / Brave:**
  1. Buka halaman pengaturan ekstensi di `chrome://extensions/`
  2. Aktifkan **Developer mode** (Mode pengembang) di pojok kanan atas.
  3. Klik **Load unpacked** (Muat yang belum dikemas) dan pilih folder `dist/chrome`.
- **Mozilla Firefox:**
  1. Buka halaman `about:debugging#/runtime/this-firefox`
  2. Klik **Load Temporary Add-on...** (Muat Add-on Sementara...)
  3. Pilih file `manifest.json` di dalam folder `dist/firefox/`.
