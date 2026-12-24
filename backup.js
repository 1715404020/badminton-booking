'use strict';

/**
 * 自动备份：每 24 小时复制 JSON 到唯一暂存目录，完成后 rename 发布。
 * 正式备份目录保留最近 7 天。零依赖。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');

const INTERVAL_MS = 24 * 60 * 60 * 1000;
const RETENTION_DAYS = 7;

function stampOf(d) {
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function backupNow() {
  const bdir = path.resolve(store.DATA_DIR, 'backups');
  let staging;
  try {
    fs.mkdirSync(bdir, { recursive: true });
    const dest = path.join(bdir, `backup_${stampOf(new Date())}_${crypto.randomBytes(8).toString('hex')}`);
    staging = fs.mkdtempSync(path.join(bdir, '.pending-'));
    const copy = (from, to) => {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    };
    for (const f of ['admin.json', 'tenants.json']) {
      const src = path.join(store.DATA_DIR, f);
      if (fs.existsSync(src)) copy(src, path.join(staging, f));
    }
    const tdir = path.join(store.DATA_DIR, 'tenants');
    if (fs.existsSync(tdir)) {
      for (const t of fs.readdirSync(tdir)) {
        const td = path.join(tdir, t);
        if (!fs.statSync(td).isDirectory()) continue;
        for (const f of fs.readdirSync(td)) {
          if (f.endsWith('.json')) copy(path.join(td, f), path.join(staging, 'tenants', t, f));
        }
      }
    }
    // 暂存与目标位于同一父目录；发布前外部只能看到 .pending-，而非半成品备份。
    fs.renameSync(staging, dest);
    staging = null;
    // 发布成功后才清理正式备份，兼容旧名称；不删除其他目录、文件或符号链接。
    const cutoff = Date.now() - RETENTION_DAYS * 24 * 3600 * 1000;
    for (const d of fs.readdirSync(bdir)) {
      if (!/^backup_\d{8}_\d{6}(?:_[0-9a-f]{16})?$/.test(d)) continue;
      const full = path.join(bdir, d);
      try {
        const stat = fs.lstatSync(full);
        if (full !== dest && stat.isDirectory() && stat.mtimeMs < cutoff) fs.rmSync(full, { recursive: true, force: true });
      } catch { /* 单个旧备份清理失败不影响已经发布的新备份 */ }
    }
    return dest;
  } catch (e) {
    // 仅清理本次 mkdtemp 创建且已验证父目录的暂存目录，不动已有正式备份。
    if (staging && path.dirname(staging) === bdir) {
      try { fs.rmSync(staging, { recursive: true, force: true }); }
      catch (cleanupError) { console.error('[backup] 暂存清理失败:', cleanupError.message); }
    }
    console.error('[backup] 备份失败:', e.message);
    return null;
  }
}

function start() {
  backupNow();
  const timer = setInterval(backupNow, INTERVAL_MS);
  if (timer.unref) timer.unref();
  return timer;
}

module.exports = { start, backupNow };
