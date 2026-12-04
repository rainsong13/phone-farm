# 设备「自动刷视频」功能设计

> 状态：已实现；2026-12-04 增加从当前页面开始与可选自动打开 TikTok。旧版 `autoscroll@1` 保留原行为，新请求使用 `autoscroll@2`。
> 日期：2026-12-03
> 范围：设备详情页新增「自动刷视频」；后端新增会话任务与随机滑动策略
> 关联代码：`src/tiktok/doomscroll.ts`、`src/tiktok/doomscroll-profile.ts`、`src/tiktok/coordinates.ts`、`src/devices/wda-remote.ts`、`src/scheduler/executor.ts`、`src/tiktok-plugin.ts`

---

## 1. 结论摘要

1. **切换下一个视频不能靠“按键”**。iOS 版 TikTok 没有公开的“下一个视频”快捷键，音量键、Home 键、键盘方向键都不会让 Feed 翻页。可靠做法只有一个：**在视频画面上模拟一次垂直上滑手势**。
2. **“下滑”这个词要先对齐**。TikTok 里“刷下一个”是手指从屏幕下方往上滑（swipe up），画面内容向上走；手指从上往下滑是回上一个视频。本文按“**上滑进入下一个视频**”设计。
3. **滑动轨迹采用“Y 轴固定、X 轴随机”**：起点/终点的 Y 使用固定比例（或设备坐标档位），X 在屏幕中间区域随机；如果两个点的 Y 完全一样，那是一次横滑，不会切换视频。
4. **间隔按 5 秒 ±2 秒随机**：`interval = clamp(5000 + U(-2000, 2000), 3000, 7000)`，单位毫秒；默认按“两次滑动开始时间之间”计算。
5. **不建议重复造轮子**：项目里已经有隐藏的 Doomscroll，它已经具备定时循环、滑动、停止、执行记录。新功能应做成一个独立的 `autoscroll` 任务类型，复用滑动/停止/调度能力，但不要复用 Doomscroll 的“点赞/收藏/人格”逻辑。
6. **UI 放在设备详情页的“自动刷视频”卡片里**：选总时长 → 开始 → 进度/停止；不新增导航、不新增 Tab。运行期间禁用该设备的手动触控和发布任务。

---

## 2. 先回答“按键还是滑动”

| 方式 | 能否切换 TikTok 视频 | 说明 |
| --- | --- | --- |
| 音量键 / Home 键 / 电源键 | 否 | 系统事件，TikTok 不把它们映射为 Feed 翻页 |
| 键盘方向键 / 回车 | 否 | iOS App 内没有这种焦点导航 |
| XCUITest 的 `element.swipeUp()` | 不可靠 | TikTok Feed 一直在播放动画，元素查找和“等待空闲”容易超时；现有代码专门设置了 `waitForIdleTimeout: 0` 来绕开这个问题 |
| **WDA/Appium 坐标手势（pointer down → move → up）** | **是** | 现有 Doomscroll 就是这种方式：`x=196, startY=690 → endY=210, duration=450ms`（iPhone 15 Pro） |
| TikTok 自带的“自动滚动”开关 | 视版本/地区 | 不能由我们的调度系统控制，也不适合批量设备 |

**结论：用坐标手势模拟“上滑”**。手指在视频画面内从下往上拖动足够距离，松开后 TikTok 的 paging scroll view 会切到下一条。

> 注：现有 Doomscroll 的滑动坐标写死在设备档位里（`src/tiktok/coordinates.ts` 的 `swipe`），X 固定为屏幕中心，Y 和时长也固定。新功能需要把 X、时长、间隔改成随机。

---

## 3. 现有能力盘点：能复用什么

