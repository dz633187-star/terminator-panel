const state = {
  connected: false,
  demoMode: false,
  host: '',
  host2: '',
  port: 22,
  username: '',
  mac: '',
  servers: [],
  activeServerId: null,
  deviceTabs: [],
  activeDeviceTabId: null,
  deviceTabCounter: 0,
  availableKeys: [],
  telemetry: null,
  livePolling: true,
  pollIntervalMs: 2000,
  autoConnect: true,
  theme: 'dark',
  accentColor: '#F59E0B',
  wolAutoDetect: true,
  wolDevice: {
    enabled: false,
    mode: 'auto',
    ip1: '',
    ip2: '',
    port: 80,
    token: '',
    lastActiveIp: '',
  },
  wolDeviceProbe: null,
  windowTransparency: false,
  windowBackdrop: 'acrylic',
  windowOpacity: 85,
  aiBaseUrl: 'http://127.0.0.1:1234/v1',
  aiApiKey: '',
  aiModel: '',
  aiAutoExec: true,
  aiMessages: [],
  telemetryTimer: null,
  telemetryBusy: false,
  lastNet: null,
  history: { cpu: [], ram: [], gpu: [], net: [] },
  sites: [],
  siteChecks: {},
  containers: [],
  images: [],
  services: [],
  servicesFilter: 'all',
  sftpPath: '/home/terminator',
  sftpItems: [],
  editingFilePath: null,
  logsWs: null,
  passwords: [],
  revealedPasswords: new Map(),
  sitesSource: 'all',
  dockerState: 'all',
  dockerTab: 'containers',
  currentLogsId: null,
  termTabs: [],
  activeTermId: null,
  termCounter: 0,
  updateInfo: null,
  clientErrors: [],
  lastDiagReportText: '',
};

function recordClientError(source, message) {
  state.clientErrors.push({
    ts: new Date().toISOString(),
    source,
    message: String(message || 'Unknown error').slice(0, 400),
  });
  if (state.clientErrors.length > 30) {
    state.clientErrors.splice(0, state.clientErrors.length - 30);
  }
}

window.addEventListener('error', (ev) => {
  recordClientError('window.error', ev?.message || ev?.error?.message || 'Script error');
});

window.addEventListener('unhandledrejection', (ev) => {
  const msg = ev?.reason?.message || String(ev?.reason || 'Unhandled promise rejection');
  recordClientError('unhandledrejection', msg);
});

const DEMO_DATA = {
  telemetry: {
    hostname: 'terminator-srv',
    os: 'Ubuntu 24.04.1 LTS',
    kernel: '6.8.0-45-generic',
    uptime: '14 days, 6 hours',
    load: '0.42 0.38 0.31',
    cores: 8,
    cpuPercent: 18,
    memUsedMb: 5420,
    memTotalMb: 16384,
    diskUsedGb: 112,
    diskTotalGb: 476,
    diskPercent: 24,
    gpu: { available: true, name: 'NVIDIA RTX 3060', utilPercent: 12, memUsedMb: 1420, memTotalMb: 12288, tempC: 46 },
    dockerAvailable: true,
    dockerVersion: 'Docker version 27.3.1',
  },
  sites: [
    { name: 'portainer.local', url: 'https://192.168.1.100:9443', fallbackUrl: 'https://192.168.1.100:9443', port: 9443, protocol: 'https', source: 'docker', target: 'portainer (→ :9443)', ssl: true },
    { name: 'grafana.home', url: 'http://192.168.1.100:3000', fallbackUrl: 'http://192.168.1.100:3000', port: 3000, protocol: 'http', source: 'nginx', target: 'http://127.0.0.1:3000', ssl: false },
    { name: 'gitea.home', url: 'http://192.168.1.100:3001', fallbackUrl: 'http://192.168.1.100:3001', port: 3001, protocol: 'http', source: 'docker', target: 'gitea (→ :3000)', ssl: false },
    { name: 'vaultwarden.home', url: 'https://vaultwarden.home', fallbackUrl: 'http://192.168.1.100:8088', port: 443, protocol: 'https', source: 'caddy', target: '127.0.0.1:8088', ssl: true },
    { name: 'jellyfin', url: 'http://192.168.1.100:8096', fallbackUrl: 'http://192.168.1.100:8096', port: 8096, protocol: 'http', source: 'port', target: 'process: jellyfin', ssl: false },
  ],
  containers: [
    { id: 'a1b2c3d4e5f6', shortId: 'a1b2c3d4e5f6', name: 'nginx-proxy', image: 'nginx:1.27-alpine', state: 'running', status: 'Up 14 days', ports: '0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp', composeProject: 'infra', cpu: '0.42%', mem: '28MiB / 16GiB' },
    { id: 'b2c3d4e5f6a1', shortId: 'b2c3d4e5f6a1', name: 'portainer', image: 'portainer/portainer-ce:latest', state: 'running', status: 'Up 14 days', ports: '0.0.0.0:9443->9443/tcp', composeProject: 'infra', cpu: '1.15%', mem: '64MiB / 16GiB' },
    { id: 'c3d4e5f6a1b2', shortId: 'c3d4e5f6a1b2', name: 'grafana', image: 'grafana/grafana:11.2.0', state: 'running', status: 'Up 9 days', ports: '0.0.0.0:3000->3000/tcp', composeProject: 'monitoring', cpu: '2.30%', mem: '185MiB / 16GiB' },
    { id: 'd4e5f6a1b2c3', shortId: 'd4e5f6a1b2c3', name: 'postgres-main', image: 'postgres:16-alpine', state: 'running', status: 'Up 14 days', ports: '127.0.0.1:5432->5432/tcp', composeProject: 'db', cpu: '0.88%', mem: '240MiB / 16GiB' },
    { id: 'e5f6a1b2c3d4', shortId: 'e5f6a1b2c3d4', name: 'watchtower', image: 'containrrr/watchtower:latest', state: 'exited', status: 'Exited (0) 2 days ago', ports: '', composeProject: 'infra', cpu: '—', mem: '—' },
  ],
  images: [
    { id: 'sha256:91a8f...', repository: 'nginx', tag: '1.27-alpine', size: '43.2MB', created: '3 weeks ago' },
    { id: 'sha256:44b1c...', repository: 'grafana/grafana', tag: '11.2.0', size: '412MB', created: '1 month ago' },
    { id: 'sha256:72d0e...', repository: 'postgres', tag: '16-alpine', size: '248MB', created: '2 months ago' },
  ],
};

