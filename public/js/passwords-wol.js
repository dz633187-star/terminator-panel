// --- Passwords Vault ---
function populateSiteSelect() {
  const sel = $('#passSiteSelect');
  const current = sel.value;
  const opts = state.sites.map(
    (s) => `<option value="${escapeHtml(s.url)}" data-name="${escapeHtml(s.name)}">${escapeHtml(s.name)} (${escapeHtml(s.url)})</option>`
  );
  opts.push('<option value="__custom__">Другой сайт / указать вручную...</option>');
  sel.innerHTML = opts.join('');
  if (current && [...sel.options].some((o) => o.value === current)) {
    sel.value = current;
  }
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
    tbody.innerHTML = '<tr><td colspan="5" class="empty-cell">Сохранённых паролей не найдено</td></tr>';
    return;
  }

  tbody.innerHTML = filtered
    .map((p) => {
      const shown = state.revealedPasswords.has(p.id);
      return `
      <tr>
        <td>
          <div class="c-name">${escapeHtml(p.siteName)}</div>
          ${p.siteUrl ? `<a class="site-url mono" href="${escapeHtml(p.siteUrl)}" target="_blank" rel="noopener">${escapeHtml(p.siteUrl)}</a>` : ''}
        </td>
        <td class="mono">
          <span>${escapeHtml(p.username)}</span>
          <button type="button" class="btn btn-ghost btn-sm" style="margin-left:6px" data-pass-action="copy-user" data-id="${escapeHtml(p.id)}">Копировать</button>
        </td>
        <td class="mono">
          <span>${shown ? escapeHtml(state.revealedPasswords.get(p.id)) : '••••••••••••'}</span>
          <button type="button" class="btn btn-ghost btn-sm" style="margin-left:6px" data-pass-action="toggle" data-id="${escapeHtml(p.id)}">${shown ? 'Скрыть' : 'Показать'}</button>
          <button type="button" class="btn btn-ghost btn-sm" data-pass-action="copy-pass" data-id="${escapeHtml(p.id)}">Копировать</button>
        </td>
        <td>${escapeHtml(p.note || '—')}</td>
        <td>
          <div class="row-actions">
            <button type="button" class="btn btn-danger btn-sm" data-pass-action="delete" data-id="${escapeHtml(p.id)}">Удалить</button>
          </div>
        </td>
      </tr>`;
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
  else if (action === 'toggle') await window.toggleRevealPass(id);
  else if (action === 'copy-pass' && entry) {
    try {
      const secret = state.revealedPasswords.has(id)
        ? state.revealedPasswords.get(id)
        : (await api(`/api/passwords/${encodeURIComponent(id)}/reveal`, { method: 'POST' })).password;
      copyText(secret);
    } catch (err) {
      toast(err.message, 'err');
    }
  } else if (action === 'delete') window.deletePassword(id);
});

window.toggleRevealPass = async (id) => {
  if (state.revealedPasswords.has(id)) {
    state.revealedPasswords.delete(id);
    renderPasswords();
    return;
  }
  try {
    const res = await api(`/api/passwords/${encodeURIComponent(id)}/reveal`, { method: 'POST' });
    state.revealedPasswords.set(id, res.password || '');
    renderPasswords();
  } catch (err) {
    toast(err.message, 'err');
  }
};

window.deletePassword = async (id) => {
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
};

$('#passSearch').addEventListener('input', renderPasswords);

