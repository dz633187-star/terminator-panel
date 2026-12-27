const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ENVELOPE_PREFIX = 'enc:v1:';
const DPAPI_ENTROPY = 'TerminatorPanel-DPAPI-Vault-v1';
const KEY_LENGTH = 32;
const IV_LENGTH = 12;

let cachedVault = null;

function getDataDir() {
  return process.env.TERMINATOR_DATA_DIR || path.join(__dirname, 'data');
}

function getKeyFilePath(dataDir = getDataDir()) {
  return process.platform === 'win32'
    ? path.join(dataDir, 'vault.key.dpapi')
    : path.join(dataDir, 'vault.key');
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function writeAtomic(filePath, content, options = {}) {
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmpPath, content, options);
  fs.renameSync(tmpPath, filePath);
}

function dpapiProtect(rawBuf) {
  const script = [
    "$ProgressPreference = 'SilentlyContinue'",
    'Add-Type -AssemblyName System.Security',
    '$raw = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
    `$ent = [Text.Encoding]::UTF8.GetBytes('${DPAPI_ENTROPY}')`,
    '$enc = [Security.Cryptography.ProtectedData]::Protect($raw, $ent, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($enc))',
  ].join('; ');

  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      input: rawBuf.toString('base64'),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    }
  );
  const b64 = String(out || '').trim();
  if (!b64) {
    throw new Error('Windows DPAPI Protect вернул пустой результат');
  }
  return b64;
}

function dpapiUnprotect(protectedB64) {
  const script = [
    "$ProgressPreference = 'SilentlyContinue'",
    'Add-Type -AssemblyName System.Security',
    '$enc = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
    `$ent = [Text.Encoding]::UTF8.GetBytes('${DPAPI_ENTROPY}')`,
    '$raw = [Security.Cryptography.ProtectedData]::Unprotect($enc, $ent, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($raw))',
  ].join('; ');

  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      input: String(protectedB64 || '').trim(),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    }
  );
  const b64 = String(out || '').trim();
  if (!b64) {
    throw new Error('Windows DPAPI Unprotect вернул пустой результат');
  }
  return Buffer.from(b64, 'base64');
}

function getMasterKey() {
  const dataDir = getDataDir();
  if (cachedVault && cachedVault.dir === dataDir && cachedVault.keyBuf.length === KEY_LENGTH) {
    return cachedVault.keyBuf;
  }

  ensureDir(dataDir);
  const keyFile = getKeyFilePath(dataDir);

  let keyBuf;
  if (fs.existsSync(keyFile)) {
    const rawText = fs.readFileSync(keyFile, 'utf8').trim();
    if (process.platform === 'win32') {
      keyBuf = dpapiUnprotect(rawText);
    } else {
      keyBuf = Buffer.from(rawText, 'base64');
    }
    if (!Buffer.isBuffer(keyBuf) || keyBuf.length !== KEY_LENGTH) {
      throw new Error('Повреждён мастер-ключ хранилища паролей');
    }
  } else {
    keyBuf = crypto.randomBytes(KEY_LENGTH);
    if (process.platform === 'win32') {
      const protectedB64 = dpapiProtect(keyBuf);
      writeAtomic(keyFile, protectedB64, { encoding: 'utf8' });
    } else {
      writeAtomic(keyFile, keyBuf.toString('base64'), { encoding: 'utf8', mode: 0o600 });
      try { fs.chmodSync(keyFile, 0o600); } catch (_) {}
    }
  }

  cachedVault = { dir: dataDir, keyBuf };
  return keyBuf;
}

function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(ENVELOPE_PREFIX);
}

function encryptSecret(plaintext, aad = '') {
  if (plaintext === undefined || plaintext === null || plaintext === '') return '';
  const str = String(plaintext);
  if (isEncrypted(str)) return str;

  const key = getMasterKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  if (aad) {
    cipher.setAAD(Buffer.from(String(aad), 'utf8'));
  }
  const ct = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENVELOPE_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

function decryptSecret(value, aad = '') {
  if (value === undefined || value === null || value === '') return '';
  const str = String(value);
  if (!isEncrypted(str)) return str;

  const rest = str.slice(ENVELOPE_PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 3) {
    throw new Error('Некорректный формат зашифрованной записи');
  }
  const [ivB64, tagB64, ctB64] = parts;
  const key = getMasterKey();
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ct = Buffer.from(ctB64, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  if (aad) {
    decipher.setAAD(Buffer.from(String(aad), 'utf8'));
  }
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return pt.toString('utf8');
}

function getVaultInfo() {
  const dataDir = getDataDir();
  const keyFile = getKeyFilePath(dataDir);
  return {
    backend: process.platform === 'win32' ? 'Windows DPAPI + AES-256-GCM' : 'Local Key + AES-256-GCM',
    keyFileExists: fs.existsSync(keyFile),
    keyFileName: path.basename(keyFile),
    algorithm: 'aes-256-gcm',
  };
}

function resetVaultCache() {
  cachedVault = null;
}

module.exports = {
  encryptSecret,
  decryptSecret,
  isEncrypted,
  getVaultInfo,
  resetVaultCache,
};
