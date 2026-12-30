const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { Client } = require('ssh2');
const storage = require('./lib/storage');

function makeSupersededError(message = 'Операция отменена: SSH-сессия была переподключена или закрыта') {
  const err = new Error(message);
  err.code = 'CONNECTION_SUPERSEDED';
  return err;
}

function parseHostKeyBuffer(rawKey) {
  const buf = Buffer.isBuffer(rawKey)
    ? rawKey
    : (rawKey instanceof Uint8Array ? Buffer.from(rawKey) : Buffer.from(String(rawKey || ''), 'binary'));
  let keyType = 'unknown';
  if (buf.length >= 4) {
    const typeLen = buf.readUInt32BE(0);
    if (typeLen > 0 && typeLen <= 64 && 4 + typeLen <= buf.length) {
      const candidate = buf.subarray(4, 4 + typeLen).toString('ascii');
      if (/^[a-zA-Z0-9._@-]+$/.test(candidate)) {
        keyType = candidate;
      }
    }
  }
  const fingerprint = `SHA256:${crypto.createHash('sha256').update(buf).digest('base64').replace(/=+$/, '')}`;
  const keyBase64 = buf.toString('base64');
  return { keyType, fingerprint, keyBase64 };
}

function tcpProbe(host, port, timeoutMs = 1800, signal = null) {
  return new Promise((resolve) => {
    const cleanHost = String(host || '').trim();
    const targetPort = Number(port) || 22;
    if (!cleanHost) return resolve({ ok: false, aborted: false, latencyMs: Infinity });
    if (signal && signal.aborted) return resolve({ ok: false, aborted: true, latencyMs: 0 });
    const started = Date.now();
    const socket = net.createConnection({ host: cleanHost, port: targetPort });
    let done = false;
    const onAbort = () => finish(false, true);
    const finish = (ok, aborted = false) => {
      if (done) return;
      done = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      socket.removeAllListeners();
      try { socket.destroy(); } catch (_) {}
      resolve({ ok, aborted, latencyMs: Date.now() - started });
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function resolveBestHost(primaryHost, secondaryHost, port, timeoutMs = 1800, signal = null) {
  const h1 = String(primaryHost || '').trim();
  const h2 = String(secondaryHost || '').trim();
  if (signal && signal.aborted) return { host: h1 || h2, aborted: true };
  if (!h1) return { host: h2, aborted: false };
  if (!h2 || h2 === h1) return { host: h1, aborted: false };

  return new Promise((resolve) => {
    let settled = false;
    let h1Done = false;
    let h2Done = false;
    let h1Ok = false;
    let h2Ok = false;
    let graceTimer = null;

    const onAbort = () => done(h1, true);
    const done = (chosen, aborted = false) => {
      if (settled) return;
      settled = true;
      if (graceTimer) clearTimeout(graceTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({ host: chosen, aborted });
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    tcpProbe(h1, port, timeoutMs, signal).then((res) => {
      if (res.aborted) return done(h1, true);
      h1Done = true;
      h1Ok = res.ok;
      if (res.ok) return done(h1);
      if (h2Done) return done(h2Ok ? h2 : h1);
    });

    tcpProbe(h2, port, timeoutMs, signal).then((res) => {
      if (res.aborted) return done(h1, true);
      h2Done = true;
      h2Ok = res.ok;
      if (res.ok) {
        if (h1Done && !h1Ok) return done(h2);
        graceTimer = setTimeout(() => {
          if (!h1Ok) done(h2);
        }, 60);
        return;
      }
      if (h1Done) return done(h1);
    });
  });
}

class SSHSession {
  constructor(id) {
    this.id = id;
    this.generation = 0;
    this.connectAbortController = null;
    this.activeOps = new Set();
    this.client = null;
    this.pendingClient = null;
    this.connectingPromise = null;
    this.connected = false;
    this.connecting = false;
    this.lastError = null;
    this.staticInfo = null;
    this.prevCpuStat = null;
    this.config = {
      host: process.env.SSH_HOST || '',
      primaryHost: process.env.SSH_HOST || '',
      host2: process.env.SSH_HOST2 || '',
      port: Number(process.env.SSH_PORT || 22),
      username: process.env.SSH_USER || '',
    };
  }
}

class SSHManager {
  constructor() {
    this.sessions = new Map();
  }

  getSession(sessionId = 'default') {
    const id = String(sessionId || 'default');
    if (!this.sessions.has(id)) {
      this.sessions.set(id, new SSHSession(id));
    }
    return this.sessions.get(id);
  }

  getAvailableKeys() {
    const sshDir = path.join(os.homedir(), '.ssh');
    const candidates = ['id_ed25519', 'id_rsa', 'id_ecdsa'];
    const found = [];
    for (const name of candidates) {
      const fullPath = path.join(sshDir, name);
      if (fs.existsSync(fullPath)) {
        found.push(fullPath);
      }
    }
    return found;
  }

  getStatus(sessionId = 'default') {
    const s = this.getSession(sessionId);
    return {
      sessionId: s.id,
      generation: s.generation,
      connected: s.connected,
      connecting: s.connecting,
      host: s.config.host,
      primaryHost: s.config.primaryHost || s.config.host,
      host2: s.config.host2 || '',
      port: s.config.port,
      username: s.config.username,
      availableKeys: this.getAvailableKeys().map((p) => path.basename(p)),
      lastError: s.lastError,
    };
  }

  disconnect(sessionId = 'default', reason = '') {
    const s = this.getSession(sessionId);
    // Advance generation first so any late async callback becomes a no-op
    s.generation += 1;

    if (s.connectAbortController) {
      try { s.connectAbortController.abort(); } catch (_) {}
      s.connectAbortController = null;
    }

    const cancelErr = makeSupersededError(reason || undefined);
    const ops = Array.from(s.activeOps);
    s.activeOps.clear();
    for (const cancel of ops) {
      try { cancel(cancelErr); } catch (_) {}
    }

    const oldPending = s.pendingClient;
    const oldClient = s.client;
    s.pendingClient = null;
    s.client = null;
    s.connectingPromise = null;
    s.connected = false;
    s.connecting = false;
    s.staticInfo = null;
    s.prevCpuStat = null;

    if (oldPending && oldPending !== oldClient) {
      try { oldPending.end(); } catch (_) {}
      try { oldPending.destroy(); } catch (_) {}
    }
    if (oldClient) {
      try { oldClient.end(); } catch (_) {}
      try { oldClient.destroy(); } catch (_) {}
    }
  }

  connect({
    sessionId = 'default',
    host,
    host2,
    port,
    username,
    password,
    passphrase,
    useKey = true,
    forceReconnect = false,
    trustHostKey = false,
    replaceHostKey = false,
    expectedFingerprint = '',
  } = {}) {
    const s = this.getSession(sessionId);
    const targetPrimary = host !== undefined && host !== null && String(host).trim() !== ''
      ? String(host).trim()
      : (s.config.primaryHost || s.config.host);
    const targetHost2 = host2 !== undefined && host2 !== null
      ? String(host2).trim()
      : (host !== undefined ? '' : (s.config.host2 || ''));
    const targetPort = Number(port) || s.config.port || 22;
    const targetUser = username ? username.trim() : s.config.username;

    if (
      !forceReconnect &&
      s.connected &&
      s.client &&
      (s.config.primaryHost || s.config.host) === targetPrimary &&
      (s.config.host2 || '') === targetHost2 &&
      s.config.port === targetPort &&
      s.config.username === targetUser
    ) {
      return Promise.resolve(this.getStatus(sessionId));
    }

    if (
      !forceReconnect &&
      s.connecting &&
      s.connectingPromise &&
      (s.config.primaryHost || s.config.host) === targetPrimary &&
      (s.config.host2 || '') === targetHost2 &&
      s.config.port === targetPort &&
      s.config.username === targetUser
    ) {
      return s.connectingPromise;
    }

    // Synchronously supersede any previous connection/attempt BEFORE any await
    this.disconnect(sessionId, 'Переподключение к новому SSH-серверу');

    const gen = s.generation;
    const abortController = new AbortController();
    s.connectAbortController = abortController;

    s.config.primaryHost = targetPrimary;
    s.config.host2 = targetHost2;
    s.config.host = targetPrimary;
    s.config.port = targetPort;
    s.config.username = targetUser;

    s.connecting = true;
    s.lastError = null;

    const promise = (async () => {
      const resolved = await resolveBestHost(targetPrimary, targetHost2, targetPort, 1800, abortController.signal);
      if (resolved.aborted || abortController.signal.aborted || s.generation !== gen) {
        throw makeSupersededError();
      }

      const targetHost = resolved.host;
      s.config.host = targetHost;

      const connectConfig = {
        host: targetHost,
        primaryHost: targetPrimary,
        host2: targetHost2,
        port: targetPort,
        username: targetUser,
        readyTimeout: 15000,
        keepaliveInterval: 15000,
        keepaliveCountMax: 4,
      };

      if (password) {
        connectConfig.password = password;
      }

      if (useKey && !password) {
        const keys = this.getAvailableKeys();
        if (keys.length > 0) {
          connectConfig.privateKey = fs.readFileSync(keys[0]);
          if (passphrase) connectConfig.passphrase = passphrase;
        } else if (process.env.SSH_AUTH_SOCK) {
          connectConfig.agent = process.env.SSH_AUTH_SOCK;
        }
      } else if (useKey && password) {
        const keys = this.getAvailableKeys();
        if (keys.length > 0) {
          connectConfig.privateKey = fs.readFileSync(keys[0]);
          if (passphrase) connectConfig.passphrase = passphrase;
        }
      }

      return new Promise((resolve, reject) => {
        if (s.generation !== gen || abortController.signal.aborted) {
          return reject(makeSupersededError());
        }

        const conn = new Client();
        s.pendingClient = conn;
        let settled = false;
        let hostKeyError = null;

        const rejectOnce = (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        };

        const cancelPending = (cancelErr) => {
          try { conn.end(); } catch (_) {}
          try { conn.destroy(); } catch (_) {}
          rejectOnce(cancelErr || makeSupersededError());
        };
        s.activeOps.add(cancelPending);

        const cleanupOp = () => {
          s.activeOps.delete(cancelPending);
        };

        connectConfig.hostVerifier = (rawKey) => {
          if (s.generation !== gen || abortController.signal.aborted) {
            return false;
          }
          try {
            const { keyType, fingerprint, keyBase64 } = parseHostKeyBuffer(rawKey);
            const hostPortKey = `${targetHost}:${targetPort}`;
            const known = storage.readKnownHosts();
            const existing = known[hostPortKey];

            if (existing && existing.fingerprint) {
              if (existing.fingerprint === fingerprint && existing.keyBase64 === keyBase64) {
                return true;
              }
              if (trustHostKey && replaceHostKey && expectedFingerprint === fingerprint) {
                known[hostPortKey] = {
                  host: targetHost,
                  port: targetPort,
                  keyType,
                  fingerprint,
                  keyBase64,
                  trustedAt: new Date().toISOString(),
                };
                storage.writeKnownHosts(known);
                return true;
              }
              hostKeyError = {
                code: 'HOST_KEY_MISMATCH',
                host: targetHost,
                port: targetPort,
                keyType,
                fingerprint,
                oldKeyType: existing.keyType || 'unknown',
                oldFingerprint: existing.fingerprint,
                oldTrustedAt: existing.trustedAt || '',
                message: 'ВНИМАНИЕ: Отпечаток SSH-ключа сервера ИЗМЕНИЛСЯ! Подключение заблокировано до проверки.',
              };
              return false;
            }

            if (trustHostKey && expectedFingerprint === fingerprint) {
              known[hostPortKey] = {
                host: targetHost,
                port: targetPort,
                keyType,
                fingerprint,
                keyBase64,
                trustedAt: new Date().toISOString(),
              };
              storage.writeKnownHosts(known);
              return true;
            }

            hostKeyError = {
              code: 'HOST_KEY_UNTRUSTED',
              host: targetHost,
              port: targetPort,
              keyType,
              fingerprint,
              message: 'Неизвестный SSH-ключ сервера. Подтвердите отпечаток перед первым подключением.',
            };
            return false;
          } catch (err) {
            hostKeyError = {
              code: 'HOST_KEY_UNTRUSTED',
              host: targetHost,
              port: targetPort,
              keyType: 'unknown',
              fingerprint: '',
              message: err.message || 'Не удалось проверить SSH-ключ сервера',
            };
            return false;
          }
        };

        const makeRejectError = (fallbackErr) => {
          if (hostKeyError) {
            const hkErr = new Error(hostKeyError.message);
            hkErr.code = hostKeyError.code;
            hkErr.hostKey = hostKeyError;
            return hkErr;
          }
          return fallbackErr;
        };

        conn.on('ready', () => {
          cleanupOp();
          if (s.generation !== gen) {
            try { conn.end(); } catch (_) {}
            try { conn.destroy(); } catch (_) {}
            return rejectOnce(makeSupersededError());
          }
          if (s.connectAbortController === abortController) s.connectAbortController = null;
          if (s.pendingClient === conn) s.pendingClient = null;
          s.connectingPromise = null;
          s.client = conn;
          s.connected = true;
          s.connecting = false;
          s.lastError = null;
          if (!settled) {
            settled = true;
            resolve(this.getStatus(sessionId));
          }
        });

        conn.on('error', (err) => {
          cleanupOp();
          if (s.generation !== gen) {
            return rejectOnce(makeSupersededError());
          }
          const finalErr = makeRejectError(err);
          const isCurrent = s.client === conn || s.pendingClient === conn;
          if (isCurrent) {
            s.connected = false;
            s.connecting = false;
            s.lastError = finalErr.message || 'SSH connection error';
            if (s.client === conn) s.client = null;
            if (s.pendingClient === conn) s.pendingClient = null;
            if (s.connectAbortController === abortController) s.connectAbortController = null;
            s.connectingPromise = null;
          }
          rejectOnce(finalErr);
        });

        conn.on('end', () => {
          cleanupOp();
          if (s.generation !== gen) return;
          const isCurrent = s.client === conn || s.pendingClient === conn;
          if (isCurrent) {
            s.connected = false;
            s.connecting = false;
            if (s.client === conn) s.client = null;
            if (s.pendingClient === conn) s.pendingClient = null;
            if (s.connectAbortController === abortController) s.connectAbortController = null;
            s.connectingPromise = null;
          }
        });

        conn.on('close', () => {
          cleanupOp();
          if (s.generation !== gen) {
            return rejectOnce(makeSupersededError());
          }
          const finalErr = makeRejectError(new Error(s.lastError || 'SSH connection closed'));
          const isCurrent = s.client === conn || s.pendingClient === conn;
          if (isCurrent) {
            s.connected = false;
            s.connecting = false;
            if (hostKeyError) s.lastError = finalErr.message;
            if (s.client === conn) s.client = null;
            if (s.pendingClient === conn) s.pendingClient = null;
            if (s.connectAbortController === abortController) s.connectAbortController = null;
            s.connectingPromise = null;
          }
          rejectOnce(finalErr);
        });

        conn.on('keyboard-interactive', (_name, _instructions, _lang, _prompts, finish) => {
          if (s.generation !== gen) {
            try { finish([]); } catch (_) {}
            return;
          }
          finish(password ? [password] : []);
        });

        try {
          conn.connect(connectConfig);
        } catch (err) {
          cleanupOp();
          if (s.generation === gen) {
            if (s.pendingClient === conn) s.pendingClient = null;
            if (s.connectAbortController === abortController) s.connectAbortController = null;
            s.connectingPromise = null;
            s.connecting = false;
            s.lastError = err.message;
          }
          rejectOnce(s.generation === gen ? err : makeSupersededError());
        }
      });
    })();

    // Ensure promise identity isn't clobbered if superseded synchronously inside catch
    s.connectingPromise = promise;
    promise.catch(() => {
      if (s.generation === gen && s.connectingPromise === promise) {
        s.connectingPromise = null;
      }
    });
    return promise;
  }

  ensureLocalKeyPair() {
    return new Promise((resolve, reject) => {
      const sshDir = path.join(os.homedir(), '.ssh');
      if (!fs.existsSync(sshDir)) fs.mkdirSync(sshDir, { recursive: true });
      const keys = this.getAvailableKeys();
      if (keys.length > 0 && fs.existsSync(keys[0] + '.pub')) {
        return resolve({ privPath: keys[0], pubKey: fs.readFileSync(keys[0] + '.pub', 'utf8').trim() });
      }
      const privPath = path.join(sshDir, 'id_ed25519');
      execFile('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', privPath, '-C', 'terminator-panel'], (err) => {
        if (err) return reject(new Error('Не удалось сгенерировать SSH-ключ через ssh-keygen: ' + err.message));
        const pubKey = fs.readFileSync(privPath + '.pub', 'utf8').trim();
        resolve({ privPath, pubKey });
      });
    });
  }

  listKnownHosts() {
    const known = storage.readKnownHosts();
    return Object.entries(known).map(([key, v]) => ({
      key,
      host: v.host || key.split(':')[0],
      port: Number(v.port) || Number(key.split(':')[1]) || 22,
      keyType: v.keyType || 'unknown',
      fingerprint: v.fingerprint || '',
      trustedAt: v.trustedAt || '',
    }));
  }

  removeKnownHost(host, port = 22) {
    const cleanHost = String(host || '').trim();
    const cleanPort = Number(port) || 22;
    const key = `${cleanHost}:${cleanPort}`;
    const known = storage.readKnownHosts();
    const existed = Object.prototype.hasOwnProperty.call(known, key);
    if (existed) {
      delete known[key];
      storage.writeKnownHosts(known);
    }
    return existed;
  }

  async installPublicKey({
    sessionId = 'default',
    host,
    host2,
    port,
    username,
    password,
    trustHostKey = false,
    replaceHostKey = false,
    expectedFingerprint = '',
  }) {
    const s = this.getSession(sessionId);
    const { pubKey } = await this.ensureLocalKeyPair();
    if (!s.connected) {
      if (!password) throw new Error('Для установки ключа введите пароль SSH');
      await this.connect({
        sessionId,
        host,
        host2,
        port,
        username,
        password,
        useKey: false,
        trustHostKey,
        replaceHostKey,
        expectedFingerprint,
      });
    }
    const safePub = pubKey.replace(/'/g, "'\\''");
    const cmd = [
      'mkdir -p ~/.ssh',
      'chmod 700 ~/.ssh',
      'touch ~/.ssh/authorized_keys',
      'chmod 600 ~/.ssh/authorized_keys',
      `grep -qxF '${safePub}' ~/.ssh/authorized_keys || echo '${safePub}' >> ~/.ssh/authorized_keys`,
    ].join(' && ');
    const res = await this.exec(cmd, 10000, sessionId);
    if (res.code !== 0) {
      throw new Error(res.stderr || 'Не удалось записать ключ в authorized_keys');
    }
    return this.getStatus(sessionId);
  }

  execStream(command, sessionId = 'default') {
    const s = this.getSession(sessionId);
    return new Promise((resolve, reject) => {
      if (!s.client || !s.connected) {
        return reject(new Error('NOT_CONNECTED'));
      }

      const gen = s.generation;
      const client = s.client;
      let settled = false;
      let cleaned = false;
      let activeStream = null;

      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        s.activeOps.delete(cancelOp);
        try { activeStream?.close(); } catch (_) {}
        try { activeStream?.destroy(); } catch (_) {}
      };

      const cancelOp = (cancelErr) => {
        cleanup();
        if (!settled) {
          settled = true;
          reject(cancelErr || makeSupersededError());
        }
      };
      s.activeOps.add(cancelOp);

      try {
        client.exec(command, (err, stream) => {
          if (settled || cleaned || s.generation !== gen) {
            try { stream?.close(); } catch (_) {}
            try { stream?.destroy(); } catch (_) {}
            cleanup();
            if (!settled) {
              settled = true;
              reject(makeSupersededError());
            }
            return;
          }
          if (err) {
            cleanup();
            settled = true;
            return reject(err);
          }
          activeStream = stream;
          settled = true;
          resolve({ stream, cleanup });
        });
      } catch (err) {
        cleanup();
        if (!settled) {
          settled = true;
          reject(s.generation !== gen ? makeSupersededError() : err);
        }
      }
    });
  }

  exec(command, timeoutMs = 15000, sessionId = 'default') {
    const s = this.getSession(sessionId);
    return new Promise((resolve, reject) => {
      if (!s.client || !s.connected) {
        return reject(new Error('NOT_CONNECTED'));
      }

      const gen = s.generation;
      const client = s.client;
      let stdout = '';
      let stderr = '';
      let settled = false;
      let activeStream = null;

      const finish = (err, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        s.activeOps.delete(cancelOp);
        if (err) reject(err);
        else resolve(result);
      };

      const cancelOp = (cancelErr) => {
        try { activeStream?.close(); } catch (_) {}
        try { activeStream?.destroy(); } catch (_) {}
        finish(cancelErr || makeSupersededError());
      };
      s.activeOps.add(cancelOp);

      const timer = setTimeout(() => {
        try { activeStream?.close(); } catch (_) {}
        finish(new Error('SSH command timed out'));
      }, timeoutMs);

      try {
        client.exec(command, (err, stream) => {
          if (settled || s.generation !== gen) {
            try { stream?.close(); } catch (_) {}
            try { stream?.destroy(); } catch (_) {}
            return finish(makeSupersededError());
          }
          if (err) {
            return finish(err);
          }
          activeStream = stream;

          stream.on('close', (code) => {
            if (s.generation !== gen) return finish(makeSupersededError());
            finish(null, { code, stdout, stderr });
          });

          stream.on('data', (data) => {
            stdout += data.toString('utf8');
          });

          stream.stderr.on('data', (data) => {
            stderr += data.toString('utf8');
          });
        });
      } catch (err) {
        finish(s.generation !== gen ? makeSupersededError() : err);
      }
    });
  }

  getSftp(sessionId = 'default') {
    const s = this.getSession(sessionId);
    return new Promise((resolve, reject) => {
      if (!s.client || !s.connected) {
        return reject(new Error('NOT_CONNECTED'));
      }
      const gen = s.generation;
      const client = s.client;
      let settled = false;

      const finish = (err, sftp) => {
        if (settled) return;
        settled = true;
        s.activeOps.delete(cancelOp);
        if (err) reject(err);
        else resolve(sftp);
      };

      const cancelOp = (cancelErr) => finish(cancelErr || makeSupersededError());
      s.activeOps.add(cancelOp);

      try {
        client.sftp((err, sftp) => {
          if (settled || s.generation !== gen) {
            try { sftp?.end(); } catch (_) {}
            return finish(makeSupersededError());
          }
          if (err) return finish(err);
          finish(null, sftp);
        });
      } catch (err) {
        finish(s.generation !== gen ? makeSupersededError() : err);
      }
    });
  }

  streamLogs(ws, containerId, sessionId = 'default') {
    const s = this.getSession(sessionId);
    if (!s.client || !s.connected) {
      ws.send(JSON.stringify({ type: 'error', message: 'Нет активного SSH подключения' }));
      ws.close();
      return;
    }
    const safeId = String(containerId || '').replace(/[^a-zA-Z0-9_.-]/g, '');
    if (!safeId) {
      ws.send(JSON.stringify({ type: 'error', message: 'Неверный ID контейнера' }));
      ws.close();
      return;
    }
    const gen = s.generation;
    const client = s.client;
    let activeStream = null;
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      s.activeOps.delete(cancelOp);
    };

    const cancelOp = () => {
      cleanup();
      try { activeStream?.close(); } catch (_) {}
      try {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'error', message: 'SSH-сессия переподключена или закрыта' }));
          ws.close();
        }
      } catch (_) {}
    };
    s.activeOps.add(cancelOp);

    ws.on('close', () => {
      cleanup();
      try { activeStream?.close(); } catch (_) {}
    });

    client.exec(`docker logs -f --tail 120 --timestamps ${safeId} 2>&1`, (err, stream) => {
      if (closed || s.generation !== gen) {
        try { stream?.close(); } catch (_) {}
        return cancelOp();
      }
      if (err) {
        cleanup();
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'error', message: err.message }));
          ws.close();
        }
        return;
      }
      activeStream = stream;
      stream.on('data', (data) => {
        if (s.generation === gen && ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'data', data: data.toString('utf8') }));
        }
      });
      stream.stderr.on('data', (data) => {
        if (s.generation === gen && ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'data', data: data.toString('utf8') }));
        }
      });
      stream.on('close', () => {
        cleanup();
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'exit' }));
          ws.close();
        }
      });
    });
  }

  openShell(ws, { sessionId = 'default', cols = 100, rows = 30, initialCommand = '' } = {}) {
    const s = this.getSession(sessionId);
    if (!s.client || !s.connected) {
      ws.send(JSON.stringify({ type: 'error', message: 'Нет активного SSH подключения' }));
      ws.close();
      return;
    }

    const gen = s.generation;
    const client = s.client;
    let activeStream = null;
    let flushTimer = null;
    let resumeTimer = null;
    let closed = false;

    const clearTimers = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (resumeTimer) {
        clearInterval(resumeTimer);
        resumeTimer = null;
      }
    };

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearTimers();
      s.activeOps.delete(cancelOp);
    };

    const cancelOp = () => {
      cleanup();
      try { activeStream?.end(); } catch (_) {}
      try { activeStream?.close(); } catch (_) {}
      try {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'error', message: 'SSH-сессия переподключена или закрыта' }));
          ws.close();
        }
      } catch (_) {}
    };
    s.activeOps.add(cancelOp);

    ws.on('close', () => {
      cleanup();
      try { activeStream?.end(); } catch (_) {}
    });

    client.shell({ term: 'xterm-256color', cols, rows }, (err, stream) => {
      if (closed || s.generation !== gen) {
        try { stream?.end(); } catch (_) {}
        return cancelOp();
      }
      if (err) {
        cleanup();
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'error', message: err.message }));
          ws.close();
        }
        return;
      }

      activeStream = stream;
      ws.send(JSON.stringify({ type: 'ready' }));

      if (initialCommand) {
        stream.write(initialCommand + '\n');
      }

      let pendingChunks = [];
      let pendingBytes = 0;
      let paused = false;

      const flush = () => {
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (pendingChunks.length === 0 || ws.readyState !== 1) return;
        const buf = pendingChunks.length === 1 ? pendingChunks[0] : Buffer.concat(pendingChunks, pendingBytes);
        pendingChunks = [];
        pendingBytes = 0;
        ws.send(buf);
      };

      const checkBackpressure = () => {
        if (ws.bufferedAmount > 256 * 1024 && !paused) {
          paused = true;
          try { stream.pause(); } catch (_) {}
          if (!resumeTimer) {
            resumeTimer = setInterval(() => {
              if (ws.readyState !== 1 || closed) {
                clearInterval(resumeTimer);
                resumeTimer = null;
                return;
              }
              if (ws.bufferedAmount < 64 * 1024) {
                paused = false;
                clearInterval(resumeTimer);
                resumeTimer = null;
                try { stream.resume(); } catch (_) {}
              }
            }, 20);
          }
        }
      };

      const enqueue = (data) => {
        if (s.generation !== gen || ws.readyState !== 1) return;
        const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
        pendingChunks.push(chunk);
        pendingBytes += chunk.length;
        checkBackpressure();
        if (pendingBytes >= 16384) {
          flush();
        } else if (!flushTimer) {
          flushTimer = setTimeout(flush, 8);
        }
      };

      stream.on('data', enqueue);
      stream.stderr.on('data', enqueue);

      stream.on('close', () => {
        flush();
        cleanup();
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'exit' }));
          ws.close();
        }
      });

      ws.on('message', (raw, isBinary) => {
        if (closed || s.generation !== gen) return;
        if (isBinary) {
          stream.write(raw);
          return;
        }
        try {
          const msg = JSON.parse(raw.toString('utf8'));
          if (msg.type === 'input' && typeof msg.data === 'string') {
            stream.write(msg.data);
          } else if (msg.type === 'resize' && msg.cols && msg.rows) {
            stream.setWindow(Number(msg.rows), Number(msg.cols), 0, 0);
          }
        } catch (_) {}
      });
    });
  }
}

module.exports = new SSHManager();
