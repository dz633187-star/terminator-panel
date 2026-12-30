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
  sftpPath: '/',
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
  termModCtrl: false,
  termModAlt: false,
  activeView: 'overview',
  clientErrors: [],
  lastDiagReportText: '',
};

const DEMO_DATA = {
  telemetry: {
    hostname: 'terminator-srv',
    os: 'Ubuntu 24.04.1 LTS',
    kernel: '6.8.0-45-generic',
    uptime: '14 days, 6 hours',
    load: '0.42 0.38 0.31',
    cores: 8,
    cpuPercent: 18,
    cpuTempC: 49,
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
  ],
  containers: [
    { id: 'a1b2c3d4e5f6', shortId: 'a1b2c3d4e5f6', name: 'nginx-proxy', image: 'nginx:1.27-alpine', state: 'running', status: 'Up 14 days', ports: '0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp', composeProject: 'infra', cpu: '0.42%', mem: '28MiB / 16GiB' },
    { id: 'b2c3d4e5f6a1', shortId: 'b2c3d4e5f6a1', name: 'portainer', image: 'portainer/portainer-ce:latest', state: 'running', status: 'Up 14 days', ports: '0.0.0.0:9443->9443/tcp', composeProject: 'infra', cpu: '1.15%', mem: '64MiB / 16GiB' },
    { id: 'e5f6a1b2c3d4', shortId: 'e5f6a1b2c3d4', name: 'watchtower', image: 'containrrr/watchtower:latest', state: 'exited', status: 'Exited (0) 2 days ago', ports: '', composeProject: 'infra', cpu: '—', mem: '—' },
  ],
  images: [
    { id: 'sha256:91a8f', repository: 'nginx', tag: '1.27-alpine', size: '43.2MB', created: '3 weeks ago' },
    { id: 'sha256:44b1c', repository: 'portainer/portainer-ce', tag: 'latest', size: '295MB', created: '1 month ago' },
  ],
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
  const msg = ev?.reason?.message || String(ev?.reason || 'Unhandled rejection');
  recordClientError('unhandledrejection', msg);
});

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

function toast(msg, type = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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
    sftpPath: raw.sftpPath || (username ? `/home/${username}` : '/'),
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
  if (targetSessionId === state.activeDeviceTabId) {
    state.connected = false;
    stopLivePolling();
    updateConnectionUI();
    if (wasConnected && reason) toast(reason, 'err');
  }
  renderDeviceTabs();
  renderWolView();
}

function getPanelToken() {
  try {
    if (window.AndroidBridge?.getAuthToken) {
      const t = String(window.AndroidBridge.getAuthToken() || '').trim();
      if (t) return t;
    }
  } catch (_) {}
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
      markDisconnected('SSH-соединение разорвано', reqSessionId);
    }
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.code = data.code;
    err.status = res.status;
    err.hostKey = data.hostKey;
    throw err;
  }
  return data;
}

window.copyText = (txt) => {
  const value = String(txt ?? '');
  if (window.AndroidBridge?.copyToClipboard) {
    window.AndroidBridge.copyToClipboard(value);
  } else {
    navigator.clipboard?.writeText(value);
  }
  toast('Скопировано');
};

