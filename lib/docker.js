const { getSessionId, handleApiError } = require('./security');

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
      ? namesMatch[1].trim().split(/\s+/).filter((n) => n && n !== '_' && n !== 'localhost')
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

async function detectPortProtocols(ssh, ports, sessionId = 'default') {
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

function registerDockerAndSitesRoutes(app, { ssh }) {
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

      const protoMap = await detectPortProtocols(ssh, allSites.map((s) => s.port), sessionId);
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
      const protoMap = await detectPortProtocols(ssh, ports, getSessionId(req));
      const results = {};
      for (const [p, info] of Object.entries(protoMap)) {
        results[p] = info.code;
      }
      res.json({ ok: true, results, details: protoMap });
    } catch (err) {
      handleApiError(res, err);
    }
  });
}

module.exports = {
  parseJsonLines,
  parseNginxConfig,
  parseCaddyConfig,
  parseDockerPublishedSites,
  detectPortProtocols,
  registerDockerAndSitesRoutes,
};