| 现有能力 | 位置 | 结论 |
| --- | --- | --- |
| 定时循环 + 可中断等待 | `doomscroll.ts` 的 `cancellableDelay` / SIGTERM | 可复用思路；新任务建议直接用 `TaskExecutionContext.automation.pause(ms, signal)` |
| 坐标滑动 | `wda-remote.ts` 的 `swipe` / `performAction` | 直接复用；参数已支持任意 start/end/duration |
| 设备解锁 | `WdaRemoteControl.unlock` | 需要暴露给任务；注意传递正确的 `passcodeKeypad` 档位 |
| 启动 TikTok | `automation.activateApp(bundleId)` | 仅勾选“自动打开 TikTok”时使用 |
| 执行记录 / 停止 | `scheduler` + `/api/executions/:id/stop` | 复用；`supportsStop: true` |
| 设备忙闲保护 | `activeExecution` + 手动操作 409 | 复用；发布页也要加“设备忙碌”判断 |
| Doomscroll 的随机观看时长 | `doomscroll-profile.ts`：skimmer 1.5–4s、casual 4–9s、engaged 8–18s | **不复用**，新功能固定 5±2 秒 |
| Doomscroll 的点赞/收藏/切换账号 | `doomscroll.ts` | **不复用**，自动刷视频默认只滑，不互动 |
| 隐藏的 Doomscroll 弹窗 | `device.html` / `device.ts` | 不作为新功能入口；新功能用设备页内联卡片 |

**建议：新增独立任务 `autoscroll`，而不是给 Doomscroll 加模式。** 原因：

- 两者的间隔模型、是否互动、历史语义都不同；混在一起会让 payload 和 UI 变复杂。
- 新任务只存 `durationMinutes` 与 `openTikTok`；随机参数放在服务端常量。
- 任务列表可以按类型区分“发布”和“刷视频”。

> 产品上要避免两个相似入口共存：现有 Doomscroll 已经有“定时刷视频 + 点赞/收藏”的能力，只是 UI 被隐藏。建议二选一：
> - 自动刷视频上线后，Doomscroll 只保留 API、不再出现在设备页；或
> - Doomscroll 改名为“拟人浏览（含互动）”，收进设备配置的高级区域。
>
> 不要同时给用户两个“开始刷视频”的按钮。

---

## 4. 用户体验设计

### 4.1 入口与位置

放在**设备详情页**，作为一张内联卡片，位置建议在右侧操作区顶部（“最近一次运行”之前），移动端顺序下移。

- 不新增导航项。
- 不新增 Tab / 弹窗 / 二级菜单。
- 设备离线、被禁用、已有任务运行时，卡片显示为禁用并给出原因。

### 4.2 空闲态

```
┌─ 自动刷视频 ─────────────────────────────────────┐
│ 让这台手机自动上滑，持续观看 TikTok 推荐流。        │
│                                                   │
│ 总时长    [5 分钟] [15 分钟] [30 分钟] [60 分钟]   │
│          自定义 [ 30 ] 分钟                       │
│                                                   │
│ 节奏      每 3–7 秒随机上滑一次（默认 5 秒 ±2 秒）  │
│ 轨迹      Y 轴固定，X 轴随机，避免每次完全一致       │
│                                                   │
│ [ 开始自动刷视频 ]                                │
└───────────────────────────────────────────────────┘
```

交互细节：

- 不预选时长；预设 5 / 15 / 30 / 60 分钟 + 自定义，未选时“开始”按钮禁用，避免误触长会话。
- 自定义范围 **1–180 分钟**，整数；超出时输入框下方提示。
- 时长选择后，按钮下方显示“预计 15:42 结束”（按当前时间估算）。
- 大于 60 分钟时，按钮旁显示“将占用此手机约 1 小时”，不做二次确认弹窗（避免打断操作）。
- 开始后，卡片进入运行态；其他入口（手动方向键、屏幕点击、发布选择）对该设备禁用。

### 4.3 运行态

```
┌─ 自动刷视频 · 运行中 ─────────────────────────────┐
│ 12:34 / 30:00                        42%          │
│ ███████████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░  │
│ 已滑动 148 次 · 下一次约 4.8 秒后                  │
│ 开始于 14:32 · 预计 15:02 结束                     │
│                                        [ 停止 ]   │
└───────────────────────────────────────────────────┘
```

- 进度用 `startedAt + durationMinutes` 计算，每秒刷新；以服务端状态为准，前端不自己计时结束。
- “已滑动 N 次”和“下一次约 X 秒后”来自结构化日志；如果不想做日志解析，至少保留“已运行时长 / 总时长”。
- “停止”立即请求 `/api/executions/:id/stop`；显示“正在停止…”，最多等一个手势（≤600ms）+ 轮询间隔。
- 运行期间手机画面仍然实时显示；屏幕点击/方向键/解锁按钮禁用，并提示“自动刷视频进行中”。

