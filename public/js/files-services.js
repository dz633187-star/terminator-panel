// --- Modal & Topbar Controls ---
$('#btnConnectModal').addEventListener('click', () => {
  $('#connectError').classList.add('hidden');
  $('#connectModal').classList.remove('hidden');
});
$('#btnCloseModal').addEventListener('click', () => $('#connectModal').classList.add('hidden'));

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
    toast('SSH-ключ установлен! Теперь вход автоматический');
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

function buildSftpDirDownloadUrl(dirPath) {
  return `/api/sftp/download-dir?path=${encodeURIComponent(dirPath)}&sessionId=${encodeURIComponent(state.activeDeviceTabId || 'default')}&token=${encodeURIComponent(getPanelToken())}`;
}

function triggerSftpDirDownload(dirPath) {
  if (!state.connected) {
    toast('Сначала подключитесь по SSH к серверу', 'err');
    return;
  }
  const clean = String(dirPath || '').trim() || '/';
  toast('Подготовка и скачивание архива папки...');
  const a = document.createElement('a');
  a.href = buildSftpDirDownloadUrl(clean);
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function renderSftp() {
  const tbody = $('#sftpTableBody');
  if (state.sftpItems.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="empty-cell">Папка пуста</td></tr>';
    return;
  }
  tbody.innerHTML = state.sftpItems
    .map((item) => {
      const fullPath = (state.sftpPath === '/' ? '' : state.sftpPath) + '/' + item.name;
      const isDir = item.type === 'dir';
      return `
      <tr>
        <td class="mono">
          ${
            isDir
              ? `<button type="button" class="btn-link mono" data-sftp-action="dir" data-path="${escapeHtml(fullPath)}">📁 ${escapeHtml(item.name)}</button>`
              : `<span>📄 ${escapeHtml(item.name)}</span>`
          }
        </td>
        <td><span class="badge">${item.type}</span></td>
        <td class="mono">${isDir ? (typeof item.dirSize === 'number' ? formatBytes(item.dirSize) : (item.dirSizeLoading ? '...' : '—')) : formatBytes(item.size)}</td>
        <td>
          <div class="row-actions">
            ${
              !isDir
                ? `<button type="button" class="btn btn-secondary btn-sm" data-sftp-action="edit" data-path="${escapeHtml(fullPath)}">Редактор</button>
                   <a class="btn btn-ghost btn-sm" href="/api/sftp/download?path=${encodeURIComponent(fullPath)}&sessionId=${encodeURIComponent(state.activeDeviceTabId || 'default')}&token=${encodeURIComponent(getPanelToken())}">Скачать</a>`
                : `<button type="button" class="btn btn-ghost btn-sm" data-sftp-action="download-dir" data-path="${escapeHtml(fullPath)}" title="Скачать папку архивом">Скачать</button>`
            }
            <button type="button" class="btn btn-danger btn-sm" data-sftp-action="delete" data-path="${escapeHtml(fullPath)}" data-type="${escapeHtml(item.type)}" data-name="${escapeHtml(item.name)}">Удалить</button>
          </div>
        </td>
      </tr>`;
    })
    .join('');
}

$('#sftpTableBody').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-sftp-action]');
  if (!btn) return;
  const action = btn.dataset.sftpAction;
  if (action === 'dir') loadSftpDir(btn.dataset.path);
  else if (action === 'edit') window.openSftpFile(btn.dataset.path);
  else if (action === 'download-dir') triggerSftpDirDownload(btn.dataset.path);
  else if (action === 'delete') window.deleteSftpItem(btn.dataset.path, btn.dataset.type, btn.dataset.name);
});

window.loadSftpDir = loadSftpDir;

window.openSftpFile = async (filePath) => {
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
};

window.deleteSftpItem = async (targetPath, type, name) => {
  if (!confirm(`Удалить ${type === 'dir' ? 'папку' : 'файл'} "${name}"?`)) return;
  try {
    await api('/api/sftp/delete', {
      method: 'POST',
      body: JSON.stringify({ path: targetPath, type }),
    });
    toast('Удалено');
    await loadSftpDir(state.sftpPath);
  } catch (err) {
    toast(err.message, 'err');
  }
};

$('#btnSaveFile').addEventListener('click', async () => {
  if (!state.editingFilePath) return;
  try {
    await api('/api/sftp/write', {
      method: 'POST',
      body: JSON.stringify({ path: state.editingFilePath, content: $('#editorContent').value }),
    });
    toast('Файл сохранён');
  } catch (err) {
    toast(err.message, 'err');
  }
});

$('#btnCloseEditor').addEventListener('click', () => $('#editorDrawer').classList.add('hidden'));
$('#btnSftpGo').addEventListener('click', () => loadSftpDir($('#sftpPathInput').value.trim()));
$('#btnSftpRefresh').addEventListener('click', () => loadSftpDir(state.sftpPath));
$('#btnSftpDownloadCurrent').addEventListener('click', () => triggerSftpDirDownload(state.sftpPath || '/'));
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
    tbody.innerHTML = '<tr><td colspan="4" class="empty-cell">Службы не найдены</td></tr>';
    return;
  }
  tbody.innerHTML = filtered
    .map((s) => {
      const isOk = s.active === 'active';
      const isFail = s.active === 'failed';
      return `
      <tr>
        <td class="mono c-name">${escapeHtml(s.unit)}</td>
        <td><span class="badge ${isOk ? 'badge-ok' : isFail ? 'badge-bad' : ''}">${escapeHtml(s.active)} (${escapeHtml(s.sub)})</span></td>
        <td>${escapeHtml(s.description)}</td>
        <td>
          <div class="row-actions">
            ${
              isOk
                ? `<button class="btn btn-secondary btn-sm" onclick="serviceAction('${escapeHtml(s.unit)}','restart')">Рестарт</button>
                   <button class="btn btn-ghost btn-sm" onclick="serviceAction('${escapeHtml(s.unit)}','stop')">Стоп</button>`
                : `<button class="btn btn-primary btn-sm" onclick="serviceAction('${escapeHtml(s.unit)}','start')">Старт</button>`
            }
          </div>
        </td>
      </tr>`;
    })
    .join('');
}

window.serviceAction = async (name, action) => {
  try {
    await api(`/api/services/${encodeURIComponent(name)}/${action}`, { method: 'POST' });
    toast(`Служба ${name}: ${action}`);
    await loadServices();
  } catch (err) {
    toast(err.message, 'err');
  }
};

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
  if (state.livePolling && (state.connected || state.demoMode)) {
    startLivePolling();
  }
});

$('#btnRefresh').addEventListener('click', refreshAll);

