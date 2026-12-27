const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const vault = require('../vault');
const storage = require('../lib/storage');

function withTempDataDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-storage-'));
  const prev = process.env.TERMINATOR_DATA_DIR;
  process.env.TERMINATOR_DATA_DIR = dir;
  vault.resetVaultCache();
  try {
    return fn(dir);
  } finally {
    if (prev === undefined) delete process.env.TERMINATOR_DATA_DIR;
    else process.env.TERMINATOR_DATA_DIR = prev;
    vault.resetVaultCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('writeJsonAtomic writes data, creates .bak on overwrite, and leaves no temp files', () => {
  withTempDataDir((dir) => {
    const file = path.join(dir, 'settings.json');
    storage.writeJsonAtomic(file, { theme: 'dark', v: 1 });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { theme: 'dark', v: 1 });
    assert.equal(fs.existsSync(`${file}.bak`), false);

    storage.writeJsonAtomic(file, { theme: 'light', v: 2 });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { theme: 'light', v: 2 });
    assert.deepEqual(JSON.parse(fs.readFileSync(`${file}.bak`, 'utf8')), { theme: 'dark', v: 1 });

    const tmpFiles = fs.readdirSync(dir).filter((f) => f.includes('.tmp-'));
    assert.deepEqual(tmpFiles, []);
  });
});

test('readJsonSafe preserves .corrupt copy and recovers from valid .bak', () => {
  withTempDataDir((dir) => {
    const file = path.join(dir, 'settings.json');
    storage.writeJsonAtomic(file, { theme: 'dark', pollIntervalMs: 2000 });
    storage.writeJsonAtomic(file, { theme: 'light', pollIntervalMs: 5000 });

    const corruptPayload = '{ "theme": "broken"';
    fs.writeFileSync(file, corruptPayload, 'utf8');

    const logs = [];
    storage.setLogger((level, source, msg) => logs.push({ level, source, msg }));
    try {
      const recovered = storage.readSettings();
      assert.deepEqual(recovered, { theme: 'dark', pollIntervalMs: 2000 });
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { theme: 'dark', pollIntervalMs: 2000 });

      const corruptCopies = fs.readdirSync(dir).filter((f) => f.startsWith('settings.json.corrupt.'));
      assert.equal(corruptCopies.length, 1);
      assert.equal(fs.readFileSync(path.join(dir, corruptCopies[0]), 'utf8'), corruptPayload);
      assert.ok(logs.some((l) => l.level === 'error' && l.source === 'storage'));
    } finally {
      storage.setLogger(() => {});
    }
  });
});

test('readJsonSafe throws STORAGE_CORRUPT when primary and backup are corrupt (no silent empty fallback)', () => {
  withTempDataDir((dir) => {
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, 'NOT_JSON', 'utf8');
    fs.writeFileSync(`${file}.bak`, '{also broken', 'utf8');

    assert.throws(
      () => storage.readSettings(),
      (err) => err instanceof storage.StorageCorruptError && err.code === 'STORAGE_CORRUPT'
    );

    const corruptCopies = fs.readdirSync(dir).filter((f) => f.startsWith('settings.json.corrupt.'));
    assert.equal(corruptCopies.length, 1);
  });
});

test('readPasswordsRaw migrates plaintext passwords to encrypted vault with AAD binding', () => {
  withTempDataDir((dir) => {
    const pwFile = path.join(dir, 'passwords.json');
    fs.writeFileSync(
      pwFile,
      JSON.stringify([{ id: 'p1', siteName: 'Demo', username: 'admin', password: 'secret-value-123' }], null, 2),
      'utf8'
    );

    const items = storage.readPasswordsRaw();
    assert.equal(items.length, 1);
    assert.ok(vault.isEncrypted(items[0].password));
    assert.equal(vault.decryptSecret(items[0].password, 'password:p1'), 'secret-value-123');
    assert.throws(() => vault.decryptSecret(items[0].password, 'password:wrong-id'));

    const onDisk = JSON.parse(fs.readFileSync(pwFile, 'utf8'));
    assert.ok(vault.isEncrypted(onDisk[0].password));
    assert.ok(!JSON.stringify(onDisk).includes('secret-value-123'));
  });
});

test('readJsonSafe recovers missing primary file from valid .bak', () => {
  withTempDataDir((dir) => {
    const file = path.join(dir, 'servers.json');
    storage.writeJsonAtomic(file, { activeId: 's1', items: [{ id: 's1', host: '10.0.0.5', username: 'root' }] });
    storage.writeJsonAtomic(file, { activeId: 's2', items: [{ id: 's2', host: '10.0.0.6', username: 'root' }] });
    fs.unlinkSync(file);

    const recovered = storage.readServersRaw();
    assert.equal(recovered.activeId, 's1');
    assert.equal(recovered.items[0].host, '10.0.0.5');
    assert.equal(fs.existsSync(file), true);
  });
});
