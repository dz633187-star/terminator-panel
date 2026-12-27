// --- Rendering ---
function renderAll() {
  renderTelemetry(false);
  renderSites();
  populateSiteSelect();
  renderDocker();
  renderOverviewLists();
  if ($('#sftpPathInput')) $('#sftpPathInput').value = state.sftpPath || '/home/terminator';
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
    $('#topUptime').textContent = '—';
    $('#railOs').textContent = '—';
    $('#railKernel').textContent = '—';
    $('#railLoad').textContent = '—';
    $('#ovCpuVal').textContent = '0%';
    $('#ovCpuBar').style.width = '0%';
    $('#ovCpuSub').textContent = '— ядер · —';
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
    $('#ovNetSub').textContent = '↓ 0 КБ/с · ↑ 0 КБ/с';
    $('#ovSummaryVal').textContent = '0 / 0';
    $('#ovRunCount').textContent = '0';
    $('#ovSiteCount').textContent = '0';
    $('#ovDockerVer').textContent = 'Docker: —';
    $('#navSitesCount').textContent = '0';
    $('#navDockerCount').textContent = '0';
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
  $('#topUptime').textContent = t.uptime || '—';

  $('#railOs').textContent = t.os || '—';
  $('#railKernel').textContent = t.kernel || '—';
  $('#railLoad').textContent = t.load || '—';

  $('#ovCpuVal').textContent = `${t.cpuPercent}%`;
  $('#ovCpuBar').style.width = `${t.cpuPercent}%`;
  $('#ovCpuSub').textContent = `${t.cores} ядер · load ${t.load}${cpuTempTxt}`;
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

  $('#navSitesCount').textContent = state.sites.length;
  $('#navDockerCount').textContent = state.containers.length;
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
            <button class="btn btn-ghost btn-sm" onclick="copyText('${escapeHtml(s.url)}')">Копировать</button>
            <button class="btn btn-ghost btn-sm mono" onclick="toggleSiteProto('${escapeHtml(s.url)}')">${s.protocol === 'https' ? 'HTTPS' : 'HTTP'}</button>
          </div>
          <a class="btn btn-secondary btn-sm" href="${escapeHtml(s.url)}" target="_blank" rel="noopener">Открыть сайт</a>
        </div>
      </div>`;
    })
    .join('');
}

window.toggleSiteProto = (url) => {
  const site = state.sites.find((s) => s.url === url);
  if (!site) return;
  site.protocol = site.protocol === 'https' ? 'http' : 'https';
  site.ssl = site.protocol === 'https';
  site.url = site.url.replace(/^https?:\/\//, `${site.protocol}://`);
  renderSites();
  renderOverviewLists();
  populateSiteSelect();
};

window.copyText = (txt) => {
  navigator.clipboard?.writeText(txt);
  toast(`Скопировано: ${txt}`);
};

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
    tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">Контейнеры не найдены</td></tr>';
  } else {
    tbody.innerHTML = filtered
      .map((c) => {
        const isUp = c.state === 'running';
        const portsShort = c.ports ? c.ports.split(',').slice(0, 2).join(', ') : '—';
        return `
        <tr>
          <td>
            <div class="c-name">${escapeHtml(c.name)}</div>
            <div class="c-sub mono">${escapeHtml(c.shortId)}${c.composeProject ? ` · ${escapeHtml(c.composeProject)}` : ''}</div>
          </td>
          <td class="mono">${escapeHtml(c.image)}</td>
          <td>
            <span class="badge ${isUp ? 'badge-ok' : 'badge-bad'}">${escapeHtml(c.state)}</span>
            <div class="c-sub">${escapeHtml(c.status)}</div>
          </td>
          <td class="mono" style="max-width:200px;word-break:break-word">${escapeHtml(portsShort)}</td>
          <td class="mono">
            <div>${escapeHtml(c.cpu)}</div>
            <div class="c-sub">${escapeHtml(c.mem)}</div>
          </td>
          <td>
            <div class="row-actions">
              ${
                isUp
                  ? `<button class="btn btn-ghost btn-sm" onclick="dockerAction('${c.id}','stop')">Стоп</button>
                     <button class="btn btn-secondary btn-sm" onclick="dockerAction('${c.id}','restart')">Рестарт</button>`
                  : `<button class="btn btn-primary btn-sm" onclick="dockerAction('${c.id}','start')">Старт</button>`
              }
              <button class="btn btn-ghost btn-sm" onclick="openLogs('${c.id}','${escapeHtml(c.name)}')">Логи</button>
              ${isUp ? `<button class="btn btn-ghost btn-sm" onclick="openContainerShell('${escapeHtml(c.name)}')">Shell</button>` : ''}
              <button class="btn btn-danger btn-sm" onclick="dockerAction('${c.id}','rm','${escapeHtml(c.name)}')">Удалить</button>
            </div>
          </td>
        </tr>`;
      })
      .join('');
  }

  $('#imagesTableBody').innerHTML =
    state.images.length === 0
      ? '<tr><td colspan="5" class="empty-cell">Образы не найдены</td></tr>'
      : state.images
          .map(
            (img) => `
          <tr>
            <td class="mono">${escapeHtml(img.repository)}</td>
            <td><span class="badge">${escapeHtml(img.tag)}</span></td>
            <td class="mono">${escapeHtml(img.id)}</td>
            <td class="mono">${escapeHtml(img.size)}</td>
            <td>${escapeHtml(img.created)}</td>
          </tr>`
          )
          .join('');

  renderComposeStacks();
}

