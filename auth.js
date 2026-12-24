'use strict';

/**
 * 鉴权模块（平台管理员 + 场馆账号），零依赖，scrypt 哈希
 * 从 ai-customer-service 复用，环境变量前缀改为 BB_
 *
 * - 平台管理员：data/admin.json，可管理所有场馆
 * - 场馆账号：data/tenants.json，只能管理自己的场馆数据
 *
 * 令牌携带 { username, role, tenantId }，24 小时有效
 */

const crypto = require('crypto');
const store = require('./store');

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 令牌有效期 24 小时

// 内存令牌存储：token -> { username, role, tenantId, expiresAt }
const tokens = new Map();

// ---- 密码哈希 ----

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function verifyPassword(password, salt, hash) {
  const computed = hashPassword(password, salt);
  const a = Buffer.from(computed, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// ---- 平台管理员初始化 ----

function initAdmin() {
  const admin = store.defaultStore.getAdmin();
  if (admin && admin.hash) return admin;
  // 首次启动创建管理员（可用环境变量覆盖，默认 admin / admin123 —— 生产环境务必改掉）
  const username = (process.env.BB_ADMIN_USER || 'admin').trim() || 'admin';
  const password = process.env.BB_ADMIN_PASS || 'admin123';
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPassword(password, salt);
  const newAdmin = {
    username,
    salt,
    hash,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  store.defaultStore.saveAdmin(newAdmin);
  return newAdmin;
}

// ---- 默认场馆凭据初始化 ----

function initDefaultTenant() {
  const tenant = store.findTenantById(store.DEFAULT_TENANT_ID);
  if (tenant && tenant.hash) return tenant;
  const username = (process.env.BB_TENANT_USER || 'tenant').trim() || 'tenant';
  const password = process.env.BB_TENANT_PASS || 'tenant123';
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPassword(password, salt);
  const updated = {
    ...(tenant || {
      id: store.DEFAULT_TENANT_ID,
      key: store.DEFAULT_TENANT_KEY,
      name: store.DEFAULT_TENANT_NAME,
      username,
      createdAt: Date.now(),
    }),
    username,
    salt,
    hash,
    updatedAt: Date.now(),
  };
  if (tenant) {
    return store.updateTenant(updated.id, updated);
  }
  return store.addTenant(updated);
}

// ---- 凭据校验 ----

function verifyCredentials(username, password) {
  if (!username || !password) return null;

  const admin = store.defaultStore.getAdmin();
  if (admin && admin.hash && username === admin.username) {
    if (verifyPassword(password, admin.salt, admin.hash)) {
      return { role: 'admin', username: admin.username, tenantId: null };
    }
  }

  const tenant = store.findTenantByUsername(username);
  if (tenant && tenant.hash && verifyPassword(password, tenant.salt, tenant.hash)) {
    return { role: 'tenant', username: tenant.username, tenantId: tenant.id };
  }

  return null;
}

// ---- 修改密码 ----

function changePassword(role, tenantId, oldPassword, newPassword) {
  if (!newPassword || newPassword.length < 6) {
    return { ok: false, error: '新密码至少 6 位' };
  }

  if (role === 'admin') {
    const admin = store.defaultStore.getAdmin();
    if (!admin || !admin.hash) return { ok: false, error: '管理员未初始化' };
    // 管理员改密只核对管理员哈希，不可回退到历史同名场馆账号。
    if (typeof oldPassword !== 'string' || !verifyPassword(oldPassword, admin.salt, admin.hash)) {
      return { ok: false, error: '原密码不正确' };
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPassword(newPassword, salt);
    store.defaultStore.saveAdmin({ ...admin, salt, hash, updatedAt: Date.now() });
    revokeTokens('admin', null);
    return { ok: true };
  }

  const tenant = store.findTenantById(tenantId);
  if (!tenant || !tenant.hash) return { ok: false, error: '场馆不存在' };
  if (!verifyPassword(oldPassword, tenant.salt, tenant.hash)) {
    return { ok: false, error: '原密码不正确' };
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPassword(newPassword, salt);
  store.updateTenant(tenant.id, { salt, hash });
  revokeTokens('tenant', tenant.id);
  return { ok: true };
}

// ---- 令牌管理 ----

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

function createToken(session) {
  const token = generateToken();
  tokens.set(token, {
    username: session.username,
    role: session.role,
    tenantId: session.tenantId,
    expiresAt: Date.now() + TOKEN_TTL_MS,
  });
  return token;
}

function getToken(token) {
  if (!token) return null;
  const entry = tokens.get(token);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    tokens.delete(token);
    return null;
  }
  return entry;
}

function destroyToken(token) {
  if (token) tokens.delete(token);
}

// 改密或删除账户后撤销该账户全部会话，不影响其他账户。
function revokeTokens(role, tenantId) {
  for (const [token, entry] of tokens) {
    if (entry.role === role && entry.tenantId === tenantId) tokens.delete(token);
  }
}

// 定期清理过期令牌，避免长期运行时无效 token 在内存中累积
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [token, entry] of tokens) {
    if (now > entry.expiresAt) tokens.delete(token);
  }
}, 60 * 60 * 1000); // 每小时一次
if (cleanupTimer.unref) cleanupTimer.unref();

function extractToken(request) {
  const auth = request.headers['authorization'];
  if (auth && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  return null;
}

function getSession(request) {
  const token = extractToken(request);
  return getToken(token);
}

function isAuthenticated(request) {
  return getSession(request) !== null;
}

module.exports = {
  initAdmin,
  initDefaultTenant,
  verifyCredentials,
  changePassword,
  createToken,
  getToken,
  destroyToken,
  revokeTokens,
  extractToken,
  getSession,
  isAuthenticated,
  hashPassword,
  TOKEN_TTL_MS,
};
