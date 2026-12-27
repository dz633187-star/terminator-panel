// --- Navigation ---
function switchView(viewName) {
  $$('.nav-item').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === viewName));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${viewName}`));
  if (viewName === 'files' && state.connected && state.sftpItems.length === 0) {
    loadSftpDir(state.sftpPath);
  } else if (viewName === 'services' && state.connected && state.services.length === 0) {
    loadServices();
  } else if (viewName === 'wol') {
    renderWolView();
  }
  if (viewName === 'ssh') {
    const devTerms = state.termTabs.filter((t) => t.deviceTabId === state.activeDeviceTabId);
    if (devTerms.length === 0) {
      createTerminalTab();
    } else {
      const active = devTerms.find((t) => t.id === state.activeTermId) || devTerms[0];
      activateTerminalTab(active.id);
    }
  }
}

$$('.nav-item').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.view)));
$$('[data-jump]').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.jump)));
$('#btnQuickSsh').addEventListener('click', () => switchView('ssh'));

// --- Status & Connection ---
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
  const btn = $('#btnConnectModal');
  $('#serverTargetLabel').textContent =
    state.host && state.username ? `${state.username}@${state.host}` : 'Сервер не выбран';

  const wakeBtn = $('#btnWakeServer');
  if (wakeBtn) {
    wakeBtn.classList.toggle('hidden', state.connected || state.demoMode || !getActiveServerMac());
  }

  led.classList.remove('ok', 'demo');
  if ($('#setDemoMode')) $('#setDemoMode').checked = state.demoMode;
  if (state.connected) {
    led.classList.add('ok');
    txt.textContent = 'Подключено';
    btn.textContent = 'Настройки SSH';
    $('#btnDisconnect').style.display = 'inline-flex';
  } else if (state.demoMode) {
    led.classList.add('demo');
    txt.textContent = 'Демо-режим';
    btn.textContent = 'Подключить SSH';
    $('#btnDisconnect').style.display = 'none';
  } else {
    txt.textContent = 'Не подключено';
    btn.textContent = 'Подключить SSH';
    $('#btnDisconnect').style.display = 'none';
  }
}

async function loadAppSettings() {
  try {
    const res = await api('/api/settings');
    const s = res.settings || {};
    if (s.theme) state.theme = s.theme;
    if (s.accentColor) state.accentColor = s.accentColor;
    if (typeof s.windowTransparency === 'boolean') state.windowTransparency = s.windowTransparency;
    if (s.windowBackdrop) state.windowBackdrop = s.windowBackdrop;
    if (s.windowOpacity !== undefined) state.windowOpacity = Number(s.windowOpacity) || 85;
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
    if (s.aiBaseUrl !== undefined) state.aiBaseUrl = s.aiBaseUrl;
    if (s.aiApiKey !== undefined) state.aiApiKey = s.aiApiKey;
    if (s.aiModel !== undefined) state.aiModel = s.aiModel;
    if (typeof s.aiAutoExec === 'boolean') state.aiAutoExec = s.aiAutoExec;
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
        windowTransparency: state.windowTransparency,
        windowBackdrop: state.windowBackdrop,
        windowOpacity: state.windowOpacity,
        pollIntervalMs: state.pollIntervalMs,
        autoConnect: state.autoConnect,
        wolAutoDetect: state.wolAutoDetect,
        wolDevice: state.wolDevice,
        aiBaseUrl: state.aiBaseUrl,
        aiApiKey: state.aiApiKey,
        aiModel: state.aiModel,
        aiAutoExec: state.aiAutoExec,
      }),
    });
  } catch (_) {}
}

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
  if (state.deviceTabs.length === 0) {
    list.innerHTML = '';
    return;
  }
  list.innerHTML = state.deviceTabs
    .map((t) => {
      const isActive = t.id === state.activeDeviceTabId;
      const isConn = isActive ? state.connected : Boolean(t.connected);
      const isConnecting = Boolean(t.connecting);
      const dotCls = isConn ? 'ok' : isConnecting ? 'connecting' : '';
      return `
      <div class="device-tab ${isActive ? 'active' : ''}" data-dtab="${escapeHtml(t.id)}" title="${escapeHtml(t.host ? `${t.username}@${t.host}${t.host2 ? ` / ${t.host2}` : ''}:${t.port}` : 'Новая вкладка')}">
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
        if (!silent) toast(`Не удалось подключиться: ${err.message}`, 'err');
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

  // Restore target tab snapshot instantaneously (keeps all sessions alive in background!)
  state.connected = Boolean(tab.connected);
  state.telemetry = tab.telemetry || null;
  state.sites = tab.sites || [];
  state.siteChecks = tab.siteChecks || {};
  state.containers = tab.containers || [];
  state.images = tab.images || [];
  state.services = tab.services || [];
  state.sftpPath = tab.sftpPath || (tab.username ? `/home/${tab.username}` : '/home/terminator');
  state.sftpItems = tab.sftpItems || [];
  state.history = tab.history || { cpu: [], ram: [], gpu: [], net: [] };
  state.lastNet = tab.lastNet || null;

  fillServerForm(tab.host ? tab : null);
  renderSavedServers();
  updateConnectionUI();
  renderAll();

  // Restore terminal tabs for this device tab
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

  // Close only this device's terminal tabs & SSH session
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
        ? `Найдены ключи в ~/.ssh/: ${state.availableKeys.join(', ')}`
        : 'Локальные SSH-ключи не найдены — используйте пароль';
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

function startLivePolling() {
  stopLivePolling();
  updateLiveButton();
  state.telemetryTimer = setInterval(async () => {
    if (!state.livePolling) return;
    if (state.demoMode) {
      // Subtle realistic demo jitter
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
  btn.textContent = state.livePolling ? 'Live: ВКЛ' : 'Live: ПАУЗА';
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
        if (dockerRes.dockerError) {
          toast(`Docker: ${dockerRes.dockerError}`, 'err');
        }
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

