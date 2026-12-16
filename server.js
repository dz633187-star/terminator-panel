const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const dgram = require('dgram');
const { spawn, execFile } = require('child_process');
const express = require('express');
const { WebSocketServer } = require('ws');
const ssh = require('./sshManager');

const app = express();
const DEFAULT_PORT = Number(process.env.PORT || 3080);
const DATA_DIR = process.env.TERMINATOR_DATA_DIR || path.join(__dirname, 'data');
const PASSWORDS_FILE = path.join(DATA_DIR, 'passwords.json');
const SERVERS_FILE = path.join(DATA_DIR, 'servers.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/vendor/xterm', express.static(path.join(__dirname, 'node_modules', '@xterm', 'xterm')));
app.use('/vendor/xterm-fit', express.static(path.join(__dirname, 'node_modules', '@xterm', 'addon-fit')));
app.use('/vendor/xterm-webgl', express.static(path.join(__dirname, 'node_modules', '@xterm', 'addon-webgl')));

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(PASSWORDS_FILE)) fs.writeFileSync(PASSWORDS_FILE, '[]', 'utf8');
  if (!fs.existsSync(SERVERS_FILE)) fs.writeFileSync(SERVERS_FILE, JSON.stringify({ activeId: null, items: [] }), 'utf8');
  if (!fs.existsSync(SETTINGS_FILE)) fs.writeFileSync(SETTINGS_FILE, '{}', 'utf8');
}

function readJson(file, fallback) {
  ensureDataDir();
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  ensureDataDir();
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function readPasswords() {
  return readJson(PASSWORDS_FILE, []);
}

function writePasswords(items) {
  writeJson(PASSWORDS_FILE, items);
}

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

function maskProxyUrl(raw) {
  if (!raw) return '';
  try {
    const u = new URL(String(raw));
    return `${u.protocol}//${u.host}`;
  } catch {
    return 'configured';
  }
}

function handleApiError(res, err) {
  if (err && err.message === 'NOT_CONNECTED') {
    return res.status(401).json({ ok: false, code: 'NOT_CONNECTED', error: 'Сначала подключитесь по SSH к серверу' });
  }
  recordDiagLog('error', 'api', err?.message || 'Internal error');
  return res.status(500).json({ ok: false, error: err?.message || 'Internal error' });
}

// --- App Auto-Update (GitHub Releases) ---
const APP_PKG = require('./package.json');
const GITHUB_REPO = 'dz633187-star/terminator-panel';

function compareSemver(a, b) {
  const pa = String(a).replace(/^v/i, '').split('.').map(Number);
  const pb = String(b).replace(/^v/i, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

app.get('/api/app/update-check', async (_req, res) => {
  try {
    const resp = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TerminatorPanel' },
    });
    if (!resp.ok) {
      return res.json({ ok: true, currentVersion: APP_PKG.version, hasUpdate: false });
    }
    const rel = await resp.json();
    const latestVersion = (rel.tag_name || '').replace(/^v/i, '');
    const exeAsset = (rel.assets || []).find((a) => a.name.endsWith('.exe'));
    const hasUpdate = Boolean(latestVersion && compareSemver(latestVersion, APP_PKG.version) > 0 && exeAsset);
    res.json({
      ok: true,
      currentVersion: APP_PKG.version,
      latestVersion,
      hasUpdate,
      downloadUrl: exeAsset?.browser_download_url || '',
      releaseUrl: rel.html_url || '',
      releaseName: rel.name || '',
      publishedAt: rel.published_at || '',
      changelog: rel.body || '',
    });
  } catch (err) {
    res.json({ ok: true, currentVersion: APP_PKG.version, hasUpdate: false, error: err.message });
  }
});

let updateProgress = { status: 'idle', percent: 0, downloadedMb: 0, totalMb: 0, error: '' };

app.get('/api/app/update-progress', (_req, res) => {
  res.json({ ok: true, ...updateProgress });
});

app.post('/api/app/update-install', async (req, res) => {
  try {
    const { downloadUrl } = req.body || {};
    if (!downloadUrl || !String(downloadUrl).startsWith('https://github.com/')) {
      return res.status(400).json({ ok: false, error: 'Некорректная ссылка обновления' });
    }
    if (updateProgress.status === 'downloading') {
      return res.json({ ok: true, started: true });
    }
    updateProgress = { status: 'downloading', percent: 0, downloadedMb: 0, totalMb: 0, error: '' };
    recordDiagLog('info', 'updater', `Update download started: ${downloadUrl}`);
    res.json({ ok: true, started: true });

    const tmpExe = path.join(os.tmpdir(), 'TerminatorPanel-Setup.exe');
    const resp = await fetch(downloadUrl, { headers: { 'User-Agent': 'TerminatorPanel' } });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

    const totalBytes = Number(resp.headers.get('content-length')) || 0;
    const reader = resp.body.getReader();
    const chunks = [];
    let received = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      const pct = totalBytes > 0 ? Math.min(100, Math.round((received / totalBytes) * 100)) : 0;
      updateProgress = {
        status: 'downloading',
        percent: pct,
        downloadedMb: Number((received / (1024 * 1024)).toFixed(1)),
        totalMb: Number((totalBytes / (1024 * 1024)).toFixed(1)),
        error: '',
      };
    }

    fs.writeFileSync(tmpExe, Buffer.concat(chunks));
    updateProgress = { ...updateProgress, status: 'launching', percent: 100 };

    const installDir = process.env.TERMINATOR_APP_DIR || __dirname;
    recordDiagLog('info', 'updater', `Launching updater for dir: ${installDir}`);
    spawn(tmpExe, ['--update', '--dir', installDir], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    }).unref();
    setTimeout(() => process.exit(0), 600);
  } catch (err) {
    recordDiagLog('error', 'updater', err.message || 'Update failed');
    updateProgress = { status: 'error', percent: 0, downloadedMb: 0, totalMb: 0, error: err.message };
  }
});

function getSessionId(req) {
  return String(req.headers['x-session-id'] || req.query?.sessionId || req.body?.sessionId || 'default');
}

// --- Connection endpoints ---
app.get('/api/status', (req, res) => {
  res.json({ ok: true, ...ssh.getStatus(getSessionId(req)) });
});

app.post('/api/connect', async (req, res) => {
  const sessionId = getSessionId(req);
  try {
    const status = await ssh.connect({ ...(req.body || {}), sessionId });
    recordDiagLog('info', 'ssh', `Connected ${status.username}@${status.host}:${status.port} (session=${sessionId})`);
    res.json({ ok: true, ...status });
  } catch (err) {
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
  const sessionId = getSessionId(req);
  const session = ssh.getSession(sessionId);
  const settings = readJson(SETTINGS_FILE, {});
  const serversData = readJson(SERVERS_FILE, { items: [] });
  const passwordsData = readJson(PASSWORDS_FILE, []);
  const mem = process.memoryUsage();
  const addr = server.address();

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
        version: APP_PKG.version,
        runtimeMode: process.env.TERMINATOR_APP_DIR ? 'native-webview2' : 'node-server',
        appDir: process.env.TERMINATOR_APP_DIR || __dirname,
        dataDir: DATA_DIR,
        port: addr && typeof addr === 'object' ? addr.port : DEFAULT_PORT,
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
      logs: diagLogs.slice(-50),
    },
  });
});

app.post('/api/setup-ssh-key', async (req, res) => {
  const sessionId = getSessionId(req);
  try {
    const status = await ssh.installPublicKey({ ...(req.body || {}), sessionId });
    res.json({ ok: true, ...status });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message || 'Не удалось установить SSH-ключ' });
  }
});

// --- Server telemetry (CPU, RAM, Disk, GPU) ---
function parseProcStatCpu(line) {
  const nums = String(line || '')
    .trim()
    .split(/\s+/)
    .slice(1)
    .map(Number)
    .filter((n) => Number.isFinite(n));
  if (nums.length < 4) return null;
  const total = nums.reduce((acc, n) => acc + n, 0);
  const idle = nums[3] + (nums[4] || 0);
  return { total, idle };
}

