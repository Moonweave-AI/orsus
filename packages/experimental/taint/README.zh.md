---
description: "按会话的污点状态与敏感出口闸门：自上次人工验证输入以来影响过模型的最低信任，以及其不可信期间对敏感操作的批准或拒绝决定。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-taint

[English](README.md) | 中文

## 概述

为每个会话记录自上次人工验证输入以来影响过模型的最低信任，并在该信任为 `untrusted` 时决定敏感工具调用的去向。网页、浏览器、MCP、频道、召回记忆、非自己写入的文件与不可信总线输入会降低该级别；已验证的所有者消息会将其清除。`tools/pre-execute` 监听器对外部发送、外部写入、出站与环境放宽、凭据使用、能力安装、记忆写入及共享空间写入要求批准或直接拒绝。当智能体既读取运营方未撰写的内容、又持有可作用于宿主机之外的工具时，选择本包。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发笔记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选择

当智能体把不可信输入与能发送、写入、安装、放宽访问或花费资源的工具混用时，选择本包。它需要 `ctx.tools` 与 `ctx.sessionProjections`；已挂载时还会使用 `ctx.egress`、`ctx.environments`、`ctx.residentBindings` 与 `ctx.workingDirectory`。闸门适用于宿主机的每个智能体，而不只是常驻智能体。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-taint'
  config:
    sinks:
      external-send: approve
      egress-widen: refuse
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `sinks` | 见下文 | 本轮不可信期间每个出口类别的策略：`allow`、`approve` 或 `refuse`。缺省类别取 `resolve()` 填入的默认值。 |
| `sinkTools` | `environment`、`capability_request`、`plugin_manager`、`workspace_act`、`memory_remember` | 把指定工具定为出口的规则，可按参数值进一步选择。 |
| `mcpSink` | `external-send` | 提供方未声明为只读的 MCP 工具所属的出口类别；`none` 关闭该规则。 |
| `untrustedTools` | 网页、浏览器、计算机、频道及 MCP 资源工具 | 其结果不可信的工具名或 `*` 模式。 |
| `memoryRecallTools`、`fileReadTools`、`fileWriteTools`、`fileEditTools`、`pathArguments` | `memory_recall`；`read`、`read_image`、`grep`、`glob`；`write`；`edit`、`str_replace_editor`；`file_path`、`path` | 结果携带召回事实信任或文件标签的工具，以及存放路径的参数名。 |
| `trustedFileRoots`、`maxTrackedFiles` | `[]`、`10000` | 智能体虽未写入但其文件视为 internal 的绝对目录，以及保留的文件标签上限。 |
| `signalEgress` | `true` | 被污染的会话是否把其租用环境的出站切换为 `strict`。 |

