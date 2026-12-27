$('#setTheme').addEventListener('change', (e) => {
  state.theme = e.target.value;
  saveAppSettings();
  applyAppearance();
});

$('#setTransparencyEnabled')?.addEventListener('change', (e) => {
  state.windowTransparency = e.target.checked;
  saveAppSettings();
  applyAppearance();
});

$('#setWindowBackdrop')?.addEventListener('change', (e) => {
  state.windowBackdrop = e.target.value;
  saveAppSettings();
  applyAppearance();
});

$('#setWindowOpacity')?.addEventListener('input', (e) => {
  state.windowOpacity = Number(e.target.value) || 85;
  applyAppearance();
});

$('#setWindowOpacity')?.addEventListener('change', (e) => {
  state.windowOpacity = Number(e.target.value) || 85;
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
  state.windowTransparency = false;
  state.windowBackdrop = 'acrylic';
  state.windowOpacity = 85;
  state.pollIntervalMs = 2000;
  state.autoConnect = true;
  state.wolAutoDetect = true;
  saveAppSettings();
  applyAppearance();
  renderWolView();
  toast('Настройки сброшены');
});

async function checkAppUpdate(manual = false) {
  const statusEl = $('#setUpdateStatus');
  if (manual) statusEl.textContent = 'Проверка обновлений на GitHub...';
  try {
    const res = await api('/api/app/update-check');
    if (res.currentVersion) {
      $('#railVersion').textContent = `v${res.currentVersion}`;
      $('#setVersionLabel').textContent = `v${res.currentVersion}`;
    }
    if (res.hasUpdate && res.downloadUrl) {
      state.updateInfo = {
        currentVersion: res.currentVersion || '',
        latestVersion: res.latestVersion || '',
        tagName: res.tagName || '',
        downloadUrl: res.downloadUrl,
        releaseUrl: res.releaseUrl || 'https://github.com/dz633187-star/terminator-panel/releases',
        changelog: res.changelog || '',
        publishedAt: res.publishedAt || '',
      };

      const btn = $('#btnUpdateApp');
      btn.textContent = `Обновить до v${res.latestVersion}`;
      btn.dataset.url = res.downloadUrl;
      btn.classList.remove('hidden');

      const btn2 = $('#btnInstallUpdateNow');
      btn2.textContent = `Установить v${res.latestVersion}`;
      btn2.dataset.url = res.downloadUrl;
      btn2.classList.remove('hidden');
      statusEl.textContent = `Доступна новая версия: v${res.latestVersion}`;
    } else {
      state.updateInfo = null;
      statusEl.textContent = `Установлена актуальная версия (v${res.currentVersion || '1.5.1'})`;
      if (manual) toast('У вас последняя версия');
    }
  } catch (err) {
    statusEl.textContent = 'Не удалось проверить обновления';
  }
}

function openUpdateModal() {
  const info = state.updateInfo;
  if (!info || !info.downloadUrl) return;
  $('#updateModalVersions').textContent = `v${info.currentVersion || '?'} → v${info.latestVersion || '?'}`;
  $('#updateModalReleaseLink').href = info.releaseUrl || 'https://github.com/dz633187-star/terminator-panel/releases';
  $('#updateModalChangelog').textContent = (info.changelog || '').trim() || 'Описание изменений не указано.';
  $('#updateModalProgressWrap').classList.add('hidden');
  $('#updateModalProgressBar').style.width = '0%';
  $('#updateModalProgressText').textContent = '0%';
  $('#btnConfirmUpdateModal').disabled = false;
  $('#btnConfirmUpdateModal').textContent = 'Обновить и перезапустить';
  $('#btnCancelUpdateModal').disabled = false;
  $('#updateModal').classList.remove('hidden');
}

function closeUpdateModal() {
  $('#updateModal').classList.add('hidden');
}

