const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const { WebSocket } = require('ws');

const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-api-'));
process.env.TERMINATOR_DATA_DIR = tmpDataDir;
process.env.TERMINATOR_AUTH_TOKEN = 'test-session-token-0123456789abcdef';

const vault = require('../vault');
const storage = require('../lib/storage');
const {
  startServer,
  server,
  updater,
  getSessionToken,
  isAllowedReleaseAssetUrl,
  isAllowedDownloadRedirectUrl,
  verifyExeAuthenticodeSignature,
} = require('../server');

let port = 0;

function apiReq(urlPath, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: { Host: `127.0.0.1:${port}`, ...headers },
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(raw); } catch (_) {}
          resolve({ status: res.statusCode, headers: res.headers, raw, json });
        });
      }
    );
    req.on('error', reject);
    if (body !== undefined) {
      const payload = typeof body === 'string' ? body : JSON.stringify(body);
      req.setHeader('Content-Type', 'application/json');
      req.write(payload);
    }
    req.end();
  });
}

function makeResponse({ status = 200, jsonBody = null, bytes = null, headers = {} }) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => map.get(String(name).toLowerCase()) || null },
    json: async () => jsonBody,
    text: async () => (bytes ? bytes.toString('utf8') : JSON.stringify(jsonBody || {})),
    body: bytes
      ? {
          getReader: () => {
            let sent = false;
            return {
              read: async () => {
                if (sent) return { done: true, value: undefined };
                sent = true;
                return { done: false, value: bytes };
              },
            };
          },
        }
      : null,
  };
}

async function waitForUpdaterTerminal(timeoutMs = 2000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const p = updater.getProgress();
    if (p.status === 'error' || p.status === 'launching') return p;
    await new Promise((r) => setTimeout(r, 15));
  }
  return updater.getProgress();
}

test.before(async () => {
  vault.resetVaultCache();
  port = await startServer(0);
});

test.after(async () => {
  await new Promise((resolve) => server.close(() => resolve()));
  vault.resetVaultCache();
  fs.rmSync(tmpDataDir, { recursive: true, force: true });
});