### 4.4 结束态

| 结果 | 展示 |
| --- | --- |
| 正常完成 | “已完成 · 30 分钟 · 共滑动 412 次” + “再刷一次”（沿用上次时长） |
| 手动停止 | “已停止 · 运行 12 分 34 秒 · 共滑动 168 次” |
| 设备断开 | “已中断：设备连接断开” + 重试 |
| 手机锁定 | “已中断：手机已锁定” + 重试 |
| TikTok 不在前台/启动失败 | “已中断：无法打开 TikTok” + 重试 |
| 服务重启/执行丢失 | “已中断：执行进程已结束” + 重试 |

### 4.5 设备页其他位置的状态

- 顶部设备摘要：运行中显示一个 `自动刷视频` 标签。
- 首页监控墙（如果后续加上）：画面卡角标“刷视频 12:34”，点击进入设备页查看/停止。
- 发布页设备选择：该设备显示“自动刷视频中”，复选框禁用。
- 任务/记录页：新增类型筛选“刷视频”，与“发布”分开，避免污染发布批次列表。

---

## 5. 随机策略设计

### 5.1 时间间隔

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `baseIntervalMs` | 5000 | 基础间隔 |
| `jitterMs` | 2000 | 上下浮动 |
| `minIntervalMs` | 3000 | 下限 |
| `maxIntervalMs` | 7000 | 上限 |

计算：

```
interval = clamp(5000 + uniform(-2000, +2000), 3000, 7000)
```

- `uniform` 是连续均匀分布；结果四舍五入到 10ms 或 1ms（建议 10ms），避免日志出现无意义小数。
- 每次独立采样，不记住上一次，不形成周期。
- **计时基准（已定）**：按“两次滑动的开始时间”计。即 `nextStartAt = previousStartAt + interval`；手势本身耗时 300–520ms，所以实际观看时间约为 `interval - 手势时长`。
- **第一次滑动**：等一个随机间隔再滑，不立即滑；模拟“先看一会儿”。
- **不补滑**：如果系统卡顿导致错过一个时间点，不要连续补两次；下一次按当前时间重新计算，避免机械式连滑。
- **总时长**：从任务真正进入 running 开始计时，不是从排队开始；到点后不再发起新的滑动。如果等待过程中到点，立即结束等待。

### 5.2 滑动轨迹

以 iPhone 15 Pro（393×852 pt）为例，现有坐标是：

```
start = (196, 690)   // 屏幕中部偏下
end   = (196, 210)   // 屏幕中部偏上
duration = 450ms
```

新设计：

```
// profile.swipe 是设备档位里已经真机校准过的中心点/起止 Y
xBase   = profile.swipe.x + U(-0.08w, +0.08w)   // 每次滑动的横向基准
xStart  = xBase
xEnd    = xBase + U(-0.02w, +0.02w)              // 只做很小的横向漂移
yStart  = profile.swipe.startY + U(-0.01h, +0.01h)  // 轻微抖动 ±1%
yEnd    = profile.swipe.endY   + U(-0.01h, +0.01h)  // 仍保持 yStart > yEnd
duration = U(300, 520) ms                        // 现有 450ms 改为随机
pressHold= U(80, 120) ms                         // 按下后短暂停顿再拖动

约束：
  yStart > yEnd + 0.4h        // 保持足够的垂直距离（约 40% 屏高）
  yEnd   > 0.15h              // 避开顶部状态栏
  yStart < 0.90h              // 避开底部 Home Indicator
  |xEnd - xStart| <= 0.02w    // 保证看起来是垂直滑动
  0.40w <= xStart, xEnd <= 0.60w
```

> 不要重新拍脑袋写 81%/25%：现有 iPhone 15 Pro 的 690→210 和 iPhone 8 的 550→150 是已经跑通过的档位，直接沿用。新机型没有档位时，再用 `startY/height`、`endY/height` 的归一化比例套用，并在真机上验证滑动距离是否足够触发翻页。

**真机调参经验**：TikTok 的翻页阈值不是一个公开常量。如果滑动后画面回弹/没切走，优先把 `duration` 调短（更快的 fling）或把 Y 距离加大；如果误触到评论/侧边栏，检查 X 是否太靠边。不要只用一次测试就固定参数，至少覆盖两代机型和当前 TikTok 版本。