async function runUpdateInstall() {
  const topBtn = $('#btnUpdateApp');
  const setBtn = $('#btnInstallUpdateNow');
  const confirmBtn = $('#btnConfirmUpdateModal');
  const cancelBtn = $('#btnCancelUpdateModal');
  const url = state.updateInfo?.downloadUrl || topBtn.dataset.url || setBtn.dataset.url;
  if (!url) return;

  topBtn.disabled = true;
  setBtn.disabled = true;
  confirmBtn.disabled = true;
  cancelBtn.disabled = true;
  confirmBtn.textContent = 'Скачивание...';
  $('#updateProgressWrap').classList.remove('hidden');
  $('#updateModalProgressWrap').classList.remove('hidden');

  try {
    await api('/api/app/update-install', {
      method: 'POST',
      body: JSON.stringify({
        downloadUrl: url,
        tagName: state.updateInfo?.tagName || '',
      }),
    });

    const timer = setInterval(async () => {
      try {
        const p = await api('/api/app/update-progress');
        if (p.status === 'downloading') {
          const txt = `${p.percent}% (${p.downloadedMb} / ${p.totalMb || '?'} МБ)`;
          topBtn.textContent = `Скачивание ${p.percent}%`;
          setBtn.textContent = `Скачивание ${p.percent}%`;
          confirmBtn.textContent = `Скачивание ${p.percent}%`;
          $('#updateProgressBar').style.width = `${p.percent}%`;
          $('#updateProgressText').textContent = `Скачивание обновления: ${txt}`;
          $('#updateModalProgressBar').style.width = `${p.percent}%`;
          $('#updateModalProgressText').textContent = `Скачивание: ${txt}`;
          $('#setUpdateStatus').textContent = `Скачивание: ${txt}`;
        } else if (p.status === 'verifying') {
          topBtn.textContent = 'Проверка...';
          setBtn.textContent = 'Проверка...';
          confirmBtn.textContent = 'Проверка...';
          $('#updateProgressBar').style.width = '100%';
          $('#updateProgressText').textContent = 'Проверка подписи и SHA-256...';
          $('#updateModalProgressBar').style.width = '100%';
          $('#updateModalProgressText').textContent = 'Проверка подписи и SHA-256...';
          $('#setUpdateStatus').textContent = 'Проверка подписи и SHA-256...';
        } else if (p.status === 'launching') {
          clearInterval(timer);
          $('#updateProgressBar').style.width = '100%';
          $('#updateProgressText').textContent = '100% — запуск автообновления...';
          $('#updateModalProgressBar').style.width = '100%';
          $('#updateModalProgressText').textContent = 'Запуск автообновления и перезапуск панели...';
          topBtn.textContent = 'Обновление...';
          setBtn.textContent = 'Обновление...';
          confirmBtn.textContent = 'Перезапуск...';
          toast('Запуск автообновления и перезапуск панели...');
        } else if (p.status === 'error') {
          clearInterval(timer);
          toast(`Ошибка обновления: ${p.error}`, 'err');
          topBtn.disabled = false;
          setBtn.disabled = false;
          confirmBtn.disabled = false;
          cancelBtn.disabled = false;
          confirmBtn.textContent = 'Обновить и перезапустить';
        }
      } catch (_) {}
    }, 300);
  } catch (err) {
    toast(`Ошибка обновления: ${err.message}`, 'err');
    topBtn.disabled = false;
    setBtn.disabled = false;
    confirmBtn.disabled = false;
    cancelBtn.disabled = false;
    confirmBtn.textContent = 'Обновить и перезапустить';
  }
}

$('#btnUpdateApp').addEventListener('click', openUpdateModal);
$('#btnInstallUpdateNow').addEventListener('click', openUpdateModal);
$('#btnCloseUpdateModal').addEventListener('click', closeUpdateModal);
$('#btnCancelUpdateModal').addEventListener('click', closeUpdateModal);
$('#btnConfirmUpdateModal').addEventListener('click', runUpdateInstall);
$('#btnCheckUpdatesNow').addEventListener('click', () => checkAppUpdate(true));

// --- Diagnostics (Tech Support) ---
function setDiagChip(id, text, level = '') {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  el.className = `diag-chip-val mono${level ? ' ' + level : ''}`;
}

