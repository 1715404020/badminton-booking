'use strict';

/**
 * badminton-booking 冒烟测试
 * 用法：node test/smoke-test.js
 * 自己起一个临时实例（随机数据目录 + 测试账号），跑完退出码 0 表示全部通过
 */

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');

const path = require('path');

const PORT = 8791;
const BASE = `http://127.0.0.1:${PORT}`;
const TEST_DATA_ROOT = path.join(__dirname, '.tmp');
fs.mkdirSync(TEST_DATA_ROOT, { recursive: true });
const DATA_DIR = fs.mkdtempSync(path.join(TEST_DATA_ROOT, 'bb-test-'));

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  -> ' + extra : '')); }
}

async function req(method, p, body, token) {
  const res = await fetch(BASE + p, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch {}
  return { status: res.status, data };
}

async function rawReq(method, p, raw, token) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: raw,
  });
  return { status: res.status, data: await res.json() };
}

async function waitHealth(timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(BASE + '/health');
      if (r.ok) return true;
    } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  return false;
}

async function main() {
  console.log('\n=== badminton-booking 冒烟测试 ===');
  console.log('数据目录: ' + DATA_DIR);

  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env,
      BB_PORT: String(PORT),
      BB_DATA_DIR: DATA_DIR,
      BB_ADMIN_USER: 'admin',
      BB_ADMIN_PASS: 'admin123',
      BB_TENANT_USER: 'tenant',
      BB_TENANT_PASS: 'tenant123',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', d => process.stderr.write('[server] ' + d));

  try {
    ok('服务在 10s 内健康启动', await waitHealth(10000));

    // 健康检查
    const h = await req('GET', '/health');
    ok('GET /health 200', h.status === 200 && h.data.ok === true);

    // 登录
    const badLogin = await req('POST', '/api/login', { username: 'admin', password: 'wrong' });
    ok('错误密码 401', badLogin.status === 401);
    const adminLogin = await req('POST', '/api/login', { username: 'admin', password: 'admin123' });
    ok('admin 登录 200', adminLogin.status === 200 && adminLogin.data.role === 'admin');
    const tenantLogin = await req('POST', '/api/login', { username: 'tenant', password: 'tenant123' });
    ok('tenant 登录 200', tenantLogin.status === 200 && tenantLogin.data.role === 'tenant');
    const adminTok = adminLogin.data.token;
    const tenantTok = tenantLogin.data.token;
    ok('token 非空 64 位 hex', typeof adminTok === 'string' && /^[0-9a-f]{64}$/.test(adminTok));

    // 原始请求体回归：所有 10 个解析调用点都透出 400 / 413，不进入业务写入。
    for (const raw of ['{broken', '[]', 'null', '123', '"text"', 'true']) {
      const invalidBody = await rawReq('POST', '/api/login', raw);
      ok(`login 拒绝非法请求体 ${raw} 400`, invalidBody.status === 400);
    }
    const emptyLogin = await rawReq('POST', '/api/login', '');
    ok('空请求体保持对象兼容并按凭据失败 401', emptyLogin.status === 401);
    const oversized = JSON.stringify({ x: '你'.repeat(400_000) });
    const bodyRoutes = [
      ['POST', '/api/login'],
      ['POST', '/api/password', tenantTok],
      ['POST', '/api/bookings'],
      ['POST', '/api/bookings/lookup'],
      ['POST', '/api/bookings/not-found/cancel'],
      ['POST', '/api/courts', tenantTok],
      ['PUT', '/api/courts/not-found', tenantTok],
      ['PUT', '/api/settings', tenantTok],
      ['POST', '/api/bookings/not-found/status', tenantTok],
      ['POST', '/api/tenants', adminTok],
    ];
    for (const [method, route, token] of bodyRoutes) {
      const nullBody = await rawReq(method, route, 'null', token);
      ok(`${method} ${route} 非对象 400`, nullBody.status === 400 && /JSON 对象/.test(nullBody.data.error));
      const largeBody = await rawReq(method, route, oversized, token);
      ok(`${method} ${route} UTF8 字节超限 413`, largeBody.status === 413 && /过大/.test(largeBody.data.error));
    }
    const healthyAfterOversized = await req('GET', '/health');
    ok('超限请求后服务仍健康', healthyAfterOversized.status === 200 && healthyAfterOversized.data.ok === true);

    // 无 token 访问受保护接口
    const noTok = await req('GET', '/api/bookings');
    ok('无 token 访问 /api/bookings → 401', noTok.status === 401);

    // 场馆列表（公开）
    const venues = await req('GET', '/api/venues');
    ok('GET /api/venues 含默认场馆', venues.status === 200 && venues.data.venues.some(v => v.id === 'default'));
    const venueId = venues.data.venues[0].id;

    // 场地 CRUD（tenant）
    const c1 = await req('POST', '/api/courts', { name: '1号场' }, tenantTok);
    ok('tenant 新增场地', c1.status === 200 && c1.data.court.id.startsWith('c_'));
    const c2 = await req('POST', '/api/courts', { name: '2号场' }, tenantTok);
    ok('再新增 2号场', c2.status === 200);
    const dup = await req('POST', '/api/courts', { name: '1号场' }, tenantTok);
    ok('重名场地 409', dup.status === 409);
    const courtId = c1.data.court.id;
    const courtId2 = c2.data.court.id;

    // 营业设置
    const s0 = await req('GET', '/api/settings', null, tenantTok);
    ok('默认设置 openHour=8 closeHour=22', s0.status === 200 && s0.data.settings.openHour === 8 && s0.data.settings.closeHour === 22);
    const s1 = await req('PUT', '/api/settings', { openHour: 9, closeHour: 21, slotMinutes: 60, pricePerSlot: 25, venueName: '测试羽毛球馆' }, tenantTok);
    ok('PUT /api/settings', s1.status === 200 && s1.data.settings.venueName === '测试羽毛球馆');
    const infinitePrice = await rawReq('PUT', '/api/settings', '{"pricePerSlot":1e309}', tenantTok);
    ok('拒绝非有限价格且返回400', infinitePrice.status === 400);
    const priceAfterRejectedWrite = await req('GET', '/api/settings', null, tenantTok);
    ok('拒绝非有限价格后保留原价格', priceAfterRejectedWrite.status === 200 && priceAfterRejectedWrite.data.settings.pricePerSlot === 25);
    const sBad = await req('PUT', '/api/settings', { openHour: 22, closeHour: 8 }, tenantTok);
    ok('关店早于开店 400', sBad.status === 400);

    // 时段计算：9:00-21:00 每 60 分钟 = 12 段
    const today = new Date();
    const pad = n => String(n).padStart(2, '0');
    const date = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    function dateOffsetStr(days) { const d = new Date(); d.setDate(d.getDate() + days); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
    function nowMin() { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); }
    for (const invalid of ['2026-02-29', '2026-02-30', '2026-04-31']) {
      const invalidAv = await req('GET', `/api/venues/${venueId}/availability?date=${invalid}`);
      ok(`不存在日历日期 ${invalid} 400`, invalidAv.status === 400);
      const invalidBooking = await req('POST', '/api/bookings', { venueId, courtId, date: invalid, slotIndex: 0, name: 'x', phone: '13800000003' });
      ok(`预订拒绝不存在日期 ${invalid}`, invalidBooking.status === 400 && /日期格式/.test(invalidBooking.data.error));
    }
    const leap = await req('GET', `/api/venues/${venueId}/availability?date=2028-02-29`);
    ok('真实闰日 availability 200', leap.status === 200);
    const av = await req('GET', `/api/venues/${venueId}/availability?date=${date}`);
    ok('availability 返回 12 个时段', av.status === 200 && av.data.slots.length === 12, JSON.stringify(av.data && av.data.slots && av.data.slots.length));
    ok('时段 label 正确', av.data.slots[0].label === '09:00~10:00' && av.data.slots[11].label === '20:00~21:00');

    // 选未开始的时段下单（测试可能营业时间内运行）；今天未来时段不够用就顺延到明天
    let bookDate = date;
    let futureSlots = (av.data.slots || []).filter(s => !s.expired);
    if (futureSlots.length < 5) {
      bookDate = dateOffsetStr(1);
      const avT = await req('GET', `/api/venues/${venueId}/availability?date=${bookDate}`);
      futureSlots = avT.data.slots.filter(s => !s.expired);
    }
    const slotIndex = futureSlots[0].index;

    // 顾客下单（公开接口）
    const b1 = await req('POST', '/api/bookings', { venueId, courtId, date: bookDate, slotIndex, name: '张三', phone: '13800000001' });
    ok('顾客预订成功 200', b1.status === 200 && b1.data.booking.status === 'pending');
    const bookingId = b1.data.booking && b1.data.booking.id;

    // 双订冲突
    const b2 = await req('POST', '/api/bookings', { venueId, courtId, date: bookDate, slotIndex, name: '李四', phone: '13800000002' });
    ok('同场地同时段重复预订 409', b2.status === 409);

    // 不同场地同时段 OK
    const b3 = await req('POST', '/api/bookings', { venueId, courtId: courtId2, date: bookDate, slotIndex, name: '李四', phone: '13800000002' });
    ok('不同场地同时段可订 200', b3.status === 200);

    // 时段粒度变更安全：把 1 小时粒度改为 30 分钟，已订的 60 分钟区间不能被重复预订
    const curSettings = await req('GET', '/api/settings', null, tenantTok);
    const origSlotMin = curSettings.data.settings.slotMinutes;
    const setHalf = await req('PUT', '/api/settings', { slotMinutes: 30 }, tenantTok);
    ok('调整时段粒度为 30 分钟 200', setHalf.status === 200);
    const avHalf = await req('GET', `/api/venues/${venueId}/availability?date=${bookDate}`);
    const halfCourt = avHalf.data.courts.find(c => c.id === courtId);
    const origLabel = av.data.slots.find(s => s.index === slotIndex).label;
    const [sh, sm, eh, em] = origLabel.split(/[~:]/).map(Number);
    const origStartMin = sh * 60 + sm;
    const origEndMin = eh * 60 + em;
    const overlapSubs = avHalf.data.slots.filter(s => s.startMin < origEndMin && origStartMin < s.endMin);
    ok('改粒度后 availability 将重叠子时段全部标为已订', overlapSubs.length >= 2 && overlapSubs.every(s => halfCourt.booked.includes(s.index)));
    const subSlotIdx = overlapSubs[overlapSubs.length - 1].index;
    const bOverlap = await req('POST', '/api/bookings', { venueId, courtId, date: bookDate, slotIndex: subSlotIdx, name: '王五', phone: '13800000006' });
    ok('粒度细化后预约重叠子时段返回 409 防双订', bOverlap.status === 409);
    await req('PUT', '/api/settings', { slotMinutes: origSlotMin }, tenantTok);

    // 参数校验
    const bBadDate = await req('POST', '/api/bookings', { venueId, courtId, date: '2026-13-99', slotIndex: 0, name: 'x', phone: '13800000003' });
    ok('非法日期 400', bBadDate.status === 400);
    const bBadPhone = await req('POST', '/api/bookings', { venueId, courtId, date: bookDate, slotIndex, name: 'x', phone: '123' });
    ok('非法手机号 400', bBadPhone.status === 400);
    const bBadSlot = await req('POST', '/api/bookings', { venueId, courtId, date: bookDate, slotIndex: 99, name: 'x', phone: '13800000003' });
    ok('非法时段 400', bBadSlot.status === 400);

    // 时间规则：过去日期 / 超前 30 天 / 昨日全部标记过期
    const yesterday = dateOffsetStr(-1);
    const bPast = await req('POST', '/api/bookings', { venueId, courtId, date: yesterday, slotIndex: 0, name: 'x', phone: '13800000009' });
    ok('过去日期预约 400', bPast.status === 400 && /过去/.test(bPast.data.error || ''));
    const bFar = await req('POST', '/api/bookings', { venueId, courtId, date: dateOffsetStr(40), slotIndex: 0, name: 'x', phone: '13800000009' });
    ok('超过 30 天预约 400', bFar.status === 400 && /30 天/.test(bFar.data.error || ''));
    const avPast = await req('GET', `/api/venues/${venueId}/availability?date=${yesterday}`);
    ok('昨日 availability 全部标记过期', avPast.status === 200 && avPast.data.slots.length > 0 && avPast.data.slots.every(s => s.expired === true));

    // 过期清扫：注入一条昨天的 pending 订单，GET /api/bookings 应自动置为 expired
    const bookingsFile = path.join(DATA_DIR, 'tenants', venueId, 'bookings.json');
    const rawBookings = JSON.parse(fs.readFileSync(bookingsFile, 'utf8'));
    rawBookings.push({ id: 'b_test_expired', venueId, courtId, courtName: '1号场', date: yesterday, slotIndex: 0, label: '09:00~10:00', price: 25, name: '过期测试', phone: '13800000009', status: 'pending', createdAt: Date.now() - 90000000 });
    fs.writeFileSync(bookingsFile, JSON.stringify(rawBookings, null, 2));
    const tbSweep = await req('GET', '/api/bookings', null, tenantTok);
    const swept = (tbSweep.data.bookings || []).find(b => b.id === 'b_test_expired');
    ok('过期 pending 订单自动标记 expired', tbSweep.status === 200 && swept && swept.status === 'expired');

    // 防恶意占场：同一手机号同场馆同一天最多 3 条有效订单
    const rlPhone = '13800000077';
    const rl = [];
    for (let i = 1; i <= 3; i++) {
      rl.push(await req('POST', '/api/bookings', { venueId, courtId, date: bookDate, slotIndex: futureSlots[i].index, name: '限流', phone: rlPhone }));
    }
    ok('同手机号前 3 单成功', rl.every(r => r.status === 200));
    const rl4 = await req('POST', '/api/bookings', { venueId, courtId, date: bookDate, slotIndex: futureSlots[4].index, name: '限流', phone: rlPhone });
    ok('同手机号第 4 单被拒 400', rl4.status === 400 && /最多/.test(rl4.data.error || ''));

    // 手机号查询
    const lk = await req('POST', '/api/bookings/lookup', { phone: '13800000001' });
    ok('手机号查到 1 单', lk.status === 200 && lk.data.bookings.length === 1 && lk.data.bookings[0].id === bookingId);

    // 取消：手机号不匹配 403，匹配 200
    const cWrong = await req('POST', `/api/bookings/${bookingId}/cancel`, { phone: '13800000009' });
    ok('错误手机号取消 403', cWrong.status === 403);
    const cOk = await req('POST', `/api/bookings/${bookingId}/cancel`, { phone: '13800000001' });
    ok('正确手机号取消 200', cOk.status === 200);

    // 取消后时段释放，可重新预订
    const b4 = await req('POST', '/api/bookings', { venueId, courtId, date: bookDate, slotIndex, name: '王五', phone: '13800000004' });
    ok('取消后重订成功 200', b4.status === 200);
    for (const token of [tenantTok, adminTok]) {
      const revive = await req('POST', `/api/bookings/${bookingId}/status`, { status: 'confirmed' }, token);
      ok('取消后重订的原订单不可复活 409', revive.status === 409);
    }
    const cancelledRetry = await req('POST', `/api/bookings/${bookingId}/status`, { status: 'cancelled' }, tenantTok);
    ok('已取消订单同状态重试幂等 200', cancelledRetry.status === 200);
    const expiredRevive = await req('POST', '/api/bookings/b_test_expired/status', { status: 'confirmed' }, tenantTok);
    ok('过期订单不可复活 409', expiredRevive.status === 409);
    const expiredCancel = await req('POST', '/api/bookings/b_test_expired/cancel', { phone: '13800000009' });
    ok('公开取消不能改写过期终态 400', expiredCancel.status === 400);
    const afterRejected = await req('GET', '/api/bookings', null, tenantTok);
    const originalCancelled = afterRejected.data.bookings.find(b => b.id === bookingId);
    const originalExpired = afterRejected.data.bookings.find(b => b.id === 'b_test_expired');
    ok('拒绝变更后取消和过期状态保持不变', originalCancelled.status === 'cancelled' && originalExpired.status === 'expired');
    const activeSameSlot = afterRejected.data.bookings.filter(b => b.courtId === courtId && b.date === bookDate && b.slotIndex === slotIndex && !['cancelled', 'expired'].includes(b.status));
    ok('取消后重订仍只有一个有效订单', activeSameSlot.length === 1 && activeSameSlot[0].id === b4.data.booking.id);

    // tenant 查看自己的订单
    const tb = await req('GET', `/api/bookings?date=${bookDate}`, null, tenantTok);
    ok('tenant GET /api/bookings', tb.status === 200 && Array.isArray(tb.data.bookings) && tb.data.bookings.length >= 2);

    // tenant 改状态
    const newId = b4.data.booking.id;
    const st = await req('POST', `/api/bookings/${newId}/status`, { status: 'confirmed' }, tenantTok);
    ok('tenant 确认订单', st.status === 200);
    const stBad = await req('POST', `/api/bookings/${newId}/status`, { status: 'hacked' }, tenantTok);
    ok('非法状态 400', stBad.status === 400);

    // 越权：tenant 不能操作 admin 名下？(此处 admin 名下无场馆，跳过) —— 但 tenant 不能删默认场馆由 admin 接口保护
    const delByTenant = await req('DELETE', `/api/tenants/${venueId}`, null, tenantTok);
    ok('tenant 访问 admin 接口 403', delByTenant.status === 403);

    // admin 接口
    const adminTenants = await req('GET', '/api/tenants', null, adminTok);
    ok('admin GET /api/tenants', adminTenants.status === 200 && adminTenants.data.tenants.length >= 1);
    const newT = await req('POST', '/api/tenants', { name: '新场馆A', username: 'venuea', password: 'pass123' }, adminTok);
    ok('admin 新建场馆', newT.status === 200 && newT.data.tenant.id.startsWith('v_'));
    const dupUser = await req('POST', '/api/tenants', { name: 'x', username: 'venuea', password: 'pass123' }, adminTok);
    ok('重复账号 409', dupUser.status === 409);
    const adminNameCollision = await req('POST', '/api/tenants', { name: '管理员重名场馆', username: ' admin ', password: 'venuepass99' }, adminTok);
    ok('场馆账号不能与管理员重名 409（含首尾空格）', adminNameCollision.status === 409);
    const afterCollision = await req('GET', '/api/tenants', null, adminTok);
    ok('重名创建拒绝后无场馆数据写入', afterCollision.data.tenants.length === adminTenants.data.tenants.length + 1 && !afterCollision.data.tenants.some(t => t.username === 'admin'));
    const adminStillValid = await req('GET', '/api/me', null, adminTok);
    ok('重名创建拒绝不影响管理员会话', adminStillValid.status === 200 && adminStillValid.data.role === 'admin');
    const newVenueId = newT.data.tenant.id;
    const deletedLogin = await req('POST', '/api/login', { username: 'venuea', password: 'pass123' });
    ok('待删除场馆可登录', deletedLogin.status === 200);
    const delT = await req('DELETE', `/api/tenants/${newVenueId}`, null, adminTok);
    ok('admin 删除场馆', delT.status === 200);
    const deletedSession = await req('GET', '/api/me', null, deletedLogin.data.token);
    ok('删除场馆撤销旧会话 401', deletedSession.status === 401);
    const delDefault = await req('DELETE', '/api/tenants/default', null, adminTok);
    ok('演示场馆不可删除 400', delDefault.status === 400);

    // 统计
    const stats = await req('GET', '/api/stats', null, tenantTok);
    ok('GET /api/stats', stats.status === 200 && typeof stats.data.total === 'number' && stats.data.total >= 2);
    ok('stats 含 expired 字段', stats.status === 200 && typeof stats.data.expired === 'number' && stats.data.expired >= 1);

    // 场地删除保护：有未完成订单的场地不能删
    const delCourt = await req('DELETE', `/api/courts/${courtId}`, null, tenantTok);
    ok('有活跃订单的场地删除 409', delCourt.status === 409);

    // admin 跨场馆能力（平台控制台用）
    const adminOvBookings = await req('GET', `/api/bookings?venue=${venueId}`, null, adminTok);
    ok('admin 用 ?venue= 查任意场馆订单', adminOvBookings.status === 200 && adminOvBookings.data.bookings.length >= 2);
    const adminSt = await req('POST', `/api/bookings/${newId}/status`, { status: 'checked_in' }, adminTok);
    ok('admin 可改任意场馆订单状态', adminSt.status === 200);
    const checkedRetry = await req('POST', `/api/bookings/${newId}/status`, { status: 'checked_in' }, adminTok);
    ok('签到同状态重试幂等 200', checkedRetry.status === 200);
    const checkedRollback = await req('POST', `/api/bookings/${newId}/status`, { status: 'confirmed' }, tenantTok);
    ok('已签到不可回退确认 409', checkedRollback.status === 409);
    const checkedCancel = await req('POST', `/api/bookings/${newId}/status`, { status: 'cancelled' }, adminTok);
    ok('管理员不能取消已签到订单 409', checkedCancel.status === 409);
    const publicCheckedCancel = await req('POST', `/api/bookings/${newId}/cancel`, { phone: '13800000004' });
    ok('顾客不能取消已签到订单 400', publicCheckedCancel.status === 400);
    const confirmedRetry = await req('POST', `/api/bookings/${b3.data.booking.id}/status`, { status: 'confirmed' }, tenantTok);
    const confirmedAgain = await req('POST', `/api/bookings/${b3.data.booking.id}/status`, { status: 'confirmed' }, tenantTok);
    ok('确认及同状态重试成功 200', confirmedRetry.status === 200 && confirmedAgain.status === 200);
    const concurrent = await Promise.all([
      req('POST', `/api/bookings/${b3.data.booking.id}/status`, { status: 'checked_in' }, tenantTok),
      req('POST', `/api/bookings/${b3.data.booking.id}/status`, { status: 'confirmed' }, adminTok),
    ]);
    const afterConcurrent = await req('GET', '/api/bookings', null, tenantTok);
    const finalConcurrent = afterConcurrent.data.bookings.find(b => b.id === b3.data.booking.id);
    ok('并发签到/确认不会把签到状态回退', concurrent[0].status === 200 && [200, 409].includes(concurrent[1].status) && finalConcurrent.status === 'checked_in');
    const adminStats = await req('GET', `/api/stats?venue=${venueId}`, null, adminTok);
    ok('admin ?venue= 查场馆统计', adminStats.status === 200 && typeof adminStats.data.total === 'number');

    // ---- 演示数据种子脚本 ----
    const seedRes = spawnSync(process.execPath, [path.join(__dirname, '..', 'seed-demo.js'), '--data-dir', DATA_DIR], {
      env: { ...process.env, BB_DATA_DIR: DATA_DIR },
      encoding: 'utf8',
    });
    ok('seed-demo.js 退出码 0', seedRes.status === 0, seedRes.stderr);

    const venuesAfterSeed = await req('GET', '/api/venues');
    ok('种子写入后含 2 个演示场馆', venuesAfterSeed.status === 200 && venuesAfterSeed.data.venues.some(v => v.id === 'demo_feiyu') && venuesAfterSeed.data.venues.some(v => v.id === 'demo_yulin'));

    const feiyuAvail = await req('GET', `/api/venues/demo_feiyu/availability?date=${date}`);
    ok('演示场馆今天有已订时段', feiyuAvail.status === 200 && feiyuAvail.data.courts.some(c => c.booked.length > 0));

    const feiyuLogin = await req('POST', '/api/login', { username: 'feiyu', password: 'feiyu123' });
    ok('演示场馆账号 feiyu 可登录', feiyuLogin.status === 200 && feiyuLogin.data.role === 'tenant');
    const feiyuTok = feiyuLogin.data.token;
    const feiyuBookings = await req('GET', `/api/bookings?date=${date}`, null, feiyuTok);
    ok('feiyu 看到今天示例订单', feiyuBookings.status === 200 && feiyuBookings.data.bookings.length >= 6);

    // 修改密码：错误原密码 400；正确后新密码可登录、旧密码失效，最后改回
    const pwBad = await req('POST', '/api/password', { oldPassword: 'wrongpass', newPassword: 'newpass99' }, tenantTok);
    ok('改密原密码错误 400', pwBad.status === 400 && /原密码/.test(pwBad.data.error || ''));
    const pwShort = await req('POST', '/api/password', { oldPassword: 'tenant123', newPassword: '123' }, tenantTok);
    ok('新密码太短 400', pwShort.status === 400 && /至少 6 位/.test(pwShort.data.error || ''));
    const pwOk = await req('POST', '/api/password', { oldPassword: 'tenant123', newPassword: 'newpass99' }, tenantTok);
    ok('改密成功 200', pwOk.status === 200 && pwOk.data.ok === true);
    const revokedTenant = await req('GET', '/api/me', null, tenantTok);
    ok('tenant 改密旧令牌 401', revokedTenant.status === 401);
    const preservedAdmin = await req('GET', '/api/me', null, adminTok);
    ok('tenant 改密保留 admin 会话', preservedAdmin.status === 200);
    const loginOld = await req('POST', '/api/login', { username: 'tenant', password: 'tenant123' });
    ok('旧密码登录 401', loginOld.status === 401);
    const loginNew = await req('POST', '/api/login', { username: 'tenant', password: 'newpass99' });
    ok('新密码登录 200', loginNew.status === 200 && loginNew.data.role === 'tenant');
    const pwBack = await req('POST', '/api/password', { oldPassword: 'newpass99', newPassword: 'tenant123' }, loginNew.data.token);
    ok('改回原密码 200', pwBack.status === 200);

    // 未登录改密 401
    const pwNoAuth = await req('POST', '/api/password', { oldPassword: 'x', newPassword: 'y' });
    ok('未登录改密 401', pwNoAuth.status === 401);

    // admin 改密（平台控制台用）
    const adminPw = await req('POST', '/api/password', { oldPassword: 'admin123', newPassword: 'admin999' }, adminTok);
    ok('admin 改密成功', adminPw.status === 200);
    const revokedAdmin = await req('GET', '/api/me', null, adminTok);
    ok('admin 改密旧令牌 401', revokedAdmin.status === 401);
    const adminNewLogin = await req('POST', '/api/login', { username: 'admin', password: 'admin999' });
    ok('admin 新密码可登录', adminNewLogin.status === 200 && adminNewLogin.data.role === 'admin');
    const adminPwBack = await req('POST', '/api/password', { oldPassword: 'admin999', newPassword: 'admin123' }, adminNewLogin.data.token);
    ok('admin 改回密码', adminPwBack.status === 200);

    // 时段利用率：bookDate 当天 slotIndex 有 2 单（b1 在 1 号场、b3 在 2 号场）
    const relogin = await req('POST', '/api/login', { username: 'tenant', password: 'tenant123' });
    const usage = await req('GET', `/api/stats/slots?date=${bookDate}`, null, relogin.data.token);
    const usedSlot = usage.status === 200 && usage.data.slots.find(s => s.index === slotIndex);
    ok('时段利用率返回该日时段', usage.status === 200 && Array.isArray(usage.data.slots) && usage.data.slots.length === 12);
    ok('已订时段 booked=2 rate=100%', !!usedSlot && usedSlot.booked === 2 && usedSlot.total === 2 && usedSlot.rate === 100, JSON.stringify(usedSlot));
    const usageBad = await req('GET', '/api/stats/slots?date=bad', null, relogin.data.token);
    ok('非法日期 400', usageBad.status === 400);

    // 静态页
    const idx = await fetch(BASE + '/');
    const book = await fetch(BASE + '/book');
    const panel = await fetch(BASE + '/panel');
    const admin = await fetch(BASE + '/admin');
    ok('静态页 / /book /panel /admin 均 200', idx.status === 200 && book.status === 200 && panel.status === 200 && admin.status === 200);
    const headRoot = await fetch(BASE + '/', { method: 'HEAD' });
    const headBody = await headRoot.text();
    ok('HEAD / 返回 200 且无响应体', headRoot.status === 200 && headBody === '');

    // 前端内联脚本语法回归：HTTP 200 不代表页面 JS 可执行，逐个页面校验语法
    for (const pagePath of ['/', '/book', '/panel', '/admin']) {
      const pageRes = await fetch(BASE + pagePath);
      const pageHtml = await pageRes.text();
      const scripts = [...pageHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).filter(s => s.trim());
      let allOk = scripts.length > 0;
      for (const scriptBody of scripts) {
        const tmpJs = path.join(DATA_DIR, `_inline_check_${Date.now()}.js`);
        fs.writeFileSync(tmpJs, scriptBody, 'utf8');
        const chk = spawnSync(process.execPath, ['--check', tmpJs], { encoding: 'utf8', timeout: 5000 });
        if (chk.status !== 0) { allOk = false; console.log('    JS syntax error in ' + pagePath + ': ' + String(chk.stderr).slice(0, 200)); }
        try { fs.unlinkSync(tmpJs); } catch (e) {}
      }
      ok(`页面 ${pagePath} 内联脚本语法通过（${scripts.length} 段）`, allOk);
    }
  } finally {
    server.kill();
  }

  console.log(`\n=== 测试结果：${pass} 通过, ${fail} 失败 ===`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
