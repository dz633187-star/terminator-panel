const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { execFile } = require('child_process');
const { Client } = require('ssh2');

function tcpProbe(host, port, timeoutMs = 1800) {
  return new Promise((resolve) => {
    const cleanHost = String(host || '').trim();
    const targetPort = Number(port) || 22;
    if (!cleanHost) return resolve({ ok: false, latencyMs: Infinity });
    const started = Date.now();
    const socket = net.createConnection({ host: cleanHost, port: targetPort });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      socket.removeAllListeners();
      try { socket.destroy(); } catch (_) {}
      resolve({ ok, latencyMs: Date.now() - started });
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function resolveBestHost(primaryHost, secondaryHost, port, timeoutMs = 1800) {
  const h1 = String(primaryHost || '').trim();
  const h2 = String(secondaryHost || '').trim();
  if (!h1) return h2;
  if (!h2 || h2 === h1) return h1;

  return new Promise((resolve) => {
    let settled = false;
    let h1Done = false;
    let h2Done = false;
    let h1Ok = false;
    let h2Ok = false;
    let graceTimer = null;

    const done = (chosen) => {
      if (settled) return;
      settled = true;
      if (graceTimer) clearTimeout(graceTimer);
      resolve(chosen);
    };

    tcpProbe(h1, port, timeoutMs).then((res) => {
      h1Done = true;
      h1Ok = res.ok;
      if (res.ok) return done(h1);
      if (h2Done) return done(h2Ok ? h2 : h1);
    });

    tcpProbe(h2, port, timeoutMs).then((res) => {
      h2Done = true;
      h2Ok = res.ok;
      if (res.ok) {
        if (h1Done && !h1Ok) return done(h2);
        // Give primary (LAN) IP a brief 60ms grace window if both are reachable simultaneously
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

  disconnect(sessionId = 'default') {
    const s = this.getSession(sessionId);
    if (s.pendingClient && s.pendingClient !== s.client) {
      try {
        s.pendingClient.end();
      } catch (_) {}
    }
    s.pendingClient = null;
    s.connectingPromise = null;
    if (s.client) {
      try {
        s.client.end();
      } catch (_) {}
      s.client = null;
    }
    s.connected = false;
    s.connecting = false;
    s.staticInfo = null;
    s.prevCpuStat = null;
  }

  async connect({ sessionId = 'default', host, host2, port, username, password, passphrase, useKey = true, forceReconnect = false } = {}) {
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

    const targetHost = await resolveBestHost(targetPrimary, targetHost2, targetPort);

    this.disconnect(sessionId);

    s.config.primaryHost = targetPrimary;
    s.config.host2 = targetHost2;
    s.config.host = targetHost;
    s.config.port = targetPort;
    s.config.username = targetUser;

    s.connecting = true;
    s.lastError = null;

    const connectConfig = {
      host: s.config.host,
      primaryHost: s.config.primaryHost || s.config.host,
      host2: s.config.host2 || '',
      port: s.config.port,
      username: s.config.username,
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

    const promise = new Promise((resolve, reject) => {
      const conn = new Client();
      s.pendingClient = conn;
      let settled = false;

      conn.on('ready', () => {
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
        const isCurrent = s.client === conn || s.pendingClient === conn;
        if (isCurrent) {
          s.connected = false;
          s.connecting = false;
          s.lastError = err.message || 'SSH connection error';
          if (s.client === conn) s.client = null;
          if (s.pendingClient === conn) s.pendingClient = null;
          s.connectingPromise = null;
        }
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      conn.on('end', () => {
        const isCurrent = s.client === conn || s.pendingClient === conn;
        if (isCurrent) {
          s.connected = false;
          s.connecting = false;
          if (s.client === conn) s.client = null;
          if (s.pendingClient === conn) s.pendingClient = null;
          s.connectingPromise = null;
        }
      });

      conn.on('close', () => {
        const isCurrent = s.client === conn || s.pendingClient === conn;
        if (isCurrent) {
          s.connected = false;
          s.connecting = false;
          if (s.client === conn) s.client = null;
          if (s.pendingClient === conn) s.pendingClient = null;
          s.connectingPromise = null;
        }
        if (!settled) {
          settled = true;
          reject(new Error(s.lastError || 'SSH connection closed'));
        }
      });

      conn.on('keyboard-interactive', (_name, _instructions, _lang, _prompts, finish) => {
        finish(password ? [password] : []);
      });

      try {
        conn.connect(connectConfig);
      } catch (err) {
        if (s.pendingClient === conn) s.pendingClient = null;
        s.connectingPromise = null;
        s.connecting = false;
        s.lastError = err.message;
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    });

    s.connectingPromise = promise;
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

  async installPublicKey({ sessionId = 'default', host, host2, port, username, password }) {
    const s = this.getSession(sessionId);
    const { pubKey } = await this.ensureLocalKeyPair();
    if (!s.connected) {
      if (!password) throw new Error('Для установки ключа введите пароль SSH');
      await this.connect({ sessionId, host, host2, port, username, password, useKey: false });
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

  exec(command, timeoutMs = 15000, sessionId = 'default') {
    const s = this.getSession(sessionId);
    return new Promise((resolve, reject) => {
      if (!s.client || !s.connected) {
        return reject(new Error('NOT_CONNECTED'));
      }

      let stdout = '';
      let stderr = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('SSH command timed out'));
        }
      }, timeoutMs);

      s.client.exec(command, (err, stream) => {
        if (err) {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            reject(err);
          }
          return;
        }

        stream.on('close', (code) => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            resolve({ code, stdout, stderr });
          }
        });

        stream.on('data', (data) => {
          stdout += data.toString('utf8');
        });

        stream.stderr.on('data', (data) => {
          stderr += data.toString('utf8');
        });
      });
    });
  }

  getSftp(sessionId = 'default') {
    const s = this.getSession(sessionId);
    return new Promise((resolve, reject) => {
      if (!s.client || !s.connected) {
        return reject(new Error('NOT_CONNECTED'));
      }
      s.client.sftp((err, sftp) => {
        if (err) return reject(err);
        resolve(sftp);
      });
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
    s.client.exec(`docker logs -f --tail 120 --timestamps ${safeId} 2>&1`, (err, stream) => {
      if (err) {
        ws.send(JSON.stringify({ type: 'error', message: err.message }));
        ws.close();
        return;
      }
      stream.on('data', (data) => {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'data', data: data.toString('utf8') }));
        }
      });
      stream.stderr.on('data', (data) => {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'data', data: data.toString('utf8') }));
        }
      });
      stream.on('close', () => {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'exit' }));
          ws.close();
        }
      });
      ws.on('close', () => {
        try {
          stream.close();
        } catch (_) {}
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

    s.client.shell({ term: 'xterm-256color', cols, rows }, (err, stream) => {
      if (err) {
        ws.send(JSON.stringify({ type: 'error', message: err.message }));
        ws.close();
        return;
      }

      ws.send(JSON.stringify({ type: 'ready' }));

      if (initialCommand) {
        stream.write(initialCommand + '\n');
      }

      let pendingChunks = [];
      let pendingBytes = 0;
      let flushTimer = null;
      let paused = false;
      let resumeTimer = null;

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
              if (ws.readyState !== 1) {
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
        if (ws.readyState !== 1) return;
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
        clearTimers();
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'exit' }));
          ws.close();
        }
      });

      ws.on('message', (raw, isBinary) => {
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

      ws.on('close', () => {
        clearTimers();
        try {
          stream.end();
        } catch (_) {}
      });
    });
  }
}

module.exports = new SSHManager();