function saveFileNativeOrBlob(filename, content, mime = 'application/json') {
  if (window.AndroidBridge?.saveTextFile) {
    window.AndroidBridge.saveTextFile(filename, content);
    return;
  }
  const blob = new Blob([content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

// --- Navigation ---
const PRIMARY_VIEWS = new Set(['overview', 'sites', 'docker', 'ssh']);

function closeMoreSheet() {
  $('#moreSheet').classList.add('hidden');
}

function switchView(viewName) {
  state.activeView = viewName;
  closeMoreSheet();

  $$('.bnav-item[data-view]').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === viewName));
  $('#btnMoreNav').classList.toggle('active', !PRIMARY_VIEWS.has(viewName));
  $$('.sheet-nav-btn[data-view]').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === viewName));

  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${viewName}`));

  if (viewName === 'ssh') {
    const devTerms = state.termTabs.filter((t) => t.deviceTabId === state.activeDeviceTabId);
    if (devTerms.length === 0) {
      createTerminalTab();
    } else {
      setTimeout(() => {
        const active = state.termTabs.find((t) => t.id === state.activeTermId && t.deviceTabId === state.activeDeviceTabId);
        if (active) {
          active.fitAddon.fit();
          active.term.focus();
        }
      }, 60);
    }
  }
  if (viewName === 'files' && state.connected && state.sftpItems.length === 0) {
    loadSftpDir(state.sftpPath || '');
  }
  if (viewName === 'services' && state.connected && state.services.length === 0) {
    loadServices();
  }
  if (viewName === 'wol') {
    renderWolView();
  }
}

$$('.bnav-item[data-view]').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.view)));
$$('.sheet-nav-btn[data-view]').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.view)));
$$('[data-jump]').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.jump)));
$('#btnQuickSsh').addEventListener('click', () => switchView('ssh'));
$('#btnMoreNav').addEventListener('click', () => $('#moreSheet').classList.remove('hidden'));
$('#btnCloseMoreSheet').addEventListener('click', closeMoreSheet);
$('#moreSheet').addEventListener('click', (e) => {
  if (e.target === $('#moreSheet')) closeMoreSheet();
});

window.handleAndroidBack = () => {
  if (!$('#connectModal').classList.contains('hidden')) {
    $('#connectModal').classList.add('hidden');
    return true;
  }
  if (!$('#editorDrawer').classList.contains('hidden')) {
    $('#editorDrawer').classList.add('hidden');
    return true;
  }
  if (!$('#logsDrawer').classList.contains('hidden')) {
    stopLogsStream();
    $('#logsDrawer').classList.add('hidden');
    return true;
  }
  if (!$('#moreSheet').classList.contains('hidden')) {
    closeMoreSheet();
    return true;
  }
  if (state.activeView !== 'overview') {
    switchView('overview');
    return true;
  }
  return false;
};

// --- Connection UI ---
function getActiveServerMac() {
  const tab = state.deviceTabs.find((t) => t.id === state.activeDeviceTabId);
  if (tab?.mac) return tab.mac;
  if (state.mac) return state.mac;
  const srv = state.servers.find((s) => s.id === state.activeServerId);
  return srv?.mac || '';
}

function updateConnectionUI() {
  const led = $('#connLed');
  const txt = $('#connStateText');
  const label = $('#serverTargetLabel');

  label.textContent = state.host && state.username ? `${state.username}@${state.host}` : 'Подключить SSH';

  const wakeBtn = $('#btnWakeServer');
  if (wakeBtn) {
    wakeBtn.classList.toggle('hidden', state.connected || state.demoMode || !getActiveServerMac());
  }

  led.classList.remove('ok', 'demo');
  if ($('#setDemoMode')) $('#setDemoMode').checked = state.demoMode;
  if (state.connected) {
    led.classList.add('ok');
    txt.textContent = 'Онлайн';
    $('#btnDisconnect').style.display = 'inline-flex';
  } else if (state.demoMode) {
    led.classList.add('demo');
    txt.textContent = 'Демо';
    $('#btnDisconnect').style.display = 'none';
  } else {
    txt.textContent = 'Офлайн';
    $('#btnDisconnect').style.display = 'none';
  }
}

async function loadAppSettings() {
  try {
    const res = await api('/api/settings');
    const s = res.settings || {};
    if (s.theme) state.theme = s.theme;
    if (s.accentColor) state.accentColor = s.accentColor;
    if (s.pollIntervalMs) state.pollIntervalMs = Number(s.pollIntervalMs) || 2000;
    if (typeof s.autoConnect === 'boolean') state.autoConnect = s.autoConnect;
    if (typeof s.wolAutoDetect === 'boolean') state.wolAutoDetect = s.wolAutoDetect;
    if (s.wolDevice && typeof s.wolDevice === 'object') {
      state.wolDevice = {
        ...state.wolDevice,
        ...s.wolDevice,
        ip1: s.wolDevice.ip1 !== undefined ? String(s.wolDevice.ip1) : state.wolDevice.ip1,
        ip2: s.wolDevice.ip2 !== undefined ? String(s.wolDevice.ip2) : state.wolDevice.ip2,
        port: Number(s.wolDevice.port) || 80,
      };
    }
    applyAppearance();
    renderWolView();
  } catch (_) {}
}

async function saveAppSettings() {
  try {
    await api('/api/settings', {
      method: 'POST',
      body: JSON.stringify({
        theme: state.theme,
        accentColor: state.accentColor,
        pollIntervalMs: state.pollIntervalMs,
        autoConnect: state.autoConnect,
        wolAutoDetect: state.wolAutoDetect,
        wolDevice: state.wolDevice,
      }),
    });
  } catch (_) {}
}

// --- Saved Servers & Device Tabs ---
function renderSavedServers() {
  const modalSel = $('#savedServersSelect');
  const modalOpts = ['<option value="">+ Новый сервер</option>'];
  for (const s of state.servers) {
    modalOpts.push(`<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)} (${escapeHtml(s.username)}@${escapeHtml(s.host)}${s.host2 ? ` / ${escapeHtml(s.host2)}` : ''}:${s.port})</option>`);
  }
  modalSel.innerHTML = modalOpts.join('');
  if (state.activeServerId && state.servers.some((s) => s.id === state.activeServerId)) {
    modalSel.value = state.activeServerId;
  }
  $('#btnDeleteSavedServer').disabled = !modalSel.value;
  renderDeviceTabs();
  renderWolView();
}

let tabDragState = null;
let suppressTabClickUntil = 0;

function renderDeviceTabs() {
  if (tabDragState?.dragging) return;
  const list = $('#deviceTabsList');
  if (!list) return;
  list.innerHTML = state.deviceTabs
    .map((t) => {
      const isActive = t.id === state.activeDeviceTabId;
      const isConn = isActive ? state.connected : Boolean(t.connected);
      const isConnecting = Boolean(t.connecting);
      const dotCls = isConn ? 'ok' : isConnecting ? 'connecting' : '';
      return `
      <div class="device-tab ${isActive ? 'active' : ''}" data-dtab="${escapeHtml(t.id)}">
        <span class="device-tab-dot ${dotCls}"></span>
        <span class="device-tab-title">${escapeHtml(t.title)}</span>
        ${state.deviceTabs.length > 1 ? `<span class="device-tab-close" data-dclose="${escapeHtml(t.id)}">✕</span>` : ''}
      </div>`;
    })
    .join('');
}

function saveCurrentTabSnapshot() {
  const cur = getDeviceTab(state.activeDeviceTabId);
  if (!cur) return;
  cur.connected = state.connected;
  cur.telemetry = state.telemetry;
  cur.sites = state.sites;
  cur.siteChecks = state.siteChecks;
  cur.containers = state.containers;
  cur.images = state.images;
  cur.services = state.services;
  cur.sftpPath = state.sftpPath;
  cur.sftpItems = state.sftpItems;
  cur.history = state.history;
  cur.lastNet = state.lastNet;
  cur.activeTermId = state.activeTermId;
}

function syncActiveDeviceTab(srv) {
  let tab = getDeviceTab(state.activeDeviceTabId);
  if (!tab) {
    tab = createDeviceTab();
    state.deviceTabs.push(tab);
    state.activeDeviceTabId = tab.id;
  }
  if (srv) {
    tab.serverId = srv.id || tab.serverId;
    tab.host = srv.host || '';
    if (srv.host2 !== undefined) tab.host2 = srv.host2 || '';
    tab.activeHost = srv.activeHost || srv.host || '';
    tab.port = Number(srv.port) || 22;
    tab.username = srv.username || '';
    if (srv.hasPassword !== undefined) tab.hasPassword = Boolean(srv.hasPassword);
    if (srv.mac !== undefined) tab.mac = srv.mac || '';
    tab.title = srv.name || (tab.host ? `${tab.username}@${tab.host}` : 'Новая вкладка');
    tab.connected = state.connected;
  }
  renderDeviceTabs();
}

function connectDeviceTab(tab, { forceReconnect = false, silent = false, trustHostKey = false, replaceHostKey = false, expectedFingerprint = '' } = {}) {
  if (!tab || !tab.host || !tab.username) return Promise.resolve(null);
  if (!forceReconnect && !trustHostKey && tab.connectInFlight) return tab.connectInFlight;

  tab.connecting = true;
  renderDeviceTabs();

  const p = api('/api/connect', {
    sessionId: tab.id,
    method: 'POST',
    body: JSON.stringify({
      serverId: tab.serverId || undefined,
      host: tab.host,
      host2: tab.host2 || '',
      port: tab.port,
      username: tab.username,
      useKey: true,
      forceReconnect,
      trustHostKey,
      replaceHostKey,
      expectedFingerprint,
    }),
  })
    .then(async (res) => {
      tab.connected = Boolean(res.connected);
      tab.connecting = false;
      tab.activeHost = res.host || tab.host;
      if (res.primaryHost) tab.host = res.primaryHost;
      if (res.host2 !== undefined) tab.host2 = res.host2;
      if (state.activeDeviceTabId === tab.id) {
        state.connected = tab.connected;
        state.demoMode = false;
        state.host = tab.activeHost || tab.host;
        state.host2 = tab.host2 || '';
        updateConnectionUI();
        startLivePolling();
      }
      renderDeviceTabs();
      renderWolView();
      if (!silent && state.activeDeviceTabId === tab.id) {
        toast(`Подключено к ${tab.username}@${tab.activeHost || tab.host}`);
      }
      refreshAll(tab.id);
      autoDetectAndSaveMac(true, tab.id);
      return res;
    })
    .catch(async (err) => {
      tab.connected = false;
      tab.connecting = false;
      if ((err.code === 'HOST_KEY_UNTRUSTED' || err.code === 'HOST_KEY_MISMATCH') && err.hostKey && !trustHostKey) {
        renderDeviceTabs();
        const decision = await promptHostKeyTrust(err.hostKey);
        if (decision.trusted) {
          if (tab.connectInFlight === p) tab.connectInFlight = null;
          return connectDeviceTab(tab, {
            forceReconnect,
            silent,
            trustHostKey: true,
            replaceHostKey: decision.replace,
            expectedFingerprint: err.hostKey.fingerprint,
          });
        }
      }
      if (state.activeDeviceTabId === tab.id) {
        state.connected = false;
        updateConnectionUI();
        if (!silent) toast(`Ошибка: ${err.message}`, 'err');
      }
      renderDeviceTabs();
      renderWolView();
      return null;
    })
    .finally(() => {
      if (tab.connectInFlight === p) tab.connectInFlight = null;
    });

  tab.connectInFlight = p;
  return p;
}

async function switchDeviceTab(tabId) {
  if (tabId === state.activeDeviceTabId) return;
  const tab = getDeviceTab(tabId);
  if (!tab) return;

  saveCurrentTabSnapshot();
  stopLivePolling();

  state.activeDeviceTabId = tab.id;
  state.activeServerId = tab.serverId || null;
  state.host = tab.activeHost || tab.host || '';
  state.host2 = tab.host2 || '';
  state.port = tab.port || 22;
  state.username = tab.username || '';
  state.mac = tab.mac || '';

  state.connected = Boolean(tab.connected);
  state.telemetry = tab.telemetry || null;
  state.sites = tab.sites || [];
  state.siteChecks = tab.siteChecks || {};
  state.containers = tab.containers || [];
  state.images = tab.images || [];
  state.services = tab.services || [];
  state.sftpPath = tab.sftpPath || (tab.username ? `/home/${tab.username}` : '/');
  state.sftpItems = tab.sftpItems || [];
  state.history = tab.history || { cpu: [], ram: [], gpu: [], net: [] };
  state.lastNet = tab.lastNet || null;

  fillServerForm(tab.host ? tab : null);
  renderSavedServers();
  updateConnectionUI();
  renderAll();

  const devTerms = state.termTabs.filter((t) => t.deviceTabId === tab.id);
  if (devTerms.length > 0) {
    const targetTerm = devTerms.find((t) => t.id === tab.activeTermId) || devTerms[0];
    activateTerminalTab(targetTerm.id);
  } else {
    state.activeTermId = null;
    renderTermTabs();
    state.termTabs.forEach((t) => t.pane.classList.remove('active'));
  }

  if (state.connected) {
    startLivePolling();
    if (!tab.telemetry || Date.now() - (tab.lastRefreshAt || 0) > 30000) {
      refreshAll(tab.id);
    }
    return;
  }

  if (tab.host && tab.username) {
    if (!tab.connectInFlight) toast(`Подключение к ${tab.title}...`);
    connectDeviceTab(tab, { forceReconnect: false, silent: false });
  }
}

function closeDeviceTab(tabId) {
  if (state.deviceTabs.length <= 1) return;
  const idx = state.deviceTabs.findIndex((t) => t.id === tabId);
  if (idx === -1) return;

  const toClose = state.termTabs.filter((t) => t.deviceTabId === tabId);
  toClose.forEach((t) => closeTerminalTab(t.id));
  fetch('/api/disconnect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Session-Id': tabId, ...getPanelAuthHeaders() },
  }).catch(() => {});

  state.deviceTabs.splice(idx, 1);
  if (state.activeDeviceTabId === tabId) {
    const nextTab = state.deviceTabs[Math.max(0, idx - 1)];
    state.activeDeviceTabId = null;
    switchDeviceTab(nextTab.id);
  } else {
    renderDeviceTabs();
  }
}

function persistDeviceTabsOrder() {
  const ids = state.deviceTabs.map((t) => t.serverId).filter(Boolean);
  if (ids.length < 2) return;
  api('/api/servers/reorder', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  })
    .then((res) => {
      if (Array.isArray(res.items)) state.servers = res.items;
      renderWolView();
    })
    .catch(() => {});
}

$('#deviceTabsList').addEventListener('pointerdown', (e) => {
  if (e.button !== undefined && e.button !== 0) return;
  if (e.target.closest('.device-tab-close')) return;
  const tabEl = e.target.closest('.device-tab');
  if (!tabEl || state.deviceTabs.length < 2) return;
  const isTouch = e.pointerType === 'touch';
  const dragObj = {
    tabId: tabEl.dataset.dtab,
    tabEl,
    listEl: $('#deviceTabsList'),
    startX: e.clientX,
    startY: e.clientY,
    isTouch,
    armed: !isTouch,
    holdTimer: null,
    dragging: false,
    moved: false,
  };
  if (isTouch) {
    dragObj.holdTimer = setTimeout(() => {
      if (tabDragState !== dragObj) return;
      dragObj.armed = true;
      dragObj.dragging = true;
      dragObj.tabEl.classList.add('dragging');
    }, 220);
  }
  tabDragState = dragObj;
});

window.addEventListener('pointermove', (e) => {
  if (!tabDragState) return;
  const { tabEl, listEl, startX, startY } = tabDragState;
  const dx = e.clientX - startX;
  const dy = e.clientY - startY;
  if (!tabDragState.armed) {
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
      if (tabDragState.holdTimer) clearTimeout(tabDragState.holdTimer);
      tabDragState = null;
    }
    return;
  }
  if (!tabDragState.dragging) {
    if (Math.abs(dx) < 8) return;
    tabDragState.dragging = true;
    tabEl.classList.add('dragging');
  }
  const siblings = [...listEl.querySelectorAll('.device-tab')].filter((el) => el !== tabEl);
  for (const sib of siblings) {
    const rect = sib.getBoundingClientRect();
    const mid = rect.left + rect.width / 2;
    const tabIdx = state.deviceTabs.findIndex((t) => t.id === tabDragState.tabId);
    const sibIdx = state.deviceTabs.findIndex((t) => t.id === sib.dataset.dtab);
    if (tabIdx === -1 || sibIdx === -1) continue;
    if (e.clientX < mid && tabIdx > sibIdx) {
      const [moved] = state.deviceTabs.splice(tabIdx, 1);
      state.deviceTabs.splice(sibIdx, 0, moved);
      listEl.insertBefore(tabEl, sib);
      tabDragState.startX = e.clientX;
      tabDragState.moved = true;
      break;
    } else if (e.clientX > mid && tabIdx < sibIdx) {
      const [moved] = state.deviceTabs.splice(tabIdx, 1);
      state.deviceTabs.splice(sibIdx, 0, moved);
      listEl.insertBefore(tabEl, sib.nextSibling);
      tabDragState.startX = e.clientX;
      tabDragState.moved = true;
      break;
    }
  }
  const offset = e.clientX - tabDragState.startX;
  tabEl.style.transform = `translateX(${offset}px)`;
});

function finishTabDrag() {
  if (!tabDragState) return;
  const { dragging, moved, tabEl, holdTimer } = tabDragState;
  if (holdTimer) clearTimeout(holdTimer);
  tabDragState = null;
  if (!dragging) return;
  tabEl.classList.remove('dragging');
  tabEl.style.transform = '';
  suppressTabClickUntil = Date.now() + 180;
  renderDeviceTabs();
  if (moved) persistDeviceTabsOrder();
}

window.addEventListener('pointerup', finishTabDrag);
window.addEventListener('pointercancel', finishTabDrag);

$('#deviceTabsList').addEventListener('click', (e) => {
  if (Date.now() < suppressTabClickUntil) return;
  const closeId = e.target.dataset.dclose;
  if (closeId) return closeDeviceTab(closeId);
  const tabEl = e.target.closest('.device-tab');
  if (tabEl) switchDeviceTab(tabEl.dataset.dtab);
});

$('#btnAddDeviceTab').addEventListener('click', () => {
  saveCurrentTabSnapshot();
  stopLivePolling();
  const newTab = createDeviceTab();
  state.deviceTabs.push(newTab);
  state.activeDeviceTabId = newTab.id;
  state.activeServerId = null;
  state.connected = false;
  state.host = '';
  state.port = 22;
  state.username = '';
  state.mac = '';
  state.telemetry = null;
  state.sites = [];
  state.containers = [];
  state.images = [];
  state.services = [];
  state.sftpItems = [];
  state.history = { cpu: [], ram: [], gpu: [], net: [] };
  state.lastNet = null;
  fillServerForm(null);
  renderSavedServers();
  updateConnectionUI();
  renderAll();
  $('#connectError').classList.add('hidden');
  $('#connectModal').classList.remove('hidden');
});

function fillServerForm(srv) {
  if (!srv) {
    $('#inpServerName').value = '';
    $('#inpHost').value = '';
    $('#inpHost2').value = '';
    $('#inpPort').value = 22;
    $('#inpUser').value = '';
    $('#inpPass').value = '';
    return;
  }
  $('#inpServerName').value = srv.name || srv.title || '';
  $('#inpHost').value = srv.host || '';
  $('#inpHost2').value = srv.host2 || '';
  $('#inpPort').value = srv.port || 22;
  $('#inpUser').value = srv.username || '';
  $('#inpPass').value = '';
  $('#inpPass').placeholder = srv.hasPassword ? 'Пароль сохранён (оставьте пустым)' : '••••••••';
}

async function loadSavedServers() {
  try {
    const res = await api('/api/servers');
    state.servers = res.items || [];
    state.activeServerId = res.activeId || state.servers[0]?.id || null;
    if (state.deviceTabs.length === 0) {
      if (state.servers.length > 0) {
        state.deviceTabs = state.servers.map((s) =>
          createDeviceTab({
            serverId: s.id,
            title: s.name || `${s.username}@${s.host}`,
            host: s.host,
            host2: s.host2 || '',
            port: s.port,
            username: s.username,
            hasPassword: Boolean(s.hasPassword),
            mac: s.mac || '',
          })
        );
        const activeTab = state.deviceTabs.find((t) => t.serverId === state.activeServerId) || state.deviceTabs[0];
        state.activeDeviceTabId = activeTab.id;
      } else {
        state.deviceTabs = [createDeviceTab()];
        state.activeDeviceTabId = state.deviceTabs[0].id;
      }
    }
    renderSavedServers();
    const active = state.servers.find((s) => s.id === state.activeServerId);
    if (active) {
      state.host = active.host;
      state.host2 = active.host2 || '';
      state.port = active.port;
      state.username = active.username;
      state.mac = active.mac || '';
      fillServerForm(active);
    }
  } catch (_) {}
}

async function fetchStatus() {
  try {
    await loadAppSettings();
    await loadSavedServers();
    const activeTab = getDeviceTab(state.activeDeviceTabId);
    const data = await api('/api/status', { sessionId: activeTab?.id || state.activeDeviceTabId });
    state.connected = data.connected;
    if (activeTab) activeTab.connected = Boolean(data.connected);
    if (data.connected) {
      if (data.host) state.host = data.host;
      if (data.port) state.port = data.port;
      if (data.username) state.username = data.username;
    }
    state.availableKeys = data.availableKeys || [];
    if (!state.servers.length) {
      $('#inpHost').value = state.host;
      $('#inpPort').value = state.port;
      $('#inpUser').value = state.username;
    }
    $('#keyHint').textContent =
      state.availableKeys.length > 0
        ? `Найдены ключи: ${state.availableKeys.join(', ')}`
        : 'SSH-ключ не создан — используйте пароль или «Установить ключ»';
    updateConnectionUI();
    renderDeviceTabs();
    await fetchPasswords();
    if (!state.connected && state.autoConnect && state.host && state.username && activeTab) {
      const active = state.servers.find((s) => s.id === state.activeServerId);
      if (state.availableKeys.length > 0 || active?.hasPassword) {
        await connectDeviceTab(activeTab, { forceReconnect: false, silent: false });
      }
    } else if (state.connected && activeTab) {
      startLivePolling();
      await refreshAll(activeTab.id);
      autoDetectAndSaveMac(true, activeTab.id);
    }
  } catch (e) {
    console.error(e);
  }
}

// --- Live Telemetry ---
function startLivePolling() {
  stopLivePolling();
  updateLiveButton();
  state.telemetryTimer = setInterval(async () => {
    if (!state.livePolling) return;
    if (state.demoMode) {
      const t = state.telemetry;
      if (t) {
        t.cpuPercent = Math.max(4, Math.min(95, t.cpuPercent + Math.round((Math.random() - 0.5) * 6)));
        if (t.gpu?.available) {
          t.gpu.utilPercent = Math.max(2, Math.min(95, t.gpu.utilPercent + Math.round((Math.random() - 0.5) * 6)));
        }
        const activeTab = getDeviceTab(state.activeDeviceTabId);
        recordTabTelemetrySample(activeTab || { history: state.history, lastNet: state.lastNet }, t);
        renderTelemetry(false);
      }
      return;
    }
    const tabId = state.activeDeviceTabId;
    const tab = getDeviceTab(tabId);
    if (!tab || !tab.connected || tab.telemetryBusy) return;
    tab.telemetryBusy = true;
    try {
      const res = await api('/api/telemetry', { sessionId: tabId });
      tab.telemetry = res.telemetry;
      recordTabTelemetrySample(tab, res.telemetry);
      if (state.activeDeviceTabId === tabId) {
        state.telemetry = tab.telemetry;
        state.history = tab.history;
        state.lastNet = tab.lastNet;
        renderTelemetry(false);
      }
    } catch (err) {
      if (tab.connected && err.code !== 'NOT_CONNECTED') {
        try {
          const st = await api('/api/status', { sessionId: tabId });
          if (!st.connected) markDisconnected('Соединение с сервером разорвано', tabId);
        } catch (_) {}
      }
    } finally {
      tab.telemetryBusy = false;
    }
  }, state.pollIntervalMs);
}

function stopLivePolling() {
  if (state.telemetryTimer) {
    clearInterval(state.telemetryTimer);
    state.telemetryTimer = null;
  }
}

function updateLiveButton() {
  const btn = $('#btnLiveToggle');
  btn.textContent = state.livePolling ? 'Live' : 'Пауза';
  btn.classList.toggle('btn-live-on', state.livePolling);
}

function refreshAll(targetTabId) {
  if (typeof targetTabId !== 'string' || !targetTabId) targetTabId = state.activeDeviceTabId;
  if (state.demoMode) {
    state.telemetry = JSON.parse(JSON.stringify(DEMO_DATA.telemetry));
    state.sites = JSON.parse(JSON.stringify(DEMO_DATA.sites));
    state.containers = JSON.parse(JSON.stringify(DEMO_DATA.containers));
    state.images = JSON.parse(JSON.stringify(DEMO_DATA.images));
    recordTabTelemetrySample({ history: state.history, lastNet: state.lastNet }, state.telemetry);
    renderAll();
    return Promise.resolve();
  }
  const tab = getDeviceTab(targetTabId);
  if (!tab || !tab.connected) return Promise.resolve();
  if (tab.refreshInFlight) return tab.refreshInFlight;

  const p = (async () => {
    try {
      const [teleRes, sitesRes, dockerRes] = await Promise.all([
        api('/api/telemetry', { sessionId: targetTabId }),
        api('/api/sites', { sessionId: targetTabId }),
        api('/api/docker', { sessionId: targetTabId }),
      ]);
      tab.telemetry = teleRes.telemetry;
      recordTabTelemetrySample(tab, teleRes.telemetry);
      tab.sites = sitesRes.sites || [];
      tab.containers = dockerRes.containers || [];
      tab.images = dockerRes.images || [];
      tab.lastRefreshAt = Date.now();
      if (state.activeDeviceTabId === targetTabId) {
        state.telemetry = tab.telemetry;
        state.sites = tab.sites;
        state.containers = tab.containers;
        state.images = tab.images;
        state.history = tab.history;
        state.lastNet = tab.lastNet;
        if (dockerRes.dockerError) toast(`Docker: ${dockerRes.dockerError}`, 'err');
        renderAll();
      }
    } catch (err) {
      if (state.activeDeviceTabId === targetTabId && err.code !== 'NOT_CONNECTED') {
        toast(err.message, 'err');
      }
    } finally {
      if (tab.refreshInFlight === p) tab.refreshInFlight = null;
    }
  })();

  tab.refreshInFlight = p;
  return p;
}

function renderAll() {
  renderTelemetry(false);
  renderSites();
  populateSiteSelect();
  renderDocker();
  renderOverviewLists();
  if ($('#sftpPathInput')) $('#sftpPathInput').value = state.sftpPath || '/';
  renderSftp();
  renderServices();
  renderPasswords();
  renderWolView();
}

function pushHistory(key, val) {
  const arr = state.history[key];
  arr.push(val);
  if (arr.length > 30) arr.shift();
}

function drawSparkline(svgId, values, maxVal = 100, color = '#f59e0b') {
  const svg = $(svgId);
  if (!svg) return;
  if (!values || values.length < 2) {
    svg.innerHTML = '';
    return;
  }
  const w = 200;
  const h = 32;
  const max = Math.max(maxVal, ...values, 1);
  const pts = values.map((v, i) => {
    const x = (i / (values.length - 1)) * w;
    const y = h - 3 - (Math.min(v, max) / max) * (h - 7);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const areaPts = `0,${h} ${pts.join(' ')} ${w},${h}`;
  svg.innerHTML =
    `<line x1="0" y1="${h / 2}" x2="${w}" y2="${h / 2}" stroke="rgba(255,255,255,0.06)" stroke-dasharray="3 3" />` +
    `<polygon fill="${color}" fill-opacity="0.14" points="${areaPts}" />` +
    `<polyline fill="none" stroke="${color}" stroke-width="1.6" points="${pts.join(' ')}" />`;
}

function formatRate(bytesPerSec) {
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} МБ/с`;
  return `${Math.round(bytesPerSec / 1024)} КБ/с`;
}