$('#btnExportPass').addEventListener('click', async () => {
  if (!confirm('Экспортировать все пароли в открытый JSON-файл?')) return;
  try {
    const res = await api('/api/passwords/export', { method: 'POST' });
    const blob = new Blob([JSON.stringify(res.items || [], null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `terminator-passwords-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('Пароли экспортированы в JSON');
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
    const text = await file.text();
    const parsed = JSON.parse(text);
    const items = Array.isArray(parsed) ? parsed : parsed.items;
    const res = await api('/api/passwords/import', {
      method: 'POST',
      body: JSON.stringify({ items }),
    });
    state.passwords = res.items || [];
    renderPasswords();
    toast(`Импортировано записей: ${res.added} (всего ${res.total})`);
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

function applyAppearance() {
  const enabled = Boolean(state.windowTransparency);
  const op = Math.max(60, Math.min(100, Number(state.windowOpacity) || 85));
  state.windowOpacity = op;
  const effectiveBackdrop = enabled ? (state.windowBackdrop || 'acrylic') : 'none';
  const effectiveOpacity = enabled ? op : 100;
  const t = (op - 60) / 40;

  document.documentElement.setAttribute('data-theme', state.theme);
  document.documentElement.setAttribute('data-backdrop', effectiveBackdrop);
  document.documentElement.style.setProperty('--accent-amber', state.accentColor);
  document.documentElement.style.setProperty('--glass-canvas-alpha', (0.12 + t * 0.50).toFixed(2));
  document.documentElement.style.setProperty('--glass-panel-alpha', (0.24 + t * 0.52).toFixed(2));
  document.documentElement.style.setProperty('--glass-elevated-alpha', (0.34 + t * 0.52).toFixed(2));

  $('#setTheme').value = state.theme;
  $('#setAccentCustom').value = state.accentColor;
  if ($('#setTransparencyEnabled')) $('#setTransparencyEnabled').checked = enabled;
  if ($('#transparencyControlsWrap')) $('#transparencyControlsWrap').classList.toggle('hidden', !enabled);
  if ($('#setWindowBackdrop')) $('#setWindowBackdrop').value = state.windowBackdrop || 'acrylic';
  if ($('#setWindowOpacity')) $('#setWindowOpacity').value = String(op);
  if ($('#setWindowOpacityVal')) $('#setWindowOpacityVal').textContent = `${op}%`;
  $('#setPollInterval').value = String(state.pollIntervalMs);
  $('#setAutoConnect').checked = state.autoConnect;
  if ($('#setAiBaseUrl')) $('#setAiBaseUrl').value = state.aiBaseUrl || 'http://127.0.0.1:1234/v1';
  if ($('#setAiApiKey')) $('#setAiApiKey').value = state.aiApiKey || '';
  if ($('#setAiModel')) $('#setAiModel').value = state.aiModel || '';
  if ($('#setAiAutoExec')) $('#setAiAutoExec').checked = state.aiAutoExec;
  if ($('#aiModelBadge')) $('#aiModelBadge').textContent = state.aiModel || 'LM Studio / Auto';
  $$('#accentSwatches .swatch').forEach((sw) => {
    sw.classList.toggle('active', sw.dataset.color.toLowerCase() === state.accentColor.toLowerCase());
  });
  if (window.chrome && window.chrome.webview) {
    try {
      window.chrome.webview.postMessage(`win:appearance:${state.theme}|${effectiveBackdrop}|${effectiveOpacity}`);
    } catch (_) {}
  }
}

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
    syncActiveDeviceTab(res.item);
    renderSavedServers();
    updateConnectionUI();
    toast(`Сервер сохранён: ${res.item.name}`);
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
        parts.push(`Активный: ${p.activeIp} · Wi-Fi: ${st.lanIp || '—'} (${st.rssi ?? '?'} dBm) · WG: ${st.wgUp ? `UP (${st.wgIp})` : 'DOWN'}`);
      } else {
        statusEl.classList.add('err');
      }
      statusEl.textContent = parts.join(' | ') || 'Укажите IP1 или IP2 и нажмите «Проверить Wemos»';
    } else {
      statusEl.textContent = 'Нажмите «Проверить Wemos», чтобы определить активный IP и статус WireGuard';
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
      btn.textContent = 'Проверить Wemos';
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
      : 'Ручной режим: автоопределение отключено — MAC-адрес вводится и сохраняется вручную для выбранного сервера.';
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
      listEl.innerHTML = '<div class="empty-inline">Нет сохранённых серверов. Добавьте сервер в окне «Подключить SSH» или введите MAC вручную выше.</div>';
    } else {
      listEl.innerHTML = state.servers
        .map((s) => {
          const matchingTab = state.deviceTabs.find((t) => t.serverId === s.id || (t.host === s.host && Number(t.port) === Number(s.port) && t.username === s.username));
          const isOnline = matchingTab
            ? (matchingTab.id === state.activeDeviceTabId ? state.connected : Boolean(matchingTab.connected))
            : false;
          const hasMac = Boolean(s.mac);
          return `
          <div class="wol-server-row">
            <div class="wol-server-info">
              <div class="wol-server-title">
                <span class="dot ${isOnline ? 'dot-ok' : 'dot-muted'}"></span>
                <span>${escapeHtml(s.name)}</span>
                <span class="badge ${isOnline ? 'badge-ok' : ''}">${isOnline ? 'Онлайн' : 'Офлайн'}</span>
              </div>
              <div class="wol-server-sub mono">${escapeHtml(s.username)}@${escapeHtml(s.host)}${s.host2 ? ` / ${escapeHtml(s.host2)}` : ''}:${s.port}</div>
              <div>
                <span class="wol-mac-pill mono">${hasMac ? escapeHtml(s.mac) : 'MAC не задан'}</span>
              </div>
            </div>
            <div class="wol-server-actions">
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
      : (res.wemosFallback ? 'локально (резерв, Wemos недоступен)' : 'локально');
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
  toast('Настройки Wemos D1 Mini сохранены');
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
  if (!id) return;
  if (!confirm('Удалить выбранный сервер из сохранённых?')) return;
  try {
    const res = await api(`/api/servers/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.servers = res.items || [];
    state.activeServerId = res.activeId;
    renderSavedServers();
    const active = state.servers.find((s) => s.id === state.activeServerId);
    fillServerForm(active || null);
    toast('Сервер удалён');
  } catch (err) {
    toast(err.message, 'err');
  }
});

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
  const listEl = $('#deviceTabsList');
  tabDragState = {
    tabId: tabEl.dataset.dtab,
    tabEl,
    listEl,
    startX: e.clientX,
    lastX: e.clientX,
    dragging: false,
    moved: false,
  };
});

window.addEventListener('pointermove', (e) => {
  if (!tabDragState) return;
  const { tabEl, listEl, startX } = tabDragState;
  const dx = e.clientX - startX;
  if (!tabDragState.dragging) {
    if (Math.abs(dx) < 7) return;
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
  const { dragging, moved, tabEl } = tabDragState;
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
  if (closeId) {
    e.stopPropagation();
    return closeDeviceTab(closeId);
  }
  const tabEl = e.target.closest('.device-tab');
  if (tabEl) switchDeviceTab(tabEl.dataset.dtab);
});

$('#btnAddDeviceTab').addEventListener('click', () => {
  const newTab = createDeviceTab();
  state.deviceTabs.push(newTab);
  switchDeviceTab(newTab.id);
  $('#connectError').classList.add('hidden');
  $('#connectModal').classList.remove('hidden');
});

$('#btnExportServers').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(state.servers, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `terminator-servers-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast('Серверы экспортированы в JSON');
});

$('#btnImportServers').addEventListener('click', () => $('#inpImportServers').click());

$('#inpImportServers').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const items = Array.isArray(parsed) ? parsed : parsed.items;
    const res = await api('/api/servers/import', {
      method: 'POST',
      body: JSON.stringify({ items }),
    });
    state.servers = res.items || [];
    state.activeServerId = res.activeId;
    renderSavedServers();
    toast(`Импортировано серверов: ${res.added} (всего ${res.total})`);
  } catch (err) {
    toast(`Ошибка импорта серверов: ${err.message}`, 'err');
  }
});