function formatDiagnosticsText(d) {
  const lines = [];
  const webglCount = state.termTabs.filter((t) => t.renderer === 'webgl').length;
  const domCount = state.termTabs.filter((t) => t.renderer !== 'webgl').length;
  const gh = d.network?.github || {};
  const ping = d.ssh?.ping || {};
  const proxies = Object.entries(d.network?.proxies || {});

  lines.push(`=== TERMINATOR PANEL DIAGNOSTICS ===`);
  lines.push(`Сформирован: ${d.generatedAt}`);
  lines.push('');
  lines.push('[Приложение]');
  lines.push(`Версия: v${d.app?.version || '?'}`);
  lines.push(`Режим: ${d.app?.runtimeMode || '?'}`);
  lines.push(`Папка приложения: ${d.app?.appDir || '?'}`);
  lines.push(`Папка данных: ${d.app?.dataDir || '?'}`);
  lines.push(`Локальный порт: ${d.app?.port || '?'}`);
  lines.push(`Node.js: ${d.app?.nodeVersion || '?'} | Аптайм: ${d.app?.uptimeSec ?? 0} сек | RAM: ${d.app?.rssMb ?? 0} MB (heap ${d.app?.heapUsedMb ?? 0} MB)`);
  lines.push('');
  lines.push('[Система Windows]');
  lines.push(`ОС: ${d.system?.platform || '?'} ${d.system?.release || ''} (${d.system?.arch || '?'})`);
  lines.push(`CPU: ${d.system?.cpus ?? '?'} ядер | RAM: свободно ${d.system?.freeRamGb ?? '?'} / ${d.system?.totalRamGb ?? '?'} GB`);
  lines.push(`Часовой пояс: ${d.system?.timezone || '?'}`);
  lines.push(`SSH-ключи (~/.ssh): ${(d.system?.availableKeys || []).join(', ') || 'не найдены'}`);
  lines.push('');
  lines.push('[Сеть и GitHub API]');
  lines.push(`GitHub API: ${gh.ok ? `OK (${gh.status}, ${gh.latencyMs}ms, latest=${gh.latestTag || '—'})` : `FAIL (${gh.error || gh.status || 'err'}, ${gh.latencyMs ?? 0}ms)`}`);
  lines.push(`Прокси-переменные: ${proxies.length ? proxies.map(([k, v]) => `${k}=${v}`).join(', ') : 'нет'}`);
  lines.push('');
  lines.push('[SSH и сессии]');
  lines.push(`Активная вкладка: ${d.ssh?.currentSessionId || 'default'} | Подключён: ${d.ssh?.connected ? 'да' : 'нет'} | Цель: ${d.ssh?.target || '—'}`);
  if (ping.skipped) {
    lines.push('SSH-пинг: пропущен (нет активного подключения)');
  } else {
    lines.push(`SSH-пинг: ${ping.ok ? `OK (${ping.latencyMs}ms)` : `FAIL (${ping.error || 'err'}, ${ping.latencyMs ?? 0}ms)`}`);
  }
  if (d.ssh?.lastError) lines.push(`Последняя ошибка SSH: ${d.ssh.lastError}`);
  if (d.ssh?.staticInfo) {
    const si = d.ssh.staticInfo;
    lines.push(`Удалённый хост: ${si.hostname} | ${si.os} (${si.kernel}) | Docker: ${si.dockerAvailable ? si.dockerVersion : 'нет'}`);
  }
  lines.push(`Всего вкладок устройств: ${state.deviceTabs.length} | Сохранённых серверов: ${d.counts?.savedServers ?? 0} | Паролей: ${d.counts?.savedPasswords ?? 0}`);
  for (const s of d.ssh?.sessions || []) {
    lines.push(`  - session ${s.sessionId}: ${s.connected ? 'connected' : 'disconnected'} (${s.target})${s.lastError ? ' err=' + s.lastError : ''}`);
  }
  lines.push('');
  lines.push('[Интерфейс и терминал]');
  lines.push(`Тема: ${state.theme} | Опрос телеметрии: ${state.pollIntervalMs}ms | Live: ${state.livePolling ? 'ВКЛ' : 'ПАУЗА'} | Демо: ${state.demoMode ? 'да' : 'нет'}`);
  lines.push(`Вкладок терминала: ${state.termTabs.length} (WebGL: ${webglCount}, DOM: ${domCount})`);
  lines.push(`WebView2/Browser UA: ${navigator.userAgent}`);
  lines.push('');
  lines.push('[AI Агент]');
  lines.push(`Base URL: ${d.ai?.baseUrl || '?'} | Модель: ${d.ai?.model || 'auto'} | Ключ задан: ${d.ai?.hasApiKey ? 'да' : 'нет'} | Автовыполнение: ${d.ai?.autoExec ? 'да' : 'нет'}`);
  lines.push('');
  lines.push(`[Последние события сервера (${(d.logs || []).length})]`);
  if ((d.logs || []).length === 0) {
    lines.push('  (пусто)');
  } else {
    for (const entry of d.logs) {
      lines.push(`  [${entry.ts}] [${entry.level.toUpperCase()}] [${entry.source}] ${entry.message}`);
    }
  }
  lines.push('');
  lines.push(`[Ошибки интерфейса (${state.clientErrors.length})]`);
  if (state.clientErrors.length === 0) {
    lines.push('  (ошибок не зафиксировано)');
  } else {
    for (const err of state.clientErrors) {
      lines.push(`  [${err.ts}] [${err.source}] ${err.message}`);
    }
  }
  return lines.join('\n');
}

