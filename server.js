'use strict';

/**
 * badminton-booking —— 羽毛球场馆预约系统（MVP 骨架）
 * 零依赖 Node.js 18+，单进程，JSON 文件存储
 *
 * 角色：
 *   - admin  平台管理员（管所有场馆）
 *   - tenant 场馆老板（管自己的场地/时段/预订单）
 *   - 顾客   无需注册，姓名 + 手机号下单，到店支付
 *
 * 资金合规：本系统不处理任何线上支付，订单 = 预约记录，到店支付由场馆线下完成。
 *
 * 端口默认 8791（BB_PORT），数据目录默认 ./data（BB_DATA_DIR）
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const auth = require('./auth');
const backup = require('./backup');
const { readBody } = require('./request-body');

const PORT = parseInt(process.env.BB_PORT || '8791', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

// ---------- 基础工具 ----------

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(obj));
}

// CSV 单元格转义与公式注入防护（Excel 打开以 = + - @ 开头的内容会被当作公式执行）
function csvCell(val) {
  let s = String(val == null ? '' : val);
  if (/^[\s]*[=+\-@]/.test(s)) s = "'" + s;
  if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

const BOOKING_STATUS_LABELS = {
  pending: '待到店', confirmed: '已确认', checked_in: '已到店', cancelled: '已取消', expired: '已过期',
};
const VALID_STATUSES = Object.keys(BOOKING_STATUS_LABELS);

function serveStatic(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
}

function isValidDate(d) {
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const parsed = new Date(d + 'T00:00:00Z');
  // 防止 Date.parse 将不存在的日历日期自动归一化。
  return !isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === d;
}

function todayStr() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function nowMinutes() {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}

function dateOffsetStr(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// 最多可提前预约天数
const MAX_DAYS_AHEAD = 30;

// 防恶意占场：同一手机号在同一场馆同一天的有效订单上限（取消/过期不占额度）
const MAX_ACTIVE_PER_PHONE_PER_DAY = 3;

// 时段是否已不可预约：整天在过去，或当天但时段已开始
function slotPassed(date, slot) {
  const today = todayStr();
  if (date < today) return true;
  if (date > today) return false;
  return slot.startMin <= nowMinutes();
}

// ---------- 领域数据 ----------

const DEFAULT_SETTINGS = { openHour: 8, closeHour: 22, slotMinutes: 60, pricePerSlot: 30, venueName: '', address: '', phone: '' };

function getSettings(venueId) {
  return { ...DEFAULT_SETTINGS, ...store.readTenantDoc(venueId, 'settings', {}) };
}
function getCourts(venueId) { return store.readTenantDoc(venueId, 'courts', []); }
function getBookings(venueId) { return store.readTenantDoc(venueId, 'bookings', []); }

function computeSlots(s) {
  const slot = s.slotMinutes > 0 ? s.slotMinutes : 60;
  const open = Math.max(0, Math.min(24, s.openHour ?? 8));
  const close = Math.max(open, Math.min(24, s.closeHour ?? 22));
  const n = Math.floor(((close - open) * 60) / slot);
  const pad = x => String(x).padStart(2, '0');
  const out = [];
  for (let i = 0; i < n; i++) {
    const start = open * 60 + i * slot;
    const end = start + slot;
    out.push({
      index: i,
      startMin: start,
      endMin: end,
      label: `${pad(Math.floor(start / 60))}:${pad(start % 60)}~${pad(Math.floor(end / 60))}:${pad(end % 60)}`,
    });
  }
  return out;
}

function activeBookingAt(bookings, courtId, date, slotIndex) {
  return bookings.find(b => b.courtId === courtId && b.date === date && b.slotIndex === slotIndex && b.status !== 'cancelled');
}

// 订单在当天的时间区间（分钟）：优先用下单时写入的 startMin/endMin 快照；
// 兼容历史无快照订单：回退到 slotIndex 映射或原 label 中的起始时间。
function bookingSpan(b, slots) {
  let start = Number.isFinite(b.startMin) ? b.startMin : NaN;
  let end = Number.isFinite(b.endMin) ? b.endMin : NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    const m = typeof b.label === 'string' ? b.label.match(/(\d{1,2}):(\d{2})\s*~\s*(\d{1,2}):(\d{2})/) : null;
    if (m) {
      start = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
      end = parseInt(m[3], 10) * 60 + parseInt(m[4], 10);
    } else {
      const sl = (slots || []).find(s => s.index === b.slotIndex);
      if (sl) { start = sl.startMin; end = sl.endMin; }
    }
  }
  return { start, end };
}

// 判断两个时间段是否重叠（半开区间 [start, end)）
function spansOverlap(aStart, aEnd, bStart, bEnd) {
  if (!Number.isFinite(aStart) || !Number.isFinite(aEnd)) return false;
  return aStart < bEnd && bStart < aEnd;
}

function isSlotBooked(bookings, courtId, date, slot, slots) {
  return bookings.some(b =>
    b.courtId === courtId && b.date === date &&
    b.status !== 'cancelled' && b.status !== 'expired' &&
    (() => { const sp = bookingSpan(b, slots); return spansOverlap(sp.start, sp.end, slot.startMin, slot.endMin); })()
  );
}

// 同一场馆的 读-改-写 用 promise 链串行化，防止同一时段被并发重复预订
const locks = new Map();
function withLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(key, next.catch(() => {}));
  return next;
}

// 过期清扫：pending 订单的时段已过 → 标记 expired（未确认且未到店，视为自动失效）
async function sweepVenue(venueId) {
  await withLock('venue:' + venueId, async () => {
    const settings = getSettings(venueId);
    const slots = computeSlots(settings);
    const bookings = getBookings(venueId);
    const today = todayStr();
    const nowMin = nowMinutes();
    let changed = false;
    for (const b of bookings) {
      if (b.status !== 'pending') continue;
      const sp = bookingSpan(b, slots);
      if (!Number.isFinite(sp.start)) continue;
      const passed = b.date < today || (b.date === today && sp.start <= nowMin);
      if (passed) { b.status = 'expired'; b.expiredAt = Date.now(); changed = true; }
    }
    if (changed) store.writeTenantDoc(venueId, 'bookings', bookings);
  });
}

function sweepAllVenues() {
  for (const t of store.listTenants()) sweepVenue(t.id).catch(() => {});
}

// ---------- 鉴权辅助 ----------

function requireRole(req, res, roles) {
  const s = auth.getSession(req);
  if (!s) { sendJson(res, 401, { error: '未登录' }); return null; }
  if (!roles.includes(s.role)) { sendJson(res, 403, { error: '无权限' }); return null; }
  return s;
}

// 场馆作用域：tenant 只能访问自己的场馆；admin 可用 ?venue= 指定
function venueOf(session, q) {
  if (session.role === 'tenant') return session.tenantId;
  return q.get('venue') || null;
}

function publicVenue(t) {
  const s = getSettings(t.id);
  return {
    id: t.id,
    name: s.venueName || t.name,
    address: s.address || '',
    phone: s.phone || '',
    courtCount: getCourts(t.id).length,
    openHour: s.openHour,
    closeHour: s.closeHour,
    slotMinutes: s.slotMinutes,
    pricePerSlot: s.pricePerSlot,
  };
}

// ---------- 业务处理 ----------

async function handleCreateBooking(req, res, body) {
  const { venueId, courtId, date, slotIndex, name, phone } = body || {};
  const tenant = venueId && store.findTenantById(venueId);
  if (!tenant) return sendJson(res, 404, { error: '场馆不存在' });
  if (!isValidDate(date)) return sendJson(res, 400, { error: '日期格式应为 YYYY-MM-DD' });
  const courts = getCourts(venueId);
  const court = courts.find(c => c.id === courtId);
  if (!court) return sendJson(res, 404, { error: '场地不存在' });
  const settings = getSettings(venueId);
  const slot = computeSlots(settings).find(s => s.index === slotIndex);
  if (!slot) return sendJson(res, 400, { error: '时段无效' });
  if (date < todayStr()) return sendJson(res, 400, { error: '不能预约过去的日期' });
  if (date > dateOffsetStr(MAX_DAYS_AHEAD)) return sendJson(res, 400, { error: '最多提前 ' + MAX_DAYS_AHEAD + ' 天预约' });
  if (slotPassed(date, slot)) return sendJson(res, 400, { error: '该时段已开始或已过，请选择其他时段' });
  if (!name || String(name).trim().length < 1) return sendJson(res, 400, { error: '请填写姓名' });
  if (!/^1\d{10}$/.test(String(phone || ''))) return sendJson(res, 400, { error: '请填写 11 位手机号' });

  const result = await withLock('venue:' + venueId, async () => {
    const bookings = getBookings(venueId);
    const currentSlots = computeSlots(settings);
    if (isSlotBooked(bookings, courtId, date, slot, currentSlots)) return { conflict: true };
    const phoneStr = String(phone).trim();
    const sameDayActive = bookings.filter(b => b.phone === phoneStr && b.date === date && b.status !== 'cancelled' && b.status !== 'expired');
    if (sameDayActive.length >= MAX_ACTIVE_PER_PHONE_PER_DAY) return { phoneLimit: true };
    const b = {
      id: 'b_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'),
      venueId,
      courtId,
      courtName: court.name,
      date,
      slotIndex,
      label: slot.label,
      startMin: slot.startMin,
      endMin: slot.endMin,
      price: settings.pricePerSlot,
      name: String(name).trim(),
      phone: String(phone).trim(),
      status: 'pending', // pending -> confirmed -> checked_in；或 cancelled
      createdAt: Date.now(),
    };
    bookings.push(b);
    store.writeTenantDoc(venueId, 'bookings', bookings);
    return { booking: b };
  });

  if (result.conflict) return sendJson(res, 409, { error: '该时段已被预订，请选择其他时段' });
  if (result.phoneLimit) return sendJson(res, 400, { error: '同一手机号每个场馆每天最多预约 ' + MAX_ACTIVE_PER_PHONE_PER_DAY + ' 个时段' });
  return sendJson(res, 200, { ok: true, booking: result.booking, note: '预约成功，请提前 10 分钟到店，现场支付 ¥' + result.booking.price });
}

function findBookingAnywhere(bookingId) {
  for (const t of store.listTenants()) {
    const bookings = getBookings(t.id);
    const b = bookings.find(x => x.id === bookingId);
    if (b) return { tenant: t, bookings, booking: b };
  }
  return null;
}

async function handleLookup(req, res, body) {
  const phone = String((body && body.phone) || '').trim();
  if (!/^1\d{10}$/.test(phone)) return sendJson(res, 400, { error: '请输入 11 位手机号' });
  const out = [];
  for (const t of store.listTenants()) {
    const s = getSettings(t.id);
    for (const b of getBookings(t.id)) {
      if (b.phone === phone) out.push({ ...b, venueName: s.venueName || t.name });
    }
  }
  out.sort((a, b) => b.createdAt - a.createdAt);
  return sendJson(res, 200, { ok: true, bookings: out });
}

async function handleCancel(req, res, body, bookingId) {
  const found = findBookingAnywhere(bookingId);
  if (!found) return sendJson(res, 404, { error: '预订单不存在' });
  const { tenant } = found;
  const result = await withLock('venue:' + tenant.id, async () => {
    const fresh = getBookings(tenant.id);
    const b = fresh.find(x => x.id === bookingId);
    if (!b) return { missing: true };
    if (String((body && body.phone) || '').trim() !== b.phone) return { forbidden: true };
    if (b.status === 'cancelled') return { ok: true };
    // 与管理员状态修改使用同一把锁，取消不能覆盖并发完成的签到或过期状态。
    if (!['pending', 'confirmed'].includes(b.status)) return { conflict: true };
    b.status = 'cancelled';
    b.cancelledAt = Date.now();
    store.writeTenantDoc(tenant.id, 'bookings', fresh);
    return { ok: true };
  });
  if (result.missing) return sendJson(res, 404, { error: '预订单不存在' });
  if (result.forbidden) return sendJson(res, 403, { error: '手机号不匹配，无法取消' });
  if (result.conflict) return sendJson(res, 400, { error: '已到店签到或已过期，不可取消' });
  return sendJson(res, 200, { ok: true, note: '已取消，时段已释放' });
}

// ---------- 路由 ----------

async function route(req, res, url) {
  const p = url.pathname;
  const q = url.searchParams;
  const method = req.method === 'HEAD' ? 'GET' : req.method;
  let m;

  // 健康检查
  if (p === '/health' && method === 'GET') {
    return sendJson(res, 200, { ok: true, service: 'badminton-booking', time: new Date().toISOString() });
  }

  // 静态页面
  if (method === 'GET' && (p === '/' || p === '/index.html')) return serveStatic(res, path.join(PUBLIC_DIR, 'index.html'));
  if (method === 'GET' && p === '/book') return serveStatic(res, path.join(PUBLIC_DIR, 'book.html'));
  if (method === 'GET' && p === '/panel') return serveStatic(res, path.join(PUBLIC_DIR, 'panel.html'));
  if (method === 'GET' && (p === '/admin' || p === '/admin.html')) return serveStatic(res, path.join(PUBLIC_DIR, 'admin.html'));

  // 认证
  if (p === '/api/login' && method === 'POST') {
    let body;
    try { body = await readBody(req); } catch (error) { return sendJson(res, error.statusCode === 413 ? 413 : 400, { error: error.statusCode ? error.message : '请求体读取失败' }); }
    const session = auth.verifyCredentials(body.username, body.password);
    if (!session) return sendJson(res, 401, { error: '用户名或密码错误' });
    const token = auth.createToken(session);
    return sendJson(res, 200, { token, role: session.role, username: session.username, tenantId: session.tenantId });
  }
  if (p === '/api/logout' && method === 'POST') {
    auth.destroyToken(auth.extractToken(req));
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/password' && method === 'POST') {
    const s = auth.getSession(req);
    if (!s) return sendJson(res, 401, { error: '未登录' });
    let body;
    try { body = await readBody(req); } catch (error) { return sendJson(res, error.statusCode === 413 ? 413 : 400, { error: error.statusCode ? error.message : '请求体读取失败' }); }
    const result = auth.changePassword(s.role, s.tenantId, body.oldPassword, body.newPassword);
    if (!result.ok) return sendJson(res, 400, { error: result.error });
    return sendJson(res, 200, { ok: true, note: '密码已修改，所有会话已失效，请使用新密码重新登录' });
  }

  // ---- 公开接口（顾客端） ----
  if (p === '/api/venues' && method === 'GET') {
    return sendJson(res, 200, { venues: store.listTenants().map(publicVenue) });
  }
  if ((m = p.match(/^\/api\/venues\/([^/]+)$/)) && method === 'GET') {
    const t = store.findTenantById(m[1]);
    if (!t) return sendJson(res, 404, { error: '场馆不存在' });
    return sendJson(res, 200, { venue: publicVenue(t), courts: getCourts(t.id) });
  }
  if ((m = p.match(/^\/api\/venues\/([^/]+)\/availability$/)) && method === 'GET') {
    const t = store.findTenantById(m[1]);
    if (!t) return sendJson(res, 404, { error: '场馆不存在' });
    const date = q.get('date') || todayStr();
    if (!isValidDate(date)) return sendJson(res, 400, { error: '日期格式应为 YYYY-MM-DD' });
    const settings = getSettings(t.id);
    const slots = computeSlots(settings).map(s => ({ ...s, expired: slotPassed(date, s) }));
    const allBookings = getBookings(t.id);
    const rawSlots = computeSlots(settings);
    const courts = getCourts(t.id).map(c => ({
      id: c.id,
      name: c.name,
      booked: slots.filter(sl => isSlotBooked(allBookings, c.id, date, sl, rawSlots)).map(sl => sl.index),
    }));
    return sendJson(res, 200, { date, slots, courts, pricePerSlot: settings.pricePerSlot });
  }
  if (p === '/api/bookings' && method === 'POST') {
    let body;
    try { body = await readBody(req); } catch (error) { return sendJson(res, error.statusCode === 413 ? 413 : 400, { error: error.statusCode ? error.message : '请求体读取失败' }); }
    return handleCreateBooking(req, res, body);
  }
  if (p === '/api/bookings/lookup' && method === 'POST') {
    let body;
    try { body = await readBody(req); } catch (error) { return sendJson(res, error.statusCode === 413 ? 413 : 400, { error: error.statusCode ? error.message : '请求体读取失败' }); }
    return handleLookup(req, res, body);
  }
  if ((m = p.match(/^\/api\/bookings\/([^/]+)\/cancel$/)) && method === 'POST') {
    let body;
    try { body = await readBody(req); } catch (error) { return sendJson(res, error.statusCode === 413 ? 413 : 400, { error: error.statusCode ? error.message : '请求体读取失败' }); }
    return handleCancel(req, res, body, m[1]);
  }

  // ---- 场馆端接口（需登录：tenant 或 admin） ----
  if (p === '/api/me' && method === 'GET') {
    const s = requireRole(req, res, ['tenant', 'admin']);
    if (!s) return;
    return sendJson(res, 200, { username: s.username, role: s.role, tenantId: s.tenantId });
  }

  if (p === '/api/courts' && method === 'GET') {
    const s = requireRole(req, res, ['tenant', 'admin']);
    if (!s) return;
    const v = venueOf(s, q);
    if (!v || !store.findTenantById(v)) return sendJson(res, 404, { error: '场馆不存在' });
    return sendJson(res, 200, { courts: getCourts(v) });
  }
  if (p === '/api/courts' && method === 'POST') {
    const s = requireRole(req, res, ['tenant', 'admin']);
    if (!s) return;
    const v = venueOf(s, q);
    if (!v || !store.findTenantById(v)) return sendJson(res, 404, { error: '场馆不存在' });
    let body;
    try { body = await readBody(req); } catch (error) { return sendJson(res, error.statusCode === 413 ? 413 : 400, { error: error.statusCode ? error.message : '请求体读取失败' }); }
    const name = String(body.name || '').trim();
    if (!name) return sendJson(res, 400, { error: '场地名称不能为空' });
    const courts = getCourts(v);
    if (courts.some(c => c.name === name)) return sendJson(res, 409, { error: '场地名称已存在' });
    const court = { id: 'c_' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex'), name, createdAt: Date.now() };
    courts.push(court);
    store.writeTenantDoc(v, 'courts', courts);
    return sendJson(res, 200, { ok: true, court });
  }
  if ((m = p.match(/^\/api\/courts\/([^/]+)$/)) && method === 'PUT') {
    const s = requireRole(req, res, ['tenant', 'admin']);
    if (!s) return;
    const v = venueOf(s, q);
    if (!v) return sendJson(res, 400, { error: '缺少场馆' });
    let body;
    try { body = await readBody(req); } catch (error) { return sendJson(res, error.statusCode === 413 ? 413 : 400, { error: error.statusCode ? error.message : '请求体读取失败' }); }
    const courts = getCourts(v);
    const c = courts.find(x => x.id === m[1]);
    if (!c) return sendJson(res, 404, { error: '场地不存在' });
    if (body.name) c.name = String(body.name).trim();
    store.writeTenantDoc(v, 'courts', courts);
    return sendJson(res, 200, { ok: true, court: c });
  }
  if ((m = p.match(/^\/api\/courts\/([^/]+)$/)) && method === 'DELETE') {
    const s = requireRole(req, res, ['tenant', 'admin']);
    if (!s) return;
    const v = venueOf(s, q);
    if (!v) return sendJson(res, 400, { error: '缺少场馆' });
    const courts = getCourts(v);
    const idx = courts.findIndex(x => x.id === m[1]);
    if (idx < 0) return sendJson(res, 404, { error: '场地不存在' });
    const active = getBookings(v).some(b => b.courtId === m[1] && b.status !== 'cancelled' && b.date >= todayStr());
    if (active) return sendJson(res, 409, { error: '该场地还有未完成的预约，不能删除' });
    courts.splice(idx, 1);
    store.writeTenantDoc(v, 'courts', courts);
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/settings' && method === 'GET') {
    const s = requireRole(req, res, ['tenant', 'admin']);
    if (!s) return;
    const v = venueOf(s, q);
    if (!v || !store.findTenantById(v)) return sendJson(res, 404, { error: '场馆不存在' });
    return sendJson(res, 200, { settings: getSettings(v) });
  }
  if (p === '/api/settings' && method === 'PUT') {
    const s = requireRole(req, res, ['tenant', 'admin']);
    if (!s) return;
    const v = venueOf(s, q);
    if (!v || !store.findTenantById(v)) return sendJson(res, 404, { error: '场馆不存在' });
    let body;
    try { body = await readBody(req); } catch (error) { return sendJson(res, error.statusCode === 413 ? 413 : 400, { error: error.statusCode ? error.message : '请求体读取失败' }); }
    const cur = getSettings(v);
    const next = { ...cur };
    if (body.openHour !== undefined) next.openHour = Math.max(0, Math.min(24, parseInt(body.openHour, 10) || 0));
    if (body.closeHour !== undefined) next.closeHour = Math.max(0, Math.min(24, parseInt(body.closeHour, 10) || 24));
    if (body.slotMinutes !== undefined) next.slotMinutes = Math.max(15, Math.min(240, parseInt(body.slotMinutes, 10) || 60));
    if (body.pricePerSlot !== undefined) {
      const pricePerSlot = Number(body.pricePerSlot);
      if (!Number.isFinite(pricePerSlot)) return sendJson(res, 400, { error: '场地价格必须是有限数字' });
      next.pricePerSlot = Math.max(0, pricePerSlot);
    }
    for (const k of ['venueName', 'address', 'phone']) {
      if (body[k] !== undefined) next[k] = String(body[k]).slice(0, 200);
    }
    if (next.closeHour <= next.openHour) return sendJson(res, 400, { error: '闭店时间必须晚于开店时间' });
    store.writeTenantDoc(v, 'settings', next);
    return sendJson(res, 200, { ok: true, settings: next });
  }

  if (p === '/api/bookings' && method === 'GET') {
    const s = requireRole(req, res, ['tenant', 'admin']);
    if (!s) return;
    const v = venueOf(s, q);
    if (!v || !store.findTenantById(v)) return sendJson(res, 404, { error: '场馆不存在' });
    const date = q.get('date');
    if (date && !isValidDate(date)) return sendJson(res, 400, { error: '日期格式应为 YYYY-MM-DD' });
    const status = q.get('status');
    if (status && !VALID_STATUSES.includes(status)) return sendJson(res, 400, { error: '非法的订单状态筛选' });
    await sweepVenue(v); // 过期清扫：pending 且时段已过 → expired
    let list = getBookings(v);
    if (date) list = list.filter(b => b.date === date);
    if (status) list = list.filter(b => b.status === status);
    list = list.slice().sort((a, b) => b.createdAt - a.createdAt);
    return sendJson(res, 200, { bookings: list });
  }

  if (p === '/api/bookings/export.csv' && method === 'GET') {
    const s = requireRole(req, res, ['tenant', 'admin']);
    if (!s) return;
    const v = venueOf(s, q);
    if (!v || !store.findTenantById(v)) return sendJson(res, 404, { error: '场馆不存在' });
    const from = q.get('from') || '';
    const to = q.get('to') || '';
    if (from && !isValidDate(from)) return sendJson(res, 400, { error: 'from 日期格式应为 YYYY-MM-DD' });
    if (to && !isValidDate(to)) return sendJson(res, 400, { error: 'to 日期格式应为 YYYY-MM-DD' });
    if (from && to && from > to) return sendJson(res, 400, { error: '开始日期不能晚于结束日期' });
    await sweepVenue(v);
    const courts = getCourts(v);
    const slots = computeSlots(getSettings(v));
    let list = getBookings(v).filter(b => (!from || b.date >= from) && (!to || b.date <= to));
    list = list.slice().sort((a, b) => a.date.localeCompare(b.date) || (bookingSpan(a, slots).start || 0) - (bookingSpan(b, slots).start || 0));

    const fmtTime = (b, which) => {
      const sp = bookingSpan(b, slots);
      const m = which === 'start' ? sp.start : sp.end;
      if (Number.isFinite(m)) return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      return b.label || '';
    };
    const header = ['订单号', '日期', '开始时间', '结束时间', '时段', '场地', '顾客姓名', '手机号', '金额(元)', '状态', '下单时间'];
    const rows = list.map(b => [
      b.id,
      b.date,
      fmtTime(b, 'start'),
      fmtTime(b, 'end'),
      b.label || '',
      b.courtName || (courts.find(c => c.id === b.courtId) || {}).name || '',
      b.name,
      b.phone,
      Number.isFinite(Number(b.price)) ? b.price : 0,
      BOOKING_STATUS_LABELS[b.status] || b.status,
      b.createdAt ? new Date(b.createdAt).toISOString().replace('T', ' ').slice(0, 19) : '',
    ].map(csvCell).join(','));
    const csv = '\uFEFF' + header.join(',') + '\r\n' + (rows.length ? rows.join('\r\n') + '\r\n' : '');
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="bookings-${v}.csv"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    return res.end(csv);
  }
  if ((m = p.match(/^\/api\/bookings\/([^/]+)\/status$/)) && method === 'POST') {
    const s = requireRole(req, res, ['tenant', 'admin']);
    if (!s) return;
    let body;
    try { body = await readBody(req); } catch (error) { return sendJson(res, error.statusCode === 413 ? 413 : 400, { error: error.statusCode ? error.message : '请求体读取失败' }); }
    const allowed = ['confirmed', 'checked_in', 'cancelled'];
    if (!allowed.includes(body.status)) return sendJson(res, 400, { error: 'status 只能是 ' + allowed.join('/') });
    const found = findBookingAnywhere(m[1]);
    if (!found) return sendJson(res, 404, { error: '预订单不存在' });
    if (s.role === 'tenant' && found.tenant.id !== s.tenantId) return sendJson(res, 403, { error: '无权限操作其他场馆的订单' });
    const result = await withLock('venue:' + found.tenant.id, async () => {
      const fresh = getBookings(found.tenant.id);
      const b = fresh.find(x => x.id === m[1]);
      if (!b) return { missing: true };
      // 在锁内用最新状态校验，防止取消后复活造成重复占场，或并发请求回退状态。
      if (b.status === body.status) return { ok: true }; // 重试同一状态保持幂等
      const transitions = {
        pending: ['confirmed', 'checked_in', 'cancelled'],
        confirmed: ['checked_in', 'cancelled'],
      };
      if (!(transitions[b.status] || []).includes(body.status)) return { conflict: true };
      b.status = body.status;
      b.updatedAt = Date.now();
      store.writeTenantDoc(found.tenant.id, 'bookings', fresh);
      return { ok: true };
    });
    if (result.missing) return sendJson(res, 404, { error: '预订单不存在' });
    if (result.conflict) return sendJson(res, 409, { error: '当前订单状态不允许此变更' });
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/stats' && method === 'GET') {
    const s = requireRole(req, res, ['tenant', 'admin']);
    if (!s) return;
    const v = venueOf(s, q);
    if (!v || !store.findTenantById(v)) return sendJson(res, 404, { error: '场馆不存在' });
    await sweepVenue(v);
    const bookings = getBookings(v);
    const today = todayStr();
    const count = st => bookings.filter(b => b.status === st).length;
    const todayBookings = bookings.filter(b => b.date === today && b.status !== 'cancelled');
    const revenue = todayBookings.filter(b => b.status === 'confirmed' || b.status === 'checked_in')
      .reduce((sum, b) => sum + (b.price || 0), 0);
    return sendJson(res, 200, {
      courts: getCourts(v).length,
      total: bookings.length,
      pending: count('pending'),
      confirmed: count('confirmed'),
      checkedIn: count('checked_in'),
      cancelled: count('cancelled'),
      expired: count('expired'),
      todayCount: todayBookings.length,
      todayRevenue: revenue,
    });
  }

  // 时段利用率：某日每个时段的订出场地数 / 总场地数
  if (p === '/api/stats/slots' && method === 'GET') {
    const s = requireRole(req, res, ['tenant', 'admin']);
    if (!s) return;
    const v = venueOf(s, q);
    if (!v || !store.findTenantById(v)) return sendJson(res, 404, { error: '场馆不存在' });
    const date = q.get('date') || todayStr();
    if (!isValidDate(date)) return sendJson(res, 400, { error: '日期格式应为 YYYY-MM-DD' });
    const settings = getSettings(v);
    const slots = computeSlots(settings);
    const courts = getCourts(v);
    const dayBookings = getBookings(v).filter(b => b.date === date && b.status !== 'cancelled');
    const usage = slots.map(sl => {
      const booked = courts.filter(c => dayBookings.some(b => b.courtId === c.id && b.slotIndex === sl.index)).length;
      return {
        index: sl.index,
        label: sl.label,
        booked,
        total: courts.length,
        rate: courts.length ? Math.round((booked / courts.length) * 100) : 0,
      };
    });
    return sendJson(res, 200, { date, slots: usage });
  }

  // ---- 平台管理员接口 ----
  if (p === '/api/tenants' && method === 'GET') {
    const s = requireRole(req, res, ['admin']);
    if (!s) return;
    return sendJson(res, 200, {
      tenants: store.listTenants().map(t => ({
        id: t.id, name: t.name, username: t.username,
        courts: getCourts(t.id).length,
        bookings: getBookings(t.id).length,
        createdAt: t.createdAt,
      })),
    });
  }
  if (p === '/api/tenants' && method === 'POST') {
    const s = requireRole(req, res, ['admin']);
    if (!s) return;
    let body;
    try { body = await readBody(req); } catch (error) { return sendJson(res, error.statusCode === 413 ? 413 : 400, { error: error.statusCode ? error.message : '请求体读取失败' }); }
    const name = String(body.name || '').trim();
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!name || !username) return sendJson(res, 400, { error: '场馆名称和登录账号不能为空' });
    if (password.length < 6) return sendJson(res, 400, { error: '密码至少 6 位' });
    const admin = store.defaultStore.getAdmin();
    if (username === admin?.username || store.findTenantByUsername(username)) return sendJson(res, 409, { error: '登录账号已存在' });
    const salt = crypto.randomBytes(16).toString('hex');
    const tenant = {
      id: 'v_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'),
      key: crypto.randomBytes(8).toString('hex'),
      name,
      username,
      salt,
      hash: auth.hashPassword(password, salt),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    store.addTenant(tenant);
    return sendJson(res, 200, { ok: true, tenant: { id: tenant.id, name, username, password } });
  }
  if ((m = p.match(/^\/api\/tenants\/([^/]+)$/)) && method === 'DELETE') {
    const s = requireRole(req, res, ['admin']);
    if (!s) return;
    if (m[1] === store.DEFAULT_TENANT_ID) return sendJson(res, 400, { error: '演示场馆不能删除' });
    if (!store.findTenantById(m[1])) return sendJson(res, 404, { error: '场馆不存在' });
    store.removeTenant(m[1]);
    auth.revokeTokens('tenant', m[1]);
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { error: 'not found' });
}

// ---------- 启动 ----------

store.ensureData();
store.ensureDefaultTenant();
auth.initAdmin();
auth.initDefaultTenant();
backup.start();
sweepAllVenues(); // 启动即清扫一次过期订单
setInterval(sweepAllVenues, 10 * 60 * 1000).unref(); // 每 10 分钟清扫一次

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { res.writeHead(400); res.end('bad request'); return; }
  route(req, res, url).catch(e => {
    console.error('[error]', e);
    if (!res.headersSent) sendJson(res, 500, { error: '服务器内部错误' });
  });
});

server.listen(PORT, () => {
  console.log(`[badminton-booking] listening on http://127.0.0.1:${PORT}  (data: ${store.DATA_DIR})`);
});