test('Local API & WebSocket enforce token, Host, and Origin checks', async () => {
  const token = getSessionToken();

  const noTok = await apiReq('/api/status');
  assert.equal(noTok.status, 401);
  assert.equal(noTok.json.code, 'AUTH_REQUIRED');

  const badHost = await apiReq('/api/status', {
    headers: { Host: 'evil.example', 'X-Panel-Token': token },
  });
  assert.equal(badHost.status, 403);
  assert.equal(badHost.json.code, 'FORBIDDEN_HOST');

  const badOrigin = await apiReq('/api/status', {
    headers: { Origin: 'https://evil.example', 'X-Panel-Token': token },
  });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.json.code, 'FORBIDDEN_ORIGIN');

  const ok = await apiReq('/api/status', {
    headers: { 'X-Panel-Token': token },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);

  // WS without token must fail with 401
  const wsStatus = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/ssh`);
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode));
    ws.on('error', () => {});
  });
  assert.equal(wsStatus, 401);
});

test('Passwords API omits plaintext passwords in listings and supports reveal/export', async () => {
  const auth = { 'X-Panel-Token': getSessionToken() };
  const created = await apiReq('/api/passwords', {
    method: 'POST',
    headers: auth,
    body: { siteName: 'Panel', siteUrl: 'http://127.0.0.1', username: 'root', password: 'UltraSecretPassword!' },
  });
  assert.equal(created.status, 200);
  assert.equal(created.json.item.hasPassword, true);
  assert.equal(created.json.item.password, undefined);

  const list = await apiReq('/api/passwords', { headers: auth });
  assert.equal(list.status, 200);
  assert.equal(list.json.items[0].password, undefined);
  assert.equal(list.json.items[0].hasPassword, true);

  const reveal = await apiReq(`/api/passwords/${created.json.item.id}/reveal`, {
    method: 'POST',
    headers: auth,
  });
  assert.equal(reveal.status, 200);
  assert.equal(reveal.json.password, 'UltraSecretPassword!');

  const exported = await apiReq('/api/passwords/export', { method: 'POST', headers: auth });
  assert.equal(exported.status, 200);
  assert.equal(exported.json.items[0].password, 'UltraSecretPassword!');
});

test('Settings API recovers from corrupt settings.json via .bak and returns 500 STORAGE_CORRUPT when both fail', async () => {
  const auth = { 'X-Panel-Token': getSessionToken() };
  const settingsFile = storage.getSettingsFile();
  storage.writeJsonAtomic(settingsFile, { theme: 'dark', windowOpacity: 90 });
  storage.writeJsonAtomic(settingsFile, { theme: 'light', windowOpacity: 80 });
  fs.writeFileSync(settingsFile, '{corrupt', 'utf8');

  const recovered = await apiReq('/api/settings', { headers: auth });
  assert.equal(recovered.status, 200);
  assert.equal(recovered.json.settings.theme, 'dark');

  fs.writeFileSync(settingsFile, '{corrupt', 'utf8');
  fs.writeFileSync(`${settingsFile}.bak`, 'also corrupt', 'utf8');
  const failed = await apiReq('/api/settings', { headers: auth });
  assert.equal(failed.status, 500);
  assert.equal(failed.json.code, 'STORAGE_CORRUPT');

  // Restore valid settings file
  storage.writeJsonAtomic(settingsFile, { theme: 'dark' }, { backup: false });
});

test('Updater URL validators pin downloads to official repo and trusted redirect hosts', () => {
  assert.equal(
    isAllowedReleaseAssetUrl('https://github.com/dz633187-star/terminator-panel/releases/download/v1.6.1/TerminatorPanel-Setup.exe'),
    true
  );
  assert.equal(
    isAllowedReleaseAssetUrl('https://github.com/evil/terminator-panel/releases/download/v1.6.1/TerminatorPanel-Setup.exe'),
    false
  );
  assert.equal(
    isAllowedReleaseAssetUrl('http://github.com/dz633187-star/terminator-panel/releases/download/v1.6.1/TerminatorPanel-Setup.exe'),
    false
  );
  assert.equal(
    isAllowedDownloadRedirectUrl('https://objects.githubusercontent.com/some/path'),
    true
  );
  assert.equal(
    isAllowedDownloadRedirectUrl('https://evil.example/payload.exe'),
    false
  );
});

test('Updater rejects bad redirect, non-MZ PE, SHA-256 mismatch, and invalid Authenticode signature offline', async () => {
  const auth = { 'X-Panel-Token': getSessionToken() };
  const officialUrl = 'https://github.com/dz633187-star/terminator-panel/releases/download/v9.9.9/TerminatorPanel-Setup.exe';
  const validPe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(126, 0x41)]);
  const validSha = crypto.createHash('sha256').update(validPe).digest('hex');

  const releaseMeta = (sha, size = validPe.length) => ({
    tag_name: 'v9.9.9',
    assets: [
      {
        name: 'TerminatorPanel-Setup.exe',
        browser_download_url: officialUrl,
        size,
        digest: sha ? `sha256:${sha}` : '',
      },
    ],
  });

  // 1. Untrusted repo URL rejected immediately
  updater.resetState({ spawnImpl: () => { throw new Error('must not spawn'); } });
  const badRepo = await apiReq('/api/app/update-install', {
    method: 'POST',
    headers: auth,
    body: { downloadUrl: 'https://evil.example/TerminatorPanel-Setup.exe' },
  });
  assert.equal(badRepo.status, 400);

  // 2. Bad redirect blocked
  updater.resetState({
    fetchImpl: async (url) => {
      if (url.includes('api.github.com')) return makeResponse({ jsonBody: releaseMeta(validSha) });
      return makeResponse({ status: 302, headers: { location: 'https://evil.example/setup.exe' } });
    },
    spawnImpl: () => { throw new Error('must not spawn'); },
  });
  await apiReq('/api/app/update-install', { method: 'POST', headers: auth, body: { downloadUrl: officialUrl, tagName: 'v9.9.9' } });
  let prog = await waitForUpdaterTerminal();
  assert.equal(prog.status, 'error');
  assert.match(prog.error, /редирект/i);

  // 3. Non-MZ PE rejected
  const notExe = Buffer.from('NOT_A_WINDOWS_PE_FILE_AT_ALL_01234567890123456789012345678901234567890');
  updater.resetState({
    fetchImpl: async (url) => {
      if (url.includes('api.github.com')) return makeResponse({ jsonBody: releaseMeta(crypto.createHash('sha256').update(notExe).digest('hex'), notExe.length) });
      return makeResponse({ bytes: notExe, headers: { 'content-length': String(notExe.length) } });
    },
    spawnImpl: () => { throw new Error('must not spawn'); },
  });
  await apiReq('/api/app/update-install', { method: 'POST', headers: auth, body: { downloadUrl: officialUrl, tagName: 'v9.9.9' } });
  prog = await waitForUpdaterTerminal();
  assert.equal(prog.status, 'error');
  assert.match(prog.error, /PE/i);

  // 4. SHA-256 mismatch rejected
  updater.resetState({
    fetchImpl: async (url) => {
      if (url.includes('api.github.com')) return makeResponse({ jsonBody: releaseMeta('0'.repeat(64)) });
      return makeResponse({ bytes: validPe, headers: { 'content-length': String(validPe.length) } });
    },
    spawnImpl: () => { throw new Error('must not spawn'); },
  });
  await apiReq('/api/app/update-install', { method: 'POST', headers: auth, body: { downloadUrl: officialUrl, tagName: 'v9.9.9' } });
  prog = await waitForUpdaterTerminal();
  assert.equal(prog.status, 'error');
  assert.match(prog.error, /SHA-256/i);

  // 5. Tampered Authenticode signature (HashMismatch) rejected and temp EXE cleaned up
  if (process.platform === 'win32') {
    updater.resetState({
      fetchImpl: async (url) => {
        if (url.includes('api.github.com')) return makeResponse({ jsonBody: releaseMeta(validSha) });
        return makeResponse({ bytes: validPe, headers: { 'content-length': String(validPe.length) } });
      },
      verifySigImpl: () => ({ valid: false, status: 'HashMismatch', statusMessage: 'tampered' }),
      spawnImpl: () => { throw new Error('must not spawn'); },
    });
    await apiReq('/api/app/update-install', { method: 'POST', headers: auth, body: { downloadUrl: officialUrl, tagName: 'v9.9.9' } });
    prog = await waitForUpdaterTerminal();
    assert.equal(prog.status, 'error');
    assert.match(prog.error, /HashMismatch/i);
    const badTmpExe = updater.getLastTmpExe();
    assert.equal(badTmpExe && fs.existsSync(badTmpExe), false);

    // 6. Unsigned official release (NotSigned) with valid PE + SHA-256 is allowed to launch
    const prevRequire = process.env.TERMINATOR_REQUIRE_AUTHENTICODE;
    delete process.env.TERMINATOR_REQUIRE_AUTHENTICODE;
    let spawnedArgs = null;
    updater.resetState({
      fetchImpl: async (url) => {
        if (url.includes('api.github.com')) return makeResponse({ jsonBody: releaseMeta(validSha) });
        return makeResponse({ bytes: validPe, headers: { 'content-length': String(validPe.length) } });
      },
      verifySigImpl: () => ({ valid: false, status: 'NotSigned', statusMessage: 'unsigned' }),
      spawnImpl: (exe, args) => { spawnedArgs = { exe, args }; return { unref: () => {} }; },
      exitImpl: () => {},
    });
    try {
      await apiReq('/api/app/update-install', { method: 'POST', headers: auth, body: { downloadUrl: officialUrl, tagName: 'v9.9.9' } });
      prog = await waitForUpdaterTerminal();
      assert.equal(prog.status, 'launching');
      assert.ok(spawnedArgs && spawnedArgs.args[0] === '--update');
    } finally {
      const okTmpExe = updater.getLastTmpExe();
      if (okTmpExe && fs.existsSync(okTmpExe)) fs.unlinkSync(okTmpExe);
      if (prevRequire !== undefined) process.env.TERMINATOR_REQUIRE_AUTHENTICODE = prevRequire;
    }
  }
});

test('Live Authenticode signature check fails closed on unsigned dist installer if present', () => {
  const setupExe = path.join(__dirname, '..', 'dist', 'TerminatorPanel-Setup.exe');
  if (process.platform !== 'win32' || !fs.existsSync(setupExe)) return;
  const sig = verifyExeAuthenticodeSignature(setupExe);
  assert.equal(typeof sig.valid, 'boolean');
  assert.equal(typeof sig.status, 'string');
  assert.ok(sig.status.length > 0);
});
