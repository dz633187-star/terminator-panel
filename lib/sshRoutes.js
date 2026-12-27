const os = require('os');
const path = require('path');
const { getSessionId, recordDiagLog, getDiagLogs, maskProxyUrl, handleApiError } = require('./security');
const { normalizeMac } = require('./wol');
const { normalizeAiBaseUrl } = require('./ai');
const { GITHUB_REPO } = require('./updater');

function registerSshAndDataRoutes(app, { ssh, storage, vault, appVersion, appDir, getServerPort }) {
  // --- Connection & Diagnostics ---
  app.get('/api/status', (req, res) => {
    res.json({ ok: true, ...ssh.getStatus(getSessionId(req)) });
  });

  app.post('/api/connect', async (req, res) => {
    const sessionId = getSessionId(req);
    try {
      const body = { ...(req.body || {}) };
      if (!body.password) {
        const storedPass = storage.resolveStoredServerPassword(body);
        if (storedPass) body.password = storedPass;
      }
      const status = await ssh.connect({ ...body, sessionId });
      recordDiagLog('info', 'ssh', `Connected ${status.username}@${status.host}:${status.port} (session=${sessionId})`);
      res.json({ ok: true, ...status });
    } catch (err) {
      if (err.code === 'HOST_KEY_UNTRUSTED' || err.code === 'HOST_KEY_MISMATCH') {
        recordDiagLog('warn', 'ssh', `${err.code} for ${err.hostKey?.host}:${err.hostKey?.port}`);
        return res.status(409).json({
          ok: false,
          code: err.code,
          error: err.message,
          hostKey: err.hostKey,
          ...ssh.getStatus(sessionId),
        });
      }
      if (err.code === 'CONNECTION_SUPERSEDED') {
        return res.status(409).json({ ok: false, code: err.code, error: err.message, ...ssh.getStatus(sessionId) });
      }
      if (err.code === 'STORAGE_CORRUPT') {
        return handleApiError(res, err);
      }
      recordDiagLog('error', 'ssh', `Connect failed (${sessionId}): ${err.message}`);
      res.status(400).json({ ok: false, error: err.message || 'Не удалось подключиться по SSH', ...ssh.getStatus(sessionId) });
    }
  });

  app.post('/api/disconnect', (req, res) => {
    const sessionId = getSessionId(req);
    ssh.disconnect(sessionId);
    recordDiagLog('info', 'ssh', `Disconnected session ${sessionId}`);
    res.json({ ok: true, ...ssh.getStatus(sessionId) });
  });

  app.get('/api/diagnostics', async (req, res) => {
    try {
      const sessionId = getSessionId(req);
      const session = ssh.getSession(sessionId);
      const settings = storage.readSettings();
      const serversData = storage.readServersRaw();
      const passwordsData = storage.readPasswordsRaw();
      const mem = process.memoryUsage();

      const sshPingPromise = (async () => {
        if (!session.connected) {
          return { ok: false, skipped: true, reason: 'not_connected' };
        }
        const t0 = Date.now();
        try {
          const out = await ssh.exec('echo pong', 5000, sessionId);
          return {
            ok: String(out.stdout || '').trim() === 'pong',
            latencyMs: Date.now() - t0,
            error: out.code === 0 ? '' : (out.stderr || `exit ${out.code}`),
          };
        } catch (err) {
          return {
            ok: false,
            latencyMs: Date.now() - t0,
            error: err.message || 'SSH ping failed',
          };
        }
      })();

      const githubPromise = (async () => {
        const t0 = Date.now();
        try {
          const resp = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
            headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TerminatorPanel' },
            signal: AbortSignal.timeout(5000),
          });
          let latestTag = '';
          if (resp.ok) {
            const rel = await resp.json();
            latestTag = rel.tag_name || '';
          }
          return {
            ok: resp.ok,
            status: resp.status,
            latencyMs: Date.now() - t0,
            latestTag,
            error: resp.ok ? '' : `HTTP ${resp.status}`,
          };
        } catch (err) {
          return {
            ok: false,
            status: 0,
            latencyMs: Date.now() - t0,
            latestTag: '',
            error: err.message || 'Fetch error',
          };
        }
      })();

      const [sshPing, githubCheck] = await Promise.all([sshPingPromise, githubPromise]);

      const activeSessions = [];
      for (const [id, s] of ssh.sessions.entries()) {
        activeSessions.push({
          sessionId: id,
          generation: s.generation,
          connected: Boolean(s.connected),
          connecting: Boolean(s.connecting),
          target: s.config.host ? `${s.config.username || '?'}@${s.config.host}:${s.config.port || 22}` : '—',
          lastError: s.lastError || '',
        });
      }

      const proxyVars = {};
      for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']) {
        const val = process.env[k] || process.env[k.toLowerCase()];
        if (val) proxyVars[k] = maskProxyUrl(val);
      }

      res.json({
        ok: true,
        diagnostics: {
          generatedAt: new Date().toISOString(),
          app: {
            version: appVersion,
            runtimeMode: process.env.TERMINATOR_APP_DIR ? 'native-webview2' : 'node-server',
            appDir: process.env.TERMINATOR_APP_DIR || appDir,
            dataDir: storage.getDataDir(),
            port: getServerPort(),
            nodeVersion: process.version,
            uptimeSec: Math.round(process.uptime()),
            rssMb: Math.round(mem.rss / (1024 * 1024)),
            heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024)),
          },
          system: {
            platform: os.platform(),
            release: os.release(),
            arch: os.arch(),
            cpus: (os.cpus() || []).length,
            totalRamGb: Number((os.totalmem() / (1024 ** 3)).toFixed(1)),
            freeRamGb: Number((os.freemem() / (1024 ** 3)).toFixed(1)),
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
            availableKeys: ssh.getAvailableKeys().map((p) => path.basename(p)),
          },
          network: {
            github: githubCheck,
            proxies: proxyVars,
          },
          ssh: {
            currentSessionId: sessionId,
            generation: session.generation,
            connected: Boolean(session.connected),
            target: session.config.host ? `${session.config.username || '?'}@${session.config.host}:${session.config.port || 22}` : '—',
            lastError: session.lastError || '',
            ping: sshPing,
            staticInfo: session.staticInfo || null,
            sessions: activeSessions,
          },
          ai: {
            baseUrl: normalizeAiBaseUrl(settings.aiBaseUrl),
            model: settings.aiModel || 'auto',
            hasApiKey: Boolean(String(settings.aiApiKey || '').trim()),
            autoExec: settings.aiAutoExec !== false,
          },
          counts: {
            savedServers: Array.isArray(serversData.items) ? serversData.items.length : 0,
            savedPasswords: Array.isArray(passwordsData) ? passwordsData.length : 0,
          },
          vault: vault.getVaultInfo(),
          logs: getDiagLogs(50),
        },
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get('/api/ssh/known-hosts', (_req, res) => {
    try {
      res.json({ ok: true, items: ssh.listKnownHosts() });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.delete('/api/ssh/known-hosts', (req, res) => {
    try {
      const { host, port } = req.body || {};
      if (!host) return res.status(400).json({ ok: false, error: 'Укажите хост' });
      const removed = ssh.removeKnownHost(host, port);
      res.json({ ok: true, removed, items: ssh.listKnownHosts() });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/setup-ssh-key', async (req, res) => {
    const sessionId = getSessionId(req);
    try {
      const body = { ...(req.body || {}) };
      if (!body.password) {
        const storedPass = storage.resolveStoredServerPassword(body);
        if (storedPass) body.password = storedPass;
      }
      const status = await ssh.installPublicKey({ ...body, sessionId });
      res.json({ ok: true, ...status });
    } catch (err) {
      if (err.code === 'HOST_KEY_UNTRUSTED' || err.code === 'HOST_KEY_MISMATCH') {
        return res.status(409).json({
          ok: false,
          code: err.code,
          error: err.message,
          hostKey: err.hostKey,
          ...ssh.getStatus(sessionId),
        });
      }
      if (err.code === 'STORAGE_CORRUPT') {
        return handleApiError(res, err);
      }
      res.status(400).json({ ok: false, error: err.message || 'Не удалось установить SSH-ключ' });
    }
  });

  // --- Passwords Vault API ---
  app.get('/api/passwords', (_req, res) => {
    try {
      res.json({ ok: true, items: storage.readPasswordsRaw().map(storage.sanitizePasswordEntry) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/passwords/export', (_req, res) => {
    try {
      const items = storage.readPasswordsRaw().map((p) => ({
        id: p.id,
        siteName: p.siteName || '',
        siteUrl: p.siteUrl || '',
        username: p.username || '',
        password: vault.decryptSecret(p.password, `password:${p.id}`),
        note: p.note || '',
        updatedAt: p.updatedAt || '',
      }));
      recordDiagLog('warn', 'vault', `Explicit password export requested (${items.length} entries)`);
      res.json({ ok: true, items });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/passwords/:id/reveal', (req, res) => {
    try {
      const items = storage.readPasswordsRaw();
      const entry = items.find((i) => i.id === req.params.id);
      if (!entry) return res.status(404).json({ ok: false, error: 'Запись не найдена' });
      const password = vault.decryptSecret(entry.password, `password:${entry.id}`);
      res.json({ ok: true, id: entry.id, password });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/passwords', (req, res) => {
    try {
      const { siteName, siteUrl, username, password, note } = req.body || {};
      if (!siteName || !username || !password) {
        return res.status(400).json({ ok: false, error: 'Укажите сайт, логин и пароль' });
      }
      const items = storage.readPasswordsRaw();
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const entry = {
        id,
        siteName: String(siteName).trim(),
        siteUrl: String(siteUrl || '').trim(),
        username: String(username).trim(),
        password: vault.encryptSecret(String(password), `password:${id}`),
        note: String(note || '').trim(),
        updatedAt: new Date().toISOString(),
      };
      items.unshift(entry);
      storage.writePasswordsRaw(items);
      res.json({ ok: true, item: storage.sanitizePasswordEntry(entry) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.put('/api/passwords/:id', (req, res) => {
    try {
      const items = storage.readPasswordsRaw();
      const idx = items.findIndex((i) => i.id === req.params.id);
      if (idx === -1) return res.status(404).json({ ok: false, error: 'Запись не найдена' });
      const { siteName, siteUrl, username, password, note } = req.body || {};
      const nextPass = password !== undefined && password !== ''
        ? vault.encryptSecret(String(password), `password:${items[idx].id}`)
        : items[idx].password;
      items[idx] = {
        ...items[idx],
        siteName: siteName !== undefined ? String(siteName).trim() : items[idx].siteName,
        siteUrl: siteUrl !== undefined ? String(siteUrl).trim() : items[idx].siteUrl,
        username: username !== undefined ? String(username).trim() : items[idx].username,
        password: nextPass,
        note: note !== undefined ? String(note).trim() : items[idx].note,
        updatedAt: new Date().toISOString(),
      };
      storage.writePasswordsRaw(items);
      res.json({ ok: true, item: storage.sanitizePasswordEntry(items[idx]) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.delete('/api/passwords/:id', (req, res) => {
    try {
      const items = storage.readPasswordsRaw().filter((i) => i.id !== req.params.id);
      storage.writePasswordsRaw(items);
      res.json({ ok: true });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/passwords/import', (req, res) => {
    try {
      const incoming = Array.isArray(req.body?.items) ? req.body.items : [];
      if (incoming.length === 0) {
        return res.status(400).json({ ok: false, error: 'Файл не содержит записей паролей' });
      }
      const existing = storage.readPasswordsRaw();
      const seen = new Set(existing.map((i) => `${i.siteName}|${i.username}`));
      let added = 0;
      for (const raw of incoming) {
        if (!raw?.siteName || !raw?.username || !raw?.password) continue;
        const key = `${String(raw.siteName).trim()}|${String(raw.username).trim()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        existing.push({
          id,
          siteName: String(raw.siteName).trim(),
          siteUrl: String(raw.siteUrl || '').trim(),
          username: String(raw.username).trim(),
          password: vault.encryptSecret(String(raw.password), `password:${id}`),
          note: String(raw.note || '').trim(),
          updatedAt: raw.updatedAt || new Date().toISOString(),
        });
        added++;
      }
      storage.writePasswordsRaw(existing);
      res.json({ ok: true, added, total: existing.length, items: existing.map(storage.sanitizePasswordEntry) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // --- Saved Servers API ---
  app.get('/api/servers', (_req, res) => {
    try {
      const data = storage.readServersRaw();
      res.json({ ok: true, activeId: data.activeId || null, items: data.items.map(storage.sanitizeServerEntry) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/servers', (req, res) => {
    try {
      const { id, name, host, host2, port, username, password, clearPassword = false, mac, setActive = true } = req.body || {};
      if (!host || !username) {
        return res.status(400).json({ ok: false, error: 'Укажите хост/IP и пользователя' });
      }
      let cleanMac;
      if (mac !== undefined) {
        const trimmed = String(mac).trim();
        if (trimmed === '') {
          cleanMac = '';
        } else {
          const normalized = normalizeMac(trimmed);
          if (!normalized) {
            return res.status(400).json({ ok: false, error: 'Некорректный MAC-адрес (пример: AA:BB:CC:DD:EE:FF)' });
          }
          cleanMac = normalized;
        }
      }
      const data = storage.readServersRaw();
      const cleanHost = String(host).trim();
      const cleanHost2 = host2 !== undefined ? String(host2).trim() : undefined;
      const cleanPort = Number(port) || 22;
      const cleanUser = String(username).trim();
      const cleanName = String(name || `${cleanUser}@${cleanHost}`).trim();

      let item = id
        ? data.items.find((s) => s.id === id)
        : data.items.find((s) => s.host === cleanHost && (s.host2 || '') === (cleanHost2 || '') && s.port === cleanPort && s.username === cleanUser);
      if (item) {
        item.name = cleanName;
        item.host = cleanHost;
        if (cleanHost2 !== undefined) item.host2 = cleanHost2;
        item.port = cleanPort;
        item.username = cleanUser;
        if (clearPassword) {
          item.password = '';
        } else if (password !== undefined && password !== '') {
          item.password = vault.encryptSecret(String(password), `server:${item.id}`);
        }
        if (cleanMac !== undefined) item.mac = cleanMac;
        item.updatedAt = new Date().toISOString();
      } else {
        const newId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        item = {
          id: newId,
          name: cleanName,
          host: cleanHost,
          host2: cleanHost2 || '',
          port: cleanPort,
          username: cleanUser,
          password: password ? vault.encryptSecret(String(password), `server:${newId}`) : '',
          mac: cleanMac || '',
          updatedAt: new Date().toISOString(),
        };
        data.items.unshift(item);
      }
      if (setActive) data.activeId = item.id;
      storage.writeServersRaw(data);
      res.json({
        ok: true,
        item: storage.sanitizeServerEntry(item),
        activeId: data.activeId,
        items: data.items.map(storage.sanitizeServerEntry),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.delete('/api/servers/:id', (req, res) => {
    try {
      const data = storage.readServersRaw();
      data.items = data.items.filter((s) => s.id !== req.params.id);
      if (data.activeId === req.params.id) {
        data.activeId = data.items[0]?.id || null;
      }
      storage.writeServersRaw(data);
      res.json({ ok: true, activeId: data.activeId, items: data.items.map(storage.sanitizeServerEntry) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/servers/import', (req, res) => {
    try {
      const incoming = Array.isArray(req.body?.items) ? req.body.items : [];
      if (incoming.length === 0) {
        return res.status(400).json({ ok: false, error: 'Файл не содержит серверов' });
      }
      const data = storage.readServersRaw();
      const seen = new Set(data.items.map((s) => `${s.host}|${s.host2 || ''}|${s.port}|${s.username}`));
      let added = 0;
      for (const raw of incoming) {
        if (!raw?.host || !raw?.username) continue;
        const h = String(raw.host).trim();
        const h2 = String(raw.host2 || '').trim();
        const p = Number(raw.port) || 22;
        const u = String(raw.username).trim();
        const key = `${h}|${h2}|${p}|${u}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const macNorm = raw.mac ? (normalizeMac(raw.mac) || '') : '';
        const newId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        data.items.push({
          id: newId,
          name: String(raw.name || `${u}@${h}`).trim(),
          host: h,
          host2: h2,
          port: p,
          username: u,
          password: raw.password ? vault.encryptSecret(String(raw.password), `server:${newId}`) : '',
          mac: macNorm,
          updatedAt: raw.updatedAt || new Date().toISOString(),
        });
        added++;
      }
      if (!data.activeId && data.items.length > 0) data.activeId = data.items[0].id;
      storage.writeServersRaw(data);
      res.json({
        ok: true,
        added,
        total: data.items.length,
        activeId: data.activeId,
        items: data.items.map(storage.sanitizeServerEntry),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/servers/reorder', (req, res) => {
    try {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
      if (ids.length === 0) {
        return res.status(400).json({ ok: false, error: 'Не передан порядок серверов' });
      }
      const data = storage.readServersRaw();
      const byId = new Map(data.items.map((s) => [s.id, s]));
      const next = [];
      const used = new Set();
      for (const id of ids) {
        const item = byId.get(id);
        if (item && !used.has(id)) {
          used.add(id);
          next.push(item);
        }
      }
      for (const item of data.items) {
        if (!used.has(item.id)) next.push(item);
      }
      data.items = next;
      storage.writeServersRaw(data);
      res.json({ ok: true, activeId: data.activeId, items: data.items.map(storage.sanitizeServerEntry) });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  // --- App Settings API ---
  app.get('/api/settings', (_req, res) => {
    try {
      res.json({ ok: true, settings: storage.readSettings() });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/settings', (req, res) => {
    try {
      const current = storage.readSettings();
      const updated = { ...current, ...(req.body || {}) };
      storage.writeSettings(updated);
      res.json({ ok: true, settings: updated });
    } catch (err) {
      handleApiError(res, err);
    }
  });
}

module.exports = {
  registerSshAndDataRoutes,
};
