'use strict';
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '.tmp');
fs.mkdirSync(root, { recursive: true });
const dataDir = fs.mkdtempSync(path.join(root, 'store-'));
process.env.BB_DATA_DIR = dataDir;
const store = require('../store');
// dataDir 是本项目 test/.tmp 下本测试新建的独立目录。
after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

test('missing JSON returns the provided fallback and valid JSON round-trips', () => {
  const file = path.join(dataDir, 'missing.json');
  const fallback = [];
  assert.equal(store.readJson(file, fallback), fallback);
  store.atomicWrite(file, [{ id: 'existing' }]);
  assert.deepEqual(store.readJson(file, fallback), [{ id: 'existing' }]);
});

test('corrupt tenants cannot be silently replaced during addTenant', () => {
  const file = path.join(dataDir, 'tenants.json');
  const original = '[{"id":"valuable-record"},';
  fs.writeFileSync(file, original);
  assert.throws(() => store.addTenant({ id: 'new' }), SyntaxError);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('corrupt booking document throws instead of returning an empty collection', () => {
  const dir = path.join(dataDir, 'tenants', 'venue');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'bookings.json');
  const original = '{broken booking data';
  fs.writeFileSync(file, original);
  assert.throws(() => store.readTenantDoc('venue', 'bookings', []), SyntaxError);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('non-ENOENT filesystem error is propagated unchanged', () => {
  const read = fs.readFileSync;
  const error = Object.assign(new Error('simulated access denial'), { code: 'EACCES' });
  try {
    fs.readFileSync = () => { throw error; };
    assert.throws(() => store.readJson(path.join(dataDir, 'denied.json'), []), e => e === error);
  } finally {
    fs.readFileSync = read;
  }
});
