# badminton-booking 羽毛球场馆预约系统

[![CI](https://github.com/1715404020/badminton-booking/actions/workflows/ci.yml/badge.svg)](https://github.com/1715404020/badminton-booking/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-18%20%7C%2020%20%7C%2022-brightgreen)](https://nodejs.org)

多场馆羽毛球场地在线预约 SaaS 系统：顾客在线选场预订、场馆端看板与对账、平台端多场馆管理。零外部依赖 Node.js 18+，单进程原子写存储，内置并发互斥锁与时间快照防双订。

**在线演示**：<http://172.197.248.131/badminton/> · 场馆后台 <http://172.197.248.131/badminton/panel>（演示账号 `feiyu / feiyu123`）

## 界面预览

| 场馆列表首页 | 顾客预订页（选日期 / 场地 / 时段） | 场馆后台（订单流转与 CSV 对账） |
|---|---|---|
| ![场馆列表首页](screenshot-index.png) | ![顾客预订页：选择日期、场地与时段](screenshot-book.png) | ![场馆管理后台：预订单流转与 CSV 对账导出](screenshot-panel.png) |

微信小程序端（微信开发者工具模拟器实测）：

| 订场地 | 预订（选日期 / 场地 / 时段） | 我的预约 |
|---|---|---|
| ![小程序：订场地](docs/miniprogram-simulator.png) | ![小程序：预订](docs/miniprogram-book.png) | ![小程序：我的预约](docs/miniprogram-my.png) |

详细演示动线与功能说明见 [DEMO.md](./DEMO.md)。

## 微信小程序端

仓库 `miniprogram/` 目录为原生微信小程序实现，与 H5 端共用同一套后端 API：

- 场馆列表 → 选日期/场地/时段 → 姓名手机号下单（到店支付），409 冲突自动提示
- 我的预约：手机号免注册查询、状态标签、一键取消
- 在微信开发者工具中导入即可运行（测试号 AppID 已写入 `project.config.json`）
- API 走 HTTPS：`https://172.197.248.131.sslip.io/badminton`（Let's Encrypt 证书，nginx 443 反代）

运行方式与上线清单见 [miniprogram/README.md](./miniprogram/README.md)。

## 商业模式（合规设计）

- **顾客**：打开链接选场馆 → 选日期/场地/时段 → 填姓名+手机号下单，**到店支付**。
- **本系统不处理任何线上支付**。订单只是预约记录；收款由场馆前台线下完成（现金/微信/支付宝扫码均可）。
  这样不需要支付牌照、不需要 ICP 经营许可（仅信息展示 + 预约撮合，域名需备案）。
- **场馆老板**：登录 `/panel` 管理自己的场地、营业时间、价格、确认/签到/取消订单。
- **平台方（你）**：admin 管所有入驻场馆，可给每个场馆开账号。

## 快速开始

```bash
cp .env.example .env        # 修改端口、数据目录、账号密码
# 或直接用环境变量启动：
BB_PORT=8791 BB_ADMIN_USER=admin BB_ADMIN_PASS=你的密码 BB_TENANT_USER=tenant BB_TENANT_PASS=你的密码 node server.js
```

- 顾客入口：`http://<host>:8791/`（列出所有场馆）
- 单个场馆预订页：`/book?venue=<场馆id>`
- 场馆管理面板：`/panel`（默认账号见环境变量，首次启动自动创建）
- 平台管理控制台：`/admin`（管理员登录后开新场馆、看场馆列表、跨场馆订单抽查）
- 健康检查：`/health`

注意：`server.js` 不会自动读取 `.env`，需要启动脚本或 systemd `EnvironmentFile` 注入（同 ai-customer-service 的约定）。

## 运行测试

```bash
npm test          # 运行全部测试：22 项单元测试 + 132 项接口断言
```

也可单独运行接口冒烟测试 `node test/smoke-test.js`。测试覆盖防双订、时段粒度变更与重叠子时段保护、并发签到状态机、多场馆与权限边界、改密撤销会话、CSV 导出防公式注入、全部页面内联脚本语法校验等。

GitHub Actions CI 在 Node.js 18 / 20 / 22 三个版本上自动运行全量测试。

## 时段快照与防双订

每笔订单在创建时会固化 `startMin` / `endMin` / `label` 时间快照：

- 场馆后续修改 `slotMinutes`（如从 60 分钟改为 30 分钟）或时段设置时，历史订单显示的时间段**不会改变**，过期清扫也按真实起止分钟判断。
- 占用与冲突判断按时间区间重叠 `[start, end)` 计算：即便时段粒度被调细，原本已订的 1 小时区间对新的半小时子时段仍然不可重复预订（返回 `409`）。

## 演示数据（种子脚本）

首次演示/试用前，一键写入 2 家演示场馆（场地、营业设置、跨 3 天的示例订单），顾客端/场馆端/平台端一打开就有真实感：

```bash
node seed-demo.js                       # 写入默认 ./data（不动已有数据，只补缺失）
node seed-demo.js --data-dir /path/to/data
node seed-demo.js --fresh              # 先删同名演示场馆再重建
```

- 演示场馆账号：`feiyu / feiyu123`、`yulin / yulin123`（登录 /panel 使用）
- 平台管理员登录 `/admin` 开真实场馆时，与演示数据互不影响

## API 概览

公开（顾客，无需登录）：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/venues` | 场馆列表 |
| GET | `/api/venues/:id` | 场馆详情 + 场地 |
| GET | `/api/venues/:id/availability?date=YYYY-MM-DD` | 某日各场地占用情况（slots 带 `expired` 标记：已开始/已过时段） |
| POST | `/api/bookings` | 下单 `{venueId, courtId, date, slotIndex, name, phone}`，冲突 409；过去日期、当天已开始时段、超过 30 天均 400 |
| POST | `/api/bookings/lookup` | `{phone}` 查询我的预约 |
| POST | `/api/bookings/:id/cancel` | `{phone}` 取消（手机号校验，403 不匹配） |

场馆端（Bearer token，tenant 或 admin）：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/me` | 当前会话信息 |
| POST | `/api/password` | 改密 `{oldPassword, newPassword}`（原密码校验，新密码 ≥6 位） |
| GET/POST | `/api/courts` | 场地列表 / 新增 |
| PUT/DELETE | `/api/courts/:id` | 改名 / 删除（有活跃订单时 409） |
| GET/PUT | `/api/settings` | 营业设置（openHour/closeHour/slotMinutes/pricePerSlot/名称地址电话） |
| GET | `/api/bookings?date=&status=` | 订单列表（支持 `date=YYYY-MM-DD` 与 `status=pending\|confirmed\|checked_in\|cancelled\|expired` 筛选） |
| GET | `/api/bookings/export.csv?from=&to=` | 导出对账 CSV（带 UTF-8 BOM 与中文表头，自动防护 Excel 公式注入） |
| POST | `/api/bookings/:id/status` | `{status: confirmed\|checked_in\|cancelled}` |
| GET | `/api/stats` | 今日统计（含 expired 过期数） |
| GET | `/api/stats/slots?date=` | 时段利用率：每时段订出场地数 / 总场地数（时段热度） |

平台管理员（admin）：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/POST | `/api/tenants` | 场馆列表 / 开新场馆账号 |
| DELETE | `/api/tenants/:id` | 删除场馆（演示场馆不可删） |

## 数据与安全

- 数据目录 `BB_DATA_DIR`（默认 `./data`）：`admin.json`、`tenants.json`、`tenants/<id>/{courts,settings,bookings}.json`。
- 密码 scrypt 哈希存储；令牌内存保存 24h；写文件走 `.tmp` + rename 原子写；每天自动备份到 `data/backups/` 保留 7 天。
- 防双订：同一场馆的改写经 promise 链互斥锁串行化，同一时段 active 订单存在即 409。
- 手机号 `/^1\d{10}$/` 校验；日期严格 `YYYY-MM-DD`。

## 运营规则

- **不能订过去**：过去日期、当天已开始的时段一律拒绝下单（400）；顾客端页面把已过时段置灰显示"已过"。
- **最多提前 30 天**预约（`MAX_DAYS_AHEAD`，代码常量可调）。
- **防恶意占场**：同一手机号在同一场馆同一天最多 3 条有效订单（`MAX_ACTIVE_PER_PHONE_PER_DAY`，取消/过期不占额度），第 4 单 400。
- **过期自动失效**：`pending`（未确认）订单的时段一过即自动标记为 `expired`（已过期），不再算待办；清扫时机 = 启动时 + 每 10 分钟 + 场馆端查订单/看统计前。`expired` 是终态，顾客端只读、不可取消。
- `confirmed`（已确认）订单过时不自动失效——是否算爽约由场馆老板在后台自行处理（可手动取消）。
- 场馆端「今日看板」：当天有效预约按时段排序一屏看清，手机号可点击直接拨打；下单成功提示顾客"提前 10 分钟到店，现场支付"。

## 部署建议

1. **商业模式**：不抽成、不碰资金流水。可按场馆订阅收费（如 ¥99–299/月）或提供一次性私有化部署服务；冷启动期也可免费邀请场馆入驻积累真实案例。
2. 正式上线：域名 + ICP 备案（阿里云/腾讯云，个人可备案），nginx 反代到 8791，HTTPS；微信内打开体验才稳（裸 IP 仅适合临时演示）。
3. 收费模式：按场馆每月订阅（如 ¥99–299/月）或一次性部署费，**不抽成不碰资金流水**。

## 路线图（未实现，按需迭代）

- 公众号入口（比 H5 更像"产品"）
- 到店扫码核销（老板扫顾客订单二维码签到）
- 营业日历（节假日调价、休息日关场）
- 包场/多时段连订、会员储值卡（储值仍为线下充值）
- 短信提醒（需对接短信服务商，走场馆自己的账号）

## 在线演示环境与部署参考

- **在线入口**：<http://172.197.248.131/badminton/>
  - 顾客端：`/badminton/` 或 `/badminton/book?venue=demo_feiyu`
  - 场馆端：`/badminton/panel`（公开演示账号 `feiyu / feiyu123`、`yulin / yulin123`）
  - 平台端：`/badminton/admin`（管理员密码仅保存在部署服务器环境变量中，不在仓库公开）
- **演示数据**：`seed-demo.js` 写入 2 家演示场馆 + 跨 3 天示例订单（飞羽/羽林）。重建：`node seed-demo.js --fresh`。
- **反代架构参考**：nginx 80 端口按路径前缀 `/badminton/` 反代到本机 `127.0.0.1:8791`（sub_filter 自动改写绝对路径），无需额外开放端口。
- **进程管理**：`systemd` 服务托管，配置 `Restart=on-failure` 与 `EnvironmentFile` 注入 `.env`（权限 600）。
- **注意事项**：当前演示环境为 HTTP 裸 IP，仅适合体验；正式商用请绑定域名、完成 ICP 备案并启用 HTTPS。
