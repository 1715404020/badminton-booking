'use strict';
const assert = require('node:assert/strict');
const { test, after } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '.tmp');
fs.mkdirSync(root, { recursive: true });
const dataDir = fs.mkdtempSync(path.join(root, 'auth-'));
process.env.BB_DATA_DIR = dataDir;
process.env.BB_ADMIN_PASS = 'admin123';
process.env.BB_TENANT_PASS = 'tenant123';
const store = require('../store');
const auth = require('../auth');
store.ensureDefaultTenant();
auth.initAdmin();
auth.initDefaultTenant();
// 新建的目录已确认位于本项目 test/.tmp 下。
after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

test('failed change preserves sessions; tenant success revokes all target sessions only', () => {
  const session = { role: 'tenant', tenantId: 'default', username: 'tenant' };
  const first = auth.createToken(session);
  const second = auth.createToken(session);
  const admin = auth.createToken({ role: 'admin', tenantId: null, username: 'admin' });
  const other = auth.createToken({ role: 'tenant', tenantId: 'other', username: 'other' });
  assert.equal(auth.changePassword('tenant', 'default', 'wrong', 'newpass99').ok, false);
  assert.ok(auth.getToken(first));
  assert.ok(auth.getToken(second));
  assert.equal(auth.changePassword('tenant', 'default', 'tenant123', 'newpass99').ok, true);
  assert.equal(auth.getToken(first), null);
  assert.equal(auth.getToken(second), null);
  assert.ok(auth.getToken(admin));
  assert.ok(auth.getToken(other));
  assert.equal(auth.verifyCredentials('tenant', 'tenant123'), null);
  assert.equal(auth.verifyCredentials('tenant', 'newpass99').role, 'tenant');
});

test('admin success revokes all admin sessions but preserves tenant sessions', () => {
  const first = auth.createToken({ role: 'admin', tenantId: null, username: 'admin' });
  const second = auth.createToken({ role: 'admin', tenantId: null, username: 'admin' });
  const tenant = auth.createToken({ role: 'tenant', tenantId: 'default', username: 'tenant' });
  assert.equal(auth.changePassword('admin', null, 'admin123', 'admin999').ok, true);
  assert.equal(auth.getToken(first), null);
  assert.equal(auth.getToken(second), null);
  assert.ok(auth.getToken(tenant));
});

test('legacy same-name tenant password cannot authorize administrator password change', () => {
  const adminBefore = store.defaultStore.getAdmin();
  const salt = 'legacy-collision-salt';
  store.addTenant({ id: 'legacy-collision', username: adminBefore.username, salt, hash: auth.hashPassword('venuepass99', salt) });
  // 历史重名场馆确实可以用自己的密码登录，但角色仍为 tenant。
  assert.equal(auth.verifyCredentials(adminBefore.username, 'venuepass99').role, 'tenant');
  const token = auth.createToken({ role: 'admin', tenantId: null, username: adminBefore.username });
  const result = auth.changePassword('admin', null, 'venuepass99', 'attacker99');
  assert.equal(result.ok, false);
  assert.match(result.error, /原密码/);
  assert.deepEqual(store.defaultStore.getAdmin(), adminBefore);
  assert.ok(auth.getToken(token));
  assert.equal(auth.verifyCredentials(adminBefore.username, 'admin999').role, 'admin');
  assert.equal(auth.verifyCredentials(adminBefore.username, 'attacker99'), null);
  assert.equal(auth.changePassword('admin', null, undefined, 'newpass99').ok, false);
  const legacyBefore = store.findTenantById('legacy-collision');
  const tenantToken = auth.createToken({ role: 'tenant', tenantId: legacyBefore.id, username: legacyBefore.username });
  assert.equal(auth.changePassword('admin', null, 'admin999', 'admin888').ok, true);
  assert.equal(auth.getToken(token), null);
  assert.ok(auth.getToken(tenantToken));
  assert.deepEqual(store.findTenantById('legacy-collision'), legacyBefore);
  assert.equal(auth.verifyCredentials(adminBefore.username, 'admin888').role, 'admin');
  assert.equal(auth.verifyCredentials(adminBefore.username, 'venuepass99').role, 'tenant');
});
