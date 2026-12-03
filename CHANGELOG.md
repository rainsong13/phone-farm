# Changelog

本项目格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [0.1.0-review.0] - 2026-12-03

基于 [Git-Agni/prod-FARM-IOS-Core](https://github.com/Git-Agni/prod-FARM-IOS-Core) **改进优化**的首个独立发布，聚焦「iPhone 群控 TikTok 发布」。

### 新增 / 改进

- 监控优先的中文工作台（监控 / 发布 / 任务 / 设备 / 设备详情）
- 批量群控发布：`batchId` 批次追踪、多设备批量提交与任务管理
- 自动刷视频（`autoscroll`）任务：1–180 分钟、随机间隔上滑
- 设备注册引导、WDA/Appium 守护、实时投屏与远程触控
- PostgreSQL 调度（schedules / executions / attempts / logs / assets）
- 内置 TikTok 插件（`doomscroll` / `post` / `autoscroll`）
- 可插拔任务与鉴权系统（版本化任务契约）
- GitHub 文档（README / CONTRIBUTING / CODE_OF_CONDUCT / SECURITY / LICENSE / NOTICE）

### 说明

上游功能（doomscroll、post、触控校准、插件系统、可选鉴权）继续保留。上游版权与 Apache-2.0 许可证见 `NOTICE` 与 `LICENSE`。