> 现有 `automation.swipe(...)` 的按下停顿固定为 100ms（`wda-remote.ts` 的 `swipeActions`）。如果要把 `pressHold` 也随机化，需要给 swipe 增加一个可选参数，或者直接调用底层绝对坐标手势。即使不改，100ms 固定 + 300–520ms 随机拖动已经足够自然；先按“不改核心接口”落地更稳。

解释你提到的“Y 轴不变”：

- 一条**垂直上滑**不可能两个点的 Y 完全一样；Y 必须从下往上变化。
- 我们固定的是**起点 Y 和终点 Y 的档位**（例如 81% → 25%），这样每次滑动距离稳定；同时让 X 在中间区域随机。
- 如果两个点的 Y 完全相同，那只是横向拖动，TikTok 不会翻页。
- 现有档位已经验证过（iPhone 15 Pro 690→210；iPhone 8 550→150），直接复用这些 Y 值即可；新机型再按归一化比例补档位。

**Y 轴抖动（已定）**

- 允许“一丁点”抖动：起点/终点各加 `±1%` 屏高的随机偏移（iPhone 15 Pro 约 ±8.5pt，iPhone 8 约 ±6.7pt）。
- 不改变方向，不改变大致距离；只让每次轨迹不完全一致。
- 用 `yJitterRatio = 0.01` 作为常量，后续可根据真机观察微调；不要超过 2%，否则可能影响翻页稳定性。

### 5.3 防检测的边界

随机化只能降低“机械规律”特征，不能保证不被平台识别。建议同时遵守：

- 单设备单会话，最多 1–3 小时；不要 24 小时连续跑。
- 两次会话之间至少间隔 30–60 秒。
- 多台设备不要同一秒开始：每台加 `U(0, 5s)` 的启动偏移。
- 不要固定“每台设备滑动次数完全相同”；总时长可以有 ±1% 的轻微浮动（可选）。
- 保留随机长停顿（例如 5% 概率多停 3–8 秒）作为后续“自然模式”，默认关闭，以免偏离 3–7 秒的规格。

---

## 6. 后端设计

### 6.1 任务定义

任务类型为 `autoscroll`。版本 `1` 保留旧任务自动打开 TikTok 的行为；新任务使用版本 `2`。

版本 `2` 的 Payload：

```json
{ "durationMinutes": 30, "openTikTok": false }
```

`openTikTok` 默认为 `false`，从当前前台页面开始滑动；设为 `true` 时先打开 TikTok。随机参数不放 payload，放在服务端常量/配置里。

任务定义建议：

| 字段 | 值 |
| --- | --- |
| `type` | `autoscroll` |
| `displayName` | `自动刷视频` |
| `validate` | `durationMinutes` 为 1–180 的整数；`openTikTok` 为布尔值，缺省为 `false` |
| `summarize` | 标出“当前页面”或“自动打开 TikTok” |
| `estimateDurationMs` | `durationMinutes * 60_000 + 30_000` |
| `retryPolicy` | 不自动重试（`retryLimit: 0`）；重试可能造成重复会话 |
| `supportsStop` | `true` |

### 6.2 执行流程

推荐**在任务进程内直接使用 `TaskExecutionContext.automation`**，而不是像 Doomscroll 那样再起一个 Appium 子进程：

1. 从 `context.device` / `registered` 读取屏幕尺寸与坐标档位。
2. 解锁设备（如果已锁定）；失败则直接报错。
3. 默认保持当前前台应用和页面；仅当 `openTikTok=true` 时调用 `activateApp('com.zhiliaoapp.musically')`，并等待 2–3 秒。
4. 记录 `startedAt`，计算 `deadline = startedAt + durationMinutes * 60_000`。
5. 循环：
   - 采样 `interval`，等待到下一次滑动时间；等待必须支持 `signal` 中断（`automation.pause(ms, signal)`）。
   - 到点后检查 `signal.aborted`、`deadline`、设备是否锁定。
   - 生成随机 X / 固定 Y / 随机 duration。
   - `automation.swipe(...)`。
   - 写一条结构化日志。
