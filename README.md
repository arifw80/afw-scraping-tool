# AFW Scraping Tool

Browser extension and automation tool designed for robust web scraping, data extraction, and content collection across Chrome and Firefox.

## Features
- Multi-browser support (Manifest configurations for Chrome & Firefox)
- Advanced crawler & link discovery
- Block detection & cache policy management
- Clean text extraction & flexible exporters
- Automated build scripts and E2E test suites

## Project Structure
- `src/` - Core source code (background workers, content scripts, core extractors, UI popup)
- `tests/` - Unit and end-to-end (E2E) tests
- `dist/` - Built extension packages (`.zip` for Chrome & `.xpi` for Firefox)
- `scripts/` - Build and automation scripts

## Installation Steps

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
The built extension packages will be generated inside the `dist/` folder (`dist/chrome` and `dist/firefox`).

### 4. Load into Browser
- **Google Chrome / Microsoft Edge / Brave:**
  1. Open extensions page at `chrome://extensions/`
  2. Enable **Developer mode** in the top-right corner.
  3. Click **Load unpacked** and select the `dist/chrome` folder.
- **Mozilla Firefox:**
  1. Open `about:debugging#/runtime/this-firefox`
  2. Click **Load Temporary Add-on...**
  3. Select the `manifest.json` file inside the `dist/firefox/` folder.
