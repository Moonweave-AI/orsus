---
description: "environment 工具：查看状态、快照、经批准的恢复与变更请求，以及为已绑定环境转发 Host 端口。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-tool-environment

[English](README.md) | 中文

## 概述

为 Agent 提供一个工具 `environment`：查看其工具所在的环境，保存并恢复环境状态，请求更宽的网络、更多 GPU 或另一个镜像，请人接管其浏览器以登录，并把开发服务器暴露给 Host 浏览器。`restore` 与 `request_change` 总是附带环境变更差异请求批准。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

在[环境服务及其绑定行](../environment/README.zh.md)和工具注册表之后挂载此包。它作用于调用 Agent 绑定的环境，因此没有绑定的 Agent 调用 `status` 得到 `bound: false`，调用其他动作都会报错。批准需要 `ctx.approval`；缺少它时 `restore` 与 `request_change` 调用会被拒绝。`widen_network` 需要[出口服务](../environment-egress/README.zh.md)，`forward_port` 需要 [`mcp-environment`](../mcp-environment/README.zh.md) 之类的放置提供方。

```yaml
- id: tool-environment
  name: '@moonweaveai/dsh-experimental-tool-environment'
  config:
    maxForwards: 4
    maxForwardedConnections: 16
    relayCommand: node
    relayGraceMs: 2000
```

| 键 | 默认值 | 含义 |
|---|---|---|
| `maxForwards` | `4` | 一个 Agent 同时可持有的转发数。 |
| `maxForwardedConnections` | `16` | 一个转发同时服务的打开连接数。 |
| `relayCommand` | `node` | 在环境内运行中继的可执行文件；空值在加载时失败。 |
| `relayGraceMs` | `2000` | 中继进程被终止前允许用于退出的毫秒数。 |

<a id="understand-the-implementation"></a>
## 了解实现

`resolveRequest` 是唯一校验或补全参数的地方，同一个预检（绑定、提供方模式、快照归属、出口策略、是否无变化）在批准关卡和工具主体中都会运行，因此主体会拒绝的调用不会发起询问。动作类别遵循 Stage 2 标识符表：`restore` 与 `request_change` 为 `environment-widen`，其余为 routine。`tools/pre-execute` 监听器在其他监听器都放行之后，对前两者发起批准，并以差异作为批准理由；其他监听器的拒绝保持为拒绝；其他监听器（例如 taint）已给出的 `ask` 保留其文本并追加差异。taint 包已把此工具的这两个动作列为它的 `environment-widen` 汇点。

`request_change` 带 `takeover: browser` 时，请求人接管浏览器，例如登录。批准卡片显示“在接管中打开”。批准后，工具通过环境视图的 `ctx.environmentTakeover` 启动接管，该服务会挂起 Agent 之后的工具调用，直到人交还控制权；工具从不输入密码。在无人值守的激活中，询问和其他批准一样成为收件箱条目，调用等待它。该服务按名称读取，因此环境视图未挂载、会话未绑定或绑定的是 Host 世界时，请求会以固定消息失败。

当 `snapshotBeforeActions` 列出 `environment-widen` 时，`widen_network` 先为环境做快照，再通过 `ctx.egress.widenPolicy` 放宽出口策略（下一次请求生效），并把得到的允许列表复制到环境记录。域名在显示或写入前会转为小写并去掉末尾的点。出口审计记录批准该调用的主体，取自该调用的 `approval/decided` 事件（`human:<id>`，由策略或授权决定时为 `system:approval:<source>`）以及批准请求 id；没有批准记录的调用会被拒绝。恢复、GPU 与镜像变更不能在 Agent 持有租约时执行，因此各自是 `ctx.environmentBindings` 的一个维护步骤：绑定在下一个回合边界释放租约，步骤先关闭该 Agent 的转发（每个转发持有一个放置租约），再挂起环境、按配置做快照并应用变更，随后绑定重新租用环境，以新设置启动它。恢复步骤只为那一个快照回答 `environment/restore-approval` 询问，因为工具批准已覆盖它；其他恢复仍无人回答并被拒绝。变更会记录带新事实的 `environment/changed`，`status` 列出排队的步骤和上次运行的结果。

`forward_port` 向放置提供方索取已绑定环境的子进程运行时，监听 `127.0.0.1` 上的空闲端口，并为每个接受的连接在环境内启动一个中继进程。返回的 URL 供 Host 浏览器面板使用。转发在其所有者调用 `close`、Agent 被释放、放置目标结束（重新绑定会重启环境）或插件停止时结束。每种结束都会释放监听器、所有中继进程和放置目标，即使其中一项释放失败；无人等待的结束（Agent 释放、放置结束）的失败写入 Host 日志。监听器没有认证：任何本地进程以及任何能访问 `127.0.0.1` 的网页（包括 DNS 重绑定）都可以连接被转发的服务器。

<a id="further-exploration"></a>
## 延伸阅读

[环境子系统](../../../docs/subsystems/environments.zh.md)描述记录、租约、快照和恢复批准。

<a id="model-experience"></a>
## 模型体验

### environment

#### 模型所见

一个工具 `environment`，其 `action` 为 `status`、`snapshot`、`restore`、`request_change` 或 `forward_port`。`status` 返回环境 id、提供方、状态、镜像、资源、网络允许与拒绝列表、快照、已转发端口、排队的变更和上次变更的结果。`snapshot` 返回快照 id 与标签。失败只显示固定文本：提供方、出口和放置的错误文本（可能含 Host 路径）写入 Host 日志，模型看到的是类似 `restore good failed: The provider could not complete the request; the Host log has the details.` 的消息。`request_change` 接受 `change`（带 `domains` 的 `widen_network`、带总数 `gpus` 的 `add_gpu`，或带摘要固定 `image` 的 `change_image`）和 `reason`，或者用 `takeover: browser` 加 `reason` 代替 `change`。接管结果报告 `applied: "now"` 和接管 id；之后的工具调用会等待人交还控制权，人所做操作的摘要会到达下一步。需要批准的调用会等待批准，被拒绝时返回常规的拒绝错误。排队的变更报告 `applied: "queued"`；它在下一个回合开始时生效，环境中运行的进程届时结束。

#### Token 影响

工具描述约 320 个 token。结果是紧凑 JSON；`status` 随快照数量和允许的域名数量增长。

#### KV Cache 影响

接管描述行是工具描述的一部分，因此修改它会使工具块变化一次。每个结果追加到 Session，不改动已有消息。重启环境的变更会记录 `environment/changed`，使下一条运行时上下文消息中的环境事实发生变化。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **自主级别没有 `environment-widen` 类别。** `ctx.autonomy` 的矩阵尚未列出该类别，因此批准询问是无条件的，而不受章程级别支配。
- **不支持 Host、临时或项目范围的变更。** `restore`、`add_gpu` 与 `change_image` 拒绝 Host 环境和临时绑定；当其他租约（共享的项目环境、作业）使环境无法挂起时会失败。该 Agent 自己的转发会先被关闭。
- **`forward_port` 需要放置提供方。** 它复用 `ctx.mcpPlacement`，没有 `mcp-environment` 时不可用，绑定变化时转发结束，转发监听器没有认证。
- **未覆盖 Docker 端到端测试。** 转发通过本地子进程运行时测试；不会启动容器运行时。

<a id="dev-note"></a>
### 开发备注

除转发注册表、只持续一个步骤的恢复批准以及每个调用在结束前的批准主体之外，工具不保存状态。环境记录、快照和绑定保留在 `ctx.environments` 与 `ctx.environmentBindings` 中。
