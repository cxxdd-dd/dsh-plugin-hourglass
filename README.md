# 错峰闸门 · Hourglass

一个为 DeepSeek Harness 制作的本地插件：按照 DeepSeek 官方 API 的峰谷计价时段，在每次模型调用开始前决定 **立即放行** 还是 **原地等待**。默认的自动模式只在谷时发起模型调用，高峰时把对话任务停在闸门前，等到下一个谷时边界自动继续。

[![Tests](https://github.com/cxxdd-dd/dsh-plugin-hourglass/actions/workflows/tests.yml/badge.svg)](https://github.com/cxxdd-dd/dsh-plugin-hourglass/actions/workflows/tests.yml) ![模式](https://img.shields.io/badge/模式-自动%20%7C%20强制放行%20%7C%20手动暂停-172544) ![依赖](https://img.shields.io/badge/运行时依赖-0-20ad83) ![License](https://img.shields.io/badge/License-MIT-blue)

## 获取与安装

仓库地址：<https://github.com/cxxdd-dd/dsh-plugin-hourglass>

```powershell
git clone https://github.com/cxxdd-dd/dsh-plugin-hourglass.git
```

克隆后，在 DeepSeek Harness 中将该目录作为本地插件安装即可。插件没有运行时依赖，也不需要构建步骤。

## 功能

- **自动错峰**：官方计费高峰时段关闭闸门，谷时开放；周五傍晚开始直到周一早晨都是谷时，不需要等待。
- **强制放行**：忽略峰谷判断，立即放行，适合赶时间或需要人工确认插件正常。
- **手动暂停**：全局暂停，不限 provider，直到切回自动或强制放行；成功后等待中的调用立即被唤醒。
- **输入框状态控件**：显示当前真实模式与状态、预计恢复时间；点击即可切换模式，不打断正在生成的回答。
- **斜杠命令**：在任意会话里使用 `/hourglass` 查看状态或切换模式，不经过模型，不产生 token。
- **取消安全**：等待中的请求被停止时只清理它自己的等待者和定时器，不调用下游；其他会话不受影响；卸载插件时放行所有等待者。
- **零运行时依赖、零网络请求**：Host 是普通 Cordis ESM，只依赖插件上下文；日历已内置在包中。

## 峰谷规则

以下均为 **北京时间（UTC+8）**：

| 时段 | 官方计费时段 | 自动闸门 |
| --- | --- | --- |
| 工作日 09:00–12:00、14:00–18:00 | 高峰 | 关闭，等待到下一个谷时边界 |
| 工作日其余时间 | 谷时 | 放行 |
| 周六、周日全天 | 谷时 | 放行 |
| 中国法定节假日全天 | 谷时 | 放行 |
| 调休补班的周末 | 仍按周末谷时处理 | 放行 |

内置了依据国务院办公厅通知整理的 **2026、2027 年** 法定节假日休息日。可通过 `extraHolidays` 补充日期，或升级 `src/schedule.js` 的 `HOLIDAY_RANGES`。超出覆盖年份时，插件仍会按周末与工作日的固定窗口运行，但不会猜测未来新增的法定节假日；状态中的 `schedule.calendarCovered` 会报告这一点。

峰谷规则来自 DeepSeek 官方 API 文档及官方公告；若官方日后调整价格时段，需要同步更新本插件的 `src/schedule.js`。插件不会联网抓取或自动改写政策。

## 使用

### 输入框控件

插件在会话输入框工具栏的左侧权限/计划模式之后增加一个紧凑状态控件：

![错峰闸门的主题化菜单](docs/menu-preview.png)

| 显示 | 含义 |
| --- | --- |
| `错峰 · 谷时放行` | 自动模式，目前是谷时，调用立即放行 |
| `峰时暂停 · 18:00 恢复` | 自动模式，高峰闸门关闭，新模型调用在等待，预计 18:00 自动开放 |
| `错峰 · 强制放行` | 忽略峰谷时段，所有调用立即放行 |
| `错峰 · 手动暂停` | 全局暂停，等待人工切回自动或强制放行 |

悬停可看到北京时间、剩余时间、等待数量和当前模式。点击控件会在输入框上方弹出与 DSH 当前主题一致的圆角菜单，每项带状态图标，当前模式右侧显示勾选，可直接选择 **自动错峰 / 强制放行 / 手动暂停**。菜单固定在输入框上方，不受会话列表滚动影响；点击外部、按 `Esc` 或调整窗口大小会收起，也可以用方向键加 `Enter` 选择。控件在初始加载、到达真实峰谷边界、点击重试或本窗口成功提交 `/hourglass` 命令后才读取一次 Host 状态，不做高频轮询；同一窗口内的其它控件会一起刷新。另一个浏览器窗口中的手动命令最迟在下一次边界刷新或控件重新挂载时同步。

### 斜杠命令

| 命令 | 作用 |
| --- | --- |
| `/hourglass` 或 `/hourglass status` | 显示当前模式、北京时间、时段、闸门是否关闭、等待数量和恢复时间 |
| `/hourglass auto` | 自动：匹配的模型在高峰暂停、谷时放行 |
| `/hourglass allow` | 强制放行（别名 `on`） |
| `/hourglass pause` | 手动全局暂停（别名 `off`） |
| `/hourglass help` | 显示帮助 |

中文别名：`状态`、`自动`、`放行`、`暂停`、`帮助`。命令不会把内容发送给模型。

### 配置（可选）

默认无需任何配置：`mode: "auto"`，只管理 DeepSeek 模型 provider。可在 Cordis 中给 `hourglass` 插件条目加 `config`：

```yaml
- id: hourglass
  name: dsh-plugin-hourglass
  config:
    mode: auto                     # auto | allow | pause
    providers:                     # 只作用于自动模式的峰时判断；末尾 * 为通配
      - deepseek-account
      - deepseek-official
      - my-local-*
    extraHolidays:                 # 额外的 YYYY-MM-DD 全天赋闲日
      - "2028-01-03"
```

- `providers` 默认是 `deepseek-account`、`deepseek-official`。可增加其他使用 DeepSeek 计费的适配器 ID 或前缀通配。
- `auto` 模式对不在 `providers` 里的其他模型 provider 不拦截；`pause` 是全局开关，会暂停所有 provider；`allow` 同样对所有 provider 放行。
- 非法配置会在加载时报错，避免把本意是暂停的配置静默变放开；未知配置键也会报错。
- 修改配置后由 Host 重新加载插件生效。模式切换只在内存中保存，DSH 或插件重启后回到配置的初始模式（默认 `auto`）。

## 工作方式与边界

Host 在 Cordis 的 `agent/pre-step` 钩子上挂钩：这是 `next()` 构造真实 LLM 请求之前的最后一道异步关。自动模式在峰时返回一个尚未完成的 Promise，把这一 **模型步进** 停在闸门前；每个等待者只保留一个校准到真实边界的定时器，到谷时边界各自被唤醒，切换模式时 Host 会重新评估并唤醒所有合格等待者。谷时或未匹配 provider 时直接调用 `next()`，不额外请求，不重试下游错误。

重要边界：

- 暂停发生在 **新的模型调用开始前**。如果高峰到来时某个回答已经流式生成中，它不会被硬切断；当前这次调用结束后，后续需要再次调用模型的步骤才会在闸门前等待。这样才能避免产生半截回答或不必要的费用。
- 这不是操作系统的强制挂起，也不会阻止你继续输入或使用 DSH 的其他本地功能。`waiting` 表示当前有多少个会话的模型步进正在等待。
- 用户主动停止等待中的请求时，会以原生取消原因中止，不会向模型发出请求。卸载插件默认 fail-open，不会把会话永久卡死。
- 官方时段若临时调整或未来节假日未知，自动判断可能不符合官方最终规则；状态里的 `calendarCovered` 可提醒你是否超出了内置日历覆盖范围。

## 结构

| 文件 | 说明 |
| --- | --- |
| [index.js](index.js) | Host 入口：Cordis `apply()`、`agent/pre-step` 挂钩、`/hourglass` 命令 |
| [client.js](client.js) | 浏览器入口：输入框内的状态控件和主题化菜单，只通过 Host 命令读取/切换同一闸门 |
| [src/schedule.js](src/schedule.js) | UTC+8 日历计算、节假日表、配置校验、provider 通配 |
| [src/gate.js](src/gate.js) | 闸门模式、等待队列、共享定时器、取消/卸载清理、状态格式化 |
| [cordis.patch.yml](cordis.patch.yml) | 插件包插入补丁 |
| [test](test) | 纯 Node 测试：时段、闸门并发/取消/模式切换、Host 插件挂钩、Client 控件状态与命令同步 |

## 验证

在这个工作区使用 DSH 自带的 Electron Node 运行测试（Windows PowerShell）：

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:DSH_NODE_EXECUTABLE --test `
  dsh-plugin-hourglass/test/schedule.test.js `
  dsh-plugin-hourglass/test/gate.test.js `
  dsh-plugin-hourglass/test/plugin.test.js `
  dsh-plugin-hourglass/test/client.test.js
```

当前共 47 项测试。Client 测试在迷你 hooks 运行时中加载真正的 `client.js`，模拟 Host 传输、Portal、键盘与菜单关闭行为；实际 DSH 桌面端也已验证控件热更新、主题化菜单展开、会话流式滚动时菜单保持打开、模式切换和重载。

提交到 GitHub 后，[Tests 工作流](https://github.com/cxxdd-dd/dsh-plugin-hourglass/actions/workflows/tests.yml) 会在 Node.js 22 上运行同一套回归测试。本地也可以在包根目录运行 `npm test`。

最后更新：2026-12-17。