6. 到 deadline 或收到停止请求，退出循环，写结束日志。
7. 返回 `{ exitCode: 0, stopped }`。

**为什么不用子进程：**

- `TaskExecutionContext` 已经提供 `swipe / pause / screenshot / tap / activateApp` 和 `AbortSignal`，停止是进程内中断，延迟更低。
- 子进程（Doomscroll 模式）需要 Appium session、额外的启动时间，且停止依赖 SIGTERM。
- 但当前 `DeviceAutomation` 没有 `unlock` / `screenInfo`；需要小幅扩展接口：
  - `unlock(): Promise<void>`
  - `screenSize(): Promise<{ width: number; height: number }>`
  - 实现时用现有的 `WdaRemoteControl`，并把 `coordinatesForProfile(registered.coordinateProfile).passcodeKeypad` 传进去（默认的 iPhone 8 键盘坐标在 iPhone 15 上会点错）。
- 如果暂时不想扩展核心接口，也可以走 `runProcess` + `doomscroll` 同款脚本；但会多一个 Appium session，启动和停止都更重。设计上推荐前者。

### 6.3 设备忙碌与并发

- 同一台设备同时只允许一个自动刷视频会话。
- 已有 `post` / `doomscroll` / `autoscroll` 任一执行时，拒绝新会话（409），并返回原因。
- 自动刷视频运行期间：
  - `/api/devices/:udid/remote/action` 已被 `activeExecution` 保护，会返回 409；
  - 发布接口目前只检查 `device.disabled`，**没有**检查 `activeExecution`（`src/tiktok-plugin.ts` 的 `/posts`）；需要补 409，或至少在发布页把该设备标为忙碌/禁用，避免排队到会话结束后“突然发帖”。
- 任务使用设备级队列，一台设备的 30 分钟会话不会阻塞其他设备。
- 前端现有类型 `'doomscroll' | 'post'`（`static/dashboard/ts/device.ts`、`tasks.ts`）要加 `'autoscroll'`；否则任务记录页会把新会话当成未知类型。

### 6.4 排队窗口

创建任务时使用 `timing: { kind: 'now' }`，并把 `runWindowMinutes` 设为 `max(30, durationMinutes + 10)`：

- 默认 30 分钟窗口是为了“现在开始”，但 60/180 分钟的会话如果 worker 忙了一会儿，原来的 30 分钟窗口可能不够。
- `estimateDurationMs` 会进入 pg-boss 的过期时间（`expireInSeconds`），长会话需要足够长的过期时间。

### 6.5 API

建议新增专用端点，而不是让前端直接拼 `/api/schedules`：

```http
POST /api/devices/:udid/autoscroll
Content-Type: application/json

{ "durationMinutes": 30, "openTikTok": false }

→ 202 {
    "executionId": "…",
    "status": "queued",
    "scheduledFor": "2026-12-03T07:20:00.000Z"
  }
```

校验：

- 设备存在、未禁用、在线；
- 没有 `queued/running` 的执行；
- `durationMinutes` 是 1–180 的整数；
- `openTikTok` 如提供必须为布尔值，缺省为 `false`；
- 失败返回 400/409 和中文原因。

查询当前会话：

```http
GET /api/devices/:udid/autoscroll/current

→ 200 {
    "id": "…",
    "status": "running",
    "durationMinutes": 30,
    "startedAt": "2026-12-03T07:20:03.000Z",
    "finishedAt": null,
    "elapsedMs": 123400,
    "swipeCount": 24,
    "nextSwipeAt": "2026-12-03T07:22:10.000Z",
    "error": null,
    "logs": ["…"]
  }
```

- 查不到返回 `{ "status": "idle" }`。
- 停止继续复用 `POST /api/executions/:id/stop`；也可以加一个 `POST /api/devices/:udid/autoscroll/stop` 作为语义化封装。
- 列表/历史复用 `/api/executions`；新前端按 `taskType=autoscroll` 过滤。

### 6.6 结构化日志

为了 UI 能显示滑动次数/下一次时间，进程输出固定前缀的日志：

```
AUTOSCROLL start duration=30m base=5000 jitter=2000
AUTOSCROLL wait interval=5231 nextSwipeAt=2026-12-03T07:22:10.000Z
AUTOSCROLL swipe #24 start=(211,690) end=(207,210) duration=412ms
AUTOSCROLL stop reason=deadline elapsed=1800s swipes=412
```