默认策略：`egress-widen` 与 `environment-widen` 为 `refuse`，其余六类为 `approve`。[配置目录](../../../docs/config-catalog.zh.md#moonweaveaidsh-experimental-taint)列出所有接受的字段。无效的名称、模式、规则、根目录或上限会在加载时失败，不会注册任何内容。

### 读取状态与扩展规则

```ts
import type { Context } from '@moonweaveai/cordis'
import type { Session } from '@moonweaveai/dsh-session'
import type {} from '@moonweaveai/dsh-experimental-taint'

declare const ctx: Context
declare const session: Session

const state = ctx.taint.stateOf(session)
if (state.level === 'untrusted') console.log(`untrusted since ${state.cause?.ref ?? 'unrecorded input'}`)

const dispose = ctx.taint.registerSinkClassifier(call => call.toolName === 'vault_read' ? 'credential-use' : undefined)
dispose()
```

智能体总线的生产方在 `bus_envelope` 消息来源上写入 `trust: ctx.taint.envelopeTrust(session)`，使接收方继承发送方的污点；没有该标记的信封一律不可信。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

**状态。** `taint` 会话投影折叠日志：已接收的消息把级别降到其输入信任（沿用自治包的 `inputTrustOf`；总线信封除非标记为 `internal`，否则不可信），已验证消息将其重置，每条 `plugin:taint/observed` 记录把级别降到所记录的信任。记录只含工具名、调用 id 与规则，不含内容，且属于可忽略的插件记录，旧版本读取方会跳过。无法读取的记录按不可信处理，因此日志损坏不会提高信任。恢复或分叉的会话折叠出相同状态。

**标签。** `tools/result` 给每个结果打标签：先是已注册的标注器，然后依次为 MCP 结果、`untrustedTools` 模式、召回事实（取最低事实信任）与文件读取。智能体写入的文件带写入时的标签（被污染时写入为 `untrusted`，否则为 `internal`）；局部编辑保留较低标签；智能体未写入的文件除非位于 `trustedFileRoots` 下，否则不可信。文件标签保存在内存中，受 `maxTrackedFiles` 限制；被淘汰的文件按不可信读取。闸门给调用打上其参数所处污点级别的标记（`labelOf`）。

**出口闸门。** `tools/pre-execute` 监听器先对允许与批准路径调用 `next()`，因此更早的拒绝仍然有效。被污染时它对调用分类（先已注册的分类器，再 `sinkTools`，最后是未声明的 MCP 规则）并应用类别策略：`allow` 继续，`refuse` 返回带类型的拒绝，指明来源工具与安全的下一步，`approve` 返回 `ask` 决定，由审批服务内联应答或经人工收件箱应答器应答。决定在执行器中作出，因此工具模式或提示词无法绕过。

**出站。** 每次状态变化后，对该会话或其绑定常驻智能体的活动租约调用 `egress.setTainted(environmentId, tainted, reason)`。标记按会话跟踪，因此一个会话的已验证输入不会清除仍被另一个会话污染的环境。释放插件或会话会清除其设置的标记。

**失败。** 若记录无法追加，会话在内存中保持不可信，直到收到已验证消息，并记录该失败。出站服务失败会被记录，且不会削弱闸门。

| 源文件 | 作用 |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.taint`：状态、标签、出口闸门、出站信号 |
| [`src/projection.ts`](src/projection.ts) | `taint` 会话投影 |
| [`src/config.ts`](src/config.ts) | 配置模式与 `resolve` 默认值 |
| [`src/egress.ts`](src/egress.ts) | 按会话的出站标记 |
| [`src/files.ts`](src/files.ts) | 有界文件标签 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [自治子系统](../../../docs/subsystems/autonomy.zh.md#taint-and-sinks)：污点与自治级别的关系。
- [环境出站](../environment-egress/README.zh.md)：本包切换到的 `strict` 姿态。
- [自治包](../autonomy/README.zh.md)：污点复用的输入信任标签。

<a id="model-experience"></a>
## 模型体验

### 污点与出口闸门

#### 模型看到什么

本包不注册任何提示文本或模型工具。被拒绝的出口调用返回名称为 `TaintSinkRefused`、错误码为 `TAINT_SINK_REFUSED` 的工具错误，指明工具名、其出口类别、结果携带不可信输入的来源工具，以及下一步（请用户发送新消息）。需要询问的调用会显示审批问题，被驳回时返回标准的驳回结果。

#### Token 影响

对提示词与工具模式无直接 token 影响。一次拒绝或驳回增加一条简短的工具结果。

#### KV 缓存影响

本包不追加或修改系统提示词及历史会话消息，既有提示前缀保持可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **总线标记是对 `agent-bus` 的请求。** 总线尚未根据 `ctx.taint.envelopeTrust` 写入 `trust`，因此每个信封都不可信。本包读取该标记，需由总线写入。
- **批准仅限内联。** 非前台轮次中，`approve` 策略沿用现有审批路径（常驻智能体使用人工收件箱应答器）；在稍后决定后恢复调用的收件箱续接属于 S8-2。
- **常驻智能体可能被问两次。** 常驻智能体的工具同时经过自治闸门；两者都决定 `ask` 时，同一调用可能触发两次审批，直到自治闸门读取污点决定。
- **工具参数只做标记而非追踪。** `labelOf` 记录调用所处的污点级别；本包不追踪每个参数字节来自哪个输入。
- **文件标签按宿主机进程保存。** 重启后会被遗忘，因此智能体此前写入的文件除非位于 `trustedFileRoots` 下，否则按不可信读取。这一保守方向是有意为之。
- **框架上下文为 internal。** 一轮中首次模型请求之后，级别至多为 `internal`，因此 internal 的召回或文件读取不会新增记录。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