function updateAlerts() {
  const alerts = [];
  if (state.telemetry?.diskPercent >= 90) alerts.push(`Диск заполнен на ${state.telemetry.diskPercent}%`);
  const exited = state.containers.filter((c) => c.state !== 'running');
  if (exited.length > 0) alerts.push(`${exited.length} конт. остановлено`);
  const btn = $('#btnAlertBadge');
  if (alerts.length > 0 && (state.connected || state.demoMode)) {
    btn.textContent = `⚠ ${alerts.length}`;
    btn.title = alerts.join(' · ');
    btn.classList.remove('hidden');
  } else {
    btn.classList.add('hidden');
  }
}

function renderTelemetry(recordSample = false) {
  const t = state.telemetry;
  if (!t) {
    $('#topCpu').textContent = '—';
    $('#topRam').textContent = '—';
    $('#topDisk').textContent = '—';
    $('#topGpu').textContent = '—';
    $('#topNet').textContent = '—';
    $('#ovUptimeLine').textContent = 'Телеметрия, сайты и контейнеры';
    $('#railOs').textContent = '—';
    $('#railKernel').textContent = '—';
    $('#railLoad').textContent = '—';
    $('#ovCpuVal').textContent = '0%';
    $('#ovCpuBar').style.width = '0%';
    $('#ovCpuSub').textContent = '— ядер';
    $('#ovRamVal').textContent = '0%';
    $('#ovRamBar').style.width = '0%';
    $('#ovRamSub').textContent = '0 / 0 МБ';
    $('#ovDiskVal').textContent = '0%';
    $('#ovDiskBar').style.width = '0%';
    $('#ovDiskSub').textContent = '0 / 0 ГБ';
    $('#ovGpuVal').textContent = '—';
    $('#ovGpuBar').style.width = '0%';
    $('#ovGpuSub').textContent = 'Не обнаружена';
    $('#ovNetVal').textContent = '0 КБ/с';
    $('#ovNetSub').textContent = '↓ 0 · ↑ 0';
    $('#ovSummaryVal').textContent = '0 / 0';
    $('#ovRunCount').textContent = '0';
    $('#ovSiteCount').textContent = '0';
    $('#ovDockerVer').textContent = 'Docker: —';
    $('#navSitesCount').classList.add('hidden');
    $('#navDockerCount').classList.add('hidden');
    drawSparkline('#sparkCpu', []);
    drawSparkline('#sparkRam', []);
    drawSparkline('#sparkGpu', []);
    drawSparkline('#sparkNet', []);
    updateAlerts();
    return;
  }

  if (recordSample) {
    const activeTab = getDeviceTab(state.activeDeviceTabId);
    recordTabTelemetrySample(activeTab || { history: state.history, lastNet: state.lastNet }, t);
  }

  const ramPct = t.memTotalMb ? Math.round((t.memUsedMb / t.memTotalMb) * 100) : 0;
  const rxRate = t._rxRate || 0;
  const txRate = t._txRate || 0;
  const cpuTempTxt = t.cpuTempC ? ` · ${t.cpuTempC}°C` : '';
  const gpuTempTxt = t.gpu?.available && t.gpu.tempC !== null ? ` · ${t.gpu.tempC}°C` : '';

  $('#topCpu').textContent = `${t.cpuPercent}%${cpuTempTxt}`;
  $('#topRam').textContent = `${(t.memUsedMb / 1024).toFixed(1)}/${(t.memTotalMb / 1024).toFixed(0)}G`;
  $('#topDisk').textContent = `${t.diskPercent}%`;
  $('#topGpu').textContent = t.gpu?.available ? `${t.gpu.utilPercent}%${gpuTempTxt}` : '—';
  $('#topNet').textContent = formatRate(rxRate + txRate);
  $('#ovUptimeLine').textContent = `${t.hostname || state.host} · up ${t.uptime || '—'}`;

  $('#railOs').textContent = t.os || '—';
  $('#railKernel').textContent = t.kernel || '—';
  $('#railLoad').textContent = t.load || '—';

  $('#ovCpuVal').textContent = `${t.cpuPercent}%`;
  $('#ovCpuBar').style.width = `${t.cpuPercent}%`;
  $('#ovCpuSub').textContent = `${t.cores} ядер · ${t.load}${cpuTempTxt}`;
  drawSparkline('#sparkCpu', state.history.cpu, 100, '#f59e0b');

  $('#ovRamVal').textContent = `${ramPct}%`;
  $('#ovRamBar').style.width = `${ramPct}%`;
  $('#ovRamSub').textContent = `${t.memUsedMb} / ${t.memTotalMb} МБ`;
  drawSparkline('#sparkRam', state.history.ram, 100, '#38bdf8');

  $('#ovDiskVal').textContent = `${t.diskPercent}%`;
  $('#ovDiskBar').style.width = `${t.diskPercent}%`;
  $('#ovDiskSub').textContent = `${t.diskUsedGb} / ${t.diskTotalGb} ГБ`;

  if (t.gpu?.available) {
    $('#ovGpuVal').textContent = `${t.gpu.utilPercent}%`;
    $('#ovGpuBar').style.width = `${t.gpu.utilPercent}%`;
    const vram = t.gpu.memTotalMb ? `${t.gpu.memUsedMb}/${t.gpu.memTotalMb} МБ` : '';
    const temp = t.gpu.tempC !== null ? ` · ${t.gpu.tempC}°C` : '';
    $('#ovGpuSub').textContent = `${t.gpu.name}${vram ? ' · ' + vram : ''}${temp}`;
    drawSparkline('#sparkGpu', state.history.gpu, 100, '#22c55e');
  } else {
    $('#ovGpuVal').textContent = '—';
    $('#ovGpuBar').style.width = '0%';
    $('#ovGpuSub').textContent = 'GPU не обнаружена';
    drawSparkline('#sparkGpu', []);
  }

  $('#ovNetVal').textContent = formatRate(rxRate + txRate);
  $('#ovNetSub').textContent = `↓ ${formatRate(rxRate)} · ↑ ${formatRate(txRate)}`;
  drawSparkline('#sparkNet', state.history.net, 100, '#a78bfa');

  updateAlerts();

  const running = state.containers.filter((c) => c.state === 'running').length;
  $('#ovSummaryVal').textContent = `${running} / ${state.sites.length}`;
  $('#ovRunCount').textContent = running;
  $('#ovSiteCount').textContent = state.sites.length;
  $('#ovDockerVer').textContent = t.dockerAvailable ? t.dockerVersion : 'Docker не обнаружен';

  const sitesBadge = $('#navSitesCount');
  sitesBadge.textContent = state.sites.length;
  sitesBadge.classList.toggle('hidden', state.sites.length === 0);

  const dockerBadge = $('#navDockerCount');
  dockerBadge.textContent = state.containers.length;
  dockerBadge.classList.toggle('hidden', state.containers.length === 0);
}

function renderOverviewLists() {
  const ovSites = $('#ovSitesList');
  if (state.sites.length === 0) {
    ovSites.innerHTML = '<div class="empty-inline">Сайты не обнаружены</div>';
  } else {
    ovSites.innerHTML = state.sites
      .slice(0, 5)
      .map(
        (s) => `
      <div class="compact-row">
        <div class="compact-main">
          <span class="compact-name">${escapeHtml(s.name)}</span>
          <span class="compact-sub mono">${escapeHtml(s.source)} · :${s.port}</span>
        </div>
        <a class="btn btn-secondary btn-sm" href="${escapeHtml(s.url)}" target="_blank" rel="noopener">Открыть</a>
      </div>`
      )
      .join('');
  }

  const ovDocker = $('#ovDockerList');
  if (state.containers.length === 0) {
    ovDocker.innerHTML = '<div class="empty-inline">Контейнеры не обнаружены</div>';
  } else {
    ovDocker.innerHTML = state.containers
      .slice(0, 5)
      .map((c) => {
        const isUp = c.state === 'running';
        return `
      <div class="compact-row">
        <div class="compact-main">
          <span class="compact-name"><span class="dot ${isUp ? 'dot-ok' : 'dot-bad'}"></span>${escapeHtml(c.name)}</span>
          <span class="compact-sub mono">${escapeHtml(c.image)}</span>
        </div>
        <span class="badge ${isUp ? 'badge-ok' : 'badge-bad'}">${escapeHtml(c.state)}</span>
      </div>`;
      })
      .join('');
  }
}

// --- Sites ---
function renderSites() {
  const q = $('#sitesSearch').value.trim().toLowerCase();
  const filtered = state.sites.filter((s) => {
    if (state.sitesSource !== 'all' && s.source !== state.sitesSource) return false;
    if (!q) return true;
    return (
      s.name.toLowerCase().includes(q) ||
      s.url.toLowerCase().includes(q) ||
      String(s.port).includes(q) ||
      (s.target || '').toLowerCase().includes(q)
    );
  });

  const grid = $('#sitesGrid');
  if (filtered.length === 0) {
    grid.innerHTML = '<div class="panel empty-state">Сайты по заданному фильтру не найдены</div>';
    return;
  }

  grid.innerHTML = filtered
    .map((s) => {
      const code = state.siteChecks[s.port];
      let statusBadge = '<span class="badge">Не проверен</span>';
      if (code !== undefined) {
        if (code >= 200 && code < 400) statusBadge = `<span class="badge badge-ok">HTTP ${code}</span>`;
        else if (code === 0) statusBadge = `<span class="badge badge-bad">Нет ответа</span>`;
        else statusBadge = `<span class="badge badge-amber">HTTP ${code}</span>`;
      }
      return `
      <div class="site-card">
        <div class="site-top">
          <div>
            <div class="site-name">${escapeHtml(s.name)}</div>
            <a class="site-url mono" href="${escapeHtml(s.url)}" target="_blank" rel="noopener">${escapeHtml(s.url)}</a>
          </div>
          ${statusBadge}
        </div>
        <div class="site-meta mono">
          <span class="badge">${escapeHtml(s.source)}</span>
          <span>:${s.port}</span>
          <span>→ ${escapeHtml(s.target)}</span>
        </div>
        <div class="site-actions">
          <div style="display:flex;gap:6px">
            <button type="button" class="btn btn-ghost btn-sm" data-site-action="copy" data-url="${escapeHtml(s.url)}">Копировать</button>
            <button type="button" class="btn btn-ghost btn-sm mono" data-site-action="proto" data-url="${escapeHtml(s.url)}">${s.protocol === 'https' ? 'HTTPS' : 'HTTP'}</button>
          </div>
          <a class="btn btn-secondary btn-sm" href="${escapeHtml(s.url)}" target="_blank" rel="noopener">Открыть</a>
        </div>
      </div>`;
    })
    .join('');
}

$('#sitesGrid').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-site-action]');
  if (!btn) return;
  const url = btn.dataset.url;
  if (btn.dataset.siteAction === 'copy') copyText(url);
  else if (btn.dataset.siteAction === 'proto') {
    const site = state.sites.find((s) => s.url === url);
    if (!site) return;
    site.protocol = site.protocol === 'https' ? 'http' : 'https';
    site.ssl = site.protocol === 'https';
    site.url = site.url.replace(/^https?:\/\//, `${site.protocol}://`);
    renderSites();
    renderOverviewLists();
    populateSiteSelect();
  }
});

$('#sitesSearch').addEventListener('input', renderSites);
$('#sitesFilter').addEventListener('click', (e) => {
  const pill = e.target.closest('.pill');
  if (!pill) return;
  $$('#sitesFilter .pill').forEach((p) => p.classList.remove('active'));
  pill.classList.add('active');
  state.sitesSource = pill.dataset.source;
  renderSites();
});

