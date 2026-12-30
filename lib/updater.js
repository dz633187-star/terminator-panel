const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const { timingSafeEqualStr, recordDiagLog } = require('./security');

const GITHUB_REPO = 'dz633187-star/terminator-panel';
const ALLOWED_REDIRECT_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
const MAX_UPDATE_BYTES = 250 * 1024 * 1024;

function isAllowedReleaseAssetUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'https:') return false;
    if (u.hostname.toLowerCase() !== 'github.com') return false;
    if (u.pathname.includes('..')) return false;
    const prefix = `/${GITHUB_REPO}/releases/download/`;
    return u.pathname.toLowerCase().startsWith(prefix.toLowerCase());
  } catch {
    return false;
  }
}

function isAllowedDownloadRedirectUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'https:') return false;
    return ALLOWED_REDIRECT_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function compareSemver(a, b) {
  const pa = String(a).replace(/^v/i, '').split('.').map(Number);
  const pb = String(b).replace(/^v/i, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

function verifyExeAuthenticodeSignature(exePath) {
  if (process.platform !== 'win32') {
    return { valid: false, status: 'UnsupportedPlatform', statusMessage: 'Authenticode check requires Windows', subject: '', thumbprint: '' };
  }
  const script = [
    "$ProgressPreference = 'SilentlyContinue'",
    '$sig = Get-AuthenticodeSignature -LiteralPath $env:TARGET_EXE',
    '$obj = [PSCustomObject]@{',
    '  status = [string]$sig.Status',
    '  statusMessage = [string]$sig.StatusMessage',
    '  subject = if ($sig.SignerCertificate) { [string]$sig.SignerCertificate.Subject } else { "" }',
    '  thumbprint = if ($sig.SignerCertificate) { [string]$sig.SignerCertificate.Thumbprint } else { "" }',
    '}',
    '$obj | ConvertTo-Json -Compress',
  ].join('\n');
  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      env: { ...process.env, TARGET_EXE: exePath },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
    }
  );
  const parsed = JSON.parse(String(out || '{}').trim());
  const status = String(parsed.status || 'Unknown');
  return {
    valid: status === 'Valid',
    status,
    statusMessage: String(parsed.statusMessage || ''),
    subject: String(parsed.subject || ''),
    thumbprint: String(parsed.thumbprint || ''),
  };
}

