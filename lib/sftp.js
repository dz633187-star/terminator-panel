const path = require('path');
const { getSessionId, handleApiError } = require('./security');

function shellSingleQuote(str) {
  return `'${String(str ?? '').replace(/'/g, "'\\''")}'`;
}

function buildContentDisposition(filename) {
  const cleanName = String(filename || 'archive').replace(/[\r\n"]/g, '_');
  const asciiFallback = cleanName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || 'archive';
  const rfc5987 = encodeURIComponent(cleanName)
    .replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${rfc5987}`;
}

function normalizeRemoteDirPath(rawPath) {
  const raw = String(rawPath ?? '');
  if (!raw || raw.includes('\0')) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed === '/') return '/';
  const withoutTrailing = trimmed.replace(/\/+$/, '');
  return withoutTrailing || '/';
}

function resolveArchivePlan(cleanPath, tool, displayName = '') {
  const normalized = normalizeRemoteDirPath(cleanPath);
  if (!normalized) throw new Error('Не указан путь к папке');

  const isRoot = normalized === '/';
  const parentDir = isRoot ? '/' : path.posix.dirname(normalized);
  const targetName = isRoot ? '.' : path.posix.basename(normalized);
  const rawBase = String(displayName || (isRoot ? 'root' : targetName)).trim();
  const baseName = rawBase.replace(/[\\/]/g, '_') || 'folder';

  if (tool === 'zip') {
    return {
      tool: 'zip',
      parentDir,
      targetName,
      filename: `${baseName}.zip`,
      contentType: 'application/zip',
      command: `cd ${shellSingleQuote(parentDir)} && zip -q -r - -- ${shellSingleQuote(targetName)}`,
    };
  }
  if (tool === 'tar') {
    return {
      tool: 'tar',
      parentDir,
      targetName,
      filename: `${baseName}.tar.gz`,
      contentType: 'application/gzip',
      command: `tar -czf - -C ${shellSingleQuote(parentDir)} -- ${shellSingleQuote(targetName)}`,
    };
  }
  throw new Error('На сервере не найдены утилиты zip или tar для создания архива');
}

function sftpStatPromise(sftp, targetPath, useLstat = false) {
  return new Promise((resolve, reject) => {
    const fn = useLstat ? 'lstat' : 'stat';
    sftp[fn](targetPath, (err, stats) => {
      if (err) reject(err);
      else resolve(stats);
    });
  });
}

function sftpRealpathPromise(sftp, targetPath) {
  return new Promise((resolve, reject) => {
    sftp.realpath(targetPath, (err, resolvedPath) => {
      if (err) reject(err);
      else resolve(resolvedPath);
    });
  });
}

function registerSftpAndServicesRoutes(app, { ssh }) {
  app.get('/api/sftp/list', async (req, res) => {
    const sessionId = getSessionId(req);
    try {
      const sftp = await ssh.getSftp(sessionId);
      let targetPath = String(req.query.path || '').trim();
      if (!targetPath) {
        const homeRes = await ssh.exec('echo "$HOME"', 15000, sessionId);
        targetPath = homeRes.stdout.trim() || '/';
      }
      sftp.readdir(targetPath, (err, list) => {
        try { sftp.end(); } catch (_) {}
        if (err) return res.status(400).json({ ok: false, error: err.message });
        const items = (list || [])
          .map((item) => {
            const isDir = (item.attrs.mode & 0o170000) === 0o040000;
            const isLink = (item.attrs.mode & 0o170000) === 0o120000;
            return {
              name: item.filename,
              type: isDir ? 'dir' : isLink ? 'link' : 'file',
              size: item.attrs.size || 0,
              mtime: (item.attrs.mtime || 0) * 1000,
            };
          })
          .sort((a, b) => (a.type === 'dir' && b.type !== 'dir' ? -1 : a.type !== 'dir' && b.type === 'dir' ? 1 : a.name.localeCompare(b.name)));
        res.json({ ok: true, path: targetPath, items });
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get('/api/sftp/read', async (req, res) => {
    try {
      const filePath = String(req.query.path || '');
      if (!filePath) return res.status(400).json({ ok: false, error: 'Не указан путь' });
      const sftp = await ssh.getSftp(getSessionId(req));
      sftp.stat(filePath, (statErr, stats) => {
        if (statErr) {
          try { sftp.end(); } catch (_) {}
          return res.status(400).json({ ok: false, error: statErr.message });
        }
        if (stats.size > 1024 * 1024) {
          try { sftp.end(); } catch (_) {}
          return res.status(400).json({ ok: false, error: 'Файл больше 1 МБ (используйте скачивание)' });
        }
        sftp.readFile(filePath, 'utf8', (err, data) => {
          try { sftp.end(); } catch (_) {}
          if (err) return res.status(400).json({ ok: false, error: err.message });
          res.json({ ok: true, path: filePath, content: data });
        });
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/sftp/write', async (req, res) => {
    try {
      const { path: filePath, content } = req.body || {};
      if (!filePath) return res.status(400).json({ ok: false, error: 'Не указан путь' });
      const sftp = await ssh.getSftp(getSessionId(req));
      sftp.writeFile(filePath, String(content ?? ''), 'utf8', (err) => {
        try { sftp.end(); } catch (_) {}
        if (err) return res.status(400).json({ ok: false, error: err.message });
        res.json({ ok: true });
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get('/api/sftp/download', async (req, res) => {
    try {
      const filePath = String(req.query.path || '');
      if (!filePath) return res.status(400).send('Path required');
      const sftp = await ssh.getSftp(getSessionId(req));
      const filename = path.posix.basename(filePath);
      res.setHeader('Content-Disposition', buildContentDisposition(filename));
      const stream = sftp.createReadStream(filePath);
      stream.on('error', (err) => {
        try { sftp.end(); } catch (_) {}
        if (!res.headersSent) res.status(400).send(err.message);
      });
      stream.on('close', () => {
        try { sftp.end(); } catch (_) {}
      });
      stream.pipe(res);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get('/api/sftp/download-dir', async (req, res) => {
    const sessionId = getSessionId(req);
    const cleanPath = normalizeRemoteDirPath(req.query.path);
    if (!cleanPath) {
      return res.status(400).json({ ok: false, error: 'Не указан путь к папке' });
    }

    const displayName = cleanPath === '/' ? 'root' : path.posix.basename(cleanPath);
    let archivePath = cleanPath;

    let sftp;
    try {
      sftp = await ssh.getSftp(sessionId);
      let stats;
      try {
        stats = await sftpStatPromise(sftp, cleanPath, false);
      } catch (err) {
        return res.status(400).json({ ok: false, error: err.message || 'Папка не найдена' });
      }
      if ((stats.mode & 0o170000) !== 0o040000) {
        return res.status(400).json({ ok: false, error: 'Указанный путь не является папкой' });
      }
      try {
        const lstats = await sftpStatPromise(sftp, cleanPath, true);
        if ((lstats.mode & 0o170000) === 0o120000) {
          const real = await sftpRealpathPromise(sftp, cleanPath);
          const normReal = normalizeRemoteDirPath(real);
          if (normReal) archivePath = normReal;
        }
      } catch (_) {}
    } catch (err) {
      return handleApiError(res, err);
    } finally {
      try { sftp?.end(); } catch (_) {}
    }

    try {
      const requestedFmt = String(req.query.format || '').trim().toLowerCase();
      let detectCmd = 'if command -v zip >/dev/null 2>&1; then echo zip; elif command -v tar >/dev/null 2>&1; then echo tar; else echo none; fi';
      if (requestedFmt === 'zip') {
        detectCmd = 'if command -v zip >/dev/null 2>&1; then echo zip; else echo none; fi';
      } else if (requestedFmt === 'tar' || requestedFmt === 'tar.gz' || requestedFmt === 'tgz') {
        detectCmd = 'if command -v tar >/dev/null 2>&1; then echo tar; else echo none; fi';
      }

      const detectRes = await ssh.exec(detectCmd, 5000, sessionId);
      const tool = String(detectRes.stdout || '').trim().split(/\s+/)[0];
      if (tool !== 'zip' && tool !== 'tar') {
        return res.status(500).json({ ok: false, error: 'На сервере не найдены утилиты zip или tar для создания архива' });
      }

      const plan = resolveArchivePlan(archivePath, tool, displayName);
      const { stream, cleanup } = await ssh.execStream(plan.command, sessionId);

      let stderrBuf = '';
      if (stream.stderr) {
        stream.stderr.on('data', (chunk) => {
          if (stderrBuf.length < 2048) {
            stderrBuf += chunk.toString('utf8').slice(0, 2048 - stderrBuf.length);
          }
        });
      }

      res.setHeader('Content-Type', plan.contentType);
      res.setHeader('Content-Disposition', buildContentDisposition(plan.filename));
      res.setHeader('X-Archive-Format', tool);

      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        cleanup();
      };

      res.on('close', done);
      stream.on('error', (err) => {
        done();
        if (!res.headersSent) {
          res.status(500).json({ ok: false, error: err.message || 'Ошибка чтения архива' });
        } else {
          res.destroy(err);
        }
      });
      stream.on('close', () => {
        if (stderrBuf && !res.headersSent) {
          res.status(500).json({ ok: false, error: stderrBuf.trim() });
        }
        done();
      });

      stream.pipe(res);
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/sftp/mkdir', async (req, res) => {
    try {
      const { path: dirPath } = req.body || {};
      if (!dirPath) return res.status(400).json({ ok: false, error: 'Не указан путь' });
      const sftp = await ssh.getSftp(getSessionId(req));
      sftp.mkdir(dirPath, (err) => {
        try { sftp.end(); } catch (_) {}
        if (err) return res.status(400).json({ ok: false, error: err.message });
        res.json({ ok: true });
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/sftp/delete', async (req, res) => {
    try {
      const { path: targetPath, type } = req.body || {};
      if (!targetPath) return res.status(400).json({ ok: false, error: 'Не указан путь' });
      const sftp = await ssh.getSftp(getSessionId(req));
      const fn = type === 'dir' ? 'rmdir' : 'unlink';
      sftp[fn](targetPath, (err) => {
        try { sftp.end(); } catch (_) {}
        if (err) return res.status(400).json({ ok: false, error: err.message });
        res.json({ ok: true });
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.get('/api/services', async (req, res) => {
    try {
      const cmd = 'systemctl list-units --type=service --all --no-pager --no-legend --plain 2>/dev/null | head -n 200';
      const { stdout } = await ssh.exec(cmd, 15000, getSessionId(req));
      const services = [];
      for (const line of stdout.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parts = trimmed.split(/\s+/);
        if (parts.length < 4) continue;
        const unit = parts[0].replace(/\.service$/, '');
        const load = parts[1];
        const active = parts[2];
        const sub = parts[3];
        const description = parts.slice(4).join(' ');
        services.push({ unit, load, active, sub, description });
      }
      res.json({ ok: true, services });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/services/:name/:action', async (req, res) => {
    try {
      const name = req.params.name.replace(/[^a-zA-Z0-9_@.-]/g, '');
      const action = req.params.action;
      const allowed = new Set(['start', 'stop', 'restart']);
      if (!allowed.has(action)) return res.status(400).json({ ok: false, error: 'Недопустимое действие' });
      const result = await ssh.exec(
        `sudo -n systemctl ${action} ${name}.service 2>&1 || systemctl ${action} ${name}.service 2>&1`,
        20000,
        getSessionId(req)
      );
      if (result.code !== 0) {
        return res.status(400).json({ ok: false, error: result.stdout || result.stderr || 'systemctl error (возможно нужен sudo без пароля)' });
      }
      res.json({ ok: true });
    } catch (err) {
      handleApiError(res, err);
    }
  });
}

module.exports = {
  registerSftpAndServicesRoutes,
  shellSingleQuote,
  buildContentDisposition,
  normalizeRemoteDirPath,
  resolveArchivePlan,
};
