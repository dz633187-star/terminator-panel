const path = require('path');
const { getSessionId, handleApiError } = require('./security');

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
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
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
};