- 一次滑动一行，30 分钟约 300–600 行，数据库压力可接受。
- API 解析最后一条 `swipe #N` 和 `wait`，得到 `swipeCount` / `nextSwipeAt`；解析失败就退回“运行中”，不影响控制。
- 不要把手势的每次 `pointerMove` 都写日志。

---

## 7. 前端状态机

```
idle
  │ 选择时长 + 开始
  ▼
starting ──202──► queued ──worker 领取──► running ──deadline──► completed
  │                  │                      │
  │ 失败             │ 停止                  │ 停止
  ▼                  ▼                      ▼
error             cancelled              stopping ──► stopped
                                             │
                                             └─ 设备断开/锁定 ──► failed
```

- 页面加载时先请求 `current`：有 `queued/running` 就恢复运行态；有最近一次完成/失败就显示结果。
- 轮询间隔：运行中 1–2 秒；空闲 10 秒或只在页面可见时轮询。
- 停止后要等状态变为 `stopped` 再释放按钮，不要立刻当作已停止。
- 服务端才是时钟来源；前端只用 `startedAt` + 本地时钟渲染进度，并定期校准。

---

## 8. 异常与边界

| 场景 | 处理 |
| --- | --- |
| 手机锁定 | 开始前用已保存的密码解锁；会话中检测到锁定则**立即停止**并报错“手机已锁定”（不暂停等待） |
| 解锁密码错误/未配置 | 开始前直接失败，提示到设备配置里设置密码 |
| 设备离线 / WDA 不可用 | 开始按钮禁用；已开始的会话失败并记录原因 |
| TikTok 未安装 / 启动失败 | 开始前 `activateApp` 失败即报错 |
| TikTok 被切到后台 | 无法可靠检测；建议在会话期间禁用本系统的其他操作，并提示操作员不要手动切换 |
| 手机自动锁屏 | 每 3–7 秒的触摸通常会重置自动锁屏计时；仍建议把 Auto-Lock 设为“永不”，作为长会话前置条件；一旦检测到 `isLocked=true`，立即停止 |
| worker 重启 / 服务重启 | 执行变为中断/失败；UI 显示“执行进程已结束”，可重试 |
| 页面刷新/关闭 | 会话继续在 worker 跑；重新打开设备页通过 `current` 恢复 |
| 用户手动停止 | `stop` 请求 → 中断等待 → 最多等当前手势结束（≤600ms）→ 标记 stopped |
| 到达总时长时正在等待 | 立即结束等待，不再发起新滑动 |
| 到达总时长时正在滑动 | 等当前手势结束（≤600ms）后结束，不再发下一次 |
| 多台设备同时开始 | 每台加 `U(0, 5s)` 启动偏移，避免完全同步 |
| 另一个发布任务在跑 | 拒绝开始；发布页也要禁用该设备 |
| 会话中用户点屏幕 | 手动触控被 409 保护；UI 也禁用控制按钮 |

---

## 9. 观测与测试

### 9.1 日志/指标

- 会话开始：设备、时长、基础间隔、随机范围。
- 每次滑动：序号、实际间隔、起止坐标、手势时长。
- 会话结束：原因（deadline/stop/error）、实际时长、滑动次数、平均间隔。
- 可选的轻量指标：`swipeCount`、`avgIntervalMs`、`skippedByDeadline`。

### 9.2 单元测试

- 间隔采样：1 万次采样全部落在 `[3000, 7000]`，均值接近 5000，不出现固定序列。
- 坐标生成：X 在 40%–60%，Y 固定，`|xEnd-xStart| ≤ 2%`，不触碰边缘/Home Indicator 区域。
- 循环：使用假时钟，验证首次等待、到点不滑、停止立即退出、无补滑。
- 任务校验：0/负数/181/小数/字符串全部拒绝；1/180 通过。
- API：离线、禁用、已有执行、重复请求返回正确状态码。

### 9.3 真机验收