app.get('/api/telemetry', async (req, res) => {
  const sessionId = getSessionId(req);
  try {
    const session = ssh.getSession(sessionId);
    const needStatic = !session.staticInfo;
    const needInitialCpuSample = !session.prevCpuStat;

    const scriptParts = [];
    if (needStatic) {
      scriptParts.push(
        'echo "HOSTNAME=$(hostname)"',
        'echo "OS=$(. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME" || uname -s)"',
        'echo "KERNEL=$(uname -r)"',
        'echo "CORES=$(nproc 2>/dev/null || echo 1)"',
        'echo "DOCKER_VER=$(docker --version 2>/dev/null || echo none)"'
      );
    }

    scriptParts.push(
      'echo "UPTIME=$(uptime -p 2>/dev/null || uptime)"',
      'echo "LOAD=$(cat /proc/loadavg 2>/dev/null | awk \'{print $1" "$2" "$3}\')"',
      'echo "CPU_STAT=$(head -n1 /proc/stat 2>/dev/null)"'
    );
    if (needInitialCpuSample) {
      scriptParts.push('sleep 0.1; echo "CPU_STAT2=$(head -n1 /proc/stat 2>/dev/null)"');
    }
    scriptParts.push(
      'echo "MEM=$(free -m 2>/dev/null | awk \'/Mem:/ {print $3" "$2}\')"',
      'echo "DISK=$(df -BG / 2>/dev/null | awk \'NR==2 {gsub("G",""); print $3" "$2" "$5}\')"',
      'echo "NET=$(awk \'/:/ && $1 !~ /lo:/ {rx+=$2; tx+=$10} END {print rx" "tx}\' /proc/net/dev 2>/dev/null)"',
      'if command -v nvidia-smi >/dev/null 2>&1; then echo "GPU_NVIDIA=$(nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits 2>/dev/null | head -n1)"; fi',
      'if [ -r /sys/class/drm/card0/device/gpu_busy_percent ]; then echo "GPU_AMD_UTIL=$(cat /sys/class/drm/card0/device/gpu_busy_percent 2>/dev/null)"; fi',
      'if [ -r /sys/class/drm/card0/device/mem_info_vram_used ]; then echo "GPU_AMD_VRAM=$(cat /sys/class/drm/card0/device/mem_info_vram_used 2>/dev/null) $(cat /sys/class/drm/card0/device/mem_info_vram_total 2>/dev/null)"; fi',
      'echo "GPU_AMD_TEMP=$(cat /sys/class/drm/card0/device/hwmon/hwmon*/temp1_input 2>/dev/null | head -n1)"',
      'echo "CPU_TEMP=$(for h in /sys/class/hwmon/hwmon*; do n=$(cat "$h/name" 2>/dev/null); case "$n" in coretemp|k10temp|zenpower|cpu_thermal|acpitz) cat "$h"/temp1_input 2>/dev/null; break;; esac; done; cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null | head -n1)"'
    );

    const { stdout } = await ssh.exec(scriptParts.join('; '), 15000, sessionId);
    const data = {};
    for (const line of stdout.split('\n')) {
      const idx = line.indexOf('=');
      if (idx > 0) {
        data[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }
    }

    if (needStatic) {
      session.staticInfo = {
        hostname: data.HOSTNAME || session.config.host,
        os: data.OS || 'Linux',
        kernel: data.KERNEL || '',
        cores: Number(data.CORES) || 1,
        dockerAvailable: Boolean(data.DOCKER_VER && data.DOCKER_VER !== 'none'),
        dockerVersion: data.DOCKER_VER || '',
      };
    }

    let cpuPercent = 0;
    const stat1 = parseProcStatCpu(data.CPU_STAT);
    const stat2 = parseProcStatCpu(data.CPU_STAT2);
    if (stat1 && stat2) {
      const dt = stat2.total - stat1.total;
      const di = stat2.idle - stat1.idle;
      cpuPercent = dt > 0 ? Math.round(((dt - di) * 100) / dt) : 0;
      session.prevCpuStat = stat2;
    } else if (stat1 && session.prevCpuStat) {
      const dt = stat1.total - session.prevCpuStat.total;
      const di = stat1.idle - session.prevCpuStat.idle;
      cpuPercent = dt > 0 ? Math.round(((dt - di) * 100) / dt) : 0;
      session.prevCpuStat = stat1;
    } else if (stat1) {
      session.prevCpuStat = stat1;
    }

    const [memUsed, memTotal] = (data.MEM || '0 0').split(/\s+/).map(Number);
    const [diskUsed, diskTotal, diskPct] = (data.DISK || '0 0 0%').split(/\s+/);
    const [netRx, netTx] = (data.NET || '0 0').split(/\s+/).map(Number);

    let gpu = { available: false, name: '', utilPercent: 0, memUsedMb: 0, memTotalMb: 0, tempC: null };
    if (data.GPU_NVIDIA) {
      const parts = data.GPU_NVIDIA.split(',').map((s) => s.trim());
      gpu = {
        available: true,
        name: parts[0] || 'NVIDIA GPU',
        utilPercent: Math.max(0, Math.min(100, Math.round(Number(parts[1]) || 0))),
        memUsedMb: Math.round(Number(parts[2]) || 0),
        memTotalMb: Math.round(Number(parts[3]) || 0),
        tempC: parts[4] !== undefined && parts[4] !== '' ? Math.round(Number(parts[4])) : null,
      };
    } else if (data.GPU_AMD_UTIL !== undefined) {
      const [vUsed, vTotal] = (data.GPU_AMD_VRAM || '0 0').split(/\s+/).map(Number);
      const rawGpuT = Number(data.GPU_AMD_TEMP);
      gpu = {
        available: true,
        name: 'AMD GPU',
        utilPercent: Math.max(0, Math.min(100, Math.round(Number(data.GPU_AMD_UTIL) || 0))),
        memUsedMb: Math.round((vUsed || 0) / (1024 * 1024)),
        memTotalMb: Math.round((vTotal || 0) / (1024 * 1024)),
        tempC: rawGpuT > 0 ? Math.round(rawGpuT > 1000 ? rawGpuT / 1000 : rawGpuT) : null,
      };
    }

    const rawCpuT = Number((data.CPU_TEMP || '').trim().split(/\s+/)[0]);
    const cpuTempC = rawCpuT > 0 ? Math.round(rawCpuT > 1000 ? rawCpuT / 1000 : rawCpuT) : null;
    const staticInfo = session.staticInfo || {};

    res.json({
      ok: true,
      telemetry: {
        hostname: staticInfo.hostname || session.config.host,
        os: staticInfo.os || 'Linux',
        kernel: staticInfo.kernel || '',
        uptime: (data.UPTIME || '').replace(/^up\s+/i, ''),
        load: data.LOAD || '0.00 0.00 0.00',
        cores: staticInfo.cores || 1,
        cpuPercent: Math.max(0, Math.min(100, cpuPercent)),
        cpuTempC,
        memUsedMb: memUsed || 0,
        memTotalMb: memTotal || 0,
        diskUsedGb: Number(diskUsed) || 0,
        diskTotalGb: Number(diskTotal) || 0,
        diskPercent: parseInt(diskPct, 10) || 0,
        netRxBytes: netRx || 0,
        netTxBytes: netTx || 0,
        gpu,
        dockerAvailable: Boolean(staticInfo.dockerAvailable),
        dockerVersion: staticInfo.dockerVersion || '',
      },
    });
  } catch (err) {
    handleApiError(res, err);
  }
});

// --- Docker management ---
function parseJsonLines(text) {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

app.get('/api/docker', async (req, res) => {
  const sessionId = getSessionId(req);
  try {
    const cmd = [
      'docker ps -a --no-trunc --format "{{json .}}" 2>&1',
      'echo "===STATS==="',
      'docker stats --no-stream --format "{{json .}}" 2>/dev/null || true',
      'echo "===IMAGES==="',
      'docker images --format "{{json .}}" 2>/dev/null || true',
    ].join('; ');

    const { stdout } = await ssh.exec(cmd, 20000, sessionId);
    const [psPart, rest = ''] = stdout.split('===STATS===');
    const [statsPart, imagesPart = ''] = rest.split('===IMAGES===');

    if (psPart.includes('permission denied') || psPart.includes('Cannot connect to the Docker daemon')) {
      return res.json({
        ok: true,
        dockerError: psPart.trim(),
        containers: [],
        images: [],
      });
    }

    const rawContainers = parseJsonLines(psPart);
    const rawStats = parseJsonLines(statsPart);
    const rawImages = parseJsonLines(imagesPart);

    const statsMap = new Map();
    for (const st of rawStats) {
      statsMap.set(st.Name || st.ID, st);
    }

    const containers = rawContainers.map((c) => {
      const st = statsMap.get(c.Names) || statsMap.get(c.ID) || {};
      const labels = {};
      if (c.Labels) {
        for (const pair of c.Labels.split(',')) {
          const eq = pair.indexOf('=');
          if (eq > 0) labels[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
        }
      }
      return {
        id: c.ID,
        shortId: (c.ID || '').slice(0, 12),
        name: c.Names,
        image: c.Image,
        state: (c.State || '').toLowerCase(),
        status: c.Status,
        ports: c.Ports || '',
        created: c.CreatedAt || c.RunningFor || '',
        composeProject: labels['com.docker.compose.project'] || '',
        composeService: labels['com.docker.compose.service'] || '',
        composeWorkDir: labels['com.docker.compose.project.working_dir'] || '',
        composeConfig: labels['com.docker.compose.project.config_files'] || '',
        cpu: st.CPUPerc || '—',
        mem: st.MemUsage || '—',
        memPerc: st.MemPerc || '—',
        netIO: st.NetIO || '—',
      };
    });

    const images = rawImages.map((img) => ({
      id: img.ID,
      repository: img.Repository,
      tag: img.Tag,
      size: img.Size,
      created: img.CreatedSince,
    }));

    res.json({ ok: true, containers, images });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/docker/:id/:action', async (req, res) => {
  try {
    const id = req.params.id.replace(/[^a-zA-Z0-9_.-]/g, '');
    const action = req.params.action;
    const allowed = new Set(['start', 'stop', 'restart', 'pause', 'unpause', 'rm']);
    if (!allowed.has(action)) {
      return res.status(400).json({ ok: false, error: 'Недопустимое действие' });
    }
    const cmd = action === 'rm' ? `docker rm -f ${id}` : `docker ${action} ${id}`;
    const result = await ssh.exec(cmd, 30000, getSessionId(req));
    if (result.code !== 0) {
      return res.status(400).json({ ok: false, error: result.stderr || result.stdout || 'Docker error' });
    }
    res.json({ ok: true, output: result.stdout.trim() });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.get('/api/docker/:id/logs', async (req, res) => {
  try {
    const id = req.params.id.replace(/[^a-zA-Z0-9_.-]/g, '');
    const tail = Math.min(1000, Math.max(20, Number(req.query.tail) || 200));
    const result = await ssh.exec(`docker logs --tail ${tail} --timestamps ${id} 2>&1`, 15000, getSessionId(req));
    res.json({ ok: true, logs: result.stdout });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/docker/compose/:action', async (req, res) => {
  try {
    const action = req.params.action;
    const { workDir, project } = req.body || {};
    const allowed = new Set(['up', 'down', 'restart', 'pull']);
    if (!allowed.has(action)) return res.status(400).json({ ok: false, error: 'Недопустимое действие Compose' });
    if (!workDir) return res.status(400).json({ ok: false, error: 'Не указана папка проекта Compose' });
    const safeDir = String(workDir).replace(/'/g, "'\\''");
    let subCmd = 'docker compose up -d';
    if (action === 'down') subCmd = 'docker compose down';
    else if (action === 'restart') subCmd = 'docker compose restart';
    else if (action === 'pull') subCmd = 'docker compose pull && docker compose up -d';
    const result = await ssh.exec(`cd '${safeDir}' && ${subCmd} 2>&1`, 120000, getSessionId(req));
    if (result.code !== 0) {
      return res.status(400).json({ ok: false, error: result.stdout || result.stderr || `Compose ${project} error` });
    }
    res.json({ ok: true, output: result.stdout });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.get('/api/docker/df', async (req, res) => {
  try {
    const { stdout } = await ssh.exec('docker system df --format "{{json .}}" 2>/dev/null || true', 15000, getSessionId(req));
    res.json({ ok: true, items: parseJsonLines(stdout) });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/docker/prune', async (req, res) => {
  try {
    const result = await ssh.exec('docker system prune -f 2>&1', 60000, getSessionId(req));
    res.json({ ok: true, output: result.stdout });
  } catch (err) {
    handleApiError(res, err);
  }
});

// --- Sites & Web Services Discovery ---
function parseNginxConfig(rawText, hostIp) {
  const sites = [];
  const serverBlocks = rawText.split(/server\s*\{/).slice(1);
  for (const block of serverBlocks) {
    const namesMatch = block.match(/server_name\s+([^;]+);/);
    const listenMatches = [...block.matchAll(/listen\s+([^;]+);/g)].map((m) => m[1].trim());
    const proxyMatch = block.match(/proxy_pass\s+([^;]+);/);
    const rootMatch = block.match(/root\s+([^;]+);/);
    const hasSsl = listenMatches.some((l) => l.includes('443') || l.includes('ssl')) || /ssl_certificate\s+/.test(block);

    const names = namesMatch
      ? namesMatch[1]
          .trim()
          .split(/\s+/)
          .filter((n) => n && n !== '_' && n !== 'localhost')
      : [];

    let port = 80;
    for (const l of listenMatches) {
      const pm = l.match(/(?:^|:)(\d+)/);
      if (pm) {
        port = Number(pm[1]);
        if (port === 443) break;
      }
    }

    const domain = names[0] || hostIp;
    const protocol = hasSsl || port === 443 ? 'https' : 'http';
    const portSuffix = (protocol === 'http' && port === 80) || (protocol === 'https' && port === 443) ? '' : `:${port}`;

    sites.push({
      name: names.length > 0 ? names.join(', ') : `Nginx :${port}`,
      url: `${protocol}://${domain}${portSuffix}`,
      fallbackUrl: `${protocol}://${hostIp}${portSuffix}`,
      port,
      protocol,
      source: 'nginx',
      target: proxyMatch ? proxyMatch[1].trim() : rootMatch ? `static: ${rootMatch[1].trim()}` : 'nginx',
      ssl: hasSsl,
    });
  }
  return sites;
}

function parseCaddyConfig(rawText, hostIp) {
  const sites = [];
  const lines = rawText.split('\n');
  let currentSite = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.endsWith('{') && !line.startsWith('handle') && !line.startsWith('route')) {
      const addr = line.slice(0, -1).trim().split(/\s+/)[0];
      if (addr && !addr.startsWith(':')) {
        const isHttp = addr.startsWith('http://');
        const clean = addr.replace(/^https?:\/\//, '');
        currentSite = {
          name: clean,
          url: addr.startsWith('http') ? addr : `https://${clean}`,
          fallbackUrl: `http://${hostIp}`,
          port: isHttp ? 80 : 443,
          protocol: isHttp ? 'http' : 'https',
          source: 'caddy',
          target: 'caddy',
          ssl: !isHttp,
        };
        sites.push(currentSite);
      } else if (addr.startsWith(':')) {
        const port = Number(addr.slice(1)) || 80;
        currentSite = {
          name: `Caddy :${port}`,
          url: `http://${hostIp}:${port}`,
          fallbackUrl: `http://${hostIp}:${port}`,
          port,
          protocol: 'http',
          source: 'caddy',
          target: 'caddy',
          ssl: false,
        };
        sites.push(currentSite);
      }
    } else if (currentSite && line.startsWith('reverse_proxy')) {
      currentSite.target = line.replace('reverse_proxy', '').trim();
    } else if (line === '}') {
      currentSite = null;
    }
  }
  return sites;
}

function parseDockerPublishedSites(containers, hostIp) {
  const sites = [];
  const seen = new Set();
  for (const c of containers) {
    if (c.state !== 'running') continue;
    const labels = c.labels || {};
    for (const [k, v] of Object.entries(labels)) {
      if (k.includes('traefik.http.routers') && k.endsWith('.rule')) {
        const hosts = [...v.matchAll(/Host\(`([^`]+)`\)/g)].map((m) => m[1]);
        for (const h of hosts) {
          const key = `traefik:${h}`;
          if (!seen.has(key)) {
            seen.add(key);
            sites.push({
              name: h,
              url: `https://${h}`,
              fallbackUrl: `http://${h}`,
              port: 443,
              protocol: 'https',
              source: 'traefik',
              target: `container:${c.name}`,
              containerName: c.name,
              ssl: true,
            });
          }
        }
      }
    }

    const portMatches = [...(c.ports || '').matchAll(/(?:0\.0\.0\.0|:::|\[::\]):(\d+)->(\d+)\/tcp/g)];
    for (const m of portMatches) {
      const hostPort = Number(m[1]);
      if ([22, 53, 3306, 5432, 6379, 27017].includes(hostPort)) continue;
      const key = `port:${hostPort}`;
      if (!seen.has(key)) {
        seen.add(key);
        const proto = hostPort === 443 || hostPort === 8443 || hostPort === 9443 ? 'https' : 'http';
        sites.push({
          name: c.name,
          url: `${proto}://${hostIp}:${hostPort}`,
          fallbackUrl: `${proto}://${hostIp}:${hostPort}`,
          port: hostPort,
          protocol: proto,
          source: 'docker',
          target: `${c.name} (→ :${m[2]})`,
          containerName: c.name,
          ssl: proto === 'https',
        });
      }
    }
  }
  return sites;
}

async function detectPortProtocols(ports, sessionId = 'default') {
  const cleanPorts = [...new Set(ports.map(Number).filter((p) => p > 0 && p < 65536))].slice(0, 30);
  if (cleanPorts.length === 0) return {};

  const cmd = cleanPorts
    .map(
      (p) =>
        `(https_code=$(curl -sk -o /dev/null -w "%{http_code}" --max-time 1 https://127.0.0.1:${p}/ 2>/dev/null || echo 000); ` +
        `if [ "$https_code" != "000" ]; then echo "${p}=https:$https_code"; ` +
        `else http_code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 1 http://127.0.0.1:${p}/ 2>/dev/null || echo 000); echo "${p}=http:$http_code"; fi) &`
    )
    .join(' ') + ' wait';

  const { stdout } = await ssh.exec(cmd, 10000, sessionId);
  const map = {};
  for (const line of stdout.split('\n')) {
    const m = line.trim().match(/^(\d+)=(https?):(\d+)$/);
    if (m) {
      map[Number(m[1])] = { protocol: m[2], code: Number(m[3]) };
    }
  }
  return map;
}

app.get('/api/sites', async (req, res) => {
  const sessionId = getSessionId(req);
  try {
    const hostIp = ssh.getSession(sessionId).config.host;
    const probeCmd = [
      'echo "===NGINX==="',
      'cat /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf 2>/dev/null || true',
      'echo "===CADDY==="',
      'cat /etc/caddy/Caddyfile 2>/dev/null || true',
      'echo "===DOCKER==="',
      'docker ps --format "{{json .}}" 2>/dev/null || true',
      'echo "===PORTS==="',
      'ss -tlnp 2>/dev/null || netstat -tlnp 2>/dev/null || true',
    ].join('; ');

    const { stdout } = await ssh.exec(probeCmd, 15000, sessionId);
    const [, afterNginx = ''] = stdout.split('===NGINX===');
    const [nginxRaw, afterCaddy = ''] = afterNginx.split('===CADDY===');
    const [caddyRaw, afterDocker = ''] = afterCaddy.split('===DOCKER===');
    const [dockerRaw, portsRaw = ''] = afterDocker.split('===PORTS===');

    const nginxSites = parseNginxConfig(nginxRaw, hostIp);
    const caddySites = parseCaddyConfig(caddyRaw, hostIp);

    const dockerContainers = parseJsonLines(dockerRaw).map((c) => {
      const labels = {};
      if (c.Labels) {
        for (const pair of c.Labels.split(',')) {
          const eq = pair.indexOf('=');
          if (eq > 0) labels[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
        }
      }
      return {
        name: c.Names,
        state: (c.State || '').toLowerCase(),
        ports: c.Ports || '',
        labels,
      };
    });

    const dockerSites = parseDockerPublishedSites(dockerContainers, hostIp);

    const knownPorts = new Set([
      ...nginxSites.map((s) => s.port),
      ...caddySites.map((s) => s.port),
      ...dockerSites.map((s) => s.port),
    ]);
    const ignoredPorts = new Set([22, 25, 53, 111, 3306, 5432, 6379, 27017, 5355]);
    const portSites = [];

    for (const line of portsRaw.split('\n')) {
      const m = line.match(/(?:0\.0\.0\.0|\*|\[::\]|:::):(\d+)\s/);
      if (!m) continue;
      const port = Number(m[1]);
      if (knownPorts.has(port) || ignoredPorts.has(port)) continue;
      knownPorts.add(port);
      const procMatch = line.match(/users:\(\("([^"]+)"/);
      const procName = procMatch ? procMatch[1] : `Service :${port}`;
      const proto = port === 443 || port === 8443 || port === 9443 ? 'https' : 'http';
      portSites.push({
        name: procName,
        url: `${proto}://${hostIp}:${port}`,
        fallbackUrl: `${proto}://${hostIp}:${port}`,
        port,
        protocol: proto,
        source: 'port',
        target: `process: ${procName}`,
        ssl: proto === 'https',
      });
    }

    const allSites = [];
    const seenUrls = new Set();
    for (const s of [...nginxSites, ...caddySites, ...dockerSites, ...portSites]) {
      const key = `${s.url}|${s.port}`;
      if (!seenUrls.has(key)) {
        seenUrls.add(key);
        allSites.push(s);
      }
    }

    // Live-detect HTTP vs HTTPS for each port on the server
    const protoMap = await detectPortProtocols(allSites.map((s) => s.port), sessionId);
    for (const s of allSites) {
      const probed = protoMap[s.port];
      if (probed && probed.code > 0) {
        s.protocol = probed.protocol;
        s.ssl = probed.protocol === 'https';
        s.httpCode = probed.code;
        s.url = s.url.replace(/^https?:\/\//, `${probed.protocol}://`);
      }
    }

    res.json({ ok: true, sites: allSites });
  } catch (err) {
    handleApiError(res, err);
  }
});

app.post('/api/sites/check', async (req, res) => {
  try {
    const ports = Array.isArray(req.body?.ports) ? req.body.ports : [];
    const protoMap = await detectPortProtocols(ports, getSessionId(req));
    const results = {};
    for (const [p, info] of Object.entries(protoMap)) {
      results[p] = info.code;
    }
    res.json({ ok: true, results, details: protoMap });
  } catch (err) {
    handleApiError(res, err);
  }
});

// --- Passwords Vault API ---
app.get('/api/passwords', (_req, res) => {
  res.json({ ok: true, items: readPasswords() });
});

app.post('/api/passwords', (req, res) => {
  const { siteName, siteUrl, username, password, note } = req.body || {};
  if (!siteName || !username || !password) {
    return res.status(400).json({ ok: false, error: 'Укажите сайт, логин и пароль' });
  }
  const items = readPasswords();
  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    siteName: String(siteName).trim(),
    siteUrl: String(siteUrl || '').trim(),
    username: String(username).trim(),
    password: String(password),
    note: String(note || '').trim(),
    updatedAt: new Date().toISOString(),
  };
  items.unshift(entry);
  writePasswords(items);
  res.json({ ok: true, item: entry });
});

app.put('/api/passwords/:id', (req, res) => {
  const items = readPasswords();
  const idx = items.findIndex((i) => i.id === req.params.id);
  if (idx === -1) return res.status(404).json({ ok: false, error: 'Запись не найдена' });
  const { siteName, siteUrl, username, password, note } = req.body || {};
  items[idx] = {
    ...items[idx],
    siteName: siteName !== undefined ? String(siteName).trim() : items[idx].siteName,
    siteUrl: siteUrl !== undefined ? String(siteUrl).trim() : items[idx].siteUrl,
    username: username !== undefined ? String(username).trim() : items[idx].username,
    password: password !== undefined ? String(password) : items[idx].password,
    note: note !== undefined ? String(note).trim() : items[idx].note,
    updatedAt: new Date().toISOString(),
  };
  writePasswords(items);
  res.json({ ok: true, item: items[idx] });
});

app.delete('/api/passwords/:id', (req, res) => {
  const items = readPasswords().filter((i) => i.id !== req.params.id);
  writePasswords(items);
  res.json({ ok: true });
});

app.post('/api/passwords/import', (req, res) => {
  const incoming = Array.isArray(req.body?.items) ? req.body.items : [];
  if (incoming.length === 0) {
    return res.status(400).json({ ok: false, error: 'Файл не содержит записей паролей' });
  }
  const existing = readPasswords();
  const seen = new Set(existing.map((i) => `${i.siteName}|${i.username}`));
  let added = 0;
  for (const raw of incoming) {
    if (!raw?.siteName || !raw?.username || !raw?.password) continue;
    const key = `${String(raw.siteName).trim()}|${String(raw.username).trim()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    existing.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      siteName: String(raw.siteName).trim(),
      siteUrl: String(raw.siteUrl || '').trim(),
      username: String(raw.username).trim(),
      password: String(raw.password),
      note: String(raw.note || '').trim(),
      updatedAt: raw.updatedAt || new Date().toISOString(),
    });
    added++;
  }
  writePasswords(existing);
  res.json({ ok: true, added, total: existing.length, items: existing });
});

// --- Saved Servers API ---
app.get('/api/servers', (_req, res) => {
  const data = readJson(SERVERS_FILE, { activeId: null, items: [] });
  res.json({ ok: true, activeId: data.activeId || null, items: Array.isArray(data.items) ? data.items : [] });
});

app.post('/api/servers', (req, res) => {
  const { id, name, host, host2, port, username, password, mac, setActive = true } = req.body || {};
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
  const data = readJson(SERVERS_FILE, { activeId: null, items: [] });
  if (!Array.isArray(data.items)) data.items = [];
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
    if (password !== undefined && password !== '') item.password = String(password);
    if (cleanMac !== undefined) item.mac = cleanMac;
    item.updatedAt = new Date().toISOString();
  } else {
    item = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: cleanName,
      host: cleanHost,
      host2: cleanHost2 || '',
      port: cleanPort,
      username: cleanUser,
      password: password ? String(password) : '',
      mac: cleanMac || '',
      updatedAt: new Date().toISOString(),
    };
    data.items.unshift(item);
  }
  if (setActive) data.activeId = item.id;
  writeJson(SERVERS_FILE, data);
  res.json({ ok: true, item, activeId: data.activeId, items: data.items });
});

app.delete('/api/servers/:id', (req, res) => {
  const data = readJson(SERVERS_FILE, { activeId: null, items: [] });
  data.items = (data.items || []).filter((s) => s.id !== req.params.id);
  if (data.activeId === req.params.id) {
    data.activeId = data.items[0]?.id || null;
  }
  writeJson(SERVERS_FILE, data);
  res.json({ ok: true, activeId: data.activeId, items: data.items });
});

app.post('/api/servers/import', (req, res) => {
  const incoming = Array.isArray(req.body?.items) ? req.body.items : [];
  if (incoming.length === 0) {
    return res.status(400).json({ ok: false, error: 'Файл не содержит серверов' });
  }
  const data = readJson(SERVERS_FILE, { activeId: null, items: [] });
  if (!Array.isArray(data.items)) data.items = [];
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
    data.items.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: String(raw.name || `${u}@${h}`).trim(),
      host: h,
      host2: h2,
      port: p,
      username: u,
      password: raw.password ? String(raw.password) : '',
      mac: macNorm,
      updatedAt: raw.updatedAt || new Date().toISOString(),
    });
    added++;
  }
  if (!data.activeId && data.items.length > 0) data.activeId = data.items[0].id;
  writeJson(SERVERS_FILE, data);
  res.json({ ok: true, added, total: data.items.length, activeId: data.activeId, items: data.items });
});

app.post('/api/servers/reorder', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  if (ids.length === 0) {
    return res.status(400).json({ ok: false, error: 'Не передан порядок серверов' });
  }
  const data = readJson(SERVERS_FILE, { activeId: null, items: [] });
  if (!Array.isArray(data.items)) data.items = [];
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
  writeJson(SERVERS_FILE, data);
  res.json({ ok: true, activeId: data.activeId, items: data.items });
});

// --- Wake-on-LAN (WoL) Helpers & API ---
function normalizeMac(raw) {
  const cleaned = String(raw || '').trim().replace(/[:\-.\s]/g, '').toLowerCase();
  if (!cleaned) return '';
  if (!/^[0-9a-f]{12}$/.test(cleaned)) return null;
  if (cleaned === '000000000000' || cleaned === 'ffffffffffff') return null;
  return cleaned.match(/.{2}/g).join(':');
}

function buildWolPacket(mac) {
  const norm = normalizeMac(mac);
  if (!norm) throw new Error('Некорректный MAC-адрес');
  const macBytes = Buffer.from(norm.replace(/:/g, ''), 'hex');
  const packet = Buffer.alloc(102, 0xff);
  for (let i = 0; i < 16; i++) {
    macBytes.copy(packet, 6 + i * 6);
  }
  return packet;
}

function ipToUint32(ip) {
  const parts = String(ip).split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return (((parts[0] << 24) >>> 0) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function uint32ToIp(n) {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

function getLocalBroadcastTargets(broadcastOverride = '') {
  const result = [];
  const ifaces = os.networkInterfaces();
  const cleanOverride = String(broadcastOverride || '').trim();
  for (const entries of Object.values(ifaces)) {
    for (const entry of entries || []) {
      if (!entry || entry.family !== 'IPv4' || entry.internal) continue;
      if (entry.address.startsWith('169.254.')) continue;
      const ipInt = ipToUint32(entry.address);
      const maskInt = ipToUint32(entry.netmask);
      const targets = new Set(['255.255.255.255']);
      if (ipInt !== null && maskInt !== null) {
        const bcast = (ipInt | (~maskInt >>> 0)) >>> 0;
        targets.add(uint32ToIp(bcast));
      }
      if (cleanOverride && ipToUint32(cleanOverride) !== null) {
        targets.add(cleanOverride);
      }
      result.push({ localAddress: entry.address, targets: [...targets] });
    }
  }
  return result;
}

function sendUdpOnce(localAddress, target, port, packet) {
  return new Promise((resolve) => {
    let sock;
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      try { sock?.close(); } catch (_) {}
      resolve(ok);
    };
    try {
      sock = dgram.createSocket('udp4');
      sock.once('error', () => finish(false));
      const doSend = () => {
        try {
          sock.setBroadcast(true);
          sock.send(packet, 0, packet.length, port, target, (err) => finish(!err));
        } catch {
          finish(false);
        }
      };
      if (localAddress) sock.bind(0, localAddress, doSend);
      else sock.bind(0, doSend);
    } catch {
      finish(false);
    }
  });
}

async function sendWolMagicPacket(mac, broadcastOverride = '', portOverride = 0) {
  const norm = normalizeMac(mac);
  if (!norm) throw new Error('Некорректный MAC-адрес (пример: AA:BB:CC:DD:EE:FF)');
  const packet = buildWolPacket(norm);
  const ports = [9, 7];
  const extraPort = Number(portOverride);
  if (Number.isInteger(extraPort) && extraPort > 0 && extraPort <= 65535 && !ports.includes(extraPort)) {
    ports.push(extraPort);
  }
  const adapters = getLocalBroadcastTargets(broadcastOverride);
  let sentCount = 0;
  const sentTargets = new Set();

  for (const adapter of adapters) {
    for (const target of adapter.targets) {
      for (const port of ports) {
        const ok = await sendUdpOnce(adapter.localAddress, target, port, packet);
        if (ok) {
          sentCount++;
          sentTargets.add(`${target}:${port}`);
        }
      }
    }
  }

  if (sentCount === 0) {
    const fallbackTargets = ['255.255.255.255'];
    if (broadcastOverride && ipToUint32(broadcastOverride) !== null) fallbackTargets.unshift(broadcastOverride);
    for (const target of fallbackTargets) {
      for (const port of ports) {
        const ok = await sendUdpOnce('', target, port, packet);
        if (ok) {
          sentCount++;
          sentTargets.add(`${target}:${port}`);
        }
      }
    }
  }

  if (sentCount === 0) {
    throw new Error('Не удалось отправить Wake-on-LAN пакет ни через один сетевой интерфейс');
  }
  return { mac: norm, sentCount, targets: [...sentTargets] };
}

function lookupLocalArpMac(host) {
  const cleanHost = String(host || '').trim();
  if (!cleanHost || ipToUint32(cleanHost) === null) return Promise.resolve('');
  if (process.platform === 'linux') {
    try {
      const lines = fs.readFileSync('/proc/net/arp', 'utf8').split('\n');
      for (const line of lines.slice(1)) {
        const parts = line.trim().split(/\s+/);
        if (parts[0] === cleanHost && parts[3]) {
          const norm = normalizeMac(parts[3]);
          if (norm) return Promise.resolve(norm);
        }
      }
    } catch (_) {}
  }
  return new Promise((resolve) => {
    const args = process.platform === 'win32' ? ['-a', cleanHost] : ['-n', cleanHost];
    execFile('arp', args, { timeout: 3000 }, (_err, stdout) => {
      const lines = String(stdout || '').split('\n');
      for (const line of lines) {
        if (!line.includes(cleanHost)) continue;
        const m = line.match(/([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}/);
        if (m) {
          const norm = normalizeMac(m[0]);
          if (norm) return resolve(norm);
        }
      }
      resolve('');
    });
  });
}

async function detectServerMac(sessionId, targetHost) {
  const session = ssh.getSession(sessionId);
  const hostHint = String(targetHost || session.config.host || '').trim();
  if (session.connected) {
    const safeHost = hostHint.replace(/[^a-zA-Z0-9._:-]/g, '');
    const cmd = [
      `HOST="${safeHost}"`,
      'is_virt() { case "$1" in lo|docker*|br-*|veth*|tun*|tap*|wg*|virbr*|tailscale*) return 0;; *) return 1;; esac; }',
      'IFACE=""',
      'if [ -n "$HOST" ] && command -v ip >/dev/null 2>&1; then IFACE=$(ip -o -4 addr show 2>/dev/null | awk -v h="$HOST/" \'index($0, h){print $2; exit}\'); fi',
      'if [ -n "$IFACE" ] && is_virt "$IFACE"; then IFACE=""; fi',
      'if [ -z "$IFACE" ] && command -v ip >/dev/null 2>&1; then CAND=$(ip -o route show default 2>/dev/null | awk \'{for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1); exit}}\'); if [ -n "$CAND" ] && ! is_virt "$CAND"; then IFACE="$CAND"; fi; fi',
      'if [ -z "$IFACE" ]; then for p in /sys/class/net/*; do n=${p##*/}; is_virt "$n" && continue; [ -e "$p/device" ] || continue; state=$(cat "$p/operstate" 2>/dev/null); addr=$(cat "$p/address" 2>/dev/null); case "$addr" in ""|00:00:00:00:00:00) continue;; esac; IFACE="$n"; [ "$state" = "up" ] && break; done; fi',
      'if [ -z "$IFACE" ]; then for p in /sys/class/net/*; do n=${p##*/}; is_virt "$n" && continue; addr=$(cat "$p/address" 2>/dev/null); case "$addr" in ""|00:00:00:00:00:00) continue;; esac; IFACE="$n"; break; done; fi',
      'MAC=""',
      'if [ -n "$IFACE" ] && [ -r "/sys/class/net/$IFACE/address" ]; then MAC=$(cat "/sys/class/net/$IFACE/address" 2>/dev/null); fi',
      'echo "IFACE=$IFACE"',
      'echo "MAC=$MAC"',
    ].join('; ');
    try {
      const out = await ssh.exec(cmd, 8000, sessionId);
      let iface = '';
      let macRaw = '';
      for (const line of String(out.stdout || '').split('\n')) {
        if (line.startsWith('IFACE=')) iface = line.slice(6).trim();
        else if (line.startsWith('MAC=')) macRaw = line.slice(4).trim();
      }
      const norm = normalizeMac(macRaw);
      if (norm) return { mac: norm, iface, source: 'ssh' };
    } catch (_) {}
  }
  const arpMac = await lookupLocalArpMac(hostHint);
  if (arpMac) return { mac: arpMac, iface: '', source: 'arp' };
  return { mac: '', iface: '', source: '' };
}

app.post('/api/wol/detect', async (req, res) => {
  try {
    const sessionId = getSessionId(req);
    const session = ssh.getSession(sessionId);
    const { serverId, host, port, username, save = true } = req.body || {};
    const targetHost = String(host || session.config.host || '').trim();
    const detected = await detectServerMac(sessionId, targetHost);
    if (!detected.mac) {
      return res.status(404).json({ ok: false, error: 'Не удалось определить MAC-адрес (подключитесь по SSH или укажите MAC вручную)' });
    }
    let savedItem = null;
    const data = readJson(SERVERS_FILE, { activeId: null, items: [] });
    if (save !== false && Array.isArray(data.items)) {
      const cleanPort = Number(port) || session.config.port || 22;
      const cleanUser = String(username || session.config.username || '').trim();
      let item = serverId ? data.items.find((s) => s.id === serverId) : null;
      if (!item && targetHost && cleanUser) {
        item = data.items.find((s) => (s.host === targetHost || s.host2 === targetHost) && Number(s.port || 22) === cleanPort && s.username === cleanUser);
      }
      if (!item && targetHost) {
        const byHost = data.items.filter((s) => s.host === targetHost || s.host2 === targetHost);
        if (byHost.length === 1) item = byHost[0];
      }
      if (item) {
        item.mac = detected.mac;
        item.updatedAt = new Date().toISOString();
        writeJson(SERVERS_FILE, data);
        savedItem = item;
      }
    }
    recordDiagLog('info', 'wol', `Detected MAC ${detected.mac} via ${detected.source}${detected.iface ? ` (${detected.iface})` : ''}`);
    res.json({
      ok: true,
      mac: detected.mac,
      iface: detected.iface,
      source: detected.source,
      saved: Boolean(savedItem),
      item: savedItem,
      items: data.items,
    });
  } catch (err) {
    handleApiError(res, err);
  }
});

function normalizeWolDeviceSettings(raw = {}) {
  const port = Number(raw.port);
  return {
    enabled: Boolean(raw.enabled),
    mode: ['auto', 'wemos', 'local'].includes(String(raw.mode || '').toLowerCase())
      ? String(raw.mode).toLowerCase()
      : 'auto',
    ip1: String(raw.ip1 || '').trim(),
    ip2: String(raw.ip2 || '').trim(),
    port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : 80,
    token: String(raw.token || '').trim(),
    lastActiveIp: String(raw.lastActiveIp || '').trim(),
  };
}

function formatWemosBaseUrl(ip, port = 80) {
  const clean = String(ip || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (!clean) return '';
  if (clean.includes(':')) return `http://${clean}`;
  return port === 80 ? `http://${clean}` : `http://${clean}:${port}`;
}

async function probeSingleWemosIp(ip, port = 80, token = '', timeoutMs = 2000) {
  const baseUrl = formatWemosBaseUrl(ip, port);
  if (!baseUrl) return { ok: false, ip: '', latencyMs: null, error: 'Не задан IP', data: null };
  const started = Date.now();
  try {
    const headers = token ? { 'X-Wol-Token': token } : {};
    const resp = await fetch(`${baseUrl}/status`, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await resp.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    if (!resp.ok || !json || json.ok === false) {
      return {
        ok: false,
        ip: String(ip).trim(),
        latencyMs: Date.now() - started,
        error: json?.error || `HTTP ${resp.status}`,
        data: json,
      };
    }
    return {
      ok: true,
      ip: String(ip).trim(),
      latencyMs: Date.now() - started,
      error: '',
      data: json,
    };
  } catch (err) {
    return {
      ok: false,
      ip: String(ip).trim(),
      latencyMs: Date.now() - started,
      error: err.name === 'TimeoutError' ? 'Таймаут' : (err.message || 'Нет ответа'),
      data: null,
    };
  }
}

async function probeWemosDevice(cfgInput = null, timeoutMs = 2000) {
  const settings = readJson(SETTINGS_FILE, {});
  const cfg = normalizeWolDeviceSettings(cfgInput || settings.wolDevice || {});
  const candidates = [];
  if (cfg.ip1) candidates.push({ slot: 'ip1', ip: cfg.ip1 });
  if (cfg.ip2 && cfg.ip2 !== cfg.ip1) candidates.push({ slot: 'ip2', ip: cfg.ip2 });

  if (candidates.length === 0) {
    return { cfg, reachable: false, activeIp: null, activeSlot: null, status: null, probes: { ip1: null, ip2: null } };
  }

  const results = await Promise.all(
    candidates.map(async (c) => ({ slot: c.slot, ...(await probeSingleWemosIp(c.ip, cfg.port, cfg.token, timeoutMs)) }))
  );
  const probes = { ip1: null, ip2: null };
  for (const r of results) probes[r.slot] = r;

  // Prefer IP 1 (LAN) if reachable; otherwise use IP 2 (WireGuard)
  const winner = (probes.ip1?.ok ? probes.ip1 : null) || (probes.ip2?.ok ? probes.ip2 : null);
  return {
    cfg,
    reachable: Boolean(winner),
    activeIp: winner ? winner.ip : null,
    activeSlot: winner ? winner.slot : null,
    latencyMs: winner ? winner.latencyMs : null,
    status: winner ? winner.data : null,
    probes,
  };
}

async function sendWolViaWemos(mac, broadcastOverride = '', portOverride = 0, cfgInput = null) {
  const probe = await probeWemosDevice(cfgInput, 2000);
  if (!probe.reachable || !probe.activeIp) {
    const reasons = [probe.probes.ip1, probe.probes.ip2]
      .filter(Boolean)
      .map((p) => `${p.ip}: ${p.error}`)
      .join('; ');
    throw new Error(reasons ? `Wemos недоступен (${reasons})` : 'Укажите IP1 или IP2 для Wemos D1 Mini');
  }
  const baseUrl = formatWemosBaseUrl(probe.activeIp, probe.cfg.port);
  const qs = new URLSearchParams({ mac });
  if (broadcastOverride) qs.set('broadcast', broadcastOverride);
  const extraPort = Number(portOverride);
  if (Number.isInteger(extraPort) && extraPort > 0 && extraPort <= 65535) qs.set('port', String(extraPort));
  const headers = probe.cfg.token ? { 'X-Wol-Token': probe.cfg.token } : {};
  const resp = await fetch(`${baseUrl}/wake?${qs.toString()}`, {
    headers,
    signal: AbortSignal.timeout(4000),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok || !json.ok) {
    throw new Error(json.error || `Wemos /wake HTTP ${resp.status}`);
  }
  return {
    mac,
    via: 'wemos',
    deviceIp: probe.activeIp,
    activeSlot: probe.activeSlot,
    latencyMs: probe.latencyMs,
    lanIp: json.lanIp || probe.status?.lanIp || '',
    broadcast: json.broadcast || '',
    sentCount: Number(json.sent) || 3,
    targets: [json.broadcast ? `${probe.activeIp} → ${json.broadcast}` : probe.activeIp],
  };
}

app.post('/api/wol/device/probe', async (req, res) => {
  try {
    const settings = readJson(SETTINGS_FILE, {});
    const savedCfg = normalizeWolDeviceSettings(settings.wolDevice || {});
    const body = req.body || {};
    const effectiveCfg = normalizeWolDeviceSettings({
      ...savedCfg,
      ...(body.ip1 !== undefined ? { ip1: body.ip1 } : {}),
      ...(body.ip2 !== undefined ? { ip2: body.ip2 } : {}),
      ...(body.port !== undefined ? { port: body.port } : {}),
      ...(body.token !== undefined ? { token: body.token } : {}),
      ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      ...(body.mode !== undefined ? { mode: body.mode } : {}),
    });

    const probe = await probeWemosDevice(effectiveCfg, 2200);
    if (probe.activeIp && body.save !== false && settings.wolDevice) {
      settings.wolDevice = { ...normalizeWolDeviceSettings(settings.wolDevice), lastActiveIp: probe.activeIp };
      writeJson(SETTINGS_FILE, settings);
    }
    res.json({
      ok: true,
      reachable: probe.reachable,
      activeIp: probe.activeIp,
      activeSlot: probe.activeSlot,
      latencyMs: probe.latencyMs,
      status: probe.status,
      probes: probe.probes,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || 'Probe failed' });
  }
});

app.post('/api/wol/wake', async (req, res) => {
  try {
    const { mac, serverId, broadcast, port, method } = req.body || {};
    let rawMac = String(mac || '').trim();
    if (!rawMac && serverId) {
      const data = readJson(SERVERS_FILE, { items: [] });
      const found = (data.items || []).find((s) => s.id === serverId);
      if (found?.mac) rawMac = found.mac;
    }
    if (!rawMac) {
      return res.status(400).json({ ok: false, error: 'Укажите MAC-адрес сервера' });
    }
    const cleanMac = normalizeMac(rawMac);
    if (!cleanMac) {
      return res.status(400).json({ ok: false, error: 'Некорректный MAC-адрес (пример: AA:BB:CC:DD:EE:FF)' });
    }

    const settings = readJson(SETTINGS_FILE, {});
    const wolCfg = normalizeWolDeviceSettings(settings.wolDevice || {});
    const requestedMethod = String(method || '').toLowerCase();
    const useMode = ['auto', 'wemos', 'local'].includes(requestedMethod)
      ? requestedMethod
      : (wolCfg.enabled ? wolCfg.mode : 'local');

    let result = null;
    let wemosError = '';

    if (useMode === 'wemos' || (useMode === 'auto' && wolCfg.enabled && (wolCfg.ip1 || wolCfg.ip2))) {
      try {
        result = await sendWolViaWemos(cleanMac, broadcast, port, wolCfg);
        if (result.deviceIp && settings.wolDevice && settings.wolDevice.lastActiveIp !== result.deviceIp) {
          settings.wolDevice.lastActiveIp = result.deviceIp;
          writeJson(SETTINGS_FILE, settings);
        }
        recordDiagLog('info', 'wol', `Sent WoL via Wemos (${result.deviceIp}) to ${result.mac}`);
        return res.json({ ok: true, ...result });
      } catch (err) {
        wemosError = err.message || 'Wemos unreachable';
        if (useMode === 'wemos') {
          recordDiagLog('error', 'wol', `Wemos WoL failed: ${wemosError}`);
          return res.status(400).json({ ok: false, error: wemosError });
        }
      }
    }

    result = await sendWolMagicPacket(cleanMac, broadcast, port);
    recordDiagLog('info', 'wol', `Sent WoL magic packet to ${result.mac} (${result.sentCount} packets${wemosError ? `; fallback from Wemos: ${wemosError}` : ''})`);
    res.json({
      ok: true,
      via: 'local',
      wemosFallback: Boolean(wemosError),
      wemosError: wemosError || undefined,
      ...result,
    });
  } catch (err) {
    recordDiagLog('error', 'wol', err.message || 'WoL failed');
    res.status(400).json({ ok: false, error: err.message || 'Не удалось отправить Wake-on-LAN пакет' });
  }
});

// --- App Settings API ---
app.get('/api/settings', (_req, res) => {
  res.json({ ok: true, settings: readJson(SETTINGS_FILE, {}) });
});

app.post('/api/settings', (req, res) => {
  const current = readJson(SETTINGS_FILE, {});
  const updated = { ...current, ...(req.body || {}) };
  writeJson(SETTINGS_FILE, updated);
  res.json({ ok: true, settings: updated });
});

// --- AI Agent (LM Studio / OpenAI-compatible API + SSH tool execution) ---
function normalizeAiBaseUrl(raw) {
  const base = String(raw || 'http://127.0.0.1:1234/v1').trim().replace(/\/+$/, '');
  return base.endsWith('/v1') ? base : `${base}/v1`;
}

app.get('/api/ai/models', async (req, res) => {
  try {
    const settings = readJson(SETTINGS_FILE, {});
    const baseUrl = normalizeAiBaseUrl(req.query.baseUrl || settings.aiBaseUrl);
    const apiKey = String(req.query.apiKey ?? settings.aiApiKey ?? '').trim();
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const resp = await fetch(`${baseUrl}/models`, { headers, signal: AbortSignal.timeout(8000) });
    if (!resp.ok) {
      const txt = await resp.text();
      return res.status(resp.status).json({ ok: false, error: txt || `HTTP ${resp.status}` });
    }
    const data = await resp.json();
    const models = (data.data || []).map((m) => m.id).filter(Boolean);
    res.json({ ok: true, models });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message || 'Не удалось получить список моделей' });
  }
});

async function callLlmCompletions({ baseUrl, apiKey, model, messages, useTools = true }) {
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const body = {
    model: model || 'local-model',
    messages,
    temperature: 0.2,
  };
  if (useTools) {
    body.tools = [
      {
        type: 'function',
        function: {
          name: 'run_ssh_command',
          description: 'Execute a bash command on the connected Linux server via SSH and return stdout, stderr, and exit code.',
          parameters: {
            type: 'object',
            properties: {
              command: { type: 'string', description: 'Shell command to execute on the Linux server' },
            },
            required: ['command'],
          },
        },
      },
    ];
    body.tool_choice = 'auto';
  }

  let resp = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  });

  // Fallback if local model/server rejects OpenAI `tools` parameter
  if (!resp.ok && useTools && (resp.status === 400 || resp.status === 422)) {
    delete body.tools;
    delete body.tool_choice;
    resp = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90000),
    });
  }

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`LLM API ${resp.status}: ${errText.slice(0, 300)}`);
  }
  return resp.json();
}

function extractThinkingAndReply(msg) {
  const thinkingParts = [];
  if (typeof msg?.reasoning_content === 'string' && msg.reasoning_content.trim()) {
    thinkingParts.push(msg.reasoning_content.trim());
  }
  if (typeof msg?.reasoning === 'string' && msg.reasoning.trim()) {
    thinkingParts.push(msg.reasoning.trim());
  }

  let cleanContent = typeof msg?.content === 'string' ? msg.content : '';
  cleanContent = cleanContent
    .replace(/<think>([\s\S]*?)<\/think>/gi, (_full, inner) => {
      const trimmed = String(inner || '').trim();
      if (trimmed) thinkingParts.push(trimmed);
      return '';
    })
    .trim();

  return {
    thinking: thinkingParts.join('\n\n'),
    cleanContent,
  };
}

function formatSshToolResult(command, execOut) {
  const code = Number(execOut?.code ?? 0);
  const stdoutText = String(execOut?.stdout || '').trim().slice(0, 4000);
  const stderrText = String(execOut?.stderr || '').trim().slice(0, 2000);
  const lines = [
    `Команда: \`${command}\``,
    `Статус: ${code === 0 ? 'УСПЕХ (exitCode=0)' : `ОШИБКА (exitCode=${code})`}`,
    `STDOUT:\n${stdoutText || '(пустой вывод)'}`,
  ];
  if (stderrText) {
    lines.push(`STDERR:\n${stderrText}`);
  }
  if (code !== 0) {
    lines.push('Внимание: команда завершилась с ошибкой. Проанализируй STDERR, объясни причину или предложи другую/исправленную команду. Не повторяй эту же команду без изменений.');
  } else if (!stdoutText && !stderrText) {
    lines.push('Внимание: команда завершилась с exitCode=0, но ничего не вывела. Проверь, действительно ли задача выполнена; если нужна информация, выбери другую подходящую команду и не повторяй эту же команду снова.');
  }
  return lines.join('\n');
}

app.post('/api/ai/chat', async (req, res) => {
  const sessionId = getSessionId(req);
  const s = ssh.getSession(sessionId);
  if (!s.connected) {
    return res.status(401).json({ ok: false, code: 'NOT_CONNECTED', error: 'Сначала подключитесь по SSH к серверу' });
  }

  const isStreaming = Boolean(req.body?.stream) || String(req.headers.accept || '').includes('application/x-ndjson');
  const emit = (payload) => {
    if (!isStreaming) return;
    res.write(JSON.stringify({ ts: Date.now(), ...payload }) + '\n');
  };

  try {
    const settings = readJson(SETTINGS_FILE, {});
    const baseUrl = normalizeAiBaseUrl(settings.aiBaseUrl);
    const apiKey = String(settings.aiApiKey || '').trim();
    const model = String(settings.aiModel || '').trim();
    const autoExec = settings.aiAutoExec !== false;

    const userMessages = Array.isArray(req.body?.messages) ? req.body.messages : [];
    const approvedCommand = req.body?.approvedCommand ? String(req.body.approvedCommand) : null;

    if (isStreaming) {
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
    }

    const sysPrompt = {
      role: 'system',
      content:
        `Ты — AI-ассистент системного администратора Linux-сервера (${s.config.username}@${s.config.host}). ` +
        `У тебя есть инструмент run_ssh_command для выполнения bash-команд на сервере. ` +
        `Если модель не поддерживает function calling, напиши ровно одну строку с РЕАЛЬНОЙ командой Linux, например: [RUN: df -h]. ` +
        `Никогда не пиши слово-заглушку "command" или "команда" вместо реальной команды и никогда не выдумывай exitCode, STDOUT или STDERR — результат пришлёт сервер. ` +
        `После каждой команды внимательно анализируй exitCode, STDOUT и STDERR. Если команда завершилась с ошибкой или дала пустой вывод, не повторяй её заново — объясни проблему или подбери другую команду. ` +
        `Выполняй запросы пользователя (apt/sudo, логи, docker, диски, сервисы), проверяй результат и отвечай кратко на русском языке.`,
    };

    const conversation = [sysPrompt, ...userMessages];
    const executedSteps = [];
    const executedCommands = new Set();
    for (const um of userMessages) {
      if (typeof um?.content === 'string') {
        const prevMatch = um.content.match(/Результат (?:выполнения )?команды `([^`]+)`/);
        if (prevMatch) executedCommands.add(prevMatch[1].trim());
      }
    }

    const PLACEHOLDER_CMDS = new Set(['', 'command', 'cmd', 'команда', 'ваша команда', 'bash', 'shell', '...', '<command>', '<команда>']);
    let placeholderRetries = 0;
    let repeatRetries = 0;

    if (approvedCommand) {
      emit({ type: 'command_start', step: 0, command: approvedCommand, approved: true });
      const t0 = Date.now();
      let execOut;
      try {
        execOut = await ssh.exec(approvedCommand, 60000, sessionId);
      } catch (err) {
        execOut = { code: 1, stdout: '', stderr: err.message };
      }
      const durationMs = Date.now() - t0;
      const outText = formatSshToolResult(approvedCommand, execOut);
      executedCommands.add(approvedCommand.trim());
      executedSteps.push({ command: approvedCommand, code: execOut.code, stdout: execOut.stdout, stderr: execOut.stderr, durationMs });
      emit({
        type: 'command_done',
        step: 0,
        command: approvedCommand,
        code: execOut.code,
        stdout: execOut.stdout,
        stderr: execOut.stderr,
        durationMs,
      });
      conversation.push({ role: 'user', content: outText });
    }

    for (let step = 0; step < 6; step++) {
      emit({ type: 'step', step: step + 1, message: `Шаг ${step + 1}: запрос к модели (${model || 'auto'})...` });
      const completion = await callLlmCompletions({ baseUrl, apiKey, model, messages: conversation });
      const msg = completion.choices?.[0]?.message;
      if (!msg) throw new Error('Пустой ответ от LLM API');

      const { thinking, cleanContent } = extractThinkingAndReply(msg);
      if (thinking) {
        emit({ type: 'thinking', step: step + 1, text: thinking });
      }

      const toolCall = msg.tool_calls?.[0];
      let cmdToRun = null;
      const textForRunMatch = cleanContent || (typeof msg.content === 'string' ? msg.content : '');

      if (toolCall && toolCall.function?.name === 'run_ssh_command') {
        try {
          const args = JSON.parse(toolCall.function.arguments || '{}');
          cmdToRun = args.command;
        } catch (_) {}
      } else if (textForRunMatch) {
        const runMatch = textForRunMatch.match(/\[RUN:\s*([^\]]+)\]/i);
        if (runMatch) cmdToRun = runMatch[1].trim();
      }

      if (cmdToRun && PLACEHOLDER_CMDS.has(String(cmdToRun).trim().toLowerCase())) {
        if (placeholderRetries < 1) {
          placeholderRetries += 1;
          emit({ type: 'step', step: step + 1, message: 'Повтор запроса: модель вернула шаблон вместо реальной команды...' });
          conversation.push({ role: 'assistant', content: msg.content || '' });
          conversation.push({
            role: 'user',
            content: 'Укажи конкретную bash-команду Linux (например, df -h), а не слово "command", и не выдумывай STDOUT/exitCode.',
          });
          continue;
        }
        cmdToRun = null;
      }

      if (cmdToRun && executedCommands.has(String(cmdToRun).trim())) {
        const dupCmd = String(cmdToRun).trim();
        if (repeatRetries < 1) {
          repeatRetries += 1;
          emit({ type: 'step', step: step + 1, message: `Повтор запроса: команда "${dupCmd}" уже выполнялась...` });
          const repeatWarning = `Команда \`${dupCmd}\` уже выполнялась ранее и её результат уже получен выше. Не повторяй ту же команду! Проанализируй результат и либо предложи ДРУГУЮ команду, либо дай итоговый ответ пользователю.`;
          if (toolCall) {
            conversation.push(msg);
            conversation.push({ role: 'tool', tool_call_id: toolCall.id, content: repeatWarning });
          } else {
            conversation.push({ role: 'assistant', content: msg.content || '' });
            conversation.push({ role: 'user', content: repeatWarning });
          }
          continue;
        }

        emit({ type: 'step', step: step + 1, message: 'Остановка повтора команды, формирование итогового ответа...' });
        const summaryCompletion = await callLlmCompletions({
          baseUrl,
          apiKey,
          model,
          messages: [
            ...conversation,
            {
              role: 'user',
              content: 'Больше не вызывай команды. Кратко проанализируй полученные выше результаты и ответь пользователю на русском языке.',
            },
          ],
          useTools: false,
        });
        const summaryMsg = summaryCompletion.choices?.[0]?.message;
        const parsedSummary = extractThinkingAndReply(summaryMsg || {});
        const forcedReply = parsedSummary.cleanContent || summaryMsg?.content || 'Не удалось подобрать другую команду. Проверьте вывод уже выполненных команд выше.';
        if (isStreaming) {
          emit({ type: 'done', reply: forcedReply, steps: executedSteps });
          return res.end();
        }
        return res.json({ ok: true, reply: forcedReply, steps: executedSteps });
      }

      const cleanNote = (cleanContent || '')
        .replace(/\[RUN:\s*[^\]]+\]/gi, '')
        .replace(/\[COMMAND EXECUTED SUCCESSFULLY\]/gi, '')
        .trim();
      const isFabricatedOutput = /exitCode\s*=|^\s*STDOUT:/im.test(cleanNote);

      if (cmdToRun && cleanNote && !isFabricatedOutput) {
        emit({ type: 'thought_note', step: step + 1, text: cleanNote });
      }

      if (!cmdToRun) {
        const finalReply = cleanContent || msg.content || '';
        if (isStreaming) {
          emit({ type: 'done', reply: finalReply, steps: executedSteps });
          return res.end();
        }
        return res.json({
          ok: true,
          reply: finalReply,
          steps: executedSteps,
        });
      }

      if (!autoExec) {
        const approvalReply = cleanNote && !isFabricatedOutput ? cleanNote : '';
        if (isStreaming) {
          emit({ type: 'needs_approval', pendingCommand: cmdToRun, reply: approvalReply, steps: executedSteps });
          return res.end();
        }
        return res.json({
          ok: true,
          needsApproval: true,
          pendingCommand: cmdToRun,
          reply: approvalReply,
          steps: executedSteps,
        });
      }

      emit({ type: 'command_start', step: step + 1, command: cmdToRun });
      const t0 = Date.now();
      let execOut;
      try {
        execOut = await ssh.exec(cmdToRun, 60000, sessionId);
      } catch (err) {
        execOut = { code: 1, stdout: '', stderr: err.message };
      }
      const durationMs = Date.now() - t0;

      executedCommands.add(String(cmdToRun).trim());
      executedSteps.push({ command: cmdToRun, code: execOut.code, stdout: execOut.stdout, stderr: execOut.stderr, durationMs });
      emit({
        type: 'command_done',
        step: step + 1,
        command: cmdToRun,
        code: execOut.code,
        stdout: execOut.stdout,
        stderr: execOut.stderr,
        durationMs,
      });
      const toolResult = formatSshToolResult(cmdToRun, execOut);

      if (toolCall) {
        conversation.push(msg);
        conversation.push({ role: 'tool', tool_call_id: toolCall.id, content: toolResult });
      } else {
        conversation.push({ role: 'assistant', content: msg.content });
        conversation.push({ role: 'user', content: toolResult });
      }
    }

    const limitReply = 'Достигнут лимит шагов выполнения команд за один запрос.';
    if (isStreaming) {
      emit({ type: 'done', reply: limitReply, steps: executedSteps });
      return res.end();
    }
    res.json({
      ok: true,
      reply: limitReply,
      steps: executedSteps,
    });
  } catch (err) {
    recordDiagLog('error', 'ai', err.message || 'Ошибка AI-агента');
    if (isStreaming && res.headersSent) {
      emit({ type: 'error', error: err.message || 'Ошибка AI-агента' });
      return res.end();
    }
    res.status(500).json({ ok: false, error: err.message || 'Ошибка AI-агента' });
  }
});

// --- SFTP File Manager ---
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

// --- Systemd Services ---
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
    const result = await ssh.exec(`sudo -n systemctl ${action} ${name}.service 2>&1 || systemctl ${action} ${name}.service 2>&1`, 20000, getSessionId(req));
    if (result.code !== 0) {
      return res.status(400).json({ ok: false, error: result.stdout || result.stderr || 'systemctl error (возможно нужен sudo без пароля)' });
    }
    res.json({ ok: true });
  } catch (err) {
    handleApiError(res, err);
  }
});

const server = http.createServer(app);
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
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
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
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE' && port !== 0) {
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
      } else {
        reject(err);
      }
    });
    server.listen(port, '127.0.0.1', () => {
      const actualPort = server.address().port;
      recordDiagLog('info', 'server', `Listening on 127.0.0.1:${actualPort} (v${APP_PKG.version})`);
      console.log(`Terminator Dashboard running at http://127.0.0.1:${actualPort}`);
      resolve(actualPort);
    });
  });
}

if (require.main === module) {
  startServer(DEFAULT_PORT);
}

module.exports = { startServer, server };