async function runDiagnostics() {
  const btn = $('#btnRunDiagnostics');
  const copyBtn = $('#btnCopyDiagnostics');
  const dlBtn = $('#btnDownloadDiagnostics');
  btn.disabled = true;
  btn.textContent = 'Сбор данных...';
  setDiagChip('#diagChipGithub', 'Проверка...', 'warn');
  setDiagChip('#diagChipSsh', state.connected ? 'Пинг...' : 'Не подключено', state.connected ? 'warn' : '');

  try {
    const res = await api('/api/diagnostics');
    const d = res.diagnostics;
    const gh = d.network?.github || {};
    const ping = d.ssh?.ping || {};
    const serverErrors = (d.logs || []).filter((l) => l.level === 'error').length;
    const totalErrors = serverErrors + state.clientErrors.length;
    const webglCount = state.termTabs.filter((t) => t.renderer === 'webgl').length;

    setDiagChip('#diagChipEnv', `v${d.app?.version || '?'} (${d.app?.runtimeMode === 'native-webview2' ? 'WebView2' : 'Node'})`, 'ok');
    setDiagChip(
      '#diagChipGithub',
      gh.ok ? `OK (${gh.latencyMs}ms)` : `Ошибка (${gh.error || gh.status || '?'})`,
      gh.ok ? 'ok' : 'bad'
    );
    if (ping.skipped) {
      setDiagChip('#diagChipSsh', 'Не подключено', 'warn');
    } else {
      setDiagChip('#diagChipSsh', ping.ok ? `OK (${ping.latencyMs}ms)` : `Ошибка (${ping.error || '?'})`, ping.ok ? 'ok' : 'bad');
    }
    setDiagChip(
      '#diagChipErrors',
      `Ошибок: ${totalErrors} | Term: ${state.termTabs.length} (${webglCount} GL)`,
      totalErrors > 0 ? 'warn' : 'ok'
    );

    const text = formatDiagnosticsText(d);
    state.lastDiagReportText = text;
    $('#diagReportPreview').textContent = text;
    copyBtn.disabled = false;
    dlBtn.disabled = false;
  } catch (err) {
    setDiagChip('#diagChipEnv', 'Ошибка сбора', 'bad');
    $('#diagReportPreview').textContent = `Не удалось собрать диагностику: ${err.message}`;
    toast(`Ошибка диагностики: ${err.message}`, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Собрать диагностику';
  }
}

$('#btnRunDiagnostics').addEventListener('click', runDiagnostics);
$('#btnCopyDiagnostics').addEventListener('click', () => {
  if (!state.lastDiagReportText) return;
  copyText(state.lastDiagReportText);
});
$('#btnDownloadDiagnostics').addEventListener('click', () => {
  if (!state.lastDiagReportText) return;
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const fname = `terminator-diagnostics-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.txt`;
  const blob = new Blob([state.lastDiagReportText], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fname;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

// --- AI Agent ---
$('#setAiBaseUrl').addEventListener('change', (e) => {
  state.aiBaseUrl = e.target.value.trim() || 'http://127.0.0.1:1234/v1';
  saveAppSettings();
});
$('#setAiApiKey').addEventListener('change', (e) => {
  state.aiApiKey = e.target.value;
  saveAppSettings();
});
$('#setAiModel').addEventListener('change', (e) => {
  state.aiModel = e.target.value.trim();
  $('#aiModelBadge').textContent = state.aiModel || 'LM Studio / Auto';
  saveAppSettings();
});
$('#setAiAutoExec').addEventListener('change', (e) => {
  state.aiAutoExec = e.target.checked;
  saveAppSettings();
});

$('#btnLoadAiModels').addEventListener('click', async () => {
  const btn = $('#btnLoadAiModels');
  btn.disabled = true;
  btn.textContent = '...';
  try {
    const qs = new URLSearchParams({
      baseUrl: $('#setAiBaseUrl').value.trim(),
      apiKey: $('#setAiApiKey').value.trim(),
    });
    const res = await api(`/api/ai/models?${qs.toString()}`);
    const sel = $('#setAiModelsSelect');
    if (res.models && res.models.length > 0) {
      sel.innerHTML = res.models.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`).join('');
      sel.classList.remove('hidden');
      if (!state.aiModel) {
        state.aiModel = res.models[0];
        $('#setAiModel').value = state.aiModel;
        $('#aiModelBadge').textContent = state.aiModel;
        saveAppSettings();
      }
      toast(`Загружено моделей: ${res.models.length}`);
    } else {
      toast('Модели не найдены', 'err');
    }
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Загрузить';
  }
});

$('#setAiModelsSelect').addEventListener('change', (e) => {
  state.aiModel = e.target.value;
  $('#setAiModel').value = state.aiModel;
  $('#aiModelBadge').textContent = state.aiModel || 'LM Studio / Auto';
  saveAppSettings();
});

function formatAiInline(escapedText) {
  const inlineCodes = [];
  let text = escapedText.replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code class="ai-inline-code mono">${code}</code>`);
    return `\u0000IC${idx}\u0000`;
  });

  text = text.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a class="site-url" href="$2" target="_blank" rel="noopener">$1</a>'
  );
  text = text.replace(/\*\*\*(\S(?:.*?\S)?)\*\*\*/g, '<strong><em>$1</em></strong>');
  text = text.replace(/\*\*(\S(?:.*?\S)?)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(^|[\s(>])__(\S(?:.*?\S)?)__(?=$|[\s.,!?:;)<])/g, '$1<strong>$2</strong>');
  text = text.replace(/~~(\S(?:.*?\S)?)~~/g, '<del>$1</del>');
  text = text.replace(/(^|[^*])\*(\S(?:[^*\n]*?\S)?)\*(?=[^*]|$)/g, '$1<em>$2</em>');
  text = text.replace(/(^|[\s(>])_(\S(?:[^_\n]*?\S)?)_(?=$|[\s.,!?:;)<])/g, '$1<em>$2</em>');

  return text.replace(/\u0000IC(\d+)\u0000/g, (_m, idx) => inlineCodes[Number(idx)] || '');
}

function parseMdTableCells(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function renderAiMarkdown(raw) {
  const normalized = String(raw ?? '').replace(/\r\n?/g, '\n');
  const codeBlocks = [];
  const withPlaceholders = normalized.replace(/```([a-zA-Z0-9_+-]*)[ \t]*\n?([\s\S]*?)```/g, (_m, lang, code) => {
    const idx = codeBlocks.length;
    const cleanCode = String(code || '').replace(/\n$/, '');
    const label = escapeHtml((lang || '').trim() || 'code');
    codeBlocks.push(
      `<div class="ai-code-block">` +
        `<div class="ai-code-head">` +
          `<span class="mono">${label}</span>` +
          `<button type="button" class="btn btn-ghost btn-sm ai-copy-code-btn">Копировать</button>` +
        `</div>` +
        `<pre class="ai-code-pre mono"><code>${escapeHtml(cleanCode)}</code></pre>` +
      `</div>`
    );
    return `\n\u0000CB${idx}\u0000\n`;
  });

  const lines = withPlaceholders.split('\n');
  const out = [];
  let i = 0;

  const isTableSep = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line) || /^\s*\|\s*:?-{2,}:?\s*\|\s*$/.test(line);

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    const cbMatch = trimmed.match(/^\u0000CB(\d+)\u0000$/);
    if (cbMatch) {
      out.push(codeBlocks[Number(cbMatch[1])] || '');
      i++;
      continue;
    }

    if (/^([-*_])\s*\1\s*\1[\s\-*_]*$/.test(trimmed)) {
      out.push('<hr class="ai-md-hr" />');
      i++;
      continue;
    }

    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      out.push(`<div class="ai-md-h ai-md-h${level}">${formatAiInline(escapeHtml(hMatch[2]))}</div>`);
      i++;
      continue;
    }

    if (trimmed.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const headers = parseMdTableCells(trimmed);
      i += 2;
      const rows = [];
      while (i < lines.length) {
        const rowLine = lines[i].trim();
        if (!rowLine || !rowLine.includes('|') || /^\u0000CB\d+\u0000$/.test(rowLine)) break;
        rows.push(parseMdTableCells(rowLine));
        i++;
      }
      const thHtml = headers.map((h) => `<th>${formatAiInline(escapeHtml(h))}</th>`).join('');
      const bodyHtml = rows
        .map((r) => `<tr>${headers.map((_h, colIdx) => `<td>${formatAiInline(escapeHtml(r[colIdx] ?? ''))}</td>`).join('')}</tr>`)
        .join('');
      out.push(`<div class="ai-md-table-wrap"><table class="ai-md-table"><thead><tr>${thHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`);
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(formatAiInline(escapeHtml(lines[i].trim().replace(/^>\s?/, ''))));
        i++;
      }
      out.push(`<blockquote class="ai-md-quote">${quoteLines.join('<br>')}</blockquote>`);
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(`<li>${formatAiInline(escapeHtml(lines[i].trim().replace(/^[-*•]\s+/, '')))}</li>`);
        i++;
      }
      out.push(`<ul class="ai-md-list">${items.join('')}</ul>`);
      continue;
    }

    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(`<li>${formatAiInline(escapeHtml(lines[i].trim().replace(/^\d+[.)]\s+/, '')))}</li>`);
        i++;
      }
      out.push(`<ol class="ai-md-list">${items.join('')}</ol>`);
      continue;
    }

    const paraLines = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        /^\u0000CB\d+\u0000$/.test(cur) ||
        /^#{1,4}\s+/.test(cur) ||
        /^([-*_])\s*\1\s*\1[\s\-*_]*$/.test(cur) ||
        /^>\s?/.test(cur) ||
        /^[-*•]\s+/.test(cur) ||
        /^\d+[.)]\s+/.test(cur) ||
        (cur.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(formatAiInline(escapeHtml(cur)));
      i++;
    }
    if (paraLines.length > 0) {
      const pHtml = paraLines.join('<br>').replace(/\u0000CB(\d+)\u0000/g, (_m, idx) => codeBlocks[Number(idx)] || '');
      out.push(`<p class="ai-md-p">${pHtml}</p>`);
    }
  }

  return out.join('');
}