// --- Helpers ---
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

function toast(msg, type = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function getDeviceTab(tabId = state.activeDeviceTabId) {
  return state.deviceTabs.find((t) => t.id === tabId) || null;
}

function createDeviceTab(raw = {}) {
  const username = raw.username || '';
  return {
    id: raw.id || `dev-${++state.deviceTabCounter}`,
    serverId: raw.serverId || null,
    title: raw.title || raw.name || (raw.host ? `${username}@${raw.host}` : 'Новая вкладка'),
    host: raw.host || '',
    host2: raw.host2 || '',
    activeHost: raw.activeHost || raw.host || '',
    port: Number(raw.port) || 22,
    username,
    hasPassword: Boolean(raw.hasPassword),
    mac: raw.mac || '',
    connected: Boolean(raw.connected),
    connecting: Boolean(raw.connecting),
    telemetry: raw.telemetry || null,
    sites: raw.sites || [],
    siteChecks: raw.siteChecks || {},
    containers: raw.containers || [],
    images: raw.images || [],
    services: raw.services || [],
    sftpPath: raw.sftpPath || (username ? `/home/${username}` : '/home/terminator'),
    sftpItems: raw.sftpItems || [],
    history: raw.history || { cpu: [], ram: [], gpu: [], net: [] },
    lastNet: raw.lastNet || null,
    activeTermId: raw.activeTermId || null,
    lastRefreshAt: raw.lastRefreshAt || 0,
    refreshInFlight: null,
    connectInFlight: null,
    telemetryBusy: false,
  };
}

function recordTabTelemetrySample(tab, t) {
  if (!tab || !t) return;
  if (!tab.history) tab.history = { cpu: [], ram: [], gpu: [], net: [] };
  const ramPct = t.memTotalMb ? Math.round((t.memUsedMb / t.memTotalMb) * 100) : 0;
  let rxRate = 0;
  let txRate = 0;
  const now = Date.now();
  if (t.netRxBytes !== undefined && tab.lastNet) {
    const dt = Math.max(0.5, (now - tab.lastNet.ts) / 1000);
    rxRate = Math.max(0, (t.netRxBytes - tab.lastNet.rx) / dt);
    txRate = Math.max(0, (t.netTxBytes - tab.lastNet.tx) / dt);
  }
  t._rxRate = rxRate;
  t._txRate = txRate;
  if (t.netRxBytes !== undefined) {
    tab.lastNet = { rx: t.netRxBytes, tx: t.netTxBytes, ts: now };
  }
  const pushArr = (arr, v) => {
    arr.push(v);
    if (arr.length > 30) arr.shift();
  };
  pushArr(tab.history.cpu, t.cpuPercent);
  pushArr(tab.history.ram, ramPct);
  pushArr(tab.history.gpu, t.gpu?.available ? t.gpu.utilPercent : 0);
  pushArr(tab.history.net, Math.round((rxRate + txRate) / 1024));
}

function markDisconnected(reason = '', targetSessionId = state.activeDeviceTabId) {
  const tab = getDeviceTab(targetSessionId);
  const wasConnected = tab ? Boolean(tab.connected) : (targetSessionId === state.activeDeviceTabId && state.connected);
  if (tab) {
    tab.connected = false;
    tab.connecting = false;
  }
  const isActive = targetSessionId === state.activeDeviceTabId;
  if (isActive) {
    state.connected = false;
    stopLivePolling();
    updateConnectionUI();
    if (wasConnected && reason) {
      toast(reason, 'err');
    }
  }
  renderDeviceTabs();
  renderWolView();
}

function getPanelToken() {
  if (typeof window.__PANEL_TOKEN__ === 'string' && window.__PANEL_TOKEN__.trim()) {
    return window.__PANEL_TOKEN__.trim();
  }
  const hashMatch = String(location.hash || '').match(/(?:^#|&)token=([0-9a-f]{32,})/i);
  if (hashMatch) {
    try { sessionStorage.setItem('panel_token', hashMatch[1]); } catch (_) {}
    try { history.replaceState(null, '', location.pathname + location.search); } catch (_) {}
    return hashMatch[1];
  }
  try {
    return sessionStorage.getItem('panel_token') || '';
  } catch (_) {
    return '';
  }
}

function getPanelAuthHeaders() {
  const token = getPanelToken();
  return token ? { 'X-Panel-Token': token } : {};
}

function promptHostKeyTrust(hostKey) {
  return new Promise((resolve) => {
    const modal = $('#hostKeyModal');
    if (!modal || !hostKey) {
      return resolve({ trusted: false, replace: false });
    }
    const isMismatch = hostKey.code === 'HOST_KEY_MISMATCH';
    const titleEl = $('#hostKeyModalTitle');
    const bannerEl = $('#hostKeyWarningBanner');
    const oldWrap = $('#hostKeyOldWrap');
    const trustBtn = $('#btnHostKeyTrust');

    if (titleEl) titleEl.textContent = isMismatch ? '⚠️ Ключ SSH-сервера ИЗМЕНИЛСЯ' : 'Подтверждение SSH-ключа сервера';
    if (bannerEl) {
      bannerEl.classList.toggle('danger', isMismatch);
      bannerEl.textContent = hostKey.message || (isMismatch
        ? 'ВНИМАНИЕ: Отпечаток ключа изменился! Это может быть переустановка сервера или атака MitM.'
        : 'Вы впервые подключаетесь к этому серверу. Проверьте отпечаток ключа и подтвердите доверие.');
    }
    if ($('#hostKeyTarget')) $('#hostKeyTarget').textContent = `${hostKey.host || ''}:${hostKey.port || 22}`;
    if ($('#hostKeyType')) $('#hostKeyType').textContent = hostKey.keyType || 'unknown';
    if ($('#hostKeyFingerprint')) $('#hostKeyFingerprint').textContent = hostKey.fingerprint || '—';
    if (oldWrap) oldWrap.classList.toggle('hidden', !isMismatch);
    if ($('#hostKeyOldFingerprint')) $('#hostKeyOldFingerprint').textContent = hostKey.oldFingerprint || '—';
    if (trustBtn) trustBtn.textContent = isMismatch ? 'Заменить ключ и подключиться' : 'Доверять и подключиться';

    modal.classList.remove('hidden');

    const cleanup = (trusted) => {
      modal.classList.add('hidden');
      $('#btnHostKeyTrust')?.removeEventListener('click', onTrust);
      $('#btnHostKeyCancel')?.removeEventListener('click', onCancel);
      $('#btnCloseHostKeyModal')?.removeEventListener('click', onCancel);
      resolve({ trusted, replace: isMismatch });
    };
    const onTrust = () => cleanup(true);
    const onCancel = () => cleanup(false);

    $('#btnHostKeyTrust')?.addEventListener('click', onTrust);
    $('#btnHostKeyCancel')?.addEventListener('click', onCancel);
    $('#btnCloseHostKeyModal')?.addEventListener('click', onCancel);
  });
}

async function api(url, opts = {}) {
  const { sessionId: explicitSessionId, ...fetchOpts } = opts;
  const reqSessionId = explicitSessionId || state.activeDeviceTabId || 'default';
  const headers = {
    'Content-Type': 'application/json',
    'X-Session-Id': reqSessionId,
    ...getPanelAuthHeaders(),
    ...(fetchOpts.headers || {}),
  };
  const res = await fetch(url, {
    ...fetchOpts,
    headers,
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    if (data.code === 'NOT_CONNECTED') {
      markDisconnected('Соединение с сервером потеряно', reqSessionId);
    }
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.code = data.code;
    err.status = res.status;
    err.hostKey = data.hostKey;
    throw err;
  }
  return data;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

