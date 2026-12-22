# AFW Scraping Tool

Browser extension and automation tool designed for robust web scraping, data extraction, and content collection across Chrome and Firefox.

## Features
- Multi-browser support (Chrome & Firefox manifest configurations)
- Advanced crawler & link discovery
- Block detection & cache policy management
- Clean text extraction & flexible exporters
- Automated build scripts and E2E test suites

## Project Structure
- `src/` - Core source code (background workers, content scripts, core extractors, UI popup)
- `tests/` - End-to-end and unit tests
- `dist/` - Built extension packages (Chrome zip & Firefox xpi)
- `scripts/` - Build and automation scripts

## Steps Pemasangan (Installation)

### 1. Clone Repository
```bash
git clone https://github.com/arifw80/afw-scraping-tool.git
cd afw-scraping-tool
```

### 2. Install Dependencies
```bash
npm install
```

### 3. Build Extension
```bash
npm run build
```
File ekstensi siap digunakan akan berada di folder `dist/` (`dist/chrome` dan `dist/firefox`).

### 4. Load ke Browser
- **Google Chrome / Chromium / Edge:**
  1. Buka halaman `chrome://extensions/`
  2. Aktifkan **Developer mode** di pojok kanan atas.
  3. Klik **Load unpacked** dan pilih folder `dist/chrome` (atau ekstrak `dist/afw-scraping-tool-chrome.zip`).
- **Mozilla Firefox:**
  1. Buka halaman `about:debugging#/runtime/this-firefox`
  2. Klik **Load Temporary Add-on...**
  3. Pilih file `manifest.json` di dalam folder `dist/firefox/` (atau file `.xpi`).
