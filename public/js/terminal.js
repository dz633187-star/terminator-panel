// --- SSH Terminal (xterm.js + WebGL + binary WebSocket) ---
function createTerminalTab(title, initialCmd = '') {
  const id = `term-${++state.termCounter}`;
  const label = title || `SSH #${state.termCounter}`;

  const pane = document.createElement('div');
  pane.className = 'term-pane';
  pane.id = id;
  $('#terminalStage').appendChild(pane);

  const term = new window.Terminal({
    cursorBlink: true,
    scrollback: 3000,
    fastScrollModifier: 'alt',
    smoothScrollDuration: 0,
    fontSize: 13.5,
    fontFamily: "'JetBrains Mono', Consolas, monospace",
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

  let renderer = 'dom';
  let webglAddon = null;
  if (window.WebglAddon && window.WebglAddon.WebglAddon) {
    try {
      webglAddon = new window.WebglAddon.WebglAddon();
      renderer = 'webgl';
      term.loadAddon(webglAddon);
    } catch (_) {
      renderer = 'dom';
    }
  }

  const tabObj = { id, deviceTabId: state.activeDeviceTabId, label, term, fitAddon, ws: null, pane, closing: false, exitShown: false, renderer };
  if (webglAddon) {
    webglAddon.onContextLoss(() => {
      tabObj.renderer = 'dom';
      try { webglAddon.dispose(); } catch (_) {}
    });
  }
  state.termTabs.push(tabObj);
  activateTerminalTab(id);

  setTimeout(() => {
    fitAddon.fit();
    connectTerminalWs(tabObj, initialCmd);
  }, 50);
}

function connectTerminalWs(tabObj, initialCmd = '') {
  if (!state.connected) {
    tabObj.term.writeln('\x1b[33mНет активного SSH-подключения.\x1b[0m Нажмите "Подключить SSH" вверху.');
    return;
  }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const cols = tabObj.term.cols || 100;
  const rows = tabObj.term.rows || 30;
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

  tabObj.term.onData((data) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'input', data }));
    }
  });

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
      }, 30);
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
    if (!active || !active.ws || active.ws.readyState !== WebSocket.OPEN) {
      return toast('Терминал не подключен', 'err');
    }
    active.ws.send(JSON.stringify({ type: 'input', data: btn.dataset.cmd + '\n' }));
    active.term.focus();
  });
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

