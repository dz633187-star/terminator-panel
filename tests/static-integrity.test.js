const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

function listJsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJsFiles(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function collectHtmlIds(html) {
  const ids = new Set();
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
    ids.add(m[1]);
  }
  return ids;
}

function collectUsedStaticIds(jsSource) {
  const used = new Set();
  for (const m of jsSource.matchAll(/\$\(\s*['"]#([a-zA-Z0-9_-]+)['"]\s*\)/g)) {
    used.add(m[1]);
  }
  for (const m of jsSource.matchAll(/getElementById\(\s*['"]([a-zA-Z0-9_-]+)['"]\s*\)/g)) {
    used.add(m[1]);
  }
  return used;
}

test('All backend and frontend JS files pass node --check syntax verification', () => {
  const files = [
    path.join(ROOT, 'server.js'),
    path.join(ROOT, 'sshManager.js'),
    path.join(ROOT, 'vault.js'),
    path.join(ROOT, 'main.js'),
    ...listJsFiles(path.join(ROOT, 'lib')),
    ...listJsFiles(path.join(ROOT, 'public', 'js')),
    path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'web', 'app.js'),
  ].filter((f) => fs.existsSync(f));

  assert.ok(files.length >= 12);
  for (const file of files) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
});

test('server.js stays modular (< 300 lines) and public/index.html loads existing /js/*.js modules', () => {
  const serverLines = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8').split(/\r?\n/).length;
  assert.ok(serverLines < 300, `server.js too large: ${serverLines} lines`);

  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const scriptSrcs = [...html.matchAll(/<script\s+src="(\/js\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(scriptSrcs.length >= 7);
  for (const src of scriptSrcs) {
    const diskPath = path.join(ROOT, 'public', src.replace(/^\//, ''));
    assert.ok(fs.existsSync(diskPath), `Missing script ${src}`);
  }
  assert.equal(fs.existsSync(path.join(ROOT, 'public', 'app.js')), false, 'Monolithic public/app.js should be removed');
});

test('Desktop and Android HTML contain all static DOM IDs referenced by their JS code', () => {
  const desktopHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const desktopIds = collectHtmlIds(desktopHtml);
  const desktopJs = listJsFiles(path.join(ROOT, 'public', 'js'))
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n');
  const desktopMissing = [...collectUsedStaticIds(desktopJs)].filter((id) => !desktopIds.has(id));
  assert.deepEqual(desktopMissing, [], `Missing Desktop DOM IDs: ${desktopMissing.join(', ')}`);

  const androidHtmlPath = path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'web', 'index.html');
  const androidJsPath = path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'web', 'app.js');
  if (fs.existsSync(androidHtmlPath) && fs.existsSync(androidJsPath)) {
    const androidIds = collectHtmlIds(fs.readFileSync(androidHtmlPath, 'utf8'));
    const androidJs = fs.readFileSync(androidJsPath, 'utf8');
    const androidMissing = [...collectUsedStaticIds(androidJs)].filter((id) => !androidIds.has(id));
    assert.deepEqual(androidMissing, [], `Missing Android DOM IDs: ${androidMissing.join(', ')}`);
  }
});
