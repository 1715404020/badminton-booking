'use strict';
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '.tmp');
fs.mkdirSync(root, { recursive: true });
const dataDir = fs.mkdtempSync(path.join(root, 'backup-'));
process.env.BB_DATA_DIR = dataDir;
const store = require('../store');
const backup = require('../backup');
const bdir = path.join(dataDir, 'backups');
store.ensureData();
store.atomicWrite(path.join(dataDir, 'admin.json'), { username: 'admin' });
store.atomicWrite(path.join(dataDir, 'tenants.json'), [{ id: 'venue' }]);
store.writeTenantDoc('venue', 'bookings', [{ id: 'booking' }]);
fs.writeFileSync(path.join(dataDir, 'tenants', 'venue', 'ignore.tmp'), 'not a JSON document');
// 独立目录确认为本项目 test/.tmp 下本测试新建的目录。
after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

function listing() { return fs.existsSync(bdir) ? fs.readdirSync(bdir).sort() : []; }
function quietFailure(fn) {
  const log = console.error;
  try { console.error = () => {}; return fn(); } finally { console.error = log; }
}

test('publish only after all JSON files have been copied', () => {
  const rename = fs.renameSync;
  let published = false;
  try {
    fs.renameSync = (from, to) => {
      assert.equal(path.dirname(from), bdir);
      assert.ok(path.basename(from).startsWith('.pending-'));
      assert.equal(fs.existsSync(to), false);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(from, 'tenants', 'venue', 'bookings.json'))), [{ id: 'booking' }]);
      published = true;
      return rename(from, to);
    };
    const dest = backup.backupNow();
    assert.ok(dest && published);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dest, 'admin.json'))), { username: 'admin' });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dest, 'tenants.json'))), [{ id: 'venue' }]);
    assert.equal(fs.existsSync(path.join(dest, 'tenants', 'venue', 'ignore.tmp')), false);
    assert.ok(listing().every(name => !name.startsWith('.pending-')));
  } finally { fs.renameSync = rename; }
});

test('same-second backups publish distinct directories without overwriting previous contents', () => {
  const NativeDate = Date;
  const instant = NativeDate.now();
  try {
    global.Date = class extends NativeDate {
      constructor(...args) { super(...(args.length ? args : [instant])); }
      static now() { return instant; }
    };
    const first = backup.backupNow();
    store.writeTenantDoc('venue', 'bookings', [{ id: 'second-booking' }]);
    const second = backup.backupNow();
    assert.ok(first && second);
    assert.notEqual(first, second);
    assert.equal(path.basename(first).slice(0, 22), path.basename(second).slice(0, 22));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(first, 'tenants', 'venue', 'bookings.json'))), [{ id: 'booking' }]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(second, 'tenants', 'venue', 'bookings.json'))), [{ id: 'second-booking' }]);
  } finally { global.Date = NativeDate; }
});

test('copy failure removes staging and leaves every existing backup unchanged', () => {
  const before = listing();
  const copy = fs.copyFileSync;
  let copied = 0;
  try {
    fs.copyFileSync = (...args) => {
      if (++copied === 2) throw new Error('injected copy failure');
      return copy(...args);
    };
    assert.equal(quietFailure(() => backup.backupNow()), null);
    assert.equal(copied, 2);
    assert.deepEqual(listing(), before);
  } finally { fs.copyFileSync = copy; }
});

test('rename failure removes complete staging without publishing a final directory', () => {
  const before = listing();
  const rename = fs.renameSync;
  try {
    fs.renameSync = () => { throw new Error('injected rename failure'); };
    assert.equal(quietFailure(() => backup.backupNow()), null);
    assert.deepEqual(listing(), before);
  } finally { fs.renameSync = rename; }
});

test('retention deletes only expired formal backup directories after successful publication', () => {
  const old = new Date(Date.now() - 8 * 24 * 3600 * 1000);
  const expired = ['backup_20000101_000000', 'backup_20000101_000001_0123456789abcdef'];
  const protectedNames = ['manual-notes', '.pending-manual', 'backup_not-a-timestamp'];
  for (const name of [...expired, ...protectedNames]) {
    const dir = path.join(bdir, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'marker'), 'keep unless formal backup');
    fs.utimesSync(dir, old, old);
  }
  const file = path.join(bdir, 'backup_20000101_000002');
  fs.writeFileSync(file, 'not a backup directory');
  fs.utimesSync(file, old, old);
  const recent = path.join(bdir, 'backup_20000101_000003');
  fs.mkdirSync(recent);
  // 即使已有备份过期，新备份失败也不能先清理它们。
  const copy = fs.copyFileSync;
  try {
    fs.copyFileSync = () => { throw new Error('injected failure before retention'); };
    assert.equal(quietFailure(() => backup.backupNow()), null);
    for (const name of expired) assert.ok(fs.existsSync(path.join(bdir, name)));
  } finally { fs.copyFileSync = copy; }
  assert.ok(backup.backupNow());
  for (const name of expired) assert.equal(fs.existsSync(path.join(bdir, name)), false);
  for (const name of protectedNames) assert.ok(fs.existsSync(path.join(bdir, name)));
  assert.ok(fs.existsSync(file));
  assert.ok(fs.existsSync(recent));
});