$('#btnCheckSites').addEventListener('click', async () => {
  if (state.demoMode) {
    state.sites.forEach((s) => (state.siteChecks[s.port] = 200));
    renderSites();
    toast('Демо: все сайты ответили 200 OK');
    return;
  }
  if (!state.connected) return toast('Сначала подключитесь к серверу', 'err');
  try {
    const ports = state.sites.map((s) => s.port);
    const res = await api('/api/sites/check', { method: 'POST', body: JSON.stringify({ ports }) });
    state.siteChecks = res.results || {};
    renderSites();
    toast('Проверка завершена');
  } catch (err) {
    toast(err.message, 'err');
  }
});

// --- Docker & Compose ---
function renderDocker() {
  const q = $('#dockerSearch').value.trim().toLowerCase();
  const filtered = state.containers.filter((c) => {
    if (state.dockerState === 'running' && c.state !== 'running') return false;
    if (state.dockerState === 'stopped' && c.state === 'running') return false;
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      c.image.toLowerCase().includes(q) ||
      (c.composeProject || '').toLowerCase().includes(q)
    );
  });

  const tbody = $('#dockerTableBody');
  if (filtered.length === 0) {
    tbody.innerHTML = '<div class="panel empty-state">Контейнеры не найдены</div>';
  } else {
    tbody.innerHTML = filtered
      .map((c) => {
        const isUp = c.state === 'running';
        const portsShort = c.ports ? c.ports.split(',').slice(0, 2).join(', ') : '';
        return `
        <div class="item-card">
          <div class="item-card-head">
            <div class="item-card-main">
              <div class="item-title">${escapeHtml(c.name)}</div>
              <div class="c-sub mono">${escapeHtml(c.shortId)}${c.composeProject ? ` · ${escapeHtml(c.composeProject)}` : ''}</div>
            </div>
            <span class="badge ${isUp ? 'badge-ok' : 'badge-bad'}">${escapeHtml(c.state)}</span>
          </div>
          <div class="item-kv-list">
            <div class="item-kv"><span class="item-kv-label">Образ</span><span class="item-kv-val mono">${escapeHtml(c.image)}</span></div>
            <div class="item-kv"><span class="item-kv-label">Статус</span><span class="item-kv-val">${escapeHtml(c.status)}</span></div>
            <div class="item-kv"><span class="item-kv-label">CPU / RAM</span><span class="item-kv-val mono">${escapeHtml(c.cpu)} · ${escapeHtml(c.mem)}</span></div>
            ${portsShort ? `<div class="item-kv"><span class="item-kv-label">Порты</span><span class="item-kv-val mono wrap-anywhere">${escapeHtml(portsShort)}</span></div>` : ''}
          </div>
          <div class="item-actions">
            ${
              isUp
                ? `<button type="button" class="btn btn-ghost btn-sm" data-dact="stop" data-id="${escapeHtml(c.id)}">Стоп</button>
                   <button type="button" class="btn btn-secondary btn-sm" data-dact="restart" data-id="${escapeHtml(c.id)}">Рестарт</button>`
                : `<button type="button" class="btn btn-primary btn-sm" data-dact="start" data-id="${escapeHtml(c.id)}">Старт</button>`
            }
            <button type="button" class="btn btn-ghost btn-sm" data-dact="logs" data-id="${escapeHtml(c.id)}" data-name="${escapeHtml(c.name)}">Логи</button>
            ${isUp ? `<button type="button" class="btn btn-ghost btn-sm" data-dact="shell" data-name="${escapeHtml(c.name)}">Shell</button>` : ''}
            <button type="button" class="btn btn-danger btn-sm" data-dact="rm" data-id="${escapeHtml(c.id)}" data-name="${escapeHtml(c.name)}">Удалить</button>
          </div>
        </div>`;
      })
      .join('');
  }

  $('#imagesTableBody').innerHTML =
    state.images.length === 0
      ? '<div class="panel empty-state">Образы не найдены</div>'
      : state.images
          .map(
            (img) => `
          <div class="item-card">
            <div class="item-card-head">
              <div class="item-card-main">
                <div class="item-title mono">${escapeHtml(img.repository)}</div>
              </div>
              <span class="badge">${escapeHtml(img.tag)}</span>
            </div>
            <div class="item-meta-pills mono">
              <span class="badge">${escapeHtml(img.id)}</span>
              <span class="badge">${escapeHtml(img.size)}</span>
              <span class="badge">${escapeHtml(img.created)}</span>
            </div>
          </div>`
          )
          .join('');

  renderComposeStacks();
}

$('#dockerTableBody').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-dact]');
  if (!btn) return;
  const act = btn.dataset.dact;
  if (act === 'logs') openLogs(btn.dataset.id, btn.dataset.name);
  else if (act === 'shell') openContainerShell(btn.dataset.name);
  else dockerAction(btn.dataset.id, act, btn.dataset.name || '');
});

function renderComposeStacks() {
  const stacksMap = new Map();
  for (const c of state.containers) {
    if (!c.composeProject) continue;
    if (!stacksMap.has(c.composeProject)) {
      stacksMap.set(c.composeProject, { project: c.composeProject, workDir: c.composeWorkDir || '', containers: [] });
    }
    const st = stacksMap.get(c.composeProject);
    if (!st.workDir && c.composeWorkDir) st.workDir = c.composeWorkDir;
    st.containers.push(c);
  }
  const stacks = [...stacksMap.values()];
  const tbody = $('#composeTableBody');
  if (stacks.length === 0) {
    tbody.innerHTML = '<div class="panel empty-state">Compose-стеки не обнаружены</div>';
    return;
  }
  tbody.innerHTML = stacks
    .map((st) => {
      const running = st.containers.filter((c) => c.state === 'running').length;
      const allUp = running === st.containers.length && st.containers.length > 0;
      return `
      <div class="item-card">
        <div class="item-card-head">
          <div class="item-card-main">
            <div class="item-title">${escapeHtml(st.project)}</div>
          </div>
          <span class="badge ${allUp ? 'badge-ok' : 'badge-amber'}">${running} / ${st.containers.length}</span>
        </div>
        <div class="item-kv-list">
          <div class="item-kv"><span class="item-kv-label">Папка</span><span class="item-kv-val mono wrap-anywhere">${escapeHtml(st.workDir || '—')}</span></div>
          <div class="item-kv"><span class="item-kv-label">Сервисы</span><span class="item-kv-val mono">${st.containers.map((c) => escapeHtml(c.composeService || c.name)).join(', ')}</span></div>
        </div>
        <div class="item-actions">
          <button type="button" class="btn btn-primary btn-sm" data-compose-action="up" data-project="${escapeHtml(st.project)}" data-workdir="${escapeHtml(st.workDir)}">Up</button>
          <button type="button" class="btn btn-secondary btn-sm" data-compose-action="restart" data-project="${escapeHtml(st.project)}" data-workdir="${escapeHtml(st.workDir)}">Рестарт</button>
          <button type="button" class="btn btn-secondary btn-sm" data-compose-action="pull" data-project="${escapeHtml(st.project)}" data-workdir="${escapeHtml(st.workDir)}">Pull</button>
          <button type="button" class="btn btn-danger btn-sm" data-compose-action="down" data-project="${escapeHtml(st.project)}" data-workdir="${escapeHtml(st.workDir)}">Down</button>
        </div>
      </div>`;
    })
    .join('');
}

$('#composeTableBody').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-compose-action]');
  if (!btn) return;
  composeAction(btn.dataset.project, btn.dataset.workdir, btn.dataset.composeAction);
});

async function composeAction(project, workDir, action) {
  if (!workDir) return toast('Неизвестна папка Compose-проекта', 'err');
  toast(`Выполняется compose ${action} для ${project}...`);
  try {
    await api(`/api/docker/compose/${action}`, { method: 'POST', body: JSON.stringify({ project, workDir }) });
    toast(`Compose ${project}: ${action} выполнено`);
    await refreshAll();
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function dockerAction(id, action, name = '') {
  if (state.demoMode) return toast(`Демо-режим: действие "${action}" недоступно`, 'err');
  if (action === 'rm' && !confirm(`Удалить контейнер ${name || id}?`)) return;
  try {
    await api(`/api/docker/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
    toast(`Выполнено: ${action}`);
    await refreshAll();
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function openLogs(id, name) {
  state.currentLogsId = id;
  $('#logsTitle').textContent = `Логи: ${name}`;
  $('#logsSub').textContent = id.slice(0, 12);
  $('#logsDrawer').classList.remove('hidden');
  await loadLogs();
}

async function loadLogs() {
  if (state.demoMode) {
    $('#logsContent').textContent = '[2026-12-14T10:00:01Z] Server listening on :80\n[2026-12-14T10:02:14Z] GET /api/health 200 OK';
    return;
  }
  if (!state.currentLogsId) return;
  $('#logsContent').textContent = 'Загрузка логов...';
  try {
    const res = await api(`/api/docker/${encodeURIComponent(state.currentLogsId)}/logs?tail=300`);
    const out = $('#logsContent');
    out.textContent = res.logs || '(логи пусты)';
    out.scrollTop = out.scrollHeight;
  } catch (err) {
    $('#logsContent').textContent = `Ошибка: ${err.message}`;
  }
}

function stopLogsStream() {
  if (state.logsWs) {
    try { state.logsWs.close(); } catch (_) {}
    state.logsWs = null;
  }
  $('#btnStreamLogs').textContent = 'Live: ВЫКЛ';
  $('#btnStreamLogs').classList.remove('btn-live-on');
}

$('#btnStreamLogs').addEventListener('click', () => {
  if (state.logsWs) return stopLogsStream();
  if (!state.connected || !state.currentLogsId) return toast('Нет подключения к серверу', 'err');
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws/logs?id=${encodeURIComponent(state.currentLogsId)}&sessionId=${encodeURIComponent(state.activeDeviceTabId || 'default')}&token=${encodeURIComponent(getPanelToken())}`);
  state.logsWs = ws;
  const out = $('#logsContent');
  out.textContent = '';
  $('#btnStreamLogs').textContent = 'Live: ВКЛ';
  $('#btnStreamLogs').classList.add('btn-live-on');
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'data') {
        out.textContent += msg.data;
        out.scrollTop = out.scrollHeight;
      }
    } catch (_) {}
  };
  ws.onclose = () => stopLogsStream();
});

$('#btnRefreshLogs').addEventListener('click', loadLogs);
$('#btnCloseLogs').addEventListener('click', () => {
  stopLogsStream();
  $('#logsDrawer').classList.add('hidden');
});

function openContainerShell(name) {
  switchView('ssh');
  createTerminalTab(`exec ${name}`, `docker exec -it ${name} sh || docker exec -it ${name} bash`);
}

$('#dockerSearch').addEventListener('input', renderDocker);
$('#dockerStateFilter').addEventListener('click', (e) => {
  const pill = e.target.closest('.pill');
  if (!pill) return;
  $$('#dockerStateFilter .pill').forEach((p) => p.classList.remove('active'));
  pill.classList.add('active');
  state.dockerState = pill.dataset.state;
  renderDocker();
});

$('#dockerTabSwitch').addEventListener('click', (e) => {
  const pill = e.target.closest('.pill');
  if (!pill) return;
  $$('#dockerTabSwitch .pill').forEach((p) => p.classList.remove('active'));
  pill.classList.add('active');
  state.dockerTab = pill.dataset.dtab;
  $('#dockerContainersWrap').classList.toggle('hidden', state.dockerTab !== 'containers');
  $('#dockerComposeWrap').classList.toggle('hidden', state.dockerTab !== 'compose');
  $('#dockerImagesWrap').classList.toggle('hidden', state.dockerTab !== 'images');
  $('#dockerStateFilter').classList.toggle('hidden', state.dockerTab !== 'containers');
});

$('#btnDockerPrune').addEventListener('click', async () => {
  if (state.demoMode || !state.connected) return toast('Подключитесь к серверу', 'err');
  if (!confirm('Очистить неиспользуемые образы, остановленные контейнеры и кэш Docker?')) return;
  try {
    await api('/api/docker/prune', { method: 'POST' });
    toast('Docker кэш очищен');
    await refreshAll();
  } catch (err) {
    toast(err.message, 'err');
  }
});

// --- SSH Terminal (xterm.js + Binary WS + Mobile Extra Keys) ---
function createTerminalTab(title, initialCmd = '') {
  const id = `term-${++state.termCounter}`;
  const label = title || `SSH #${state.termCounter}`;

  const pane = document.createElement('div');
  pane.className = 'term-pane';
  pane.id = id;
  $('#terminalStage').appendChild(pane);

  const term = new window.Terminal({
    cursorBlink: true,
    scrollback: 2500,
    fontSize: window.innerWidth < 440 ? 11.5 : 12.5,
    fontFamily: "'JetBrains Mono', monospace",
    theme: {
      background: '#0d0e11',
      foreground: '#eceef2',
      cursor: '#f59e0b',
      selectionBackground: 'rgba(245, 158, 11, 0.25)',
    },
  });
  const fitAddon = new window.FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  term.open(pane);

  const tabObj = { id, deviceTabId: state.activeDeviceTabId, label, term, fitAddon, ws: null, pane, closing: false, exitShown: false, renderer: 'dom' };
  state.termTabs.push(tabObj);
  activateTerminalTab(id);

  setTimeout(() => {
    fitAddon.fit();
    connectTerminalWs(tabObj, initialCmd);
  }, 60);
}

function sendTerminalPayload(tabObj, data) {
  if (!tabObj || !tabObj.ws || tabObj.ws.readyState !== WebSocket.OPEN) return;
  let out = data;
  if (state.termModCtrl && out.length === 1) {
    const code = out.toUpperCase().charCodeAt(0);
    if (code >= 64 && code <= 95) {
      out = String.fromCharCode(code - 64);
    }
    state.termModCtrl = false;
    $('#btnModCtrl')?.classList.remove('active');
  }
  if (state.termModAlt && out.length === 1) {
    out = '\x1b' + out;
    state.termModAlt = false;
    $('#btnModAlt')?.classList.remove('active');
  }
  tabObj.ws.send(JSON.stringify({ type: 'input', data: out }));
}

