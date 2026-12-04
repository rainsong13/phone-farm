# Phone Farm iOS · iPhone 群控 TikTok 发布

> 基于 [Git-Agni/prod-FARM-IOS-Core](https://github.com/Git-Agni/prod-FARM-IOS-Core)（Apache-2.0）**改进优化**的 iPhone 群控运营与 TikTok 发布平台。原项目由 [An Nayal](https://annayal.com) 在 [Agniverse](https://agniverse.co) 构建、用于 [Handler](https://gethandler.ai)。

Phone Farm iOS 是一个开源的 iPhone **群控（多机）运营与 TikTok 发布平台**：在本机通过仪表盘同时管理多台真实 iPhone，完成设备注册、WDA/Appium 守护、实时投屏与远程触控、批量群控发布、定时调度、执行历史，并内置 TikTok 自动化插件。

## 界面预览

以下截图来自本地运行实例。手机画面保持原样，设备编号已隐藏。

### 监控工作台

集中查看设备在线状态、运行中的任务、发布统计和实时投屏。点击手机卡片可进入单机操作页。

![监控工作台与实时投屏](docs/images/monitor.png)

### 设备详情与自动刷视频

左侧显示实时画面和远程控制；右侧可设置自动刷视频时长、查看日志及设备配置。自动刷视频默认从手机当前页面开始，也可勾选“自动打开 TikTok”。

![设备详情与自动刷视频设置](docs/images/device-detail.png)

### 批量发布

选择视频素材、文案、音乐和在线设备，一次提交到多台手机。提交前可查看设备和发布方式。

![批量发布表单](docs/images/publish.png)

### 任务记录

按批次查看执行结果，并按状态或设备筛选。截图展示的是尚未创建发布任务时的空状态。

![任务记录页面](docs/images/tasks.png)

## 相对原项目的改进与优化

在原版基础上，本项目围绕「群控发布」场景做了以下改进：

- **监控优先的工作台**：全新中文仪表盘，以「监控」为首页，一屏呈现所有手机的投屏墙与集群状态（在线/总数、运行中任务、今日发布、发布失败）。
- **批量群控发布**：`/publish` 一次把素材、文案、音乐批量发布到多台设备，按批次（`batchId`）追踪；`/tasks` 按批次查看、搜索、重试、停止。
- **自动刷视频（autoscroll）**：设备详情页选择 1–180 分钟时长，默认从手机当前页面开始按 5±2 秒随机间隔上滑；也可选择自动打开 TikTok。
- **单机详情页**：左侧投屏 + 系统控制，右侧集中「自动刷视频 / 自动化日志 / 设备配置」，不设 Tab 或二级菜单。
- **保留上游能力**：doomscroll、post、触控校准、插件系统、可选鉴权等原版功能继续可用。

## 功能特性

- 真实 iPhone 注册引导（Xcode 签名、WDA 构建、Developer Mode 检测）
- WDA/Appium 守护、实时投屏（MJPEG）与远程点按/滑动
- PostgreSQL 调度（schedules / executions / assets），支持一次性与定时周期任务
- 内置 TikTok 插件：`doomscroll`（养号）、`post`（发帖）、`autoscroll`（自动刷视频）
- 可插拔任务插件与鉴权插件（`PHONE_FARM_PLUGINS` / `PHONE_FARM_AUTH_PLUGIN`）
- 任务按 `pluginId / taskType / taskVersion` 版本化，旧任务不会静默执行新契约

## 快速开始

要求：Node 22+、PostgreSQL、Xcode、已签名的真机 WebDriverAgent、Appium XCUITest 驱动。

```sh
npm ci
cp .env.example .env
npm run appium:install-driver
npm run db:up
npm run db:migrate
npm run wda:prepare
```

四个常驻进程（生产环境用 launchd / systemd 托管）：

```sh
npm run appium
npm run wda:service
npm run worker
npm run web
```

启动后访问 <http://127.0.0.1:3000>；可用 `curl http://127.0.0.1:3000/health` 检查 Web 服务和已加载插件。设备控制还需连接并注册已解锁的 iPhone。

TikTok 支持默认开启。用 `PHONE_FARM_PLUGINS` 添加更多任务插件；在把 `WEB_HOST` 改到回环地址之外前，必须先设置 `PHONE_FARM_AUTH_PLUGIN`（否则启动会主动失败）。

## 文档

- [docs/getting-started.md](docs/getting-started.md) — 安装、配置、运行、注册设备
- [docs/architecture.md](docs/architecture.md) — 四个进程、数据存储、任务模型、源码地图
- [docs/plugins.md](docs/plugins.md) — 如何编写插件：任务、执行上下文、版本化、面板、路由
- [docs/coordinates.md](docs/coordinates.md) — 坐标档位与新增方法
- [docs/ui-scope.md](docs/ui-scope.md) — 当前 UI 范围（监控优先重构）
- [docs/auto-scroll.md](docs/auto-scroll.md) — 「自动刷视频」功能设计
- [PLUGIN_DEVELOPMENT.md](PLUGIN_DEVELOPMENT.md) — 插件信任与兼容规则
- [SECURITY.md](SECURITY.md) — 暴露到回环之外前必读

## 源项目与许可

本项目基于 [Git-Agni/prod-FARM-IOS-Core](https://github.com/Git-Agni/prod-FARM-IOS-Core)（作者 [An Nayal](https://annayal.com)，出自 [Agniverse](https://agniverse.co)、用于 [Handler](https://gethandler.ai)）改进而来，保留 Apache-2.0 `LICENSE` 与上游署名 `NOTICE`。

> 在线演示与部署走查：[gethandler.ai/ios-farm](https://gethandler.ai/ios-farm)
>
> 原版工程博客（9 台真机逆向 TikTok）：[gethandler.ai/tiktok-iphone-farm](https://gethandler.ai/tiktok-iphone-farm)

## 贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可证

Apache-2.0 — 见 [LICENSE](LICENSE)。
