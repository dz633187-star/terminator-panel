const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Server: SshServer } = require('ssh2');

const vault = require('../vault');
const ssh = require('../sshManager');

function generateHostKeyPem() {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  });
  return privateKey;
}

function createMockSshServer({ hostKey, label, authDelayMs = 0, execHandler = null, dropAfterMs = 0, port = 0 }) {
  const clients = new Set();
  const srv = new SshServer({ hostKeys: [hostKey] }, (client) => {
    clients.add(client);
    client.on('close', () => clients.delete(client));
    client.on('error', () => {});

    client.on('authentication', (ctx) => {
      const finish = () => {
        if (ctx.method === 'password' && ctx.username === 'tester' && ctx.password === 'pw') {
          ctx.accept();
        } else {
          ctx.reject(['password']);
        }
      };
      if (authDelayMs > 0) setTimeout(finish, authDelayMs);
      else finish();
    });

    client.on('ready', () => {
      if (dropAfterMs > 0) {
        const t = setTimeout(() => {
          try { client.end(); } catch (_) {}
        }, dropAfterMs);
        t.unref();
      }
      client.on('session', (accept) => {
        const session = accept();
        session.on('exec', (acceptExec, _rejectExec, info) => {
          const stream = acceptExec();
          if (execHandler) {
            execHandler(info.command, stream, label);
          } else {
            stream.write(`FROM:${label}:${info.command}\n`);
            stream.exit(0);
            stream.end();
          }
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
    try {
      srv.close(() => resolve());
    } catch (_) {
      resolve();
    }
  });

  return new Promise((resolve) => {
    srv.listen(port, '127.0.0.1', () => {
      resolve({ server: srv, port: srv.address().port, close });
    });
  });
}

function withIsolatedEnv(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-ssh-'));
  const prev = process.env.TERMINATOR_DATA_DIR;
  process.env.TERMINATOR_DATA_DIR = dir;
  vault.resetVaultCache();
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      for (const id of Array.from(ssh.sessions.keys())) {
        ssh.disconnect(id);
      }
      ssh.sessions.clear();
      if (prev === undefined) delete process.env.TERMINATOR_DATA_DIR;
      else process.env.TERMINATOR_DATA_DIR = prev;
      vault.resetVaultCache();
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

async function trustHost(sessionId, host, port) {
  let caught = null;
  try {
    await ssh.connect({ sessionId, host, port, username: 'tester', password: 'pw', useKey: false });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught);
  assert.equal(caught.code, 'HOST_KEY_UNTRUSTED');
  return caught.hostKey.fingerprint;
}

test('SSH host key TOFU blocks untrusted key, allows trusted, and blocks mismatch until replaced', async () => {
  await withIsolatedEnv(async () => {
    const keyA = generateHostKeyPem();
    const keyB = generateHostKeyPem();
    const srvA = await createMockSshServer({ hostKey: keyA, label: 'A' });
    let srvB = null;
    try {
      const fpA = await trustHost('tofu', '127.0.0.1', srvA.port);
      const status = await ssh.connect({
        sessionId: 'tofu',
        host: '127.0.0.1',
        port: srvA.port,
        username: 'tester',
        password: 'pw',
        useKey: false,
        trustHostKey: true,
        expectedFingerprint: fpA,
      });
      assert.equal(status.connected, true);

      ssh.disconnect('tofu');
      await srvA.close();

      srvB = await createMockSshServer({ hostKey: keyB, label: 'B', port: srvA.port });

      let mismatchErr = null;
      try {
        await ssh.connect({
          sessionId: 'tofu',
          host: '127.0.0.1',
          port: srvB.port,
          username: 'tester',
          password: 'pw',
          useKey: false,
        });
      } catch (err) {
        mismatchErr = err;
      }
      assert.ok(mismatchErr);
      assert.equal(mismatchErr.code, 'HOST_KEY_MISMATCH');

      const replaced = await ssh.connect({
        sessionId: 'tofu',
        host: '127.0.0.1',
        port: srvB.port,
        username: 'tester',
        password: 'pw',
        useKey: false,
        trustHostKey: true,
        replaceHostKey: true,
        expectedFingerprint: mismatchErr.hostKey.fingerprint,
      });
      assert.equal(replaced.connected, true);
    } finally {
      await srvA.close();
      if (srvB) await srvB.close();
    }
  });
});

test('SSH reconnect race: slow old connection never overwrites newer fast session', async () => {
  await withIsolatedEnv(async () => {
    const srvSlow = await createMockSshServer({ hostKey: generateHostKeyPem(), label: 'SLOW', authDelayMs: 450 });
    const srvFast = await createMockSshServer({ hostKey: generateHostKeyPem(), label: 'FAST', authDelayMs: 10 });
    try {
      const fpSlow = await trustHost('race-prep-1', '127.0.0.1', srvSlow.port);
      const fpFast = await trustHost('race-prep-2', '127.0.0.1', srvFast.port);

      const slowPromise = ssh.connect({
        sessionId: 'racer',
        host: '127.0.0.1',
        port: srvSlow.port,
        username: 'tester',
        password: 'pw',
        useKey: false,
        trustHostKey: true,
        expectedFingerprint: fpSlow,
      });

      const fastPromise = ssh.connect({
        sessionId: 'racer',
        host: '127.0.0.1',
        port: srvFast.port,
        username: 'tester',
        password: 'pw',
        useKey: false,
        trustHostKey: true,
        expectedFingerprint: fpFast,
      });

      const [slowResult, fastResult] = await Promise.allSettled([slowPromise, fastPromise]);
      assert.equal(slowResult.status, 'rejected');
      assert.equal(slowResult.reason.code, 'CONNECTION_SUPERSEDED');
      assert.equal(fastResult.status, 'fulfilled');
      assert.equal(fastResult.value.port, srvFast.port);

      await new Promise((r) => setTimeout(r, 550));
      const status = ssh.getStatus('racer');
      assert.equal(status.connected, true);
      assert.equal(status.port, srvFast.port);

      const execOut = await ssh.exec('whoami', 5000, 'racer');
      assert.match(execOut.stdout, /^FROM:FAST:whoami/);
    } finally {
      await srvSlow.close();
      await srvFast.close();
    }
  });
});

test('SSH server switch increments generation, clears staticInfo, and cancels in-flight exec', async () => {
  await withIsolatedEnv(async () => {
    const srvA = await createMockSshServer({
      hostKey: generateHostKeyPem(),
      label: 'A',
      execHandler: (cmd, stream) => {
        if (cmd === 'hang') {
          const t = setTimeout(() => {
            try { stream.write('LATE\n'); stream.exit(0); stream.end(); } catch (_) {}
          }, 500);
          t.unref();
          return;
        }
        stream.write('FROM:A\n');
        stream.exit(0);
        stream.end();
      },
    });
    const srvB = await createMockSshServer({ hostKey: generateHostKeyPem(), label: 'B' });
    try {
      const fpA = await trustHost('sw-a', '127.0.0.1', srvA.port);
      const fpB = await trustHost('sw-b', '127.0.0.1', srvB.port);

      await ssh.connect({
        sessionId: 'sw',
        host: '127.0.0.1',
        port: srvA.port,
        username: 'tester',
        password: 'pw',
        useKey: false,
        trustHostKey: true,
        expectedFingerprint: fpA,
      });
      const session = ssh.getSession('sw');
      const genA = session.generation;
      session.staticInfo = { hostname: 'host-a' };

      const inflight = ssh.exec('hang', 5000, 'sw');
      const inflightAssertion = assert.rejects(inflight, (err) => err.code === 'CONNECTION_SUPERSEDED');

      await ssh.connect({
        sessionId: 'sw',
        host: '127.0.0.1',
        port: srvB.port,
        username: 'tester',
        password: 'pw',
        useKey: false,
        trustHostKey: true,
        expectedFingerprint: fpB,
      });

      await inflightAssertion;
      assert.ok(session.generation > genA);
      assert.equal(session.staticInfo, null);
      assert.equal(ssh.getStatus('sw').port, srvB.port);

      const outB = await ssh.exec('echo ok', 5000, 'sw');
      assert.match(outB.stdout, /^FROM:B:/);
    } finally {
      await srvA.close();
      await srvB.close();
    }
  });
});

test('SSH connection loss resets state and subsequent exec throws NOT_CONNECTED', async () => {
  await withIsolatedEnv(async () => {
    const srv = await createMockSshServer({ hostKey: generateHostKeyPem(), label: 'DROP', dropAfterMs: 120 });
    try {
      const fp = await trustHost('drop-prep', '127.0.0.1', srv.port);
      const status = await ssh.connect({
        sessionId: 'drop',
        host: '127.0.0.1',
        port: srv.port,
        username: 'tester',
        password: 'pw',
        useKey: false,
        trustHostKey: true,
        expectedFingerprint: fp,
      });
      assert.equal(status.connected, true);

      await new Promise((r) => setTimeout(r, 350));
      assert.equal(ssh.getStatus('drop').connected, false);
      await assert.rejects(() => ssh.exec('echo hi', 2000, 'drop'), (err) => err.message === 'NOT_CONNECTED');
    } finally {
      await srv.close();
    }
  });
});
