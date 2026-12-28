// API 地址配置
//
// 默认指向演示服务器 HTTPS 地址；在微信开发者工具模拟器里自动改用本地服务
// （http://127.0.0.1:8791），方便本地联调。
//
// 正式上线时替换为你自己的域名，并满足微信要求：
//   1. 域名已完成 ICP 备案
//   2. 在小程序后台「开发管理 → 开发设置 → 服务器域名」中把该域名加入 request 合法域名
//   3. 全站 HTTPS（TLS 1.2 及以上）
//
// 本地联调步骤：仓库根目录 `node seed-demo.js` → `node server.js` → 开发者工具编译。

const REMOTE_URL = 'https://172.197.248.131.sslip.io/badminton';
const LOCAL_URL = 'http://127.0.0.1:8791';

let baseUrl = REMOTE_URL;
try {
  // 开发者工具模拟器：platform === 'devtools'
  const sys = wx.getSystemInfoSync();
  if (sys && sys.platform === 'devtools') baseUrl = LOCAL_URL;
} catch (e) {
  // 非小程序环境（如 Node 脚本）忽略
}

module.exports = { BASE_URL: baseUrl };