function appendAiMessage(role, html) {
  const box = $('#aiChatBox');
  const div = document.createElement('div');
  div.className = `ai-msg ${role === 'user' ? 'ai-msg-user' : 'ai-msg-assistant'}`;
  div.innerHTML = `<div class="ai-msg-role">${role === 'user' ? 'Вы' : 'AI Агент'}</div>${html}`;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
  return div;
}

function formatTraceTime(ts) {
  const d = ts ? new Date(ts) : new Date();
  return d.toLocaleTimeString('ru-RU', { hour12: false });
}

function createApprovalBlock(pendingCommand) {
  const block = document.createElement('div');
  block.className = 'ai-cmd-block mono';

  const head = document.createElement('div');
  head.className = 'ai-cmd-head';
  const titleSpan = document.createElement('span');
  titleSpan.textContent = `Запрос на выполнение: $ ${pendingCommand}`;
  head.appendChild(titleSpan);
  block.appendChild(head);

  const actions = document.createElement('div');
  actions.className = 'ai-approval-actions';

  const btnApprove = document.createElement('button');
  btnApprove.type = 'button';
  btnApprove.className = 'btn btn-primary btn-sm';
  btnApprove.textContent = 'Выполнить';

  const btnReject = document.createElement('button');
  btnReject.type = 'button';
  btnReject.className = 'btn btn-ghost btn-sm';
  btnReject.textContent = 'Отклонить';

  let handled = false;
  btnApprove.addEventListener('click', async () => {
    if (handled) return;
    handled = true;
    btnApprove.disabled = true;
    btnReject.disabled = true;
    actions.textContent = 'Выполняется...';
    await sendAiRequest(pendingCommand);
  });

  btnReject.addEventListener('click', () => {
    if (handled) return;
    handled = true;
    btnApprove.disabled = true;
    btnReject.disabled = true;
    actions.textContent = 'Отменено пользователем';
  });

  actions.appendChild(btnApprove);
  actions.appendChild(btnReject);
  block.appendChild(actions);
  return block;
}

