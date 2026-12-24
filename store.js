'use strict';

/**
 * 通用 JSON 文件存储（多租户），零依赖
 *
 * 布局：
 *   data/admin.json              —— 平台超级管理员
 *   data/tenants.json            —— 场馆（租户）列表
 *   data/tenants/<id>/courts.json    —— 场地列表
 *   data/tenants/<id>/settings.json  —— 营业设置（时段/价格）
 *   data/tenants/<id>/bookings.json  —— 预订单
 *   data/backups/...             —— 自动备份
 *
 * 所有写入均为 tmp + rename 原子操作
 */

const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.BB_DATA_DIR || path.join(__dirname, 'data');
const DEFAULT_TENANT_ID = 'default';
const DEFAULT_TENANT_KEY = 'demo';
const DEFAULT_TENANT_NAME = '演示场馆';

function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); }

function ensureData() {
  ensureDir(DATA_DIR);
  ensureDir(path.join(DATA_DIR, 'tenants'));
}

function atomicWrite(file, obj) {
  ensureDir(path.dirname(file));
  // 唯一临时文件：避免并发写入互相覆盖，崩溃后残留也不会阻塞后续写入
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* 残留也无所谓，名字唯一不会污染正式文件 */ }
    throw e;
  }
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    // 只有尚未创建的文件可以使用默认值；损坏或不可读的数据必须停止读改写，
    // 否则把它当作空集合会在下一次保存时覆盖已有记录。
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

// ---- 平台管理员 ----
const defaultStore = {
  getAdmin() { return readJson(path.join(DATA_DIR, 'admin.json'), null); },
  saveAdmin(admin) { atomicWrite(path.join(DATA_DIR, 'admin.json'), admin); },
};

// ---- 租户（场馆） ----
function tenantsFile() { return path.join(DATA_DIR, 'tenants.json'); }
function listTenants() { return readJson(tenantsFile(), []); }
function saveTenants(list) { atomicWrite(tenantsFile(), list); }
function findTenantById(id) { return listTenants().find(t => t.id === id) || null; }
function findTenantByUsername(username) { return listTenants().find(t => t.username === username) || null; }
function addTenant(t) { const l = listTenants(); l.push(t); saveTenants(l); return t; }
function updateTenant(id, patch) {
  const l = listTenants();
  const i = l.findIndex(t => t.id === id);
  if (i < 0) return null;
  l[i] = { ...l[i], ...patch, updatedAt: Date.now() };
  saveTenants(l);
  return l[i];
}
function removeTenant(id) {
  saveTenants(listTenants().filter(t => t.id !== id));
  fs.rmSync(path.join(DATA_DIR, 'tenants', id), { recursive: true, force: true });
}

// ---- 租户业务文档 ----
function tenantDocFile(tenantId, doc) { return path.join(DATA_DIR, 'tenants', tenantId, doc + '.json'); }
function readTenantDoc(tenantId, doc, fallback) { return readJson(tenantDocFile(tenantId, doc), fallback); }
function writeTenantDoc(tenantId, doc, obj) { atomicWrite(tenantDocFile(tenantId, doc), obj); }

// 首次启动创建演示场馆
function ensureDefaultTenant() {
  ensureData();
  if (!findTenantById(DEFAULT_TENANT_ID)) {
    addTenant({ id: DEFAULT_TENANT_ID, key: DEFAULT_TENANT_KEY, name: DEFAULT_TENANT_NAME, createdAt: Date.now() });
  }
}

module.exports = {
  DATA_DIR,
  DEFAULT_TENANT_ID, DEFAULT_TENANT_KEY, DEFAULT_TENANT_NAME,
  defaultStore,
  ensureData, ensureDefaultTenant,
  listTenants, findTenantById, findTenantByUsername, addTenant, updateTenant, removeTenant,
  readTenantDoc, writeTenantDoc,
  atomicWrite, readJson,
};
