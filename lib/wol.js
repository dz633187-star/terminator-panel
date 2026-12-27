const fs = require('fs');
const os = require('os');
const dgram = require('dgram');
const { execFile } = require('child_process');
const { getSessionId, handleApiError, recordDiagLog } = require('./security');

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

async function detectServerMac(ssh, sessionId, targetHost) {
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

async function probeWemosDevice(storage, cfgInput = null, timeoutMs = 2000) {
  const settings = storage.readSettings();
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

async function sendWolViaWemos(storage, mac, broadcastOverride = '', portOverride = 0, cfgInput = null) {
  const probe = await probeWemosDevice(storage, cfgInput, 2000);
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

function registerWolRoutes(app, { ssh, storage }) {
  app.post('/api/wol/detect', async (req, res) => {
    try {
      const sessionId = getSessionId(req);
      const session = ssh.getSession(sessionId);
      const { serverId, host, port, username, save = true } = req.body || {};
      const targetHost = String(host || session.config.host || '').trim();
      const detected = await detectServerMac(ssh, sessionId, targetHost);
      if (!detected.mac) {
        return res.status(404).json({ ok: false, error: 'Не удалось определить MAC-адрес (подключитесь по SSH или укажите MAC вручную)' });
      }
      let savedItem = null;
      const data = storage.readServersRaw();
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
          storage.writeServersRaw(data);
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
        item: savedItem ? storage.sanitizeServerEntry(savedItem) : null,
        items: data.items.map(storage.sanitizeServerEntry),
      });
    } catch (err) {
      handleApiError(res, err);
    }
  });

  app.post('/api/wol/device/probe', async (req, res) => {
    try {
      const settings = storage.readSettings();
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

      const probe = await probeWemosDevice(storage, effectiveCfg, 2200);
      if (probe.activeIp && body.save !== false && settings.wolDevice) {
        settings.wolDevice = { ...normalizeWolDeviceSettings(settings.wolDevice), lastActiveIp: probe.activeIp };
        storage.writeSettings(settings);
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
      handleApiError(res, err);
    }
  });

  app.post('/api/wol/wake', async (req, res) => {
    try {
      const { mac, serverId, broadcast, port, method } = req.body || {};
      let rawMac = String(mac || '').trim();
      if (!rawMac && serverId) {
        const data = storage.readServersRaw();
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

      const settings = storage.readSettings();
      const wolCfg = normalizeWolDeviceSettings(settings.wolDevice || {});
      const requestedMethod = String(method || '').toLowerCase();
      const useMode = ['auto', 'wemos', 'local'].includes(requestedMethod)
        ? requestedMethod
        : (wolCfg.enabled ? wolCfg.mode : 'local');

      let result = null;
      let wemosError = '';

      if (useMode === 'wemos' || (useMode === 'auto' && wolCfg.enabled && (wolCfg.ip1 || wolCfg.ip2))) {
        try {
          result = await sendWolViaWemos(storage, cleanMac, broadcast, port, wolCfg);
          if (result.deviceIp && settings.wolDevice && settings.wolDevice.lastActiveIp !== result.deviceIp) {
            settings.wolDevice.lastActiveIp = result.deviceIp;
            storage.writeSettings(settings);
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
      if (err && err.code === 'STORAGE_CORRUPT') {
        return handleApiError(res, err);
      }
      recordDiagLog('error', 'wol', err.message || 'WoL failed');
      res.status(400).json({ ok: false, error: err.message || 'Не удалось отправить Wake-on-LAN пакет' });
    }
  });
}

module.exports = {
  normalizeMac,
  buildWolPacket,
  ipToUint32,
  uint32ToIp,
  getLocalBroadcastTargets,
  sendWolMagicPacket,
  lookupLocalArpMac,
  detectServerMac,
  normalizeWolDeviceSettings,
  formatWemosBaseUrl,
  probeSingleWemosIp,
  probeWemosDevice,
  sendWolViaWemos,
  registerWolRoutes,
};