function createLiveCmdCard(cmd) {
  const card = document.createElement('div');
  card.className = 'ai-cmd-block mono';

  const head = document.createElement('div');
  head.className = 'ai-cmd-head';

  const cmdSpan = document.createElement('span');
  cmdSpan.textContent = `$ ${cmd}`;

  const badge = document.createElement('span');
  badge.className = 'badge badge-run';
  badge.textContent = 'выполняется...';

  head.appendChild(cmdSpan);
  head.appendChild(badge);

  const pre = document.createElement('pre');
  pre.className = 'ai-cmd-out';
  pre.textContent = 'Ожидание вывода...';

  card.appendChild(head);
  card.appendChild(pre);
  return { card, badge, pre };
}

async function sendAiRequest(approvedCommand = null) {
  const btn = $('#btnAiSend');
  btn.disabled = true;
  btn.textContent = 'Думает...';

  const box = $('#aiChatBox');
  const msgEl = appendAiMessage(
    'assistant',
    `
    <details class="ai-trace" open>
      <summary class="ai-trace-summary">
        <span class="ai-trace-dot running"></span>
        <span class="ai-trace-title">Запуск AI-агента...</span>
      </summary>
      <div class="ai-trace-list"></div>
    </details>
    <div class="ai-steps-live"></div>
    <div class="ai-reply-body"></div>`
  );

  const traceDetails = msgEl.querySelector('.ai-trace');
  const traceDot = msgEl.querySelector('.ai-trace-dot');
  const traceTitle = msgEl.querySelector('.ai-trace-title');
  const traceList = msgEl.querySelector('.ai-trace-list');
  const stepsLive = msgEl.querySelector('.ai-steps-live');
  const replyBody = msgEl.querySelector('.ai-reply-body');

  let traceCount = 0;
  const openCmdCards = new Map();

  const scrollBottom = () => {
    box.scrollTop = box.scrollHeight;
  };

  const addTraceItem = (ts, text, extraClass = '') => {
    traceCount += 1;
    const item = document.createElement('div');
    item.className = `ai-trace-item${extraClass ? ' ' + extraClass : ''}`;
    const tsSpan = document.createElement('span');
    tsSpan.className = 'ai-trace-ts mono';
    tsSpan.textContent = `[${formatTraceTime(ts)}]`;
    const bodySpan = document.createElement('span');
    bodySpan.textContent = text;
    item.appendChild(tsSpan);
    item.appendChild(bodySpan);
    traceList.appendChild(item);
    scrollBottom();
  };

  const addThinkingBlock = (ts, label, text) => {
    traceCount += 1;
    const wrap = document.createElement('div');
    wrap.className = 'ai-trace-thinking';
    const head = document.createElement('div');
    head.className = 'ai-trace-thinking-head';
    head.textContent = `[${formatTraceTime(ts)}] ${label}`;
    const body = document.createElement('div');
    body.className = 'ai-trace-thinking-body';
    body.textContent = text;
    wrap.appendChild(head);
    wrap.appendChild(body);
    traceList.appendChild(wrap);
    scrollBottom();
  };

  const finishTrace = (summaryText, isError = false) => {
    traceDot.classList.remove('running');
    if (isError) traceDot.classList.add('error');
    traceTitle.textContent = summaryText;
  };

  const handleEvent = (ev) => {
    if (!ev || !ev.type) return;
    if (ev.type === 'step') {
      traceTitle.textContent = ev.message || `Шаг ${ev.step}...`;
      addTraceItem(ev.ts, ev.message || `Шаг ${ev.step}: запрос к модели`);
    } else if (ev.type === 'thinking') {
      addThinkingBlock(ev.ts, `Мысли модели (шаг ${ev.step}):`, ev.text || '');
    } else if (ev.type === 'thought_note') {
      addThinkingBlock(ev.ts, `План действия (шаг ${ev.step}):`, ev.text || '');
    } else if (ev.type === 'command_start') {
      addTraceItem(ev.ts, `Выполнение: $ ${ev.command}`);
      const liveCard = createLiveCmdCard(ev.command);
      stepsLive.appendChild(liveCard.card);
      openCmdCards.set(`${ev.step}:${ev.command}`, liveCard);
      scrollBottom();
    } else if (ev.type === 'command_done') {
      const key = `${ev.step}:${ev.command}`;
      const liveCard = openCmdCards.get(key);
      const durText = typeof ev.durationMs === 'number' ? `, ${ev.durationMs}ms` : '';
      if (liveCard) {
        liveCard.badge.className = `badge ${ev.code === 0 ? 'badge-ok' : 'badge-bad'}`;
        liveCard.badge.textContent = `exit ${ev.code}${durText}`;
        const combinedOut = (ev.stdout || '') + (ev.stderr ? '\n' + ev.stderr : '');
        liveCard.pre.textContent = combinedOut || '(нет вывода)';
        openCmdCards.delete(key);
      }
      addTraceItem(
        ev.ts,
        `Завершено: $ ${ev.command} → exit ${ev.code}${durText}`,
        ev.code === 0 ? '' : 'ai-trace-err'
      );
      const histOut = String(ev.stdout || '').trim().slice(0, 2000);
      const histErr = String(ev.stderr || '').trim().slice(0, 1000);
      state.aiMessages.push({ role: 'assistant', content: `Выполнена команда: \`${ev.command}\`` });
      state.aiMessages.push({
        role: 'user',
        content: `Результат команды \`${ev.command}\` (exitCode=${ev.code}):\nSTDOUT:\n${histOut || '(пустой вывод)'}${histErr ? `\nSTDERR:\n${histErr}` : ''}`,
      });
      if (state.aiMessages.length > 40) {
        state.aiMessages.splice(0, state.aiMessages.length - 40);
      }
    } else if (ev.type === 'needs_approval') {
      if (ev.reply) {
        const textDiv = document.createElement('div');
        textDiv.className = 'ai-md';
        textDiv.innerHTML = renderAiMarkdown(ev.reply);
        replyBody.appendChild(textDiv);
        state.aiMessages.push({ role: 'assistant', content: ev.reply });
      }
      if (ev.pendingCommand) {
        replyBody.appendChild(createApprovalBlock(ev.pendingCommand));
      }
      finishTrace(`Ожидает подтверждения (${traceCount} событий)`);
      scrollBottom();
    } else if (ev.type === 'done') {
      if (ev.reply) {
        const textDiv = document.createElement('div');
        textDiv.className = 'ai-md';
        textDiv.innerHTML = renderAiMarkdown(ev.reply);
        replyBody.appendChild(textDiv);
        state.aiMessages.push({ role: 'assistant', content: ev.reply });
      } else if (!stepsLive.children.length) {
        const textDiv = document.createElement('div');
        textDiv.textContent = '(Готово)';
        replyBody.appendChild(textDiv);
      }
      finishTrace(`Лог работы агента (${traceCount} событий)`);
      if (traceCount === 0) traceDetails.open = false;
      scrollBottom();
    } else if (ev.type === 'error') {
      addTraceItem(ev.ts, `Ошибка: ${ev.error || 'Неизвестная ошибка'}`, 'ai-trace-err');
      const errDiv = document.createElement('div');
      errDiv.style.color = '#fca5a5';
      errDiv.textContent = `Ошибка: ${ev.error || 'Неизвестная ошибка'}`;
      replyBody.appendChild(errDiv);
      finishTrace(`Ошибка выполнения (${traceCount} событий)`, true);
      scrollBottom();
    }
  };

  try {
    const resp = await fetch('/api/ai/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Session-Id': state.activeDeviceTabId || 'default',
        ...getPanelAuthHeaders(),
        Accept: 'application/x-ndjson',
      },
      body: JSON.stringify({ messages: state.aiMessages, approvedCommand, stream: true }),
    });

    if (!resp.ok) {
      let errData = {};
      try {
        errData = await resp.json();
      } catch (_) {}
      if (resp.status === 401 || errData.code === 'NOT_CONNECTED') {
        markDisconnected('SSH соединение разорвано');
      }
      throw new Error(errData.error || `HTTP ${resp.status}`);
    }

    const contentType = resp.headers.get('content-type') || '';
    if (!contentType.includes('application/x-ndjson') || !resp.body) {
      const res = await resp.json();
      if (Array.isArray(res.steps)) {
        res.steps.forEach((st, idx) => {
          handleEvent({ type: 'command_start', step: idx + 1, command: st.command });
          handleEvent({ type: 'command_done', step: idx + 1, ...st });
        });
      }
      if (res.needsApproval && res.pendingCommand) {
        handleEvent({ type: 'needs_approval', reply: res.reply, pendingCommand: res.pendingCommand });
      } else {
        handleEvent({ type: 'done', reply: res.reply });
      }
      return;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          handleEvent(JSON.parse(trimmed));
        } catch (_) {}
      }
    }

    const tail = buffer.trim();
    if (tail) {
      try {
        handleEvent(JSON.parse(tail));
      } catch (_) {}
    }

    if (traceDot.classList.contains('running')) {
      finishTrace(`Лог работы агента (${traceCount} событий)`);
    }
  } catch (err) {
    addTraceItem(Date.now(), `Ошибка: ${err.message}`, 'ai-trace-err');
    const errDiv = document.createElement('div');
    errDiv.style.color = '#fca5a5';
    errDiv.textContent = `Ошибка: ${err.message}`;
    replyBody.appendChild(errDiv);
    finishTrace(`Ошибка (${traceCount} событий)`, true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Отправить';
  }
}