function connectTerminalWs(tabObj, initialCmd = '') {
  if (!state.connected) {
    tabObj.term.writeln('\x1b[33mНет активного SSH-подключения.\x1b[0m Нажмите на сервер вверху.');
    return;
  }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const cols = tabObj.term.cols || 60;
  const rows = tabObj.term.rows || 22;
  const qs = new URLSearchParams({ cols, rows, cmd: initialCmd, sessionId: tabObj.deviceTabId || 'default', token: getPanelToken() });
  const ws = new WebSocket(`${proto}://${location.host}/ws/ssh?${qs.toString()}`);
  ws.binaryType = 'arraybuffer';
  tabObj.ws = ws;

  ws.onmessage = (ev) => {
    if (ev.data instanceof ArrayBuffer) {
      tabObj.term.write(new Uint8Array(ev.data));
      return;
    }
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'data') tabObj.term.write(msg.data);
      else if (msg.type === 'error') tabObj.term.writeln(`\r\n\x1b[31m${msg.message}\x1b[0m`);
      else if (msg.type === 'exit') {
        tabObj.exitShown = true;
        tabObj.term.writeln('\r\n\x1b[90m[Сессия завершена]\x1b[0m');
        if (state.connected && tabObj.deviceTabId === state.activeDeviceTabId) {
          api('/api/status').then((st) => {
            if (!st.connected) markDisconnected('SSH-соединение разорвано');
          }).catch(() => {});
        }
      }
    } catch (_) {}
  };

  ws.onclose = () => {
    if (!tabObj.closing && !tabObj.exitShown && state.connected) {
      tabObj.exitShown = true;
      tabObj.term.writeln('\r\n\x1b[90m[Соединение закрыто]\x1b[0m');
    }
  };

  tabObj.term.onData((data) => sendTerminalPayload(tabObj, data));
  tabObj.term.onResize(({ cols, rows }) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'resize', cols, rows }));
    }
  });
}

function activateTerminalTab(id) {
  state.activeTermId = id;
  renderTermTabs();
  state.termTabs.forEach((t) => {
    t.pane.classList.toggle('active', t.id === id);
    if (t.id === id) {
      setTimeout(() => {
        t.fitAddon.fit();
        t.term.focus();
      }, 40);
    }
  });
}

function closeTerminalTab(id) {
  const idx = state.termTabs.findIndex((t) => t.id === id);
  if (idx === -1) return;
  const [tab] = state.termTabs.splice(idx, 1);
  tab.closing = true;
  try { tab.ws?.close(); } catch (_) {}
  tab.term.dispose();
  tab.pane.remove();
  const remaining = state.termTabs.filter((t) => t.deviceTabId === state.activeDeviceTabId);
  if (state.activeTermId === id && remaining.length > 0) {
    activateTerminalTab(remaining[remaining.length - 1].id);
  } else {
    if (state.activeTermId === id) state.activeTermId = null;
    renderTermTabs();
  }
}

function renderTermTabs() {
  const devTerms = state.termTabs.filter((t) => t.deviceTabId === state.activeDeviceTabId);
  $('#termTabs').innerHTML = devTerms
    .map(
      (t) => `
    <div class="term-tab ${t.id === state.activeTermId ? 'active' : ''}" data-tid="${t.id}">
      <span class="mono">${escapeHtml(t.label)}</span>
      <span class="term-tab-close" data-close="${t.id}">✕</span>
    </div>`
    )
    .join('');
}

$('#termTabs').addEventListener('click', (e) => {
  const closeId = e.target.dataset.close;
  if (closeId) return closeTerminalTab(closeId);
  const tab = e.target.closest('.term-tab');
  if (tab) activateTerminalTab(tab.dataset.tid);
});

$('#btnNewTermTab').addEventListener('click', () => createTerminalTab());

$$('.quick-cmds .btn-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    const active = state.termTabs.find((t) => t.id === state.activeTermId);
    if (!active || !active.ws || active.ws.readyState !== WebSocket.OPEN) return toast('Терминал не подключен', 'err');
    active.ws.send(JSON.stringify({ type: 'input', data: btn.dataset.cmd + '\n' }));
    active.term.focus();
  });
});

$('#mobileTermKeys').addEventListener('click', (e) => {
  const btn = e.target.closest('.term-key');
  if (!btn) return;
  const mod = btn.dataset.mod;
  if (mod === 'ctrl') {
    state.termModCtrl = !state.termModCtrl;
    btn.classList.toggle('active', state.termModCtrl);
    return;
  }
  if (mod === 'alt') {
    state.termModAlt = !state.termModAlt;
    btn.classList.toggle('active', state.termModAlt);
    return;
  }
  const active = state.termTabs.find((t) => t.id === state.activeTermId);
  if (!active || !active.ws || active.ws.readyState !== WebSocket.OPEN) return toast('Терминал не подключен', 'err');
  const rawSeq = btn.dataset.seq || '';
  const decoded = rawSeq
    .replace(/\\x1b/g, '\x1b')
    .replace(/\\x03/g, '\x03')
    .replace(/\\x04/g, '\x04')
    .replace(/\\t/g, '\t');
  active.ws.send(JSON.stringify({ type: 'input', data: decoded }));
  active.term.focus();
});

let termFitTimer = null;
function scheduleTerminalFit() {
  clearTimeout(termFitTimer);
  termFitTimer = setTimeout(() => {
    const active = state.termTabs.find((t) => t.id === state.activeTermId && t.deviceTabId === state.activeDeviceTabId);
    if (active && active.pane.classList.contains('active')) {
      active.fitAddon.fit();
    }
  }, 100);
}
window.addEventListener('resize', scheduleTerminalFit);
if (typeof ResizeObserver !== 'undefined' && $('#terminalStage')) {
  new ResizeObserver(scheduleTerminalFit).observe($('#terminalStage'));
}

// --- Modal & Connect Controls ---
$('#btnConnectModal').addEventListener('click', () => {
  $('#connectError').classList.add('hidden');
  $('#connectModal').classList.remove('hidden');
});
$('#btnCloseModal').addEventListener('click', () => $('#connectModal').classList.add('hidden'));

$('#savedServersSelect').addEventListener('change', (e) => {
  const id = e.target.value;
  $('#btnDeleteSavedServer').disabled = !id;
  const srv = state.servers.find((s) => s.id === id);
  fillServerForm(srv || null);
});

$('#btnSaveServer').addEventListener('click', async () => {
  const host = $('#inpHost').value.trim();
  const host2 = $('#inpHost2').value.trim();
  const port = Number($('#inpPort').value) || 22;
  const username = $('#inpUser').value.trim();
  const password = $('#inpPass').value;
  const name = $('#inpServerName').value.trim();
  const id = $('#savedServersSelect').value || undefined;
  if (!host || !username) return toast('Укажите хост и пользователя', 'err');
  try {
    const res = await api('/api/servers', {
      method: 'POST',
      body: JSON.stringify({ id, name, host, host2, port, username, password, setActive: true }),
    });
    state.servers = res.items || [];
    state.activeServerId = res.activeId;
    state.host = host;
    state.host2 = host2;
    state.port = port;
    state.username = username;
    state.mac = res.item?.mac || '';
    renderSavedServers();
    syncActiveDeviceTab(res.item);
    updateConnectionUI();
    toast('Сервер сохранён');
  } catch (err) {
    toast(err.message, 'err');
  }
});

// --- Wake-on-LAN Section & Auto MAC Detection ---
function renderWolDeviceCard() {
  const d = state.wolDevice || {};
  const enabledEl = $('#wolDevEnabled');
  if (enabledEl && document.activeElement !== enabledEl) enabledEl.checked = Boolean(d.enabled);
  const ip1El = $('#wolDevIp1');
  if (ip1El && document.activeElement !== ip1El) ip1El.value = d.ip1 || '';
  const ip2El = $('#wolDevIp2');
  if (ip2El && document.activeElement !== ip2El) ip2El.value = d.ip2 || '';
  const modeEl = $('#wolDevMode');
  if (modeEl && document.activeElement !== modeEl) modeEl.value = d.mode || 'auto';
  const portEl = $('#wolDevPort');
  if (portEl && document.activeElement !== portEl) portEl.value = d.port || 80;
  const tokenEl = $('#wolDevToken');
  if (tokenEl && document.activeElement !== tokenEl) tokenEl.value = d.token || '';

  const badge = $('#wolDevBadge');
  const statusEl = $('#wolDevStatus');
  const p = state.wolDeviceProbe;
  if (badge) {
    badge.className = 'badge';
    if (p?.reachable) {
      badge.classList.add('badge-ok');
      badge.textContent = `Онлайн (${p.activeIp})`;
    } else if (p && !p.reachable) {
      badge.classList.add('badge-err');
      badge.textContent = 'Недоступен';
    } else if (d.lastActiveIp) {
      badge.textContent = `Последний: ${d.lastActiveIp}`;
    } else {
      badge.textContent = d.enabled ? 'Включён' : 'Выключен';
    }
  }
  if (statusEl) {
    statusEl.classList.remove('ok', 'err');
    if (p) {
      const parts = [];
      for (const slot of ['ip1', 'ip2']) {
        const pr = p.probes?.[slot];
        if (!pr) continue;
        parts.push(pr.ok ? `${slot.toUpperCase()} ${pr.ip}: OK (${pr.latencyMs}ms)` : `${slot.toUpperCase()} ${pr.ip}: ${pr.error}`);
      }
      if (p.reachable && p.status) {
        statusEl.classList.add('ok');
        const st = p.status;
        parts.push(`Активный: ${p.activeIp} · Wi-Fi: ${st.lanIp || '—'} · WG: ${st.wgUp ? `UP (${st.wgIp})` : 'DOWN'}`);
      } else {
        statusEl.classList.add('err');
      }
      statusEl.textContent = parts.join(' | ') || 'Укажите IP1 или IP2 и нажмите «Проверить»';
    } else {
      statusEl.textContent = 'Нажмите «Проверить», чтобы проверить IP1/IP2 и WireGuard';
    }
  }
}

function readWolDeviceForm() {
  return {
    enabled: Boolean($('#wolDevEnabled')?.checked),
    mode: $('#wolDevMode')?.value || 'auto',
    ip1: ($('#wolDevIp1')?.value || '').trim(),
    ip2: ($('#wolDevIp2')?.value || '').trim(),
    port: Number($('#wolDevPort')?.value) || 80,
    token: ($('#wolDevToken')?.value || '').trim(),
    lastActiveIp: state.wolDevice?.lastActiveIp || '',
  };
}

async function probeWolDevice({ silent = false, useForm = true } = {}) {
  const btn = $('#btnWolDevProbe');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Проверка...';
  }
  try {
    const cfg = useForm ? readWolDeviceForm() : state.wolDevice;
    const res = await api('/api/wol/device/probe', {
      method: 'POST',
      body: JSON.stringify({
        ip1: cfg.ip1,
        ip2: cfg.ip2,
        port: cfg.port,
        token: cfg.token,
        enabled: cfg.enabled,
        mode: cfg.mode,
      }),
    });
    state.wolDeviceProbe = res;
    if (res.activeIp) state.wolDevice.lastActiveIp = res.activeIp;
    renderWolDeviceCard();
    if (!silent) {
      if (res.reachable) toast(`Wemos доступен: ${res.activeIp} (${res.latencyMs}ms)`);
      else toast('Wemos D1 Mini не отвечает по указанным IP', 'err');
    }
    return res;
  } catch (err) {
    if (!silent) toast(err.message, 'err');
    return null;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Проверить';
    }
  }
}

function renderWolView() {
  renderWolDeviceCard();
  const modeSwitch = $('#wolModeSwitch');
  if (!modeSwitch) return;

  const isAuto = Boolean(state.wolAutoDetect);
  $$('#wolModeSwitch .pill').forEach((p) => {
    p.classList.toggle('active', (p.dataset.wolMode === 'auto') === isAuto);
  });
  const hint = $('#wolModeHint');
  if (hint) {
    hint.textContent = isAuto
      ? 'Автоматический режим: при подключении по SSH панель сама вытягивает физический MAC-адрес сервера и сохраняет его.'
      : 'Ручной режим: автоопределение отключено — MAC-адрес вводится и сохраняется вручную.';
  }

  const sel = $('#wolServerSelect');
  if (sel) {
    const prev = sel.value;
    const opts = [];
    for (const s of state.servers) {
      opts.push(`<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)} (${escapeHtml(s.host)}${s.mac ? ` · ${escapeHtml(s.mac)}` : ''})</option>`);
    }
    opts.push('<option value="__custom__">Произвольный MAC-адрес...</option>');
    sel.innerHTML = opts.join('');
    if (prev && [...sel.options].some((o) => o.value === prev)) {
      sel.value = prev;
    } else if (state.activeServerId && state.servers.some((s) => s.id === state.activeServerId)) {
      sel.value = state.activeServerId;
    } else if (state.servers.length > 0) {
      sel.value = state.servers[0].id;
    } else {
      sel.value = '__custom__';
    }
    const selSrv = state.servers.find((s) => s.id === sel.value);
    if (selSrv && document.activeElement !== $('#wolMacInput')) {
      $('#wolMacInput').value = selSrv.mac || '';
    }
    $('#btnWolSaveMac').disabled = !selSrv;
  }

  const listEl = $('#wolServersList');
  if (listEl) {
    if (state.servers.length === 0) {
      listEl.innerHTML = '<div class="panel empty-state">Нет сохранённых серверов</div>';
    } else {
      listEl.innerHTML = state.servers
        .map((s) => {
          const matchingTab = state.deviceTabs.find((t) => t.serverId === s.id || (t.host === s.host && Number(t.port) === Number(s.port) && t.username === s.username));
          const isOnline = matchingTab
            ? (matchingTab.id === state.activeDeviceTabId ? state.connected : Boolean(matchingTab.connected))
            : false;
          const hasMac = Boolean(s.mac);
          return `
          <div class="item-card">
            <div class="item-card-head">
              <div class="item-card-main">
                <div class="item-title">${escapeHtml(s.name)}</div>
                <div class="c-sub mono">${escapeHtml(s.username)}@${escapeHtml(s.host)}${s.host2 ? ` / ${escapeHtml(s.host2)}` : ''}:${s.port}</div>
              </div>
              <span class="badge ${isOnline ? 'badge-ok' : ''}">${isOnline ? 'Онлайн' : 'Офлайн'}</span>
            </div>
            <div><span class="wol-mac-pill mono">${hasMac ? escapeHtml(s.mac) : 'MAC не задан'}</span></div>
            <div class="item-actions">
              <button type="button" class="btn btn-primary btn-sm" data-wol-act="wake" data-id="${escapeHtml(s.id)}" ${hasMac ? '' : 'disabled'}>⚡ Разбудить</button>
              <button type="button" class="btn btn-secondary btn-sm" data-wol-act="detect" data-id="${escapeHtml(s.id)}">Определить</button>
              <button type="button" class="btn btn-ghost btn-sm" data-wol-act="edit" data-id="${escapeHtml(s.id)}">Изменить</button>
            </div>
          </div>`;
        })
        .join('');
    }
  }
}

