const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vault = require('../vault');

class StorageCorruptError extends Error {
  constructor(message, { file = '', backupFile = '', corruptCopy = '', cause = null } = {}) {
    super(message);
    this.name = 'StorageCorruptError';
    this.code = 'STORAGE_CORRUPT';
    this.file = file;
    this.backupFile = backupFile;
    this.corruptCopy = corruptCopy;
    if (cause) this.cause = cause;
  }
}

let loggerFn = () => {};

function setLogger(fn) {
  loggerFn = typeof fn === 'function' ? fn : () => {};
}

function getDataDir() {
  return process.env.TERMINATOR_DATA_DIR || path.join(__dirname, '..', 'data');
}

function getPasswordsFile() {
  return path.join(getDataDir(), 'passwords.json');
}

function getServersFile() {
  return path.join(getDataDir(), 'servers.json');
}

function getSettingsFile() {
  return path.join(getDataDir(), 'settings.json');
}

function getKnownHostsFile() {
  return path.join(getDataDir(), 'known_hosts.json');
}

function getBackupFile(filePath) {
  return `${filePath}.bak`;
}

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function fsyncFdSafe(fd) {
  try {
    fs.fsyncSync(fd);
  } catch (err) {
    if (err && (err.code === 'EINVAL' || err.code === 'EROFS' || err.code === 'EPERM')) {
      return;
    }
    throw err;
  }
}

