// API 地址配置
//
// 当前指向演示服务器的 HTTPS 地址（Let's Encrypt 证书，域名 172.197.248.131.sslip.io
// 自动解析到服务器 IP，已验证外网可访问）。
//
// 正式上线时替换为你自己的域名，并满足微信要求：
//   1. 域名已完成 ICP 备案
//   2. 在小程序后台「开发管理 → 开发设置 → 服务器域名」中把该域名加入 request 合法域名
//   3. 全站 HTTPS（TLS 1.2 及以上）
//
// 开发调试：微信开发者工具已配置 urlCheck=false（不校验合法域名），
// 本地起服务后也可改成 http://127.0.0.1:8791 直接联调。
const BASE_URL = 'https://172.197.248.131.sslip.io/badminton';

module.exports = { BASE_URL };
