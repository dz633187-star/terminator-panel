const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const { Server: SshServer, utils: sshUtils } = require('ssh2');

const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-sftp-dir-'));
process.env.TERMINATOR_DATA_DIR = tmpDataDir;
process.env.TERMINATOR_AUTH_TOKEN = 'sftp-folder-test-token-0123456789';

const vault = require('../vault');
const ssh = require('../sshManager');
const {
  shellSingleQuote,
  buildContentDisposition,
  normalizeRemoteDirPath,
  resolveArchivePlan,
} = require('../lib/sftp');
const { startServer, server, getSessionToken } = require('../server');

const STATUS_CODE = sshUtils.sftp.STATUS_CODE;

let port = 0;
let mockSsh = null;
let mockTool = 'zip';
let lastArchiveCmd = '';
const mockEntries = new Map([
  ['/srv/demo', { mode: 0o040755 }],
  ['/srv/файл.txt', { mode: 0o100644 }],
  ["/srv/папка 'тест' $(id)", { mode: 0o040755 }],
  ['/srv/link-dir', { mode: 0o120777, target: '/srv/demo' }],
  ['/srv/plain.txt', { mode: 0o100644 }],
]);

function generateHostKeyPem() {
  return crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  }).privateKey;
}

function createMockSshServer() {
  const hostKey = generateHostKeyPem();
  const clients = new Set();
  const srv = new SshServer({ hostKeys: [hostKey] }, (client) => {
    clients.add(client);
    client.on('close', () => clients.delete(client));
    client.on('error', () => {});

    client.on('authentication', (ctx) => ctx.accept());

    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();

        session.on('sftp', (acceptSftp) => {
          const sftp = acceptSftp();
          const makeAttrs = (mode) => ({
            mode,
            uid: 0,
            gid: 0,
            size: 4096,
            atime: 0,
            mtime: 0,
          });

          sftp.on('STAT', (reqid, reqPath) => {
            const entry = mockEntries.get(reqPath);
            if (!entry) return sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE);
            const effective = entry.target ? mockEntries.get(entry.target) : entry;
            if (!effective) return sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE);
            sftp.attrs(reqid, makeAttrs(effective.mode));
          });

          sftp.on('LSTAT', (reqid, reqPath) => {
            const entry = mockEntries.get(reqPath);
            if (!entry) return sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE);
            sftp.attrs(reqid, makeAttrs(entry.mode));
          });

          sftp.on('REALPATH', (reqid, reqPath) => {
            const entry = mockEntries.get(reqPath);
            const resolved = (entry && entry.target) ? entry.target : reqPath;
            sftp.name(reqid, [{ filename: resolved, longname: resolved, attrs: makeAttrs(0o040755) }]);
          });
        });

        session.on('exec', (acceptExec, _rejectExec, info) => {
          const stream = acceptExec();
          const cmd = String(info.command || '');
          if (cmd.includes('command -v zip') || cmd.includes('command -v tar')) {
            stream.write(`${mockTool}\n`);
            stream.exit(0);
            stream.end();
            return;
          }
          lastArchiveCmd = cmd;
          if (cmd.includes('zip -q -r -')) {
            stream.write(Buffer.from('PK\x03\x04MOCK_ZIP_ARCHIVE', 'binary'));
          } else if (cmd.includes('tar -czf -')) {
            stream.write(Buffer.from('\x1f\x8bMOCK_TAR_GZ_ARCHIVE', 'binary'));
          } else {
            stream.stderr.write(`unexpected cmd: ${cmd}`);
            stream.exit(1);
            stream.end();
            return;
          }
          stream.exit(0);
          stream.end();
        });
      });
    });
  });

  let isClosed = false;
  const close = () => new Promise((resolve) => {
    for (const c of clients) {
      try { c.end(); } catch (_) {}
      try { c.destroy(); } catch (_) {}
    }
    clients.clear();
    if (isClosed) return resolve();
    isClosed = true;
    try { srv.close(() => resolve()); } catch (_) { resolve(); }
  });

  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, close }));
  });
}