function writeBufferSynced(filePath, buf, mode) {
  const openOpts = mode !== undefined ? mode : 0o600;
  const fd = fs.openSync(filePath, 'w', openOpts);
  try {
    let offset = 0;
    while (offset < buf.length) {
      offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
    fsyncFdSafe(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  const view = new Int32Array(sab);
  Atomics.wait(view, 0, 0, ms);
}

function renameWithRetry(src, dst, retries = 5) {
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      fs.renameSync(src, dst);
      return;
    } catch (err) {
      const retryable = err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES');
      if (!retryable || attempt === retries - 1) throw err;
      sleepSync(20 * (attempt + 1));
    }
  }
}

function isValidJsonText(raw) {
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
}

function writeRawAtomic(filePath, content, { backup = true, backupValidJsonOnly = true, mode } = {}) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;

  if (backup && fs.existsSync(filePath)) {
    try {
      const prevRaw = fs.readFileSync(filePath, 'utf8');
      if (!backupValidJsonOnly || isValidJsonText(prevRaw)) {
        const bakFile = getBackupFile(filePath);
        const bakTmp = `${bakFile}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
        writeBufferSynced(bakTmp, Buffer.from(prevRaw, 'utf8'), mode);
        try {
          renameWithRetry(bakTmp, bakFile);
        } catch (err) {
          try { if (fs.existsSync(bakTmp)) fs.unlinkSync(bakTmp); } catch (_) {}
          throw err;
        }
      }
    } catch (err) {
      loggerFn('warn', 'storage', `Не удалось обновить резервную копию ${path.basename(filePath)}: ${err.message}`);
    }
  }

  try {
    writeBufferSynced(tmpPath, buf, mode);
    renameWithRetry(tmpPath, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
    throw err;
  }
}

function writeJsonAtomic(filePath, data, opts = {}) {
  const json = JSON.stringify(data, null, 2);
  writeRawAtomic(filePath, json, { backup: true, backupValidJsonOnly: true, ...opts });
}

function preserveCorruptCopy(filePath) {
  try {
    if (!fs.existsSync(filePath)) return '';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const suffix = crypto.randomBytes(3).toString('hex');
    const corruptCopy = `${filePath}.corrupt.${stamp}-${suffix}`;
    fs.copyFileSync(filePath, corruptCopy);
    return corruptCopy;
  } catch (err) {
    loggerFn('error', 'storage', `Не удалось сохранить копию повреждённого файла ${path.basename(filePath)}: ${err.message}`);
    return '';
  }
}

function tryReadAndValidateJson(filePath, validator) {
  const raw = fs.readFileSync(filePath, 'utf8');
  if (!raw.trim()) {
    throw new SyntaxError('Файл пустой');
  }
  const parsed = JSON.parse(raw);
  if (typeof validator === 'function' && !validator(parsed)) {
    throw new TypeError('Некорректная структура JSON');
  }
  return parsed;
}

function readJsonSafe(filePath, defaultValueOrFactory, { validator, createIfMissing = true } = {}) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const checkValid = typeof validator === 'function'
    ? validator
    : (v) => v !== null && typeof v === 'object';

  const makeDefault = () => (typeof defaultValueOrFactory === 'function'
    ? defaultValueOrFactory()
    : JSON.parse(JSON.stringify(defaultValueOrFactory)));

  const backupFile = getBackupFile(filePath);

  if (!fs.existsSync(filePath)) {
    if (fs.existsSync(backupFile)) {
      try {
        const recovered = tryReadAndValidateJson(backupFile, checkValid);
        writeJsonAtomic(filePath, recovered, { backup: false });
        loggerFn('warn', 'storage', `Файл ${path.basename(filePath)} отсутствовал и восстановлен из резервной копии`);
        return recovered;
      } catch (err) {
        throw new StorageCorruptError(
          `Основной файл ${path.basename(filePath)} отсутствует, а резервная копия повреждена (${err.message})`,
          { file: filePath, backupFile, cause: err }
        );
      }
    }
    const def = makeDefault();
    if (createIfMissing) {
      writeJsonAtomic(filePath, def, { backup: false });
    }
    return def;
  }

  let primaryErr;
  try {
    return tryReadAndValidateJson(filePath, checkValid);
  } catch (err) {
    primaryErr = err;
  }

  const corruptCopy = preserveCorruptCopy(filePath);
  loggerFn('error', 'storage', `Повреждён файл ${path.basename(filePath)}: ${primaryErr.message}${corruptCopy ? ` (сохранена копия ${path.basename(corruptCopy)})` : ''}`);

  if (fs.existsSync(backupFile)) {
    try {
      const recovered = tryReadAndValidateJson(backupFile, checkValid);
      writeJsonAtomic(filePath, recovered, { backup: false });
      loggerFn('warn', 'storage', `Файл ${path.basename(filePath)} автоматически восстановлен из ${path.basename(backupFile)}`);
      return recovered;
    } catch (bakErr) {
      throw new StorageCorruptError(
        `Файл ${path.basename(filePath)} и резервная копия повреждены (${primaryErr.message}). Повреждённая копия сохранена${corruptCopy ? `: ${path.basename(corruptCopy)}` : ''}.`,
        { file: filePath, backupFile, corruptCopy, cause: bakErr }
      );
    }
  }

  throw new StorageCorruptError(
    `Файл ${path.basename(filePath)} повреждён (${primaryErr.message}), резервная копия отсутствует. Повреждённая копия сохранена${corruptCopy ? `: ${path.basename(corruptCopy)}` : ''}.`,
    { file: filePath, backupFile, corruptCopy, cause: primaryErr }
  );
}

function ensureDataDir() {
  const dir = getDataDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const defaults = [
    [getPasswordsFile(), []],
    [getServersFile(), { activeId: null, items: [] }],
    [getSettingsFile(), {}],
    [getKnownHostsFile(), {}],
  ];
  for (const [file, def] of defaults) {
    if (!fs.existsSync(file) && !fs.existsSync(getBackupFile(file))) {
      writeJsonAtomic(file, def, { backup: false });
    }
  }
}

function sanitizePasswordEntry(item) {
  return {
    id: item.id,
    siteName: item.siteName || '',
    siteUrl: item.siteUrl || '',
    username: item.username || '',
    note: item.note || '',
    updatedAt: item.updatedAt || '',
    hasPassword: Boolean(item.password),
  };
}

function sanitizeServerEntry(item) {
  return {
    id: item.id,
    name: item.name || '',
    host: item.host || '',
    host2: item.host2 || '',
    port: Number(item.port) || 22,
    username: item.username || '',
    mac: item.mac || '',
    updatedAt: item.updatedAt || '',
    hasPassword: Boolean(item.password),
  };
}

function readPasswordsRaw() {
  const file = getPasswordsFile();
  const items = readJsonSafe(file, () => [], { validator: Array.isArray });
  let migrated = false;
  for (const item of items) {
    if (item && item.password && !vault.isEncrypted(item.password)) {
      item.password = vault.encryptSecret(item.password, `password:${item.id}`);
      migrated = true;
    }
  }
  if (migrated) {
    writeJsonAtomic(file, items);
    loggerFn('info', 'vault', 'Migrated plaintext passwords to encrypted DPAPI vault');
  }
  return items;
}

function writePasswordsRaw(items) {
  writeJsonAtomic(getPasswordsFile(), items);
}

function readServersRaw() {
  const file = getServersFile();
  const data = readJsonSafe(file, () => ({ activeId: null, items: [] }), {
    validator: (v) => isPlainObject(v) && (v.items === undefined || Array.isArray(v.items)),
  });
  if (!Array.isArray(data.items)) data.items = [];
  let migrated = false;
  for (const item of data.items) {
    if (item && item.password && !vault.isEncrypted(item.password)) {
      item.password = vault.encryptSecret(item.password, `server:${item.id}`);
      migrated = true;
    }
  }
  if (migrated) {
    writeJsonAtomic(file, data);
    loggerFn('info', 'vault', 'Migrated plaintext SSH passwords to encrypted DPAPI vault');
  }
  return data;
}

function writeServersRaw(data) {
  writeJsonAtomic(getServersFile(), data);
}

function readSettings() {
  return readJsonSafe(getSettingsFile(), () => ({}), { validator: isPlainObject });
}

function writeSettings(settings) {
  writeJsonAtomic(getSettingsFile(), settings);
}

function readKnownHosts() {
  return readJsonSafe(getKnownHostsFile(), () => ({}), { validator: isPlainObject });
}

function writeKnownHosts(map) {
  writeJsonAtomic(getKnownHostsFile(), map);
}

function resolveStoredServerPassword({ serverId, host, host2, port, username } = {}) {
  const data = readServersRaw();
  const cleanHost = String(host || '').trim();
  const cleanHost2 = String(host2 || '').trim();
  const cleanPort = Number(port) || 22;
  const cleanUser = String(username || '').trim();

  let found = serverId ? data.items.find((s) => s.id === serverId) : null;
  if (!found && cleanHost && cleanUser) {
    found = data.items.find((s) => {
      const portMatch = Number(s.port || 22) === cleanPort;
      const userMatch = s.username === cleanUser;
      if (!portMatch || !userMatch) return false;
      const hosts = [s.host, s.host2].filter(Boolean);
      return hosts.includes(cleanHost) || (cleanHost2 && hosts.includes(cleanHost2));
    });
  }
  if (!found || !found.password) return '';
  return vault.decryptSecret(found.password, `server:${found.id}`);
}

module.exports = {
  StorageCorruptError,
  setLogger,
  getDataDir,
  getPasswordsFile,
  getServersFile,
  getSettingsFile,
  getKnownHostsFile,
  getBackupFile,
  ensureDataDir,
  writeRawAtomic,
  writeJsonAtomic,
  readJsonSafe,
  readJson: readJsonSafe,
  writeJson: writeJsonAtomic,
  sanitizePasswordEntry,
  sanitizeServerEntry,
  readPasswordsRaw,
  writePasswordsRaw,
  readServersRaw,
  writeServersRaw,
  readSettings,
  writeSettings,
  readKnownHosts,
  writeKnownHosts,
  resolveStoredServerPassword,
};