function renderComposeStacks() {
  const stacksMap = new Map();
  for (const c of state.containers) {
    if (!c.composeProject) continue;
    if (!stacksMap.has(c.composeProject)) {
      stacksMap.set(c.composeProject, {
        project: c.composeProject,
        workDir: c.composeWorkDir || '',
        containers: [],
      });
    }
    const st = stacksMap.get(c.composeProject);
    if (!st.workDir && c.composeWorkDir) st.workDir = c.composeWorkDir;
    st.containers.push(c);
  }
  const stacks = [...stacksMap.values()];
  const tbody = $('#composeTableBody');
  if (stacks.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="empty-cell">Compose-стеки не обнаружены</td></tr>';
    return;
  }
  tbody.innerHTML = stacks
    .map((st) => {
      const running = st.containers.filter((c) => c.state === 'running').length;
      return `
      <tr>
        <td>
          <div class="c-name">${escapeHtml(st.project)}</div>
          <div class="c-sub mono">${running} / ${st.containers.length} запущено</div>
        </td>
        <td class="mono">${escapeHtml(st.workDir || '—')}</td>
        <td class="mono">${st.containers.map((c) => escapeHtml(c.composeService || c.name)).join(', ')}</td>
        <td>
          <div class="row-actions">
            <button type="button" class="btn btn-primary btn-sm" data-compose-action="up" data-project="${escapeHtml(st.project)}" data-workdir="${escapeHtml(st.workDir)}">Up</button>
            <button type="button" class="btn btn-secondary btn-sm" data-compose-action="restart" data-project="${escapeHtml(st.project)}" data-workdir="${escapeHtml(st.workDir)}">Рестарт</button>
            <button type="button" class="btn btn-secondary btn-sm" data-compose-action="pull" data-project="${escapeHtml(st.project)}" data-workdir="${escapeHtml(st.workDir)}">Pull & Update</button>
            <button type="button" class="btn btn-danger btn-sm" data-compose-action="down" data-project="${escapeHtml(st.project)}" data-workdir="${escapeHtml(st.workDir)}">Down</button>
          </div>
        </td>
      </tr>`;
    })
    .join('');
}

$('#composeTableBody').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-compose-action]');
  if (!btn) return;
  window.composeAction(btn.dataset.project, btn.dataset.workdir, btn.dataset.composeAction);
});

window.composeAction = async (project, workDir, action) => {
  if (!workDir) return toast('Неизвестна папка Compose-проекта', 'err');
  toast(`Выполняется compose ${action} для ${project}...`);
  try {
    await api(`/api/docker/compose/${action}`, {
      method: 'POST',
      body: JSON.stringify({ project, workDir }),
    });
    toast(`Compose ${project}: ${action} выполнено`);
    await refreshAll();
  } catch (err) {
    toast(err.message, 'err');
  }
};

// --- Docker Actions ---
window.dockerAction = async (id, action, name = '') => {
  if (state.demoMode) {
    toast(`Демо-режим: действие "${action}" недоступно`, 'err');
    return;
  }
  if (action === 'rm' && !confirm(`Удалить контейнер ${name || id}?`)) return;
  try {
    await api(`/api/docker/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
    toast(`Выполнено: ${action}`);
    await refreshAll();
  } catch (err) {
    toast(err.message, 'err');
  }
};

window.openLogs = async (id, name) => {
  state.currentLogsId = id;
  $('#logsTitle').textContent = `Логи: ${name}`;
  $('#logsSub').textContent = id.slice(0, 12);
  $('#logsDrawer').classList.remove('hidden');
  await loadLogs();
};

async function loadLogs() {
  if (state.demoMode) {
    $('#logsContent').textContent = '[2026-11-28T21:55:01Z] Server listening on :80\n[2026-11-28T21:58:14Z] GET /api/health 200 OK 1.4ms';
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
  if (state.logsWs) {
    stopLogsStream();
    return;
  }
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

window.openContainerShell = (name) => {
  switchView('ssh');
  createTerminalTab(`exec ${name}`, `docker exec -it ${name} sh || docker exec -it ${name} bash`);
};

// --- Sites Filters & Check ---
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
    const res = await api('/api/sites/check', {
      method: 'POST',
      body: JSON.stringify({ ports }),
    });
    state.siteChecks = res.results || {};
    renderSites();
    toast('Проверка доступности завершена');
  } catch (err) {
    toast(err.message, 'err');
  }
});

// --- Docker Filters ---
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
});

$('#btnDockerPrune').addEventListener('click', async () => {
  if (!state.connected) return toast('Сначала подключитесь к серверу', 'err');
  if (!confirm('Удалить неиспользуемые контейнеры, сети и dangling-образы (docker system prune -f)?')) return;
  try {
    const res = await api('/api/docker/prune', { method: 'POST' });
    toast('Очистка Docker завершена');
    if (res.output) console.log(res.output);
    await refreshAll();
  } catch (err) {
    toast(err.message, 'err');
  }
});

