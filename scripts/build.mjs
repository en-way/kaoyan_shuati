/**
 * Zero-dependency production build script for Cloudflare Pages (`dist/`).
 * Copies only public web runtime assets and generates legacy `dist/data/questions.json`
 * from `data/banks/2027_1000.json` so internal configs, tests, and docs are never published.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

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
    } else if (entry.isFile()) {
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

  // Verify every CORE_SHELL_ASSETS entry in sw.js exists in dist/
  const swText = fs.readFileSync(path.join(DIST, 'sw.js'), 'utf8');
  const precacheMatch = swText.match(/const\s+CORE_SHELL_ASSETS\s*=\s*\[([\s\S]*?)\];/);
  if (!precacheMatch) {
    throw new Error('[build] Missing CORE_SHELL_ASSETS in sw.js');
  }
  const precacheEntries = [...precacheMatch[1].matchAll(/['"`]([^'"`]+)['"`]/g)].map((m) => m[1]);
  for (const raw of precacheEntries) {
    const clean = raw.replace(/\?.*$/, '').replace(/^\.?\/+/, '');
    if (!clean) continue;
    if (!fs.existsSync(path.join(DIST, clean))) {
      throw new Error(`[build] SW precache asset missing from dist/: ${raw}`);
    }
  }

  // Verify catalog.json bank files exist and match declared sha256 prefix (guards Cache-First staleness)
  const catalog = JSON.parse(fs.readFileSync(path.join(DIST, 'data/catalog.json'), 'utf8'));
  for (const bank of (catalog.banks || [])) {
    const bankDistPath = path.join(DIST, bank.file || '');
    if (!bank.file || !fs.existsSync(bankDistPath)) {
      throw new Error(`[build] Catalog bank file missing from dist/: ${bank.file}`);
    }
    if (typeof bank.sha256 !== 'string' || !/^[0-9a-f]{12,64}$/.test(bank.sha256)) {
      throw new Error(`[build] Bank ${bank.id} missing sha256 prefix (>=12 lowercase hex chars) in data/catalog.json`);
    }
    const actual = crypto.createHash('sha256').update(fs.readFileSync(bankDistPath)).digest('hex');
    if (!actual.startsWith(bank.sha256)) {
      throw new Error(`[build] Bank ${bank.id} hash changed (${actual.slice(0, 12)} != ${bank.sha256}); bump version & sha256 in data/catalog.json`);
    }
  }

  // Ensure internal files never leak into dist/
  const forbidden = ['wrangler.toml', 'wrangler.toml.example', 'package.json', 'tests', 'functions', 'scripts', 'README.md', 'DEPLOY_TO_CLOUDFLARE.md'];
  for (const rel of forbidden) {
    if (fs.existsSync(path.join(DIST, rel))) {
      throw new Error(`[build] Forbidden internal path leaked into dist/: ${rel}`);
    }
  }

  console.log('[build] Clean production bundle generated at dist/');
}

build();
