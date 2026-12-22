import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const distDir = path.join(root, 'dist');

function copyRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function buildTarget(target, manifestFile, archiveName) {
  const outDir = path.join(distDir, target);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  copyRecursive(path.join(root, 'src'), path.join(outDir, 'src'));
  copyRecursive(path.join(root, 'icons'), path.join(outDir, 'icons'));
  fs.copyFileSync(path.join(root, manifestFile), path.join(outDir, 'manifest.json'));

  const archivePath = path.join(distDir, archiveName);
  fs.rmSync(archivePath, { force: true });
  execSync(`zip -qr "${archivePath}" .`, { cwd: outDir });
  console.log(`Built ${target}: ${outDir} -> ${archivePath}`);
}

buildTarget('chrome', 'manifest.chrome.json', 'afw-scraping-tool-chrome.zip');
buildTarget('firefox', 'manifest.firefox.json', 'afw-scraping-tool-firefox.xpi');