async function autoDetectAndSaveMac(silent = true, targetTabId = state.activeDeviceTabId) {
  if (!state.wolAutoDetect) return;
  const tab = getDeviceTab(targetTabId);
  if (!tab || !tab.connected) return;
  if (tab.mac) return;
  const srv = state.servers.find((s) => s.id === tab.serverId);
  if (srv?.mac) {
    tab.mac = srv.mac;
    return;
  }
  try {
    const res = await api('/api/wol/detect', {
      sessionId: targetTabId,
      method: 'POST',
      body: JSON.stringify({
        serverId: tab.serverId || undefined,
        host: tab.host,
        port: tab.port,
        username: tab.username,
        save: true,
      }),
    });
    if (!res.mac) return;
    tab.mac = res.mac;
    if (state.activeDeviceTabId === targetTabId) state.mac = res.mac;
    if (Array.isArray(res.items)) state.servers = res.items;
    updateConnectionUI();
    renderWolView();
    toast(res.saved ? `MAC-адрес определён и сохранён: ${res.mac}` : `MAC-адрес определён: ${res.mac}`);
  } catch (err) {
    if (!silent) toast(err.message, 'err');
  }
}

async function detectMacForServer(serverObj, targetSessionId) {
  const srv = serverObj || state.servers.find((s) => s.id === state.activeServerId) || null;
  const matchingTab = srv
    ? state.deviceTabs.find((t) => t.serverId === srv.id || (t.host === srv.host && Number(t.port) === Number(srv.port) && t.username === srv.username))
    : getDeviceTab(state.activeDeviceTabId);
  const sessId = targetSessionId || matchingTab?.id || state.activeDeviceTabId;
  const host = srv?.host || matchingTab?.host || state.host;
  const port = Number(srv?.port || matchingTab?.port || state.port || 22);
  const username = srv?.username || matchingTab?.username || state.username;

  const res = await api('/api/wol/detect', {
    sessionId: sessId,
    method: 'POST',
    body: JSON.stringify({
      serverId: srv?.id || undefined,
      host,
      port,
      username,
      save: Boolean(srv?.id),
    }),
  });
  if (res.mac) {
    if (Array.isArray(res.items)) state.servers = res.items;
    if (matchingTab) matchingTab.mac = res.mac;
    if (state.activeDeviceTabId === sessId) state.mac = res.mac;
    updateConnectionUI();
    renderWolView();
  }
  return res;
}

async function wakeServer({ mac, serverId, broadcast, port } = {}) {
  try {
    const res = await api('/api/wol/wake', {
      method: 'POST',
      body: JSON.stringify({
        mac: mac || '',
        serverId: serverId || undefined,
        broadcast: broadcast || '',
        port: Number(port) || 0,
      }),
    });
    const viaTxt = res.via === 'wemos'
      ? `через Wemos ${res.deviceIp}`
      : (res.wemosFallback ? 'локально (резерв)' : 'локально');
    toast(`WoL-пакет отправлен ${viaTxt} на ${res.mac} (${res.sentCount} шт.)`);
  } catch (err) {
    toast(err.message, 'err');
  }
}

$('#btnWolDevProbe')?.addEventListener('click', () => probeWolDevice({ silent: false, useForm: true }));

$('#wolDeviceForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  state.wolDevice = readWolDeviceForm();
  await saveAppSettings();
  toast('Настройки Wemos сохранены');
  if (state.wolDevice.ip1 || state.wolDevice.ip2) {
    probeWolDevice({ silent: true, useForm: false });
  }
});

$('#wolDevEnabled')?.addEventListener('change', async () => {
  state.wolDevice = readWolDeviceForm();
  await saveAppSettings();
  renderWolDeviceCard();
});

$('#wolModeSwitch')?.addEventListener('click', (e) => {
  const pill = e.target.closest('.pill[data-wol-mode]');
  if (!pill) return;
  state.wolAutoDetect = pill.dataset.wolMode === 'auto';
  saveAppSettings();
  renderWolView();
  toast(state.wolAutoDetect ? 'Режим WoL: автоматическое определение MAC' : 'Режим WoL: ручной ввод MAC');
  if (state.wolAutoDetect && state.connected) {
    autoDetectAndSaveMac(true, state.activeDeviceTabId);
  }
});

$('#wolServerSelect')?.addEventListener('change', (e) => {
  const id = e.target.value;
  const srv = state.servers.find((s) => s.id === id);
  $('#wolMacInput').value = srv?.mac || '';
  $('#btnWolSaveMac').disabled = !srv;
});

$('#btnWolDetectForSelected')?.addEventListener('click', async () => {
  const btn = $('#btnWolDetectForSelected');
  btn.disabled = true;
  btn.textContent = '...';
  try {
    const selId = $('#wolServerSelect').value;
    const srv = selId && selId !== '__custom__' ? state.servers.find((s) => s.id === selId) : null;
    const res = await detectMacForServer(srv);
    if (res.mac) {
      $('#wolMacInput').value = res.mac;
      toast(res.saved ? `MAC определён и сохранён: ${res.mac}` : `MAC определён: ${res.mac}`);
    }
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Определить MAC';
  }
});

$('#btnWolSaveMac')?.addEventListener('click', async () => {
  const selId = $('#wolServerSelect').value;
  const srv = state.servers.find((s) => s.id === selId);
  if (!srv) return toast('Выберите сервер из списка', 'err');
  const mac = $('#wolMacInput').value.trim();
  try {
    const res = await api('/api/servers', {
      method: 'POST',
      body: JSON.stringify({
        id: srv.id,
        name: srv.name,
        host: srv.host,
        host2: srv.host2 || '',
        port: srv.port,
        username: srv.username,
        mac,
        setActive: false,
      }),
    });
    state.servers = res.items || [];
    for (const t of state.deviceTabs) {
      if (t.serverId === srv.id) t.mac = res.item?.mac || '';
    }
    if (state.activeServerId === srv.id) state.mac = res.item?.mac || '';
    updateConnectionUI();
    renderWolView();
    toast(res.item?.mac ? `MAC сохранён: ${res.item.mac}` : 'MAC-адрес очищен');
  } catch (err) {
    toast(err.message, 'err');
  }
});

$('#wolManualForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const selId = $('#wolServerSelect').value;
  await wakeServer({
    mac: $('#wolMacInput').value.trim(),
    serverId: selId && selId !== '__custom__' ? selId : undefined,
    broadcast: $('#wolBroadcastInput').value.trim(),
    port: Number($('#wolPortInput').value) || 9,
  });
});

$('#wolServersList')?.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-wol-act]');
  if (!btn) return;
  const act = btn.dataset.wolAct;
  const id = btn.dataset.id;
  const srv = state.servers.find((s) => s.id === id);
  if (!srv) return;
  if (act === 'wake') {
    await wakeServer({ mac: srv.mac, serverId: srv.id });
  } else if (act === 'detect') {
    btn.disabled = true;
    try {
      const res = await detectMacForServer(srv);
      if (res.mac) {
        if ($('#wolServerSelect')?.value === srv.id) $('#wolMacInput').value = res.mac;
        toast(`MAC для ${srv.name}: ${res.mac}`);
      }
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  } else if (act === 'edit') {
    if ($('#wolServerSelect')) {
      $('#wolServerSelect').value = srv.id;
      $('#wolMacInput').value = srv.mac || '';
      $('#btnWolSaveMac').disabled = false;
      $('#wolMacInput').focus();
    }
  }
});

$('#btnWakeServer').addEventListener('click', () => {
  wakeServer({
    mac: getActiveServerMac(),
    serverId: state.activeServerId || undefined,
  });
});

