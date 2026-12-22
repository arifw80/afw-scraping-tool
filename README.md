# 🕷️ AFW Scraping Tool

![Chrome](https://img.shields.io/badge/Chrome-Extension-4285F4?style=flat&logo=googlechrome&logoColor=white)
![Firefox](https://img.shields.io/badge/Firefox-Add--on-FF7139?style=flat&logo=firefoxbrowser&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-NPM-339933?style=flat&logo=nodedotjs&logoColor=white)

A browser extension and automation tool designed for robust web scraping, structured data extraction, and content collection across **Chrome** and **Firefox**.

---

## ✨ Features

- **🌐 Multi-Browser Support** — Dedicated manifest configurations for both Chromium-based browsers (Chrome, Edge, Brave) and Mozilla Firefox.
- **🧭 Advanced Crawler & Link Discovery** — Automated traversal and intelligent link harvesting across target pages.
- **🛡️ Block Detection & Cache Policy** — Built-in mechanisms to detect blocking signals and manage request caching efficiently.
- **🧹 Clean Text Extraction & Flexible Exporters** — Strips unnecessary markup and exports collected data cleanly.
- **⚙️ Automated Build & E2E Testing** — Streamlined build scripts and automated end-to-end test suites for reliable packaging.

---

## 📂 Project Structure

```text
afw-scraping-tool/
├── src/        # Core source code (background workers, content scripts, extractors, UI popup)
├── tests/      # Unit and end-to-end (E2E) test suites
├── dist/       # Built extension packages (.zip for Chrome, .xpi for Firefox)
└── scripts/    # Build and automation scripts
```

---

## 🚀 Getting Started

### Prerequisites
- [Node.js](https://nodejs.org/) & `npm` installed on your system.
- **Google Chrome**, **Microsoft Edge**, **Brave**, or **Mozilla Firefox**.

### 1. Clone the Repository
```bash
git clone https://github.com/arifw80/afw-scraping-tool.git
cd afw-scraping-tool
```

### 2. Install Dependencies
```bash
npm install
```

### 3. Build the Extension
```bash
npm run build
```
Compiled extension builds will be generated in the `dist/` directory (`dist/chrome` and `dist/firefox`).

---

## 🧩 Load into Browser

| Browser | Extension Page | Steps |
| :--- | :--- | :--- |
| **Chrome / Edge / Brave** | `chrome://extensions/` | 1. Enable **Developer mode** (top-right corner).<br>2. Click **Load unpacked**.<br>3. Select the `dist/chrome` folder. |
| **Mozilla Firefox** | `about:debugging#/runtime/this-firefox` | 1. Click **Load Temporary Add-on...**<br>2. Select `manifest.json` inside `dist/firefox/`. |

---

## 🧪 Testing

To run the unit and end-to-end (E2E) tests included in `tests/`, execute the test script defined in your `package.json`:

```bash
npm test
```

*(Adjust the command if your repository uses a custom script name such as `npm run test:e2e`.)*

---

## 🤝 Contributing

1. Fork the repository.
2. Create your feature branch (`git checkout -b feature/amazing-feature`).
3. Commit your changes (`git commit -m 'Add some amazing feature'`).
4. Push to the branch (`git push origin feature/amazing-feature`).
5. Open a Pull Request.