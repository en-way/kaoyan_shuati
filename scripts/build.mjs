/**
 * Zero-dependency production build script for Cloudflare Pages (`dist/`).
 * Copies only public web runtime assets and generates legacy `dist/data/questions.json`
 * from `data/banks/2027_1000.json` so internal configs, tests, and docs are never published.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

const EXCLUDED_FILES = new Set([
  path.join('css', 'style.css'),
  path.join('js', 'app.js')
]);

function copyFile(srcRel, destRel = srcRel) {
  const src = path.join(ROOT, srcRel);
  const dest = path.join(DIST, destRel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function copyDir(relDir) {
  const srcDir = path.join(ROOT, relDir);
  if (!fs.existsSync(srcDir)) return;
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const relPath = path.join(relDir, entry.name);
    if (entry.isDirectory()) {
      copyDir(relPath);
    } else if (entry.isFile() && !EXCLUDED_FILES.has(relPath)) {
      copyFile(relPath);
    }
  }
}

function build() {
  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });

  // Root static files
  for (const file of ['index.html', 'manifest.json', 'sw.js', '_headers']) {
    copyFile(file);
  }

  // Asset directories
  for (const dir of ['css', 'js', 'icons']) {
    copyDir(dir);
  }

  // Data files (keep single source of truth in data/banks/2027_1000.json)
  copyFile('data/catalog.json');
  copyFile('data/questions.sample.json');
  copyDir('data/banks');

  const defaultBank = path.join(ROOT, 'data/banks/2027_1000.json');
  if (fs.existsSync(defaultBank)) {
    copyFile('data/banks/2027_1000.json', 'data/questions.json');
  }

  // Smoke assertions
  const required = [
    'index.html',
    'sw.js',
    '_headers',
    'manifest.json',
    'data/catalog.json',
    'data/banks/2027_1000.json',
    'data/questions.json'
  ];
  for (const rel of required) {
    if (!fs.existsSync(path.join(DIST, rel))) {
      throw new Error(`[build] Missing required output: dist/${rel}`);
    }
  }

  // Ensure internal files never leak into dist/
  const forbidden = ['wrangler.toml', 'package.json', 'tests', 'functions', 'README.md', 'DEPLOY_TO_CLOUDFLARE.md'];
  for (const rel of forbidden) {
    if (fs.existsSync(path.join(DIST, rel))) {
      throw new Error(`[build] Forbidden internal path leaked into dist/: ${rel}`);
    }
  }

  console.log('[build] Clean production bundle generated at dist/');
}

build();