$('#btnDeleteSavedServer').addEventListener('click', async () => {
  const id = $('#savedServersSelect').value;
  if (!id || !confirm('Удалить этот сервер из списка?')) return;
  try {
    const res = await api(`/api/servers/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.servers = res.items || [];
    state.activeServerId = res.activeId;
    renderSavedServers();
    fillServerForm(state.servers.find((s) => s.id === state.activeServerId) || null);
    toast('Сервер удалён');
  } catch (err) {
    toast(err.message, 'err');
  }
});

$('#connectForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = $('#connectError');
  errBox.classList.add('hidden');
  const btn = $('#btnDoConnect');
  btn.disabled = true;
  btn.textContent = 'Подключение...';
  const targetTabId = state.activeDeviceTabId;
  const tab = getDeviceTab(targetTabId);
  if (tab) {
    tab.connecting = true;
    renderDeviceTabs();
  }
  try {
    const inputHost = $('#inpHost').value.trim();
    const inputHost2 = $('#inpHost2').value.trim();
    const inputPort = Number($('#inpPort').value) || 22;
    const inputUser = $('#inpUser').value.trim();
    const inputPass = $('#inpPass').value;
    const selectedServerId = $('#savedServersSelect').value || tab?.serverId || undefined;
    const doConnect = (trustOpts = {}) => api('/api/connect', {
      sessionId: targetTabId,
      method: 'POST',
      body: JSON.stringify({
        serverId: selectedServerId,
        host: inputHost,
        host2: inputHost2,
        port: inputPort,
        username: inputUser,
        password: inputPass,
        forceReconnect: true,
        ...trustOpts,
      }),
    });
    let res;
    try {
      res = await doConnect();
    } catch (hkErr) {
      if ((hkErr.code === 'HOST_KEY_UNTRUSTED' || hkErr.code === 'HOST_KEY_MISMATCH') && hkErr.hostKey) {
        const decision = await promptHostKeyTrust(hkErr.hostKey);
        if (!decision.trusted) throw hkErr;
        res = await doConnect({
          trustHostKey: true,
          replaceHostKey: decision.replace,
          expectedFingerprint: hkErr.hostKey.fingerprint,
        });
      } else {
        throw hkErr;
      }
    }
    if (tab) {
      tab.connecting = false;
      tab.connected = res.connected;
      tab.host = res.primaryHost || inputHost;
      tab.host2 = res.host2 !== undefined ? res.host2 : inputHost2;
      tab.activeHost = res.host || tab.host;
      tab.port = res.port;
      tab.username = res.username;
      tab.title = $('#inpServerName').value.trim() || `${res.username}@${tab.host}`;
    }
    if (state.activeDeviceTabId === targetTabId) {
      state.connected = res.connected;
      state.demoMode = false;
      state.host = res.host || inputHost;
      state.host2 = res.host2 !== undefined ? res.host2 : inputHost2;
      state.port = res.port;
      state.username = res.username;
      syncActiveDeviceTab({
        name: $('#inpServerName').value.trim() || `${res.username}@${res.primaryHost || inputHost}`,
        host: res.primaryHost || inputHost,
        host2: state.host2,
        activeHost: res.host || inputHost,
        port: res.port,
        username: res.username,
      });
      $('#connectModal').classList.add('hidden');
      updateConnectionUI();
      startLivePolling();
    }
    renderDeviceTabs();
    renderWolView();
    toast(`Подключено к ${res.username}@${res.host}`);
    await refreshAll(targetTabId);
    autoDetectAndSaveMac(true, targetTabId);
  } catch (err) {
    if (tab) {
      tab.connecting = false;
      renderDeviceTabs();
    }
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Подключиться';
  }
});

$('#btnDisconnect').addEventListener('click', async () => {
  const targetTabId = state.activeDeviceTabId;
  await api('/api/disconnect', { sessionId: targetTabId, method: 'POST' });
  markDisconnected('', targetTabId);
  $('#connectModal').classList.add('hidden');
  toast('SSH отключен');
});

$('#btnInstallSshKey').addEventListener('click', async () => {
  const errBox = $('#connectError');
  errBox.classList.add('hidden');
  const btn = $('#btnInstallSshKey');
  btn.disabled = true;
  btn.textContent = 'Установка...';
  const targetTabId = state.activeDeviceTabId;
  const tab = getDeviceTab(targetTabId);
  try {
    const inputHost = $('#inpHost').value.trim();
    const inputHost2 = $('#inpHost2').value.trim();
    const inputPort = Number($('#inpPort').value) || 22;
    const inputUser = $('#inpUser').value.trim();
    const inputPass = $('#inpPass').value;
    const selectedServerId = $('#savedServersSelect').value || tab?.serverId || undefined;
    const doSetup = (trustOpts = {}) => api('/api/setup-ssh-key', {
      sessionId: targetTabId,
      method: 'POST',
      body: JSON.stringify({
        serverId: selectedServerId,
        host: inputHost,
        host2: inputHost2,
        port: inputPort,
        username: inputUser,
        password: inputPass,
        ...trustOpts,
      }),
    });
    let res;
    try {
      res = await doSetup();
    } catch (hkErr) {
      if ((hkErr.code === 'HOST_KEY_UNTRUSTED' || hkErr.code === 'HOST_KEY_MISMATCH') && hkErr.hostKey) {
        const decision = await promptHostKeyTrust(hkErr.hostKey);
        if (!decision.trusted) throw hkErr;
        res = await doSetup({
          trustHostKey: true,
          replaceHostKey: decision.replace,
          expectedFingerprint: hkErr.hostKey.fingerprint,
        });
      } else {
        throw hkErr;
      }
    }
    if (tab) {
      tab.connected = res.connected;
      tab.host = res.primaryHost || inputHost;
      tab.host2 = res.host2 !== undefined ? res.host2 : inputHost2;
      tab.activeHost = res.host || tab.host;
      tab.port = res.port;
      tab.username = res.username;
    }
    if (state.activeDeviceTabId === targetTabId) {
      state.connected = res.connected;
      state.host = res.host || inputHost;
      state.host2 = res.host2 !== undefined ? res.host2 : inputHost2;
      state.port = res.port;
      state.username = res.username;
      state.availableKeys = res.availableKeys || [];
      $('#keyHint').textContent = `Ключ установлен! Найдены: ${state.availableKeys.join(', ')}`;
      $('#connectModal').classList.add('hidden');
      updateConnectionUI();
      startLivePolling();
    }
    renderDeviceTabs();
    renderWolView();
    toast('SSH-ключ установлен!');
    await refreshAll(targetTabId);
    autoDetectAndSaveMac(true, targetTabId);
  } catch (err) {
    errBox.textContent = err.message;
    errBox.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Установить ключ';
  }
});

// --- SFTP File Manager ---
function formatBytes(b) {
  const num = Number(b);
  if (!Number.isFinite(num) || num < 0) return '—';
  if (num < 1024) return `${Math.round(num)} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  if (num < 1024 * 1024 * 1024 * 1024) return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  return `${(num / (1024 * 1024 * 1024 * 1024)).toFixed(2)} TB`;
}

async function loadSftpDirSizes(dirPath, items, targetTabId) {
  const tab = getDeviceTab(targetTabId);
  if (!tab || !tab.connected) return;
  const dirs = (items || []).filter((i) => i.type === 'dir');
  if (dirs.length === 0) return;

  tab.sftpSizeReqId = (tab.sftpSizeReqId || 0) + 1;
  const reqId = tab.sftpSizeReqId;
  for (const d of dirs) d.dirSizeLoading = true;
  if (state.activeDeviceTabId === targetTabId) renderSftp();

  try {
    const res = await api('/api/sftp/dir-sizes', {
      method: 'POST',
      sessionId: targetTabId,
      body: JSON.stringify({ path: dirPath, names: dirs.map((d) => d.name) }),
    });
    if (tab.sftpPath !== dirPath || tab.sftpSizeReqId !== reqId) return;
    const sizes = res.sizes || {};
    for (const d of dirs) {
      d.dirSizeLoading = false;
      if (typeof sizes[d.name] === 'number' && Number.isFinite(sizes[d.name])) {
        d.dirSize = sizes[d.name];
      }
    }
    if (state.activeDeviceTabId === targetTabId) renderSftp();
  } catch (_) {
    if (tab.sftpPath !== dirPath || tab.sftpSizeReqId !== reqId) return;
    for (const d of dirs) d.dirSizeLoading = false;
    if (state.activeDeviceTabId === targetTabId) renderSftp();
  }
}

async function loadSftpDir(dirPath, targetTabId) {
  if (typeof targetTabId !== 'string' || !targetTabId) targetTabId = state.activeDeviceTabId;
  const tab = getDeviceTab(targetTabId);
  if (!tab || !tab.connected) return;
  try {
    const res = await api(`/api/sftp/list?path=${encodeURIComponent(dirPath || '')}`, { sessionId: targetTabId });
    tab.sftpPath = res.path;
    tab.sftpItems = res.items || [];
    if (state.activeDeviceTabId === targetTabId) {
      state.sftpPath = tab.sftpPath;
      state.sftpItems = tab.sftpItems;
      $('#sftpPathInput').value = state.sftpPath;
      renderSftp();
    }
    loadSftpDirSizes(tab.sftpPath, tab.sftpItems, targetTabId);
  } catch (err) {
    if (state.activeDeviceTabId === targetTabId && err.code !== 'NOT_CONNECTED') {
      toast(err.message, 'err');
    }
  }
}

function downloadSftpDirectory(dirPath) {
  if (!state.connected) {
    toast('Сначала подключитесь по SSH к серверу', 'err');
    return;
  }
  const clean = String(dirPath || '').trim() || '/';
  const sid = state.activeDeviceTabId || 'default';
  toast('Подготовка архива папки...');
  if (window.AndroidBridge?.downloadSftpDir) {
    window.AndroidBridge.downloadSftpDir(clean, sid);
  } else {
    location.href = `/api/sftp/download-dir?path=${encodeURIComponent(clean)}&sessionId=${encodeURIComponent(sid)}&token=${encodeURIComponent(getPanelToken())}`;
  }
}

function renderSftp() {
  const tbody = $('#sftpTableBody');
  if (state.sftpItems.length === 0) {
    tbody.innerHTML = '<div class="panel empty-state">Папка пуста</div>';
    return;
  }
  tbody.innerHTML = state.sftpItems
    .map((item) => {
      const fullPath = (state.sftpPath === '/' ? '' : state.sftpPath) + '/' + item.name;
      const isDir = item.type === 'dir';
      return `
      <div class="item-card sftp-card">
        <div class="item-card-head">
          <div class="item-card-main">
            ${
              isDir
                ? `<button type="button" class="btn-link mono item-title wrap-anywhere" data-sftp-action="dir" data-path="${escapeHtml(fullPath)}">📁 ${escapeHtml(item.name)}</button>`
                : `<div class="item-title mono wrap-anywhere">📄 ${escapeHtml(item.name)}</div>`
            }
          </div>
          <span class="badge mono">${isDir ? (typeof item.dirSize === 'number' ? formatBytes(item.dirSize) : (item.dirSizeLoading ? 'папка · ...' : 'папка')) : formatBytes(item.size)}</span>
        </div>
        <div class="item-actions">
          ${
            isDir
              ? `<button type="button" class="btn btn-secondary btn-sm" data-sftp-action="dir" data-path="${escapeHtml(fullPath)}">Открыть</button>
                 <button type="button" class="btn btn-ghost btn-sm" data-sftp-action="download-dir" data-path="${escapeHtml(fullPath)}">Скачать</button>`
              : `<button type="button" class="btn btn-secondary btn-sm" data-sftp-action="edit" data-path="${escapeHtml(fullPath)}">Редактор</button>
                 <button type="button" class="btn btn-ghost btn-sm" data-sftp-action="download" data-path="${escapeHtml(fullPath)}">Скачать</button>`
          }
          <button type="button" class="btn btn-danger btn-sm" data-sftp-action="delete" data-path="${escapeHtml(fullPath)}" data-type="${escapeHtml(item.type)}" data-name="${escapeHtml(item.name)}">Удалить</button>
        </div>
      </div>`;
    })
    .join('');
}

$('#sftpTableBody').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-sftp-action]');
  if (!btn) return;
  const action = btn.dataset.sftpAction;
  const path = btn.dataset.path;
  if (action === 'dir') loadSftpDir(path);
  else if (action === 'edit') openSftpFile(path);
  else if (action === 'download-dir') downloadSftpDirectory(path);
  else if (action === 'download') {
    if (window.AndroidBridge?.downloadSftp) {
      window.AndroidBridge.downloadSftp(path, state.activeDeviceTabId || 'default');
    } else {
      location.href = `/api/sftp/download?path=${encodeURIComponent(path)}&sessionId=${encodeURIComponent(state.activeDeviceTabId || 'default')}&token=${encodeURIComponent(getPanelToken())}`;
    }
  } else if (action === 'delete') deleteSftpItem(path, btn.dataset.type, btn.dataset.name);
});

async function openSftpFile(filePath) {
  try {
    const res = await api(`/api/sftp/read?path=${encodeURIComponent(filePath)}`);
    state.editingFilePath = res.path;
    $('#editorTitle').textContent = res.path.split('/').pop();
    $('#editorPath').textContent = res.path;
    $('#editorContent').value = res.content;
    $('#editorDrawer').classList.remove('hidden');
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function deleteSftpItem(targetPath, type, name) {
  if (!confirm(`Удалить ${type === 'dir' ? 'папку' : 'файл'} "${name}"?`)) return;
  try {
    await api('/api/sftp/delete', { method: 'POST', body: JSON.stringify({ path: targetPath, type }) });
    toast('Удалено');
    await loadSftpDir(state.sftpPath);
  } catch (err) {
    toast(err.message, 'err');
  }
}

$('#btnSaveFile').addEventListener('click', async () => {
  if (!state.editingFilePath) return;
  try {
    await api('/api/sftp/write', { method: 'POST', body: JSON.stringify({ path: state.editingFilePath, content: $('#editorContent').value }) });
    toast('Файл сохранён');
  } catch (err) {
    toast(err.message, 'err');
  }
});

$('#btnCloseEditor').addEventListener('click', () => $('#editorDrawer').classList.add('hidden'));
$('#btnSftpGo').addEventListener('click', () => loadSftpDir($('#sftpPathInput').value.trim()));
$('#btnSftpRefresh').addEventListener('click', () => loadSftpDir(state.sftpPath));
$('#btnSftpDownloadCurrent').addEventListener('click', () => downloadSftpDirectory(state.sftpPath || '/'));
$('#btnSftpUp').addEventListener('click', () => {
  const parts = state.sftpPath.split('/').filter(Boolean);
  parts.pop();
  loadSftpDir('/' + parts.join('/'));
});
$('#btnSftpNewFolder').addEventListener('click', async () => {
  const name = prompt('Имя новой папки:');
  if (!name) return;
  const newPath = (state.sftpPath === '/' ? '' : state.sftpPath) + '/' + name.trim();
  try {
    await api('/api/sftp/mkdir', { method: 'POST', body: JSON.stringify({ path: newPath }) });
    toast('Папка создана');
    await loadSftpDir(state.sftpPath);
  } catch (err) {
    toast(err.message, 'err');
  }
});
$$('.sftp-bm').forEach((btn) => btn.addEventListener('click', () => loadSftpDir(btn.dataset.path)));

// --- Systemd Services ---
async function loadServices(targetTabId) {
  if (typeof targetTabId !== 'string' || !targetTabId) targetTabId = state.activeDeviceTabId;
  const tab = getDeviceTab(targetTabId);
  if (!tab || !tab.connected) return;
  try {
    const res = await api('/api/services', { sessionId: targetTabId });
    tab.services = res.services || [];
    if (state.activeDeviceTabId === targetTabId) {
      state.services = tab.services;
      renderServices();
    }
  } catch (err) {
    if (state.activeDeviceTabId === targetTabId && err.code !== 'NOT_CONNECTED') {
      toast(err.message, 'err');
    }
  }
}

function renderServices() {
  const q = $('#servicesSearch').value.trim().toLowerCase();
  const filtered = state.services.filter((s) => {
    if (state.servicesFilter === 'active' && s.active !== 'active') return false;
    if (state.servicesFilter === 'failed' && s.active !== 'failed') return false;
    if (!q) return true;
    return s.unit.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
  });

  const tbody = $('#servicesTableBody');
  if (filtered.length === 0) {
    tbody.innerHTML = '<div class="panel empty-state">Службы не найдены</div>';
    return;
  }
  tbody.innerHTML = filtered
    .map((s) => {
      const isOk = s.active === 'active';
      const isFail = s.active === 'failed';
      return `
      <div class="item-card">
        <div class="item-card-head">
          <div class="item-card-main">
            <div class="item-title mono">${escapeHtml(s.unit)}</div>
          </div>
          <span class="badge ${isOk ? 'badge-ok' : isFail ? 'badge-bad' : ''}">${escapeHtml(s.active)} (${escapeHtml(s.sub)})</span>
        </div>
        ${s.description ? `<div class="c-desc">${escapeHtml(s.description)}</div>` : ''}
        <div class="item-actions">
          ${
            isOk
              ? `<button type="button" class="btn btn-secondary btn-sm" data-svc-action="restart" data-unit="${escapeHtml(s.unit)}">Рестарт</button>
                 <button type="button" class="btn btn-ghost btn-sm" data-svc-action="stop" data-unit="${escapeHtml(s.unit)}">Стоп</button>`
              : `<button type="button" class="btn btn-primary btn-sm" data-svc-action="start" data-unit="${escapeHtml(s.unit)}">Старт</button>`
          }
        </div>
      </div>`;
    })
    .join('');
}

$('#servicesTableBody').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-svc-action]');
  if (!btn) return;
  const unit = btn.dataset.unit;
  const action = btn.dataset.svcAction;
  try {
    await api(`/api/services/${encodeURIComponent(unit)}/${action}`, { method: 'POST' });
    toast(`Служба ${unit}: ${action}`);
    await loadServices();
  } catch (err) {
    toast(err.message, 'err');
  }
});

$('#servicesSearch').addEventListener('input', renderServices);
$('#btnServicesRefresh').addEventListener('click', loadServices);
$('#servicesFilter').addEventListener('click', (e) => {
  const pill = e.target.closest('.pill');
  if (!pill) return;
  $$('#servicesFilter .pill').forEach((p) => p.classList.remove('active'));
  pill.classList.add('active');
  state.servicesFilter = pill.dataset.sfilter;
  renderServices();
});

$('#btnAlertBadge').addEventListener('click', () => {
  toast($('#btnAlertBadge').title || 'Нет предупреждений', 'err');
});

$('#setDemoMode').addEventListener('change', (e) => {
  state.demoMode = e.target.checked;
  updateConnectionUI();
  if (state.demoMode) {
    startLivePolling();
    refreshAll();
    toast('Включён демо-режим');
  } else {
    stopLivePolling();
  }
});

$('#btnLiveToggle').addEventListener('click', () => {
  state.livePolling = !state.livePolling;
  updateLiveButton();
  if (state.livePolling && (state.connected || state.demoMode)) startLivePolling();
});

$('#btnRefresh').addEventListener('click', refreshAll);

// --- Passwords Vault ---
function populateSiteSelect() {
  const sel = $('#passSiteSelect');
  const current = sel.value;
  const opts = state.sites.map(
    (s) => `<option value="${escapeHtml(s.url)}" data-name="${escapeHtml(s.name)}">${escapeHtml(s.name)} (${escapeHtml(s.url)})</option>`
  );
  opts.push('<option value="__custom__">Другой сайт / указать вручную...</option>');
  sel.innerHTML = opts.join('');
  if (current && [...sel.options].some((o) => o.value === current)) sel.value = current;
  $('#passCustomSiteWrap').classList.toggle('hidden', sel.value !== '__custom__');
}

$('#passSiteSelect').addEventListener('change', (e) => {
  $('#passCustomSiteWrap').classList.toggle('hidden', e.target.value !== '__custom__');
});

$('#btnGenPass').addEventListener('click', () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*_-';
  const arr = new Uint32Array(16);
  crypto.getRandomValues(arr);
  $('#passPassword').value = [...arr].map((n) => chars[n % chars.length]).join('');
});

async function fetchPasswords() {
  try {
    const res = await api('/api/passwords');
    state.passwords = res.items || [];
    renderPasswords();
  } catch (_) {}
}

