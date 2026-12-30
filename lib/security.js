const crypto = require('crypto');

const diagLogs = [];

function recordDiagLog(level, source, message) {
  diagLogs.push({
    ts: new Date().toISOString(),
    level: String(level || 'info'),
    source: String(source || 'app'),
    message: String(message || '').slice(0, 500),
  });
  if (diagLogs.length > 80) {
    diagLogs.splice(0, diagLogs.length - 80);
  }
}

function getDiagLogs(limit = 50) {
  return diagLogs.slice(-limit);
}

function maskProxyUrl(raw) {
  if (!raw) return '';
  try {
    const u = new URL(String(raw));
    return `${u.protocol}//${u.host}`;
  } catch {
    return 'configured';
  }
}

function timingSafeEqualStr(a, b) {
  const s1 = String(a || '');
  const s2 = String(b || '');
  if (!s1 || !s2) return false;
  const b1 = Buffer.from(s1, 'utf8');
  const b2 = Buffer.from(s2, 'utf8');
  if (b1.length !== b2.length) return false;
  return crypto.timingSafeEqual(b1, b2);
}

function isAllowedHostHeader(hostHeader, activePort) {
  const raw = String(hostHeader || '').trim().toLowerCase();
  if (!raw) return false;
  const allowed = new Set([`127.0.0.1:${activePort}`, `localhost:${activePort}`]);
  if (Number(activePort) === 80) {
    allowed.add('127.0.0.1');
    allowed.add('localhost');
  }
  return allowed.has(raw);
}

function isAllowedOriginHeader(originHeader, activePort) {
  const raw = String(originHeader || '').trim().toLowerCase();
  if (!raw) return true;
  const allowed = new Set([`http://127.0.0.1:${activePort}`, `http://localhost:${activePort}`]);
  if (Number(activePort) === 80) {
    allowed.add('http://127.0.0.1');
    allowed.add('http://localhost');
  }
  return allowed.has(raw);
}

function extractRequestToken(req, allowQuery = false) {
  const headerToken = req.headers['x-panel-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && /^bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^bearer\s+/i, '').trim();
  }
  if (allowQuery && req.query && typeof req.query.token === 'string') {
    return req.query.token.trim();
  }
  return '';
}

function getSessionId(req) {
  return String(req.headers['x-session-id'] || req.query?.sessionId || req.body?.sessionId || 'default');
}

function handleApiError(res, err) {
  if (err && err.message === 'NOT_CONNECTED') {
    return res.status(401).json({ ok: false, code: 'NOT_CONNECTED', error: 'Сначала подключитесь по SSH к серверу' });
  }
  if (err && err.code === 'CONNECTION_SUPERSEDED') {
    return res.status(409).json({ ok: false, code: 'CONNECTION_SUPERSEDED', error: err.message || 'SSH-сессия изменена' });
  }
  if (err && err.code === 'STORAGE_CORRUPT') {
    recordDiagLog('error', 'storage', err.message || 'Storage corrupt');
    return res.status(500).json({ ok: false, code: 'STORAGE_CORRUPT', error: err.message || 'Файл данных повреждён' });
  }
  recordDiagLog('error', 'api', err?.message || 'Internal error');
  return res.status(500).json({ ok: false, error: err?.message || 'Internal error' });
}

function applySecurityMiddleware(app, { getActivePort, getSessionToken }) {
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!isAllowedHostHeader(req.headers.host, getActivePort())) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_HOST', error: 'Запрос отклонён (недопустимый Host)' });
    }
    next();
  });

  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const port = getActivePort();
    if (req.headers.origin && !isAllowedOriginHeader(req.headers.origin, port)) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', error: 'Запрос отклонён (недопустимый Origin)' });
    }
    const fetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN_ORIGIN', error: 'Кросс-сайтовый запрос отклонён' });
    }
    const allowQuery = req.path === '/sftp/download' || req.path === '/sftp/download-dir';
    const providedToken = extractRequestToken(req, allowQuery);
    if (!timingSafeEqualStr(providedToken, getSessionToken())) {
      return res.status(401).json({ ok: false, code: 'AUTH_REQUIRED', error: 'Требуется токен локальной сессии' });
    }
    next();
  });
}

module.exports = {
  diagLogs,
  recordDiagLog,
  getDiagLogs,
  maskProxyUrl,
  timingSafeEqualStr,
  isAllowedHostHeader,
  isAllowedOriginHeader,
  extractRequestToken,
  getSessionId,
  handleApiError,
  applySecurityMiddleware,
};
