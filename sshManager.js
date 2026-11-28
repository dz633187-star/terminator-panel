const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { Client } = require('ssh2');

class SSHManager {
  constructor() {
    this.client = null;
    this.connected = false;
    this.connecting = false;
    this.lastError = null;
    this.config = {
      host: process.env.SSH_HOST || '192.168.1.25',
      port: Number(process.env.SSH_PORT || 22),
      username: process.env.SSH_USER || 'terminator',
    };
    this.authOpts = {};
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

  getStatus() {
    return {
      connected: this.connected,
      connecting: this.connecting,
      host: this.config.host,
      port: this.config.port,
      username: this.config.username,
      availableKeys: this.getAvailableKeys().map((p) => path.basename(p)),
      lastError: this.lastError,
    };
  }

  disconnect() {
    if (this.client) {
      try {
        this.client.end();
      } catch (_) {}
      this.client = null;
    }
    this.connected = false;
    this.connecting = false;
  }

  connect({ host, port, username, password, passphrase, useKey = true } = {}) {
    this.disconnect();

    if (host) this.config.host = host.trim();
    if (port) this.config.port = Number(port) || 22;
    if (username) this.config.username = username.trim();

    this.connecting = true;
    this.lastError = null;

    const connectConfig = {
      host: this.config.host,
      port: this.config.port,
      username: this.config.username,
      readyTimeout: 8000,
      keepaliveInterval: 15000,
      keepaliveCountMax: 3,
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

    this.authOpts = connectConfig;

    return new Promise((resolve, reject) => {
      const conn = new Client();

      conn.on('ready', () => {
        this.client = conn;
        this.connected = true;
        this.connecting = false;
        this.lastError = null;
        resolve(this.getStatus());
      });

      conn.on('error', (err) => {
        this.connected = false;
        this.connecting = false;
        this.lastError = err.message || 'SSH connection error';
        if (this.client === conn) this.client = null;
        reject(err);
      });

      conn.on('close', () => {
        if (this.client === conn) {
          this.connected = false;
          this.connecting = false;
          this.client = null;
        }
      });

      conn.on('keyboard-interactive', (_name, _instructions, _lang, _prompts, finish) => {
        finish(password ? [password] : []);
      });

      try {
        conn.connect(connectConfig);
      } catch (err) {
        this.connecting = false;
        this.lastError = err.message;
        reject(err);
      }
    });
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

  async installPublicKey({ host, port, username, password }) {
    const { pubKey } = await this.ensureLocalKeyPair();
    if (!this.connected) {
      if (!password) throw new Error('Для установки ключа введите пароль SSH');
      await this.connect({ host, port, username, password, useKey: false });
    }
    const safePub = pubKey.replace(/'/g, "'\\''");
    const cmd = [
      'mkdir -p ~/.ssh',
      'chmod 700 ~/.ssh',
      'touch ~/.ssh/authorized_keys',
      'chmod 600 ~/.ssh/authorized_keys',
      `grep -qxF '${safePub}' ~/.ssh/authorized_keys || echo '${safePub}' >> ~/.ssh/authorized_keys`,
    ].join(' && ');
    const res = await this.exec(cmd, 10000);
    if (res.code !== 0) {
      throw new Error(res.stderr || 'Не удалось записать ключ в authorized_keys');
    }
    return this.getStatus();
  }

  exec(command, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!this.client || !this.connected) {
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

      this.client.exec(command, (err, stream) => {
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

  getSftp() {
    return new Promise((resolve, reject) => {
      if (!this.client || !this.connected) {
        return reject(new Error('NOT_CONNECTED'));
      }
      this.client.sftp((err, sftp) => {
        if (err) return reject(err);
        resolve(sftp);
      });
    });
  }

  streamLogs(ws, containerId) {
    if (!this.client || !this.connected) {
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
    this.client.exec(`docker logs -f --tail 120 --timestamps ${safeId} 2>&1`, (err, stream) => {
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

  openShell(ws, { cols = 100, rows = 30, initialCommand = '' } = {}) {
    if (!this.client || !this.connected) {
      ws.send(JSON.stringify({ type: 'error', message: 'Нет активного SSH подключения' }));
      ws.close();
      return;
    }

    this.client.shell({ term: 'xterm-256color', cols, rows }, (err, stream) => {
      if (err) {
        ws.send(JSON.stringify({ type: 'error', message: err.message }));
        ws.close();
        return;
      }

      ws.send(JSON.stringify({ type: 'ready' }));

      if (initialCommand) {
        stream.write(initialCommand + '\n');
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

      ws.on('message', (raw) => {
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
        try {
          stream.end();
        } catch (_) {}
      });
    });
  }
}

module.exports = new SSHManager();
