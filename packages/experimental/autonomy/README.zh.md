---
description: "常驻智能体自治矩阵执行：工具动作类别、tools/pre-execute 闸门，以及越级动作转为收件箱草稿或审批。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-autonomy

[English](README.md) | 中文

## 概述

`ctx.autonomy` 将常驻智能体章程中的自治矩阵应用于每次工具调用。有效级别取该动作类别在章程、职责和任务中的最低限制。不可信输入将有效级别限制为 L1。L0 拒绝调用，L1 保存草稿，L2 请求审批，L3 执行并报告，L4 执行。工具执行器在分派前再次检查自治规则。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时使用

当常驻智能体自主行动，而外部发送、合并、部署、支出和编制变更必须由人掌控时，请选择此包。非存活常驻智能体的 Agent 调用以及无 Agent 的调用原样通过。把级别提高到策略上限之上的章程修订（外部发送、合并部署、支出上限 L2，编制上限 L1）由 resident 包拒绝，不在此处处理。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-autonomy'
  config:
    mergeDeployPatterns:
      - '\bgit\b[^;&|\n]*?\b(?:push|merge)\b'
      - '\bdeploy\b'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `mergeDeployPatterns` | git push/merge、`gh pr merge`/`release`/`workflow run`、包发布、`docker push`、`kubectl apply/rollout/delete`、`terraform apply`、`deploy` | 不区分大小写的正则表达式。匹配其中之一的 shell 命令属于 `merge-deploy`。无效表达式会在加载时以 `AutonomyConfigInvalid` 失败。 |

插件需要 `tools`、`residentCharters` 和 `workingDirectory`。

### 使用服务

`ctx.autonomy` 是 `AutonomyService`：

| 方法 | 用途 |
|---|---|
| `declare(toolName, actionClass)` | 为工具指定动作类别；返回的释放函数会移除声明。 |
| `registerClassifier(classifier)` | 动态分类，例如应用中心里 MCP 服务器声明的类别；先于声明被询问。 |
| `registerWriteScope(resolver)` | 在 Session 工作树之外追加常驻智能体可写的目录。 |
| `registerInbox(port)` | 提供 `postDraft` 和 `postReport`；至多一个提供者，否则抛出 `AutonomyInboxConflict`。 |
| `bindTurn(session, turn)` | 设置 Session 当前轮次的职责（`{ id, autonomy }`）和任务覆盖。 |
| `noteInput(session, trust)` | 记录输入的信任度；`untrusted` 把上限压到 L1，直到出现 `verified` 输入。 |
| `classify(agent, toolName, input, charter)` | 返回 `{ kind: 'class', actionClass }` 或 `{ kind: 'scope-violation', reason }`。 |
| `evaluate(agent, toolName, input, charter)` | 返回形成有效级别的各项级别。 |
| `inbox()` | 返回已注册的收件箱端口（如有）。 |

<a id="understand-the-implementation"></a>
## 理解实现

### 分类

内置工具的路径超出允许范围时，调用一律被拒绝。动作类别优先采用动态分类器的结果（后注册者优先），其次采用声明，最后采用内置映射。

| 调用 | 类别 |
|---|---|
| 允许目录内的 `write`、`edit`、`str_replace_editor`（`view` 除外） | `write-domain` |
| 同样的调用在允许目录之外，或没有可读路径 | 范围违规 |
| 匹配合并或部署模式且工作目录在允许范围内的 `bash`、`pwsh` | `merge-deploy` |
| 工作目录在允许范围内的其他 shell 命令 | `write-domain` |
| 工作目录超出允许范围的 shell 命令 | 范围违规 |
| `read`、`read_image`、`grep`、`glob`、`web_search`、`web_fetch`、`str_replace_editor view` | `read` |
| `todo_write` | `task` |
| 其他所有调用，包括未声明类别的 MCP 工具 | `external-send` |

允许目录包括 Session 工作树和 `registerWriteScope` 返回的目录。shell 调用省略 `workdir` 时使用 Session 工作树。路径检查只解析路径文本。符号链接和命令内切换目录需要沙箱限制。合并和部署模式匹配 shell 文本，可能漏掉间接执行的命令，也可能把提到 push 或 merge 的提交信息识别为需要审批。

### 级别

有效级别为 `min(charter.autonomy[class], 职责级别, 任务覆盖)`；轮次带有不可信输入时结果不超过 1。范围违规不使用级别。

| 级别 | 结果 |
|---|---|
| L0 | 工具错误 `AUTONOMY_L0`，不执行。 |
| L1 | `postDraft` 保存被尝试的动作；工具错误 `AUTONOMY_DRAFTED` 给出草稿 id。没有收件箱或保存失败时，错误为 `AUTONOMY_NO_INBOX` 或 `AUTONOMY_DRAFT_FAILED`。 |
| L2 | 自治规则通过审批服务发起审批。执行器要求当前章程版本、职责、类别和级别都有对应的 `allowed-once` 授权。 |
| L3 | 调用进入分派后，`postReport` 会在 `tools/result` 之后收到该动作及其最终错误状态。报告失败会写入日志。没有收件箱时，调用像 L2 一样等待审批。 |
| L4 | 直接执行。 |

`tools/pre-execute` 的前置自治规则处理草稿和审批。即使其他监听器允许调用，执行器的检查仍可拒绝。执行器会单独检查 `run_code` 内的每次工具调用。

### 接缝

收件箱端口是 human-inbox 包的消费方接口，由提供者调用 `registerInbox`。duty 包在开启轮次时调用 `bindTurn` 和 `noteInput`，因为只有它知道职责和事件信任度；没有这些调用时，有效级别就是章程级别，不会检测不可信输入，也不会应用职责级别。工具包为自己的工具调用 `declare`。每次注册返回的清理函数只移除本次注册，即使其他注册使用了同一个值。

<a id="further-exploration"></a>
## 延伸阅读

- [`resident`](../resident/README.zh.md)拥有章程、动作类别和策略上限。
- [`duty`](../duty/README.zh.md)准入本包所限制的轮次。

<a id="model-experience"></a>
## 模型体验

### 工具拒绝

#### 模型看到什么

被拒绝的调用返回一条工具错误，写明工具、动作类别和级别，或越界的路径。转为草稿的调用会说明它已保存为带 id 的收件箱草稿，且没有执行。需要审批的调用会等待人工；被拒绝时，模型看到拒绝文本。参数里声称已获批准不起作用。

#### Token 影响

调用被拒绝之前没有影响；每次拒绝增加一条简短的工具错误。

#### KV Cache 影响

不增加提示词文本，缓存前缀不受影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

以下是当前包的约束，而不是任务清单：

- **尚无收件箱提供者** — `human-inbox` 包（P2-B6）必须调用 `registerInbox`；在此之前 L1 否决，L3 请求审批。
- **duty 包尚未绑定轮次上下文** — `duty` 中没有 `bindTurn` 和 `noteInput` 的调用方，因此只有调用方自行绑定时，职责和任务级别以及不可信上限才会生效。
- **域范围未解析为路径** — 章程 `domains` 指向 Space 页面和项目对象。可写目录只由 Session 工作树和已注册的解析器决定。
- **工具声明** — 内置名称之外的工具（例如记忆和常驻智能体工具）在其包调用 `declare` 之前都是 `external-send`。
- **状态在内存中** — 轮次上下文和不可信标记属于 Host 进程，不持久化。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
