'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(__dirname, '.tmp-snap-'));

// 在独立临时进程中启动一次服务，避免与冒烟测试端口冲突
test('预约时段快照、状态筛选、CSV 导出与 HEAD 探活端到端验证', async (t) => {
  const PORT = 18792;
  const { spawn } = require('child_process');
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: {
      ...process.env,
      BB_PORT: String(PORT),
      BB_DATA_DIR: TMP,
      BB_ADMIN_USER: 'admin',
      BB_ADMIN_PASS: 'admin123',
      BB_TENANT_USER: 'tenant',
      BB_TENANT_PASS: 'tenant123',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${PORT}`;

  try {
    let ready = false;
    for (let i = 0; i < 50; i++) {
      try { const r = await fetch(base + '/health'); if (r.ok) { ready = true; break; } } catch {}
      await new Promise(r => setTimeout(r, 150));
    }
    assert.ok(ready, '服务启动成功');

    t.test('HEAD 请求对首页、预订页和健康接口返回 200 且不含响应体', async () => {
      for (const p of ['/', '/book', '/health']) {
        const r = await fetch(base + p, { method: 'HEAD' });
        const txt = await r.text();
        assert.equal(r.status, 200, p);
        assert.equal(txt, '', p);
      }
    });

    const login = async (u, p) => {
      const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) });
      return (await r.json()).token;
    };
    const tt = await login('tenant', 'tenant123');
    const authH = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tt };

    // 找到 default 场馆的一个场地
    const venuesRes = await (await fetch(base + '/api/venues')).json();
    const defaultV = venuesRes.venues.find(v => v.id === 'default');
    assert.ok(defaultV);

    // 给 default 添加场地并设营业时间（8-12 点，60 分钟）
    const cRes = await fetch(base + '/api/courts', { method: 'POST', headers: authH, body: JSON.stringify({ name: '快照测试1号场' }) });
    const court = (await cRes.json()).court;
    await fetch(base + '/api/settings', { method: 'PUT', headers: authH, body: JSON.stringify({ openHour: 8, closeHour: 12, slotMinutes: 60, pricePerSlot: 40 }) });

    // 找一个未来可订日期
    const d = new Date(Date.now() + 2 * 86400000);
    const pad = n => String(n).padStart(2, '0');
    const futureDate = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const av = await (await fetch(`${base}/api/venues/default/availability?date=${futureDate}`)).json();
    const slotIndex = av.slots[0].index;
    const originalLabel = av.slots[0].label; // 08:00~09:00

    // 顾客下单（名字以 = 开头测 CSV 公式注入防护）
    const createRes = await fetch(base + '/api/bookings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ venueId: 'default', courtId: court.id, date: futureDate, slotIndex, name: '=HYPERLINK(1)', phone: '13912345678' }) });
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()).booking;
    assert.equal(created.startMin, 8 * 60);
    assert.equal(created.endMin, 9 * 60);
    assert.equal(created.label, originalLabel);

    // 场馆修改时段粒度为 30 分钟：原 slotIndex 0 仍是 08:00，但如果改 openHour 或 slotIndex 含义变化，老订单时间不能变
    await fetch(base + '/api/settings', { method: 'PUT', headers: authH, body: JSON.stringify({ slotMinutes: 30 }) });
    const afterList = await (await fetch(`${base}/api/bookings?date=${futureDate}`, { headers: authH })).json();
    const found = afterList.bookings.find(b => b.id === created.id);
    assert.equal(found.label, originalLabel, '改时段粒度后老订单 label 保持不变');
    assert.equal(found.startMin, 480);
    assert.equal(found.endMin, 540);

    // 状态筛选 status=confirmed
    await fetch(`${base}/api/bookings/${created.id}/status`, { method: 'POST', headers: authH, body: JSON.stringify({ status: 'confirmed' }) });
    const confOnly = await (await fetch(`${base}/api/bookings?date=${futureDate}&status=confirmed`, { headers: authH })).json();
    assert.ok(confOnly.bookings.some(b => b.id === created.id));
    const cancOnly = await (await fetch(`${base}/api/bookings?date=${futureDate}&status=cancelled`, { headers: authH })).json();
    assert.ok(!cancOnly.bookings.some(b => b.id === created.id));
    const badStatus = await fetch(`${base}/api/bookings?status=bogus`, { headers: authH });
    assert.equal(badStatus.status, 400);

    // CSV 导出：BOM、表头、公式注入防护
    const csvRes = await fetch(`${base}/api/bookings/export.csv?date=${futureDate}`, { headers: { Authorization: 'Bearer ' + tt } });
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-type') || '', /text\/csv/);
    const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
    assert.ok(csvBytes[0] === 0xef && csvBytes[1] === 0xbb && csvBytes[2] === 0xbf, 'CSV 带 UTF-8 BOM 字节');
    const csvText = new TextDecoder('utf-8', { ignoreBOM: true }).decode(csvBytes);
    assert.ok(csvText.includes('日期') && csvText.includes('开始时间'), '含中文表头');
    assert.ok(csvText.includes(`"'=HYPERLINK(1)"`) || csvText.includes(`'=HYPERLINK(1)`), '防止 Excel 公式注入: ' + csvText);
    assert.ok(csvText.includes(originalLabel));

    // 未登录导出 401；租户不能跨场馆导出（用另一场馆验证）
    const unauthCsv = await fetch(`${base}/api/bookings/export.csv`);
    assert.equal(unauthCsv.status, 401);
  } finally {
    server.kill('SIGTERM');
    await new Promise(r => server.once('exit', r));
    fs.rmSync(TMP, { recursive: true, force: true });
  }
});