- 5 分钟会话：滑动次数落在理论范围（约 43–100 次，取决于随机间隔），视频确实切换。
- 停止按钮 1 秒内生效，最多等一个手势。
- 锁定设备能自动解锁；错误密码有明确错误。
- 会话中拔线/锁屏，任务在合理时间内失败并记录原因。
- 页面刷新后能恢复运行态。
- 运行期间手动触控/发布被拒绝。

---

## 10. 风险与平台风控

- **不能保证不被检测**：随机间隔、随机 X、随机时长只是降低规律性；平台还可能看设备指纹、账号行为、网络、内容消费模式。不要把它描述成“防封”。
- **TikTok UI 会变**：不同版本/AB 实验的 Feed 手势阈值不同；坐标档位需要真机校准，必要时保留“触控校准”入口。
- **长时间运行**：电池、发热、屏幕老化；建议限制单次 ≤180 分钟并留冷却时间。
- **账号风险**：自动化操作可能违反平台条款；由操作者自行承担，产品文案不要承诺安全。
- **资源占用**：每台设备一个 worker 长任务；180 分钟会占住该设备的队列，期间不能发帖。UI 要明确提示。

---

## 11. 分期落地建议

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| P1 | 后端 `autoscroll` 任务 + 随机间隔/坐标纯函数 + 单测；仅 API 可启动 | 5 分钟真机跑通，停止生效 |
| P2 | 设备详情页卡片：时长选择、开始、运行进度、停止 | 页面刷新可恢复；手动控制被禁用 |
| P3 | 结构化日志、滑动次数、下一次时间；任务页类型筛选 | UI 数字与日志一致 |
| P4 | 首页监控墙角标、多设备启动错峰、长会话冷却 | 多台设备同时运行互不干扰 |
| P5 | 可选“自然模式”（偶发长停顿、Y 轻微抖动） | 默认关闭，不影响 3–7 秒规格 |

---

## 12. 已确认与仍待确认

**已确认（2026-12-03）：**

1. 间隔按“两次滑动开始时间”计算。
2. Y 轴允许 ±1% 屏高的轻微抖动。
3. 最大时长 1–180 分钟。
4. 运行中检测到手机锁定 → 立即停止并报错。

**仍待确认（不阻塞实现）：**

1. 是否需要互动（点赞/收藏）：默认只上滑，互动留给 Doomscroll。
2. 自动刷视频期间，发布页对该设备是“禁用”还是“排队到会话结束后自动发”：默认禁用，并在 `/posts` 补 409。
3. 首页监控墙是否显示“刷视频 12:34”角标：默认显示；点击进详情停止。

---

## 13. 一句话版本

**在设备详情页选择 1–180 分钟，默认从手机当前页面开始刷；可选自动打开 TikTok。任务每 `5s ±2s` 随机等待，再上滑一次；到点或手动停止即结束。**


---

## 14. 实现状态（2026-12-03）

已落地：

- 后端：`src/tiktok/autoscroll.ts`（采样/校验/日志解析）、`src/tiktok-plugin.ts` 的 `autoscroll@1`（旧任务）和 `autoscroll@2`（当前页面/可选启动 TikTok）及两个 API、`src/plugin.ts` / `src/scheduler/executor.ts` 的 `unlock/isLocked/screenSize`。
- 前端：`static/dashboard/templates/device.html` 的“自动刷视频”卡片、`static/dashboard/ts/autoscroll.ts` 的启动/停止/进度/错误处理。
- API：`POST /api/devices/:udid/autoscroll`、`GET /api/devices/:udid/autoscroll/current`；停止复用 `/api/executions/:id/stop`。
- 测试：`test/autoscroll.test.ts`、`test/autoscroll-api.test.ts`、`test/autoscroll-start-mode.test.ts` 覆盖参数与执行分支。

真机备注：

- 当前测试设备（iPhone 15 Pro，已配置密码）在解锁阶段返回 `Device is still locked after entering the passcode`，任务按设计立即停止并在卡片显示“解锁失败：请检查设备密码或触控校准”。
- 需要现场确认 `devices.json` 中的密码以及该 iOS 版本的密码键盘坐标；解锁成功后即可验证实际滑动翻页与 X/Y 抖动。
- 首页投屏黑屏是设备屏幕处于关闭状态，不是页面问题；WDA 截图同样为黑屏。可先在设备详情页点“唤醒/解锁”再看画面。