async function fetchFollowingAllowedRedirects(startUrl, fetchImpl = fetch, maxHops = 5, timeoutMs = 120000) {
  let currentUrl = startUrl;
  for (let hop = 0; hop <= maxHops; hop++) {
    if (hop === 0 && !isAllowedReleaseAssetUrl(currentUrl)) {
      throw new Error(`Запрещённый источник загрузки: ${currentUrl}`);
    }
    if (hop > 0 && !isAllowedDownloadRedirectUrl(currentUrl)) {
      throw new Error('Запрещённый редирект при загрузке обновления');
    }
    const resp = await fetchImpl(currentUrl, {
      headers: { 'User-Agent': 'TerminatorPanel' },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if ([301, 302, 303, 307, 308].includes(resp.status)) {
      const loc = resp.headers.get('location');
      if (!loc) throw new Error('Некорректный редирект при загрузке обновления');
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }
    return resp;
  }
  throw new Error('Превышено число редиректов при загрузке обновления');
}

async function extractExpectedSha256(rel, exeAsset, fetchImpl = fetch) {
  const digest = String(exeAsset?.digest || '').trim();
  const digestMatch = digest.match(/^sha256:([0-9a-f]{64})$/i);
  if (digestMatch) return digestMatch[1].toLowerCase();

  const checksumAsset = (rel.assets || []).find((a) => {
    const n = String(a.name || '').toLowerCase();
    return (n === `${String(exeAsset.name).toLowerCase()}.sha256` || n === 'sha256sums' || n === 'sha256sums.txt')
      && isAllowedReleaseAssetUrl(a.browser_download_url);
  });
  if (!checksumAsset) return '';
  const resp = await fetchFollowingAllowedRedirects(checksumAsset.browser_download_url, fetchImpl, 5, 15000);
  if (!resp.ok) return '';
  const text = await resp.text();
  const exeNameLower = String(exeAsset.name || '').toLowerCase();
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (m && m[2].trim().toLowerCase() === exeNameLower) {
      return m[1].toLowerCase();
    }
  }
  const bare = text.trim().match(/^([0-9a-f]{64})$/i);
  return bare ? bare[1].toLowerCase() : '';
}

function createUpdater({ appVersion, appDir, deps = {} }) {
  const currentDeps = {
    fetchImpl: deps.fetchImpl || fetch,
    verifySigImpl: deps.verifySigImpl || verifyExeAuthenticodeSignature,
    spawnImpl: deps.spawnImpl || spawn,
    exitImpl: deps.exitImpl || ((code) => process.exit(code)),
    tmpDir: deps.tmpDir || os.tmpdir(),
  };

  let updateProgress = { status: 'idle', percent: 0, downloadedMb: 0, totalMb: 0, error: '' };
  let lastTmpExe = '';

  function getProgress() {
    return { ...updateProgress };
  }

  function getLastTmpExe() {
    return lastTmpExe;
  }

  function resetState(nextDeps = null) {
    updateProgress = { status: 'idle', percent: 0, downloadedMb: 0, totalMb: 0, error: '' };
    lastTmpExe = '';
    if (nextDeps) {
      Object.assign(currentDeps, nextDeps);
    }
  }

  async function checkForUpdate() {
    const resp = await currentDeps.fetchImpl(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TerminatorPanel' },
    });
    if (!resp.ok) {
      return { ok: true, currentVersion: appVersion, hasUpdate: false };
    }
    const rel = await resp.json();
    const latestVersion = (rel.tag_name || '').replace(/^v/i, '');
    const exeAsset = (rel.assets || []).find(
      (a) => String(a.name || '').toLowerCase().endsWith('.exe') && isAllowedReleaseAssetUrl(a.browser_download_url)
    );
    const hasUpdate = Boolean(latestVersion && compareSemver(latestVersion, appVersion) > 0 && exeAsset);
    const digestMatch = String(exeAsset?.digest || '').match(/^sha256:([0-9a-f]{64})$/i);
    return {
      ok: true,
      currentVersion: appVersion,
      latestVersion,
      tagName: rel.tag_name || '',
      assetName: exeAsset?.name || '',
      assetSize: Number(exeAsset?.size) || 0,
      sha256: digestMatch ? digestMatch[1].toLowerCase() : '',
      hasUpdate,
      downloadUrl: exeAsset?.browser_download_url || '',
      releaseUrl: rel.html_url || '',
      releaseName: rel.name || '',
      publishedAt: rel.published_at || '',
      changelog: rel.body || '',
    };
  }

  function registerRoutes(app) {
    app.get('/api/app/update-check', async (_req, res) => {
      try {
        const result = await checkForUpdate();
        res.json(result);
      } catch (err) {
        res.json({ ok: true, currentVersion: appVersion, hasUpdate: false, error: err.message });
      }
    });

    app.get('/api/app/update-progress', (_req, res) => {
      res.json({ ok: true, ...updateProgress });
    });

    app.post('/api/app/update-install', async (req, res) => {
      let tmpExe = '';
      try {
        const { downloadUrl, tagName } = req.body || {};
        if (downloadUrl && !isAllowedReleaseAssetUrl(downloadUrl)) {
          return res.status(400).json({
            ok: false,
            error: `Разрешены обновления только из официального репозитория ${GITHUB_REPO}`,
          });
        }
        if (updateProgress.status === 'downloading' || updateProgress.status === 'verifying') {
          return res.json({ ok: true, started: true });
        }

        const safeTag = typeof tagName === 'string' && /^v?\d+\.\d+\.\d+(-[a-zA-Z0-9._-]+)?$/.test(tagName.trim())
          ? tagName.trim()
          : '';
        const releaseApiUrl = safeTag
          ? `https://api.github.com/repos/${GITHUB_REPO}/releases/tags/${encodeURIComponent(safeTag)}`
          : `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;

        const relResp = await currentDeps.fetchImpl(releaseApiUrl, {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TerminatorPanel' },
          signal: AbortSignal.timeout(15000),
        });
        if (!relResp.ok) {
          return res.status(400).json({ ok: false, error: `Не удалось получить метаданные релиза (HTTP ${relResp.status})` });
        }
        const rel = await relResp.json();
        const exeAsset = (rel.assets || []).find(
          (a) => String(a.name || '').toLowerCase().endsWith('.exe') && isAllowedReleaseAssetUrl(a.browser_download_url)
        );
        if (!exeAsset) {
          return res.status(400).json({ ok: false, error: 'В официальном релизе не найден установочный EXE' });
        }
        if (downloadUrl && downloadUrl !== exeAsset.browser_download_url) {
          return res.status(400).json({
            ok: false,
            error: `Разрешены обновления только из официального репозитория ${GITHUB_REPO}`,
          });
        }

        updateProgress = { status: 'downloading', percent: 0, downloadedMb: 0, totalMb: 0, error: '' };
        recordDiagLog('info', 'updater', `Update download started from official repo: ${exeAsset.browser_download_url}`);
        res.json({ ok: true, started: true });

        tmpExe = path.join(currentDeps.tmpDir, `TerminatorPanel-Setup-${crypto.randomBytes(6).toString('hex')}.exe`);
        lastTmpExe = tmpExe;
        const resp = await fetchFollowingAllowedRedirects(exeAsset.browser_download_url, currentDeps.fetchImpl);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

        const totalBytes = Number(resp.headers.get('content-length')) || Number(exeAsset.size) || 0;
        const reader = resp.body.getReader();
        const chunks = [];
        let received = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.length;
          if (received > MAX_UPDATE_BYTES) {
            throw new Error('Размер файла обновления превышает допустимый лимит (250 МБ)');
          }
          chunks.push(Buffer.from(value));
          const pct = totalBytes > 0 ? Math.min(100, Math.round((received / totalBytes) * 100)) : 0;
          updateProgress = {
            status: 'downloading',
            percent: pct,
            downloadedMb: Number((received / (1024 * 1024)).toFixed(1)),
            totalMb: Number((totalBytes / (1024 * 1024)).toFixed(1)),
            error: '',
          };
        }

        const buf = Buffer.concat(chunks);
        updateProgress = { ...updateProgress, status: 'verifying', percent: 100 };

        if (buf.length < 64 || buf[0] !== 0x4D || buf[1] !== 0x5A) {
          throw new Error('Скачанный файл не является корректным Windows EXE (ошибка заголовка PE)');
        }
        if (Number(exeAsset.size) > 0 && buf.length !== Number(exeAsset.size)) {
          throw new Error(`Несовпадение размера файла обновления (${buf.length} != ${exeAsset.size})`);
        }

        const expectedSha256 = await extractExpectedSha256(rel, exeAsset, currentDeps.fetchImpl);
        if (!expectedSha256) {
          throw new Error('Не найден эталонный SHA-256 хеш в метаданных релиза — установка отменена');
        }
        const actualSha256 = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
        if (!timingSafeEqualStr(actualSha256, expectedSha256)) {
          throw new Error('Контрольная сумма SHA-256 файла обновления не совпадает!');
        }

        fs.writeFileSync(tmpExe, buf);

        if (process.platform === 'win32') {
          const sig = currentDeps.verifySigImpl(tmpExe);
          if (sig && sig.status === 'HashMismatch') {
            throw new Error('Цифровая подпись EXE повреждена (HashMismatch). Установка заблокирована.');
          }
          if (process.env.TERMINATOR_REQUIRE_AUTHENTICODE === '1' && (!sig || !sig.valid)) {
            throw new Error(`Цифровая подпись EXE не прошла проверку (${sig?.status || 'Unknown'}). Установка заблокирована.`);
          }
          if (sig && sig.valid) {
            recordDiagLog('info', 'updater', `Authenticode OK (${sig.thumbprint || 'signed'})`);
          } else {
            recordDiagLog('info', 'updater', `Authenticode status: ${sig?.status || 'Unknown'} (SHA-256 verified)`);
          }
        }

        updateProgress = { ...updateProgress, status: 'launching', percent: 100 };

        const installDir = process.env.TERMINATOR_APP_DIR || appDir;
        recordDiagLog('info', 'updater', `Launching verified updater for dir: ${installDir}`);
        const child = currentDeps.spawnImpl(tmpExe, ['--update', '--dir', installDir], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
        if (child && typeof child.unref === 'function') child.unref();
        setTimeout(() => currentDeps.exitImpl(0), 600);
      } catch (err) {
        if (tmpExe) {
          try { if (fs.existsSync(tmpExe)) fs.unlinkSync(tmpExe); } catch (_) {}
        }
        recordDiagLog('error', 'updater', err.message || 'Update failed');
        updateProgress = { status: 'error', percent: 0, downloadedMb: 0, totalMb: 0, error: err.message };
        if (!res.headersSent) {
          res.status(400).json({ ok: false, error: err.message || 'Ошибка обновления' });
        }
      }
    });
  }

  return {
    registerRoutes,
    checkForUpdate,
    getProgress,
    getLastTmpExe,
    resetState,
  };
}

module.exports = {
  GITHUB_REPO,
  ALLOWED_REDIRECT_HOSTS,
  isAllowedReleaseAssetUrl,
  isAllowedDownloadRedirectUrl,
  compareSemver,
  verifyExeAuthenticodeSignature,
  fetchFollowingAllowedRedirects,
  extractExpectedSha256,
  createUpdater,
};
