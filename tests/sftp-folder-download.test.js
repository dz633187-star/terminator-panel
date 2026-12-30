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
const { spawnSync } = require('child_process');
const {
  shellSingleQuote,
  buildContentDisposition,
  normalizeRemoteDirPath,
  resolveArchivePlan,
  sanitizeDirNames,
  buildDirSizesCommand,
  parseDuOutput,
  PYZIP_SCRIPT,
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
          if (cmd.includes('du -sb')) {
            stream.write('MODE=b\n');
            stream.write('4096\tdemo\n');
            stream.write("1048576\tпапка 'тест'\n");
            stream.exit(0);
            stream.end();
            return;
          }
          if (cmd.includes('command -v python3') || cmd.includes('command -v zip') || cmd.includes('command -v tar')) {
            stream.write(`${mockTool}\n`);
            stream.exit(0);
            stream.end();
            return;
          }
          lastArchiveCmd = cmd;
          if (cmd.includes('python3 -c') || cmd.includes('zip -q -r -')) {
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

test('GET /api/sftp/download-dir prefers python3 UTF-8 ZIP and supports zip with UTF-8 locale fallback', async () => {
  const token = getSessionToken();
  const target = "/srv/папка 'тест' $(id)";

  mockTool = 'pyzip';
  lastArchiveCmd = '';
  const pyRes = await httpGetRaw(
    `/api/sftp/download-dir?path=${encodeURIComponent(target)}&sessionId=sftp-dir&token=${encodeURIComponent(token)}`
  );
  assert.equal(pyRes.status, 200);
  assert.equal(pyRes.headers['content-type'], 'application/zip');
  assert.equal(pyRes.headers['x-archive-format'], 'zip');
  assert.match(pyRes.headers['content-disposition'], /filename\*=UTF-8''/);
  assert.ok(pyRes.body.toString('binary').includes('MOCK_ZIP_ARCHIVE'));
  assert.ok(lastArchiveCmd.startsWith('python3 -c '));
  assert.ok(lastArchiveCmd.endsWith(` '/srv' 'папка '\\''тест'\\'' $(id)'`));

  mockTool = 'zip';
  lastArchiveCmd = '';
  const zipRes = await httpGetRaw(
    `/api/sftp/download-dir?path=${encodeURIComponent(target)}&sessionId=sftp-dir&token=${encodeURIComponent(token)}`
  );
  assert.equal(zipRes.status, 200);
  assert.equal(zipRes.headers['x-archive-format'], 'zip');
  assert.match(lastArchiveCmd, /LC_ALL="\$LOC" LANG="\$LOC" zip -q -r - -- 'папка '\\''тест'\\'' \$\(id\)'$/);
});

test('PYZIP_SCRIPT produces UTF-8 Bit 11 ZIP readable with Cyrillic names on Windows', () => {
  assert.equal(PYZIP_SCRIPT.includes("'"), false, 'PYZIP_SCRIPT must not contain single quotes');
  const pyBin = ['python', 'python3'].find((bin) => {
    const chk = spawnSync(bin, ['--version'], { stdio: 'ignore' });
    return chk.status === 0;
  });
  if (!pyBin) return;

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-pyzip-utf8-'));
  const tmpZip = `${tmpRoot}.zip`;
  try {
    fs.mkdirSync(path.join(tmpRoot, 'Тест папка', 'Пустая папка'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'Тест папка', 'Привет мир.txt'), 'UTF-8 content', 'utf8');

    const pyRun = spawnSync(pyBin, ['-c', PYZIP_SCRIPT, tmpRoot, 'Тест папка'], { maxBuffer: 10 * 1024 * 1024 });
    assert.equal(pyRun.status, 0, pyRun.stderr.toString('utf8'));
    const zipBuf = pyRun.stdout;
    assert.ok(zipBuf.length > 50);

    // Verify General Purpose Bit 11 (0x0800) in both Local File Header and Central Directory
    const lfhFlag = zipBuf.readUInt16LE(6);
    const cdOffset = zipBuf.indexOf(Buffer.from([0x50, 0x4B, 0x01, 0x02]));
    assert.ok(cdOffset > 0);
    const cdFlag = zipBuf.readUInt16LE(cdOffset + 8);
    assert.equal(Boolean(lfhFlag & 0x0800), true, `LFH missing UTF-8 bit: 0x${lfhFlag.toString(16)}`);
    assert.equal(Boolean(cdFlag & 0x0800), true, `CD missing UTF-8 bit: 0x${cdFlag.toString(16)}`);

    if (process.platform === 'win32') {
      fs.writeFileSync(tmpZip, zipBuf);
      const ps = spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName System.IO.Compression.FileSystem; $z=[System.IO.Compression.ZipFile]::OpenRead($env:Z); $z.Entries | ForEach-Object { $_.FullName }; $z.Dispose()',
        ],
        { env: { ...process.env, Z: tmpZip }, encoding: 'utf8' }
      );
      assert.equal(ps.status, 0, ps.stderr);
      const names = ps.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).sort();
      assert.deepEqual(names, ['Тест папка/Привет мир.txt', 'Тест папка/Пустая папка/']);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(tmpZip, { force: true });
  }
});

function httpPostJson(urlPath, bodyObj, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(bodyObj);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: urlPath,
        method: 'POST',
        headers: {
          Host: `127.0.0.1:${port}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(raw); } catch (_) {}
          resolve({ status: res.statusCode, headers: res.headers, raw, json });
        });
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

test('Helper functions sanitize dir names, build du command, and parse MODE=b/k output', () => {
  assert.deepEqual(
    sanitizeDirNames('/', ['proc', 'sys', 'dev', 'run', 'home', '..', '.', 'a/b', 'home', 'var']),
    ['home', 'var']
  );
  assert.deepEqual(
    sanitizeDirNames('/srv', ['proc', "папка 'тест'"]),
    ['proc', "папка 'тест'"]
  );
  const cmd = buildDirSizesCommand('/srv', ['demo', "a'b"]);
  assert.match(cmd, /du -s"\$MODE" -- 'demo' 'a'\\''b'/);

  assert.deepEqual(
    parseDuOutput('MODE=b\n1234\tdemo\n5678\tпапка тест\n'),
    { demo: 1234, 'папка тест': 5678 }
  );
  assert.deepEqual(
    parseDuOutput('MODE=k\n10\tdemo\n'),
    { demo: 10240 }
  );
});

test('POST /api/sftp/dir-sizes enforces auth and returns parsed folder sizes', async () => {
  const token = getSessionToken();

  const noTok = await httpPostJson('/api/sftp/dir-sizes', { path: '/srv', names: ['demo'] });
  assert.equal(noTok.status, 401);
  assert.equal(noTok.json.code, 'AUTH_REQUIRED');

  const emptyNames = await httpPostJson(
    '/api/sftp/dir-sizes',
    { path: '/', names: ['proc', 'sys', '..'] },
    { 'X-Panel-Token': token, 'X-Session-Id': 'sftp-dir' }
  );
  assert.equal(emptyNames.status, 200);
  assert.deepEqual(emptyNames.json.sizes, {});

  const res = await httpPostJson(
    '/api/sftp/dir-sizes',
    { path: '/srv', names: ['demo', "папка 'тест'"] },
    { 'X-Panel-Token': token, 'X-Session-Id': 'sftp-dir' }
  );
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.sizes.demo, 4096);
  assert.equal(res.json.sizes["папка 'тест'"], 1048576);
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