function httpGetRaw(urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: urlPath, method: 'GET', headers: { Host: `127.0.0.1:${port}`, ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          let json = null;
          try { json = JSON.parse(body.toString('utf8')); } catch (_) {}
          resolve({ status: res.statusCode, headers: res.headers, body, json });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

test.before(async () => {
  vault.resetVaultCache();
  port = await startServer(0);
  mockSsh = await createMockSshServer();

  // Trust mock host key via TOFU
  let caught = null;
  try {
    await ssh.connect({ sessionId: 'sftp-dir', host: '127.0.0.1', port: mockSsh.port, username: 'tester', password: 'pw', useKey: false });
  } catch (err) {
    caught = err;
  }
  assert.equal(caught?.code, 'HOST_KEY_UNTRUSTED');
  await ssh.connect({
    sessionId: 'sftp-dir',
    host: '127.0.0.1',
    port: mockSsh.port,
    username: 'tester',
    password: 'pw',
    useKey: false,
    trustHostKey: true,
    expectedFingerprint: caught.hostKey.fingerprint,
  });
});

test.after(async () => {
  ssh.disconnect('sftp-dir');
  if (mockSsh) await mockSsh.close();
  await new Promise((r) => server.close(() => r()));
  vault.resetVaultCache();
  fs.rmSync(tmpDataDir, { recursive: true, force: true });
});

test('Helper functions quote safely, normalize paths, and encode UTF-8 Content-Disposition', () => {
  assert.equal(shellSingleQuote("/srv/a'b $(id)"), "'/srv/a'\\''b $(id)'");
  assert.equal(normalizeRemoteDirPath('/srv/demo///'), '/srv/demo');
  assert.equal(normalizeRemoteDirPath('/'), '/');
  assert.equal(normalizeRemoteDirPath(''), '');
  assert.equal(normalizeRemoteDirPath('/srv/\0bad'), '');

  const cd = buildContentDisposition('папка тест.zip');
  assert.match(cd, /filename\*=UTF-8''/);
  assert.ok(cd.includes(encodeURIComponent('папка тест.zip')));

  const rootZip = resolveArchivePlan('/', 'zip');
  assert.equal(rootZip.filename, 'root.zip');
  assert.equal(rootZip.parentDir, '/');
  assert.equal(rootZip.targetName, '.');

  const trickyTar = resolveArchivePlan("/srv/a'b $(id)", 'tar');
  assert.equal(trickyTar.filename, "a'b $(id).tar.gz");
  assert.equal(trickyTar.command, "tar -czf - -C '/srv' -- 'a'\\''b $(id)'");
});

test('GET /api/sftp/download-dir enforces token auth and rejects missing or non-directory paths', async () => {
  const token = getSessionToken();

  const noTok = await httpGetRaw('/api/sftp/download-dir?path=%2Fsrv%2Fdemo&sessionId=sftp-dir');
  assert.equal(noTok.status, 401);
  assert.equal(noTok.json.code, 'AUTH_REQUIRED');

  const missing = await httpGetRaw(`/api/sftp/download-dir?sessionId=sftp-dir&token=${encodeURIComponent(token)}`);
  assert.equal(missing.status, 400);

  const notDir = await httpGetRaw(`/api/sftp/download-dir?path=${encodeURIComponent('/srv/plain.txt')}&sessionId=sftp-dir&token=${encodeURIComponent(token)}`);
  assert.equal(notDir.status, 400);
  assert.match(notDir.json.error, /не является папкой/i);
});

test('GET /api/sftp/download-dir streams zip with safe quoting and UTF-8 filename', async () => {
  const token = getSessionToken();
  mockTool = 'zip';
  lastArchiveCmd = '';

  const target = "/srv/папка 'тест' $(id)";
  const res = await httpGetRaw(
    `/api/sftp/download-dir?path=${encodeURIComponent(target)}&sessionId=sftp-dir&token=${encodeURIComponent(token)}`
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'application/zip');
  assert.equal(res.headers['x-archive-format'], 'zip');
  assert.match(res.headers['content-disposition'], /filename\*=UTF-8''/);
  assert.ok(res.body.toString('binary').includes('MOCK_ZIP_ARCHIVE'));
  assert.equal(lastArchiveCmd, "cd '/srv' && zip -q -r - -- 'папка '\\''тест'\\'' $(id)'");
});

test('GET /api/sftp/download-dir falls back to tar.gz when zip is unavailable and resolves symlinked dirs', async () => {
  const token = getSessionToken();
  mockTool = 'tar';
  lastArchiveCmd = '';

  const res = await httpGetRaw(
    `/api/sftp/download-dir?path=${encodeURIComponent('/srv/link-dir')}&sessionId=sftp-dir&token=${encodeURIComponent(token)}`
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'application/gzip');
  assert.equal(res.headers['x-archive-format'], 'tar');
  assert.match(res.headers['content-disposition'], /link-dir\.tar\.gz/);
  assert.ok(res.body.toString('binary').includes('MOCK_TAR_GZ_ARCHIVE'));
  assert.equal(lastArchiveCmd, "tar -czf - -C '/srv' -- 'demo'");
});
