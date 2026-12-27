# 羽毛球预约 · 微信小程序端

与 H5 端共用同一套后端 API（`/api/venues`、`/api/bookings` 等），零第三方依赖，原生小程序框架编写。

## 页面与功能

| 页面 | 功能 |
|---|---|
| `pages/venues` 订场地（Tab） | 场馆列表：场地数、营业时间、时段价格、地址电话；下拉刷新 |
| `pages/book` 预订 | 日期选择（未来 7 天快捷 chips + 最多提前 30 天的日期选择器）、场地切换、时段网格（可订/已选/已订/已过四态）、姓名手机号表单、底部价格与提交栏；409 冲突自动提示并刷新时段 |
| `pages/my` 我的预约（Tab） | 手机号查询（免注册，本地记住手机号）、状态标签（待到店/已确认/已到店/已取消/已过期）、一键取消（二次确认）、下拉刷新 |

## 在微信开发者工具中运行

1. 打开微信开发者工具 → 导入项目 → 选择本 `miniprogram` 目录
2. AppID 已写入 `project.config.json`（测试号 `wxf49ae6c15a22797d`），直接导入即可
3. 详情 → 本地设置 → 确认勾选「不校验合法域名…」（项目 `project.config.json` 已设 `urlCheck: false`）
4. 编译后即可在模拟器操作；点「预览」扫码可在真机体验（开发版默认不校验域名）

API 地址在 `config.js` 中配置，当前指向演示服务器 HTTPS 地址 `https://172.197.248.131.sslip.io/badminton`。

> 已实测：模拟器编译通过，`GET /badminton/api/venues` 返回 200，页面正常渲染场馆列表（截图见仓库根目录 `docs/miniprogram-simulator.png`）。

## 目录结构

```
miniprogram/
├── app.js / app.json / app.wxss     # 全局逻辑、路由与 TabBar、全局样式
├── config.js                        # API Base URL（上线前替换为备案域名）
├── project.config.json              # 项目配置（测试号 appid、关闭域名校验）
├── sitemap.json
└── pages/
    ├── venues/                      # 订场地（Tab 1）
    ├── book/                        # 预订场地
    └── my/                          # 我的预约（Tab 2）
```

## 与后端的关系

- 复用主仓库 `server.js` 的全部公开接口，无需任何服务端改动
- 防双订、时段快照、手机号限单等规则由后端统一保证，小程序端只做展示与提示
- 正式上线清单：注册小程序 AppID → 备案域名 → 后台配置 request 合法域名 → 修改 `config.js` → 上传代码提审
