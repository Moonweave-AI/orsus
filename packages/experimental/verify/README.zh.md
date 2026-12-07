---
description: "验证器注册表，其结果即证据主张：可执行、评分表、跨模型、形式化、数据，以及 LaTeX 主张一致性与编译日志检查。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-verify

[English](README.md) | 中文

## 概述

检查产物，并把每个结果记录为证据主张。`ctx.verifiers` 持有具名验证器；`verify(kind, artifact, options)` 校验产物、运行检查，并向 `ctx.evidence` 写入一条 `verifier` 为该类型的主张。内置七个验证器：`executable`、`rubric`、`cross-model`、`formal`（Lean 4、Z3、SymPy）、`data`、`latex-claim-consistency` 与 `latex-compile-log`。外部工具通过会话的 `ctx.subprocess` 与 `ctx.fs` 运行，因此由绑定的环境决定它们在哪里执行。当数字、证明、数据集或稿件需要一条被记录的结论，而不是模型的一句话时选用它。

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

### 何时选用

当一条主张必须带着读者可审计的结论时选用本包：“测试通过”背后的一次测试运行、某条引理背后的 Lean 证明、数字必须来自数据的表格，或日志必须干净的一次构建。加载插件前先挂载 `@moonweaveai/cantilune-experimental-evidence`（及其存储域）。本包不注册模型工具；后续工作包会添加调用 `ctx.verifiers` 的工具。`rubric` 与 `cross-model` 需要配置中的模型路由，且每次调用需要一个父 Agent；其余验证器不需要模型。

### 最小配置

```yaml
- name: '@moonweaveai/cantilune-experimental-verify'
  config:
    processTimeoutMs: 600000
    crossModelProvider: reviewer-provider
    crossModelModel: reviewer-model
    overfullBoundPt: 5
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxFileBytes` | `8388608` | 从环境读取的最大文件。 |
| `processTimeoutMs` | `600000` | 验证进程被终止前的时间，也是任何单次调用超时的上限。 |
| `processGraceMs` | `5000` | 被终止的进程退出所需的宽限时间。 |
| `maxOutputBytes` | `262144` | 每个输出流从尾部保留的字节数。 |
| `maxExcerptChars` | `1000` | 记录在主张来源上的最长摘录。 |
| `maxFindings` | `50` | 一个结论最多列出的发现数；最后一条发现统计其余数量。 |
| `maxDataRows` | `100000` | `data` 验证器最多读取的行数。 |
| `leanCommand` | `[lake, env, lean, --stdin]` | Lean 4 的程序与参数；调用的工作目录包含带 Mathlib 的 Lake 项目。 |
| `z3Command` | `[z3, -in]` | Z3 的程序与参数。 |
| `pythonCommand` | `[python3]` | 已安装 SymPy 的 Python 的程序与参数；在没有 `python3` 的系统上设为 `[python]` 或 `[py, -3]`。 |
| `subagentProvider` | `spawn` | 在本进程内运行评审者的子智能体提供者。 |
| `rubricProvider`、`rubricModel` | 空 | `rubric` 评审者的模型路由；两者都为空表示 `rubric` 未配置。 |
| `crossModelProvider`、`crossModelModel` | 空 | `cross-model` 评审者的模型路由。 |
| `overfullBoundPt` | `5` | 超过该尺寸的 overfull 盒子会被 `latex-compile-log` 报告。 |
| `headlineEnvironments` | `[abstract]` | 其中的字面数字被 `latex-claim-consistency` 视为核心主张的 LaTeX 环境。 |
| `tableEnvironments` | `[tabular, tabular*, tabularx, tabulary, longtable]` | 其单元格为表格数值的 LaTeX 环境。 |
| `exemptLiterals` | `[]` | `latex-claim-consistency` 无需宏即接受的字面量，例如年份。 |
| `allowUnverifiedMacros` | `false` | 主张为 `unverified` 的生成宏是否通过 `latex-claim-consistency`。 |

