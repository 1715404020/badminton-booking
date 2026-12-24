'use strict';

/**
 * badminton-booking 演示数据种子脚本
 * 用法：node seed-demo.js [--data-dir <路径>] [--fresh]
 *
 * 向数据目录写入 2 个演示场馆（含场地、营业设置、跨 3 天的示例预订单），
 * 让顾客端 / 场馆端 / 平台端一打开就有真实感，便于演示和试用。
 *
 * - 默认不动已存在的数据（只补缺失的演示场馆）
 * - --fresh：先删除同名演示场馆（含其场地/订单）再重建
 */

const crypto = require('crypto');
const path = require('path');

function parseArgs(argv) {
  const args = { dataDir: process.env.BB_DATA_DIR || path.join(__dirname, 'data'), fresh: false };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--fresh') args.fresh = true;
    else if (argv[i] === '--data-dir' && argv[i + 1]) { args.dataDir = argv[++i]; }
  }
  return args;
}

const args = parseArgs(process.argv);
process.env.BB_DATA_DIR = args.dataDir;

const store = require('./store');
const auth = require('./auth');

const VENUES = [
  {
    id: 'demo_feiyu',
    name: '飞羽羽毛球馆',
    username: 'feiyu',
    password: 'feiyu123',
    address: '示例市示例区飞羽路 66 号 3 楼',
    phone: '13800000001',
    openHour: 9,
    closeHour: 21,
    slotMinutes: 60,
    pricePerSlot: 45,
    courts: ['1号场', '2号场', '3号场', '4号场'],
  },
  {
    id: 'demo_yulin',
    name: '羽林羽毛球馆',
    username: 'yulin',
    password: 'yulin123',
    address: '示例市示例区羽林大道 88 号 2 楼',
    phone: '13800000002',
    openHour: 8,
    closeHour: 22,
    slotMinutes: 60,
    pricePerSlot: 50,
    courts: ['A1场', 'A2场', 'B1场', 'B2场', 'B3场', 'B4场'],
  },
];

const NAMES = ['张伟', '李娜', '王强', '刘芳', '陈静', '赵磊', '孙丽', '周涛', '吴敏', '郑浩'];

function randPhone(seed) { return String(13800000000 + ((seed * 7919 + 13579) % 100000000)); }

function slotLabel(openHour, slotMinutes, idx) {
  const pad = x => String(x).padStart(2, '0');
  const start = openHour * 60 + idx * slotMinutes;
  return `${pad(Math.floor(start / 60))}:${pad(start % 60)}~${pad(Math.floor((start + slotMinutes) / 60))}:${pad((start + slotMinutes) % 60)}`;
}

function dateOffset(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const pad = x => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

store.ensureData();
store.ensureDefaultTenant();

for (const v of VENUES) {
  if (args.fresh && store.findTenantById(v.id)) store.removeTenant(v.id);

  if (!store.findTenantById(v.id)) {
    const salt = crypto.randomBytes(16).toString('hex');
    store.addTenant({
      id: v.id,
      key: crypto.randomBytes(8).toString('hex'),
      name: v.name,
      username: v.username,
      salt,
      hash: auth.hashPassword(v.password, salt),
      createdAt: Date.now() - 86400000 * 30,
      updatedAt: Date.now() - 86400000 * 30,
    });
    console.log(`[seed] 创建场馆 ${v.name}（账号 ${v.username} / 密码 ${v.password}）`);
  }

  store.writeTenantDoc(v.id, 'settings', {
    venueName: v.name,
    address: v.address,
    phone: v.phone,
    openHour: v.openHour,
    closeHour: v.closeHour,
    slotMinutes: v.slotMinutes,
    pricePerSlot: v.pricePerSlot,
  });

  const courts = store.readTenantDoc(v.id, 'courts', []);
  if (courts.length === 0) {
    const newCourts = v.courts.map(name => ({
      id: 'c_seed_' + crypto.randomBytes(3).toString('hex'),
      name,
      createdAt: Date.now() - 86400000 * 10,
    }));
    store.writeTenantDoc(v.id, 'courts', newCourts);
  } else {
    // 补齐场地（防止只建了一部分）
    const missing = v.courts.filter(n => !courts.some(c => c.name === n));
    if (missing.length) {
      courts.push(...missing.map(name => ({
        id: 'c_seed_' + crypto.randomBytes(3).toString('hex'),
        name,
        createdAt: Date.now() - 86400000 * 10,
      })));
      store.writeTenantDoc(v.id, 'courts', courts);
    }
  }

  const courtsNow = store.readTenantDoc(v.id, 'courts', []);
  const bookings = store.readTenantDoc(v.id, 'bookings', []);

  // 示例订单：今天 + 明天 + 后天，每天若干单，状态混合（取消单不会占时段）
  const plan = [
    { off: 0, slots: [0, 1, 2, 3, 4, 5], status: ['confirmed', 'checked_in', 'confirmed', 'pending', 'cancelled', 'confirmed'] },
    { off: 1, slots: [0, 1, 2, 3, 4, 5, 6, 7], status: ['pending', 'confirmed', 'confirmed', 'pending', 'confirmed', 'cancelled', 'confirmed', 'pending'] },
    { off: 2, slots: [1, 3, 5], status: ['confirmed', 'pending', 'confirmed'] },
  ];

  let n = 0;
  for (const day of plan) {
    const date = dateOffset(day.off);
    day.slots.forEach((si, i) => {
      const court = courtsNow[(n + i) % courtsNow.length];
      bookings.push({
        id: 'b_seed_' + Date.now().toString(36) + '_' + n,
        venueId: v.id,
        courtId: court.id,
        courtName: court.name,
        date,
        slotIndex: si,
        label: slotLabel(v.openHour, v.slotMinutes, si),
        price: v.pricePerSlot,
        name: NAMES[n % NAMES.length],
        phone: randPhone(n + 1),
        status: day.status[i] || 'confirmed',
        createdAt: Date.now() - (day.off * 86400000 + 1200000 + n * 60000),
      });
      n++;
    });
  }
  store.writeTenantDoc(v.id, 'bookings', bookings);
  console.log(`[seed] ${v.name}：${courtsNow.length} 个场地、${bookings.length} 条示例订单（今天及后两天）`);
}

console.log('\n[seed] 完成。数据目录: ' + args.dataDir);
console.log('[seed] 入口：顾客端 /  场馆端 /panel（feiyu / feiyu123 或 yulin / yulin123）  平台端 /admin');
