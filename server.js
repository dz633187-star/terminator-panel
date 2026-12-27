const http = require('http');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');
const ssh = require('./sshManager');
const vault = require('./vault');
const storage = require('./lib/storage');
const security = require('./lib/security');
const updaterLib = require('./lib/updater');
const { registerSshAndDataRoutes } = require('./lib/sshRoutes');
const { registerTelemetryRoutes } = require('./lib/telemetry');
const { registerDockerAndSitesRoutes } = require('./lib/docker');
const { registerSftpAndServicesRoutes } = require('./lib/sftp');
const { registerWolRoutes } = require('./lib/wol');
const { registerAiRoutes } = require('./lib/ai');

const APP_PKG = require('./package.json');
const DEFAULT_PORT = Number(process.env.PORT || 3080);
const SESSION_TOKEN = (process.env.TERMINATOR_AUTH_TOKEN || '').trim() || crypto.randomBytes(32).toString('hex');

storage.setLogger(security.recordDiagLog);

let activePort = DEFAULT_PORT;
const app = express();

security.applySecurityMiddleware(app, {
  getActivePort: () => activePort,
  getSessionToken: () => SESSION_TOKEN,
});

app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/vendor/xterm', express.static(path.join(__dirname, 'node_modules', '@xterm', 'xterm')));
app.use('/vendor/xterm-fit', express.static(path.join(__dirname, 'node_modules', '@xterm', 'addon-fit')));
app.use('/vendor/xterm-webgl', express.static(path.join(__dirname, 'node_modules', '@xterm', 'addon-webgl')));

const server = http.createServer(app);
const updater = updaterLib.createUpdater({
  appVersion: APP_PKG.version,
  appDir: __dirname,
});

updater.registerRoutes(app);
registerSshAndDataRoutes(app, {
  ssh,
  storage,
  vault,
  appVersion: APP_PKG.version,
  appDir: __dirname,
  getServerPort: () => {
    const addr = server.address();
    return addr && typeof addr === 'object' ? addr.port : activePort;
  },
});
registerTelemetryRoutes(app, { ssh });
registerDockerAndSitesRoutes(app, { ssh });
registerSftpAndServicesRoutes(app, { ssh });
registerWolRoutes(app, { ssh, storage });
registerAiRoutes(app, { ssh, storage });

const wssSsh = new WebSocketServer({ noServer: true });
const wssLogs = new WebSocketServer({ noServer: true });

wssSsh.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const cols = Number(url.searchParams.get('cols')) || 100;
  const rows = Number(url.searchParams.get('rows')) || 30;
  const cmd = url.searchParams.get('cmd') || '';
  const sessionId = url.searchParams.get('sessionId') || 'default';
  ssh.openShell(ws, { sessionId, cols, rows, initialCommand: cmd });
});

wssLogs.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const id = url.searchParams.get('id') || '';
  const sessionId = url.searchParams.get('sessionId') || 'default';
  ssh.streamLogs(ws, id, sessionId);
});

server.on('upgrade', (req, socket, head) => {
  if (!security.isAllowedHostHeader(req.headers.host, activePort)) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  if (req.headers.origin && !security.isAllowedOriginHeader(req.headers.origin, activePort)) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  const url = new URL(req.url, 'http://127.0.0.1');
  const providedToken = (typeof req.headers['x-panel-token'] === 'string' && req.headers['x-panel-token'].trim())
    || url.searchParams.get('token')
    || '';
  if (!security.timingSafeEqualStr(providedToken, SESSION_TOKEN)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  const pathname = url.pathname;
  if (pathname === '/ws/ssh') {
    wssSsh.handleUpgrade(req, socket, head, (ws) => wssSsh.emit('connection', ws, req));
  } else if (pathname === '/ws/logs') {
    wssLogs.handleUpgrade(req, socket, head, (ws) => wssLogs.emit('connection', ws, req));
  } else {
    socket.destroy();
  }
});

function startServer(port = DEFAULT_PORT) {
  return new Promise((resolve, reject) => {
    const onListening = () => {
      activePort = server.address().port;
      security.recordDiagLog('info', 'server', `Listening on 127.0.0.1:${activePort} (v${APP_PKG.version})`);
      if (process.env.TERMINATOR_AUTH_TOKEN) {
        console.log(`Terminator Dashboard running at http://127.0.0.1:${activePort}`);
      } else {
        console.log(`Terminator Dashboard running at http://127.0.0.1:${activePort}/#token=${SESSION_TOKEN}`);
      }
      resolve(activePort);
    };
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE' && port !== 0) {
        server.listen(0, '127.0.0.1', onListening);
      } else {
        reject(err);
      }
    });
    server.listen(port, '127.0.0.1', onListening);
  });
}

if (require.main === module) {
  startServer(DEFAULT_PORT);
}

module.exports = {
  startServer,
  server,
  app,
  updater,
  getSessionToken: () => SESSION_TOKEN,
  isAllowedReleaseAssetUrl: updaterLib.isAllowedReleaseAssetUrl,
  isAllowedDownloadRedirectUrl: updaterLib.isAllowedDownloadRedirectUrl,
  verifyExeAuthenticodeSignature: updaterLib.verifyExeAuthenticodeSignature,
};