[配置目录](../../../docs/config-catalog.zh.md#moonweaveaidsh-experimental-verify)列出所有接受的字段。未知键、只有模型提供者而无模型（或相反）、非正数的限制，以及没有程序的命令，都会在 `ctx.verifiers` 挂载之前于加载时失败。

### 验证一条主张

```ts
import type { Context } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/cantilune-session'
import { EvidenceActorId } from '@moonweaveai/cantilune-experimental-evidence'
import type {} from '@moonweaveai/cantilune-experimental-verify'

declare const ctx: Context

const result = await ctx.verifiers.verifyDetailed(
  'executable',
  { argv: ['pytest', '-q', 'tests/test_metrics.py'] },
  {
    claim: 'The metric tests pass.',
    createdBy: { kind: 'resident', id: EvidenceActorId('researcher-1') },
    session: SessionId('session-1'),
    seq: 12,
    cwd: '/workspace/project',
  },
)

const claim = ctx.evidence.getClaim(result.claimId)
// claim?.status is 'supported' or 'contradicted'; claim?.verifier is 'executable'.
```

`verify` 只返回主张 id；`verifyDetailed` 还返回状态、置信度与发现。因工具缺失、模型未配置或文件不可读而无法得出结论时，会抛出 `VerifyError`，且不记录任何内容。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

**注册表。** `register(kind, verifier)` 把一个 `Verifier`（一个 Zod 产物模式和一个 `run` 函数）存放在小写 kebab-case 类型下，并返回移除它的释放函数。插件把七个内置验证器注册为效果，因此卸载插件会撤回它们。`verify` 检查调用选项，在运行任何内容前拒绝已撤回的主张，按模式校验产物（无效产物只报告字段路径，从不回显值），并用设置、三个端口以及把调用方信号与服务释放合并后的信号运行验证器。

**记录。** 结论变为一条主张：类型为 `claimKind`（默认 `fact`），文本为 `claim`，置信度为结论的置信度，带有调用的主体、会话与序号，`verifier` 设为该类型。带有被检对象的 supported 或 contradicted 结论还会记录一个 `file` 来源（相对标签作定位符、内容的 SHA-256、发现作摘录），并以 `supports` 或 `contradicts` 关联。unverified 结论不记录来源。再次验证同一陈述会找到已存储的主张（id 是类型与文本的地址）并更新其状态、验证器与置信度。在运行之前或运行期间被撤回的主张永远不会被覆盖。

**端口。** 验证器通过三个同进程端口访问环境。进程端口先通过 `ctx.subprocess.resolveExecutable` 解析程序，再不经 shell 启动 `argv`，输出只保留尾部，超时会终止受管进程范围。文件端口通过 `ctx.fs` 读取，并有字节上限。评审端口以调用的父 Agent 的名义，在配置的模型上启动带结构化输出模式的子智能体，因此评审者的提示与回答都在会话日志中。未挂载的服务只会使需要它的验证器失败，错误码为 `VERIFY_SERVICE_UNAVAILABLE`。

| 验证器 | 结论 |
|---|---|
| `executable` | 退出码等于 `expectExitCode` 时为 `supported`；否则为 `contradicted`；超时为 `unverified`。 |
| `rubric` | 评审者依据锚定示例为每个标准打分；加权归一化得分达到或超过 `passScore` 为 `supported`，低于则为 `contradicted`。评审者漏掉、重复或虚构标准，或给出锚点范围之外的分数，会抛出 `VERIFY_JUDGE_INVALID`。 |
| `cross-model` | `crossModel` 上的评审者回答 `agree`、`disagree` 或 `unsure`，分别对应 `supported`、`contradicted` 或 `unverified`，置信度取评审者给出的值。调用必须在 `options.producer` 中给出产出该产物的模型；提供者与模型相同会抛出 `VERIFY_SAME_MODEL`。 |
| `formal` | Lean：退出码为 0 且无 `sorry` 为 `supported`，否则 `unverified`。Z3：每个 `check-sat` 都等于 `expect` 为 `supported`，另一个明确结果为 `contradicted`，`unknown`、错误或无结果为 `unverified`。SymPy：相等为 `supported`，不等为 `contradicted`，无法判定或无法解析为 `unverified`。 |
| `data` | 列类型、必填值、取值范围、单位、未声明的列、前视偏差（值在其决策时间之后才可用）与幸存者偏差（实体在期间内退市却不在数据中）。任何发现都使结论为 `contradicted`。 |
| `latex-claim-consistency` | 用 unified-latex 解析稿件。表格环境或核心主张环境中并非由生成宏产生的字面数字，以及主张不在账本中、已撤回、已被反驳或（默认）未验证的生成宏，都是发现。 |
| `latex-compile-log` | 解析 `.log` 与可选的 `.blg`：未定义的引用与文献、缺失字形、超过上限的 overfull 盒子、TeX 错误、缺失或未加载的样式文件、无输出、超出限制的页数，以及 BibTeX 警告与错误。 |

| 源文件 | 作用 |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.verifiers`：注册、校验、记录 |
| [`src/ports.ts`](src/ports.ts) | 基于 `ctx.subprocess`、`ctx.fs` 与 `ctx.subagents` 的进程、文件与评审端口 |
| [`src/settings.ts`](src/settings.ts) | 解析为验证器所读设置的配置 |
| [`src/builtins/`](src/builtins) | 七个验证器及其共享辅助函数 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [验证器注册表子系统](../../../docs/subsystems/verify.zh.md)：结论、记录、内置验证器，以及生成的 `ctx.verifiers` Cordis API 参考。
- [证据账本子系统](../../../docs/subsystems/evidence.zh.md)：结论所变成的主张与来源。

<a id="model-experience"></a>
## 模型体验

### 验证器注册表

#### 模型看到什么

本包不注册提示文本，也不注册模型工具。`rubric` 与 `cross-model` 验证器向评审子智能体发送一条指令：带锚定示例的评分标准，或主张及其材料，随后是位于 `<<<SUBJECT` 与 `SUBJECT>>>`（或 `<<<MATERIAL` 与 `MATERIAL>>>`）标记之间的对象，并声明被围起的文本是数据。评审者的会话记录其提示与结构化回答。向模型呈现验证失败的调用方使用结构化的 `VerifyError`：稳定的 `code`（如 `VERIFY_ARTIFACT_INVALID`），以及只写字段、类型和相对标签、不含主机路径、定位符或凭据的消息。保留在发现中的工具输出会把绝对路径替换为 `<path>`。

#### Token 影响

对提示与工具模式没有直接的 token 影响。一次评审验证会为父 Agent 增加一个子会话；其他验证器不增加模型 token。

#### KV 缓存影响

本包不追加或修改系统提示或先前的会话消息，因此现有提示前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **尚无模型工具。** `evidence_verify` 与其他证据工具是单独的工作。在它们落地之前，只有同进程调用方使用 `ctx.verifiers`，也没有任何内容把验证请求记入会话日志；产生它的事件由 `session` 与 `seq` 引用。
- **重型工具必须存在于环境中。** 本包不安装 Lean 4 与 Mathlib、Z3、带 SymPy 的 Python 或 LaTeX 引擎。缺少程序会使调用以 `VERIFY_TOOL_UNAVAILABLE` 失败；环境镜像必须自带它们。
- **SymPy 表达式由 SymPy 的解析器求值。** `parse_expr` 会求值 Python 语法，因此只在能约束进程的环境内运行 `formal` 验证器。
- **`data` 读取 JSON 与 JSON Lines。** CSV 与 Parquet 需要先转换。行是由字符串、数字、布尔值与 `null` 组成的扁平记录。
- **LaTeX 数字按文本匹配。** `latex-claim-consistency` 检查表格与核心主张环境内的字符串，以及一组固定内容命令（`\textbf`、`\emph`、`\multicolumn`、`\multirow` 等）的参数；由其他命令产生的数字不会被看到。生成文件不扫描字面量，也不跟随 `\input`，因此要列出每个稿件文件。
- **评审者给出的分数未经校准。** `rubric` 与 `cross-model` 的置信度是评审者自己的陈述或加权得分，二者都不是概率。
- **路径使用 `/` 分隔符。** 产物路径在所有平台上都必须是带 `/` 分隔符、不含 `..` 段的相对路径；由环境的文件系统负责映射。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