$('#aiChatForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const inp = $('#aiInput');
  const text = inp.value.trim();
  if (!text) return;
  if (!state.connected) return toast('Сначала подключитесь к серверу по SSH', 'err');
  inp.value = '';
  state.aiMessages.push({ role: 'user', content: text });
  appendAiMessage('user', `<div class="ai-user-text">${escapeHtml(text)}</div>`);
  await sendAiRequest();
});

$('#aiInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    $('#aiChatForm').requestSubmit();
  }
});

$$('.ai-prompt-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    $('#aiInput').value = btn.dataset.prompt;
    $('#aiChatForm').requestSubmit();
  });
});

$('#aiChatBox').addEventListener('click', (e) => {
  const btn = e.target.closest('.ai-copy-code-btn');
  if (!btn) return;
  const codeEl = btn.closest('.ai-code-block')?.querySelector('code');
  if (codeEl) copyText(codeEl.textContent || '');
});

$('#btnAiClear').addEventListener('click', () => {
  state.aiMessages = [];
  $('#aiChatBox').innerHTML = `
    <div class="ai-msg ai-msg-assistant">
      <div class="ai-msg-role">AI Агент</div>
      <div>Чат очищен. Напишите задачу для сервера.</div>
    </div>`;
});

function initWindowTitlebar() {
  const wv = window.chrome && window.chrome.webview;
  if (!wv) return;
  const controls = $('#winControls');
  if (controls) controls.classList.remove('hidden');

  const post = (msg) => {
    try { wv.postMessage(msg); } catch (_) {}
  };

  $('#btnWinMin')?.addEventListener('click', () => post('win:minimize'));
  $('#btnWinMax')?.addEventListener('click', () => post('win:maximize'));
  $('#btnWinClose')?.addEventListener('click', () => post('win:close'));

  const bindDrag = (el) => {
    if (!el) return;
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.detail === 2) {
        post('win:maximize');
      } else {
        post('win:drag');
      }
    });
  };
  bindDrag($('#winDragRegion'));
  bindDrag($('#winBrand'));

  const setMaxIcon = (isMax) => {
    const icon = $('#iconWinMax');
    const btn = $('#btnWinMax');
    if (icon) {
      icon.innerHTML = isMax
        ? '<rect x="0.8" y="2.4" width="6.8" height="6.8" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M2.6 2.4V0.8h6.6v6.6H7.6" fill="none" stroke="currentColor" stroke-width="1.2"/>'
        : '<rect x="0.8" y="0.8" width="8.4" height="8.4" fill="none" stroke="currentColor" stroke-width="1.2"/>';
    }
    if (btn) btn.title = isMax ? 'Восстановить' : 'Развернуть';
  };

  wv.addEventListener('message', (ev) => {
    if (ev.data === 'window:maximized') setMaxIcon(true);
    else if (ev.data === 'window:normal') setMaxIcon(false);
  });

  post('win:getstate');
  const effectiveBackdrop = state.windowTransparency ? (state.windowBackdrop || 'acrylic') : 'none';
  const effectiveOpacity = state.windowTransparency ? (state.windowOpacity || 85) : 100;
  post(`win:appearance:${state.theme}|${effectiveBackdrop}|${effectiveOpacity}`);
}

// Init
initWindowTitlebar();
applyAppearance();
populateSiteSelect();
updateLiveButton();
fetchStatus();
checkAppUpdate(false);