function renderPasswords() {
  $('#navPassCount').textContent = state.passwords.length;
  const q = $('#passSearch').value.trim().toLowerCase();
  const filtered = state.passwords.filter((p) => {
    if (!q) return true;
    return (
      p.siteName.toLowerCase().includes(q) ||
      p.siteUrl.toLowerCase().includes(q) ||
      p.username.toLowerCase().includes(q) ||
      (p.note || '').toLowerCase().includes(q)
    );
  });

  const tbody = $('#passTableBody');
  if (filtered.length === 0) {
    tbody.innerHTML = '<div class="panel empty-state">Сохранённых паролей не найдено</div>';
    return;
  }

  tbody.innerHTML = filtered
    .map((p) => {
      const shown = state.revealedPasswords.has(p.id);
      return `
      <div class="item-card pass-card">
        <div class="item-card-head">
          <div class="item-card-main">
            <div class="item-title">${escapeHtml(p.siteName)}</div>
            ${p.siteUrl ? `<a class="site-url mono" href="${escapeHtml(p.siteUrl)}" target="_blank" rel="noopener">${escapeHtml(p.siteUrl)}</a>` : ''}
          </div>
          <button type="button" class="btn btn-danger btn-sm" data-pass-action="delete" data-id="${escapeHtml(p.id)}">Удалить</button>
        </div>
        <div class="pass-cred-row">
          <span class="pass-cred-label">Логин</span>
          <span class="pass-val mono">${escapeHtml(p.username)}</span>
          <div class="pass-cred-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-pass-action="copy-user" data-id="${escapeHtml(p.id)}">Копир.</button>
          </div>
        </div>
        <div class="pass-cred-row">
          <span class="pass-cred-label">Пароль</span>
          <span class="pass-val mono">${shown ? escapeHtml(state.revealedPasswords.get(p.id)) : '••••••••'}</span>
          <div class="pass-cred-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-pass-action="toggle" data-id="${escapeHtml(p.id)}">${shown ? 'Скрыть' : 'Показ.'}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-pass-action="copy-pass" data-id="${escapeHtml(p.id)}">Копир.</button>
          </div>
        </div>
        ${p.note ? `<div class="c-desc">${escapeHtml(p.note)}</div>` : ''}
      </div>`;
    })
    .join('');
}

$('#passTableBody').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-pass-action]');
  if (!btn) return;
  const id = btn.dataset.id;
  const action = btn.dataset.passAction;
  const entry = state.passwords.find((x) => x.id === id);
  if (action === 'copy-user' && entry) copyText(entry.username);
  else if (action === 'toggle') {
    if (state.revealedPasswords.has(id)) {
      state.revealedPasswords.delete(id);
      renderPasswords();
    } else {
      try {
        const res = await api(`/api/passwords/${encodeURIComponent(id)}/reveal`, { method: 'POST' });
        state.revealedPasswords.set(id, res.password || '');
        renderPasswords();
      } catch (err) {
        toast(err.message, 'err');
      }
    }
  } else if (action === 'copy-pass' && entry) {
    try {
      const secret = state.revealedPasswords.has(id)
        ? state.revealedPasswords.get(id)
        : (await api(`/api/passwords/${encodeURIComponent(id)}/reveal`, { method: 'POST' })).password;
      copyText(secret);
    } catch (err) {
      toast(err.message, 'err');
    }
  } else if (action === 'delete') {
    if (!confirm('Удалить эту запись пароля?')) return;
    try {
      await api(`/api/passwords/${encodeURIComponent(id)}`, { method: 'DELETE' });
      state.revealedPasswords.delete(id);
      state.passwords = state.passwords.filter((p) => p.id !== id);
      renderPasswords();
      toast('Запись удалена');
    } catch (err) {
      toast(err.message, 'err');
    }
  }
});

$('#passSearch').addEventListener('input', renderPasswords);

$('#btnExportPass').addEventListener('click', async () => {
  if (!confirm('Экспортировать все пароли в открытый JSON-файл?')) return;
  try {
    const res = await api('/api/passwords/export', { method: 'POST' });
    saveFileNativeOrBlob(`terminator-passwords-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(res.items || [], null, 2));
    toast('Пароли экспортированы');
  } catch (err) {
    toast(err.message, 'err');
  }
});
$('#btnImportPass').addEventListener('click', () => $('#inpImportPass').click());
$('#inpImportPass').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const items = Array.isArray(parsed) ? parsed : parsed.items;
    const res = await api('/api/passwords/import', { method: 'POST', body: JSON.stringify({ items }) });
    state.passwords = res.items || [];
    renderPasswords();
    toast(`Импортировано: ${res.added}`);
  } catch (err) {
    toast(`Ошибка импорта: ${err.message}`, 'err');
  }
});

$('#btnExportServers').addEventListener('click', () => {
  saveFileNativeOrBlob(`terminator-servers-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(state.servers, null, 2));
  toast('Серверы экспортированы');
});
$('#btnImportServers').addEventListener('click', () => $('#inpImportServers').click());
$('#inpImportServers').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const items = Array.isArray(parsed) ? parsed : parsed.items;
    const res = await api('/api/servers/import', { method: 'POST', body: JSON.stringify({ items }) });
    state.servers = res.items || [];
    state.activeServerId = res.activeId;
    renderSavedServers();
    toast(`Импортировано серверов: ${res.added}`);
  } catch (err) {
    toast(`Ошибка импорта: ${err.message}`, 'err');
  }
});

$('#passForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const sel = $('#passSiteSelect');
  let siteName = '';
  let siteUrl = '';
  if (sel.value === '__custom__') {
    const val = $('#passCustomSite').value.trim();
    if (!val) return toast('Укажите название или URL сайта', 'err');
    siteName = val.replace(/^https?:\/\//, '');
    siteUrl = /^https?:\/\//.test(val) ? val : '';
  } else {
    const opt = sel.options[sel.selectedIndex];
    siteUrl = sel.value;
    siteName = opt?.dataset?.name || siteUrl;
  }
  try {
    const res = await api('/api/passwords', {
      method: 'POST',
      body: JSON.stringify({
        siteName,
        siteUrl,
        username: $('#passUsername').value.trim(),
        password: $('#passPassword').value,
        note: $('#passNote').value.trim(),
      }),
    });
    state.passwords.unshift(res.item);
    $('#passUsername').value = '';
    $('#passPassword').value = '';
    $('#passNote').value = '';
    renderPasswords();
    toast('Пароль сохранён');
  } catch (err) {
    toast(err.message, 'err');
  }
});

// --- Appearance & Settings ---
function applyAppearance() {
  document.documentElement.setAttribute('data-theme', state.theme);
  document.documentElement.style.setProperty('--accent-amber', state.accentColor);
  $('#setTheme').value = state.theme;
  $('#setAccentCustom').value = state.accentColor;
  $('#setPollInterval').value = String(state.pollIntervalMs);
  $('#setAutoConnect').checked = state.autoConnect;
  $$('#accentSwatches .swatch').forEach((sw) => {
    sw.classList.toggle('active', sw.dataset.color.toLowerCase() === state.accentColor.toLowerCase());
  });
  if (window.AndroidBridge?.setTheme) {
    window.AndroidBridge.setTheme(state.theme);
  }
}

$('#setTheme').addEventListener('change', (e) => {
  state.theme = e.target.value;
  saveAppSettings();
  applyAppearance();
});
$('#accentSwatches').addEventListener('click', (e) => {
  const sw = e.target.closest('.swatch');
  if (!sw) return;
  state.accentColor = sw.dataset.color;
  saveAppSettings();
  applyAppearance();
});
$('#setAccentCustom').addEventListener('input', (e) => {
  state.accentColor = e.target.value;
  saveAppSettings();
  applyAppearance();
});
$('#setPollInterval').addEventListener('change', (e) => {
  state.pollIntervalMs = Number(e.target.value) || 2000;
  saveAppSettings();
  if (state.connected || state.demoMode) startLivePolling();
  toast(`Интервал обновления: ${state.pollIntervalMs / 1000} сек`);
});
$('#setAutoConnect').addEventListener('change', (e) => {
  state.autoConnect = e.target.checked;
  saveAppSettings();
});
$('#btnResetSettings').addEventListener('click', () => {
  state.theme = 'dark';
  state.accentColor = '#F59E0B';
  state.pollIntervalMs = 2000;
  state.autoConnect = true;
  state.wolAutoDetect = true;
  saveAppSettings();
  applyAppearance();
  renderWolView();
  toast('Настройки сброшены');
});

// --- Diagnostics ---
function setDiagChip(id, text, level = '') {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  el.className = `diag-chip-val mono${level ? ' ' + level : ''}`;
}

function formatDiagnosticsText(d) {
  const lines = [];
  const gh = d.network?.github || {};
  const ping = d.ssh?.ping || {};

  lines.push('=== TERMINATOR PANEL ANDROID DIAGNOSTICS ===');
  lines.push(`Сформирован: ${d.generatedAt}`);
  lines.push('');
  lines.push('[Приложение]');
  lines.push(`Версия: v${d.app?.version || '1.1.1'} (${d.app?.runtimeMode || 'android'})`);
  lines.push(`Папка данных: ${d.app?.dataDir || '?'}`);
  lines.push(`Локальный порт: ${d.app?.port || '?'} | Аптайм: ${d.app?.uptimeSec ?? 0} сек | JVM RAM: ${d.app?.usedMemMb ?? 0}/${d.app?.maxMemMb ?? 0} MB`);
  lines.push('');
  lines.push('[Устройство Android]');
  lines.push(`Система: ${d.system?.platform || '?'}`);
  lines.push(`Устройство: ${d.system?.device || '?'} (${d.system?.abi || '?'})`);
  lines.push(`Часовой пояс: ${d.system?.timezone || '?'}`);
  lines.push(`SSH-ключи: ${(d.system?.availableKeys || []).join(', ') || 'не найдены'}`);
  lines.push('');
  lines.push('[Сеть и GitHub API]');
  lines.push(`GitHub API: ${gh.ok ? `OK (${gh.status}, ${gh.latencyMs}ms, latest=${gh.latestTag || '—'})` : `FAIL (${gh.error || gh.status || 'err'}, ${gh.latencyMs ?? 0}ms)`}`);
  lines.push('');
  lines.push('[SSH и сессии]');
  lines.push(`Активная вкладка: ${d.ssh?.currentSessionId || 'default'} | Подключён: ${d.ssh?.connected ? 'да' : 'нет'} | Цель: ${d.ssh?.target || '—'}`);
  if (ping.skipped) lines.push('SSH-пинг: пропущен (нет подключения)');
  else lines.push(`SSH-пинг: ${ping.ok ? `OK (${ping.latencyMs}ms)` : `FAIL (${ping.error || 'err'}, ${ping.latencyMs ?? 0}ms)`}`);
  if (d.ssh?.lastError) lines.push(`Последняя ошибка SSH: ${d.ssh.lastError}`);
  if (d.ssh?.staticInfo) {
    const si = d.ssh.staticInfo;
    lines.push(`Сервер: ${si.hostname} | ${si.os} (${si.kernel}) | Docker: ${si.dockerAvailable ? si.dockerVersion : 'нет'}`);
  }
  lines.push(`Вкладок устройств: ${state.deviceTabs.length} | Серверов: ${d.counts?.savedServers ?? 0} | Паролей: ${d.counts?.savedPasswords ?? 0}`);
  lines.push('');
  lines.push(`[Логи ядра (${(d.logs || []).length})]`);
  if ((d.logs || []).length === 0) lines.push('  (пусто)');
  else for (const l of d.logs) lines.push(`  [${l.ts}] [${l.level.toUpperCase()}] [${l.source}] ${l.message}`);
  lines.push('');
  lines.push(`[Ошибки интерфейса (${state.clientErrors.length})]`);
  if (state.clientErrors.length === 0) lines.push('  (ошибок не зафиксировано)');
  else for (const err of state.clientErrors) lines.push(`  [${err.ts}] [${err.source}] ${err.message}`);
  return lines.join('\n');
}

async function runDiagnostics() {
  const btn = $('#btnRunDiagnostics');
  const copyBtn = $('#btnCopyDiagnostics');
  const dlBtn = $('#btnDownloadDiagnostics');
  btn.disabled = true;
  btn.textContent = 'Сбор...';
  setDiagChip('#diagChipGithub', 'Проверка...', 'warn');
  setDiagChip('#diagChipSsh', state.connected ? 'Пинг...' : 'Не подключено', state.connected ? 'warn' : '');

  try {
    const res = await api('/api/diagnostics');
    const d = res.diagnostics;
    const gh = d.network?.github || {};
    const ping = d.ssh?.ping || {};
    const serverErrors = (d.logs || []).filter((l) => l.level === 'error').length;
    const totalErrors = serverErrors + state.clientErrors.length;

    setDiagChip('#diagChipEnv', `v${d.app?.version || '1.1.1'} (Android)`, 'ok');
    setDiagChip('#diagChipGithub', gh.ok ? `OK (${gh.latencyMs}ms)` : `Ошибка (${gh.error || '?'})`, gh.ok ? 'ok' : 'bad');
    if (ping.skipped) setDiagChip('#diagChipSsh', 'Не подключено', 'warn');
    else setDiagChip('#diagChipSsh', ping.ok ? `OK (${ping.latencyMs}ms)` : `Ошибка (${ping.error || '?'})`, ping.ok ? 'ok' : 'bad');
    setDiagChip('#diagChipErrors', `Ошибок: ${totalErrors} | Term: ${state.termTabs.length}`, totalErrors > 0 ? 'warn' : 'ok');

    const text = formatDiagnosticsText(d);
    state.lastDiagReportText = text;
    $('#diagReportPreview').textContent = text;
    copyBtn.disabled = false;
    dlBtn.disabled = false;
  } catch (err) {
    setDiagChip('#diagChipEnv', 'Ошибка сбора', 'bad');
    $('#diagReportPreview').textContent = `Ошибка диагностики: ${err.message}`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Собрать';
  }
}

$('#btnRunDiagnostics').addEventListener('click', runDiagnostics);
$('#btnCopyDiagnostics').addEventListener('click', () => {
  if (state.lastDiagReportText) copyText(state.lastDiagReportText);
});
$('#btnDownloadDiagnostics').addEventListener('click', () => {
  if (!state.lastDiagReportText) return;
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const fname = `terminator-diagnostics-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.txt`;
  saveFileNativeOrBlob(fname, state.lastDiagReportText, 'text/plain;charset=utf-8');
});

// Init
applyAppearance();
populateSiteSelect();
updateLiveButton();
fetchStatus();
