---
description: "能力目录：把插件市场条目、白名单内的 MCP 注册表服务器、技能、环境镜像与领域包合成一个排序索引，逐来源报告，并共享定时刷新。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-capability-catalog

[English](README.md) | 中文

## 概述

提供 `ctx.capabilities`：智能体可以安装或启用的能力索引，涵盖插件市场条目、精选白名单内的 MCP 注册表服务器、技能、环境镜像与领域包。每个来源都是一个已注册的提供方；某个来源失败时单独报告，不会清空其他来源。条目按文本相关度、bench 评测结论与发布者信任度排序，索引按计划刷新，也可按需刷新。本包不注册模型工具：`capability_find` 与 `capability_request` 在后续工作包中读取本服务。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选择

当部署中的智能体或用户需要发现尚未安装的能力时挂载本插件。各来源自行挂载：存在 `ctx.pluginMarket` 时挂载插件市场来源，`ctx.skills` 对应技能来源，`ctx.environmentImages` 对应镜像来源，配置了 `registry` 时挂载注册表来源，`packs` 列出目录时挂载领域包来源。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-capability-catalog'
  config:
    refreshIntervalSeconds: 3600
    registry:
      url: https://registry.modelcontextprotocol.io
      allow:
        - io.github.owner/server
    packs:
      - /abs/path/to/packages/experimental/pack-finance
    trust:
      publishers:
        cantilune: official
        acme: verified
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `refreshIntervalSeconds` | `3600` | 两次定时刷新之间的秒数。定时器归插件所有，卸载时清除。 |
| `sourceTimeoutSeconds` | `30` | 单个来源一次读取的最长秒数；超时后目录中止读取并报告 `CAPABILITY_SOURCE_TIMEOUT`。 |
| `registry.url` | 无 | MCP 注册表的基础 URL，必须是 `https`，不含凭据、查询串与片段。不配置 `registry` 即不含注册表。 |
| `registry.allow` | 配置 `registry` 时必填 | 允许进入目录的服务器名，例如 `io.github.owner/server`。空列表在加载时失败；其他服务器不经校验直接忽略。 |
| `registry.pageSize`、`registry.maxPages`、`registry.maxBytes` | `100`、`50`、`4194304` | 每次请求的服务器数、一次读取最多翻的页数、可接受的最大页面正文字节数。 |
| `packs` | `[]` | 领域包目录的绝对路径（`packages/experimental/pack-<name>`）。 |
| `trust.publishers` | `cantilune` 与 `moonweaveai` 为 `official` | 每个发布者名的信任等级：`official`、`verified`、`listed` 或 `unknown`。 |
| `trust.defaultLevel` | `unknown` | 未列出的发布者所取的等级。 |
| `trust.weights` | `1`、`0.75`、`0.4`、`0` | 各等级对得分的贡献，顺序同上；信任度较高的等级权重不得低于较低者。 |
| `ranking` | `0.6`、`0.2`、`0.2` | 得分中 `relevance`、`evaluator`、`trust` 的权重，不得全为零。 |

未知键、不是 `https` 或带凭据的注册表 URL、为空或重复的白名单、相对或重复的包目录、向 `unknown` 递增的信任权重，以及全为零的排序权重，都会在加载时失败，此时尚未注册任何内容。

### 搜索与读取

```ts
import type { Context } from '@moonweaveai/cordis'
import { CapabilityEntryId } from '@moonweaveai/dsh-experimental-capability-catalog'

declare const ctx: Context

await ctx.capabilities.refresh() // optional: the index refreshes on its own
const [best] = ctx.capabilities.find({ text: 'github issues', kind: 'mcp-server', limit: 5 })
const entry = ctx.capabilities.require(CapabilityEntryId('mcp-server:io.github.owner/server@1.2.0'))
const sources = ctx.capabilities.snapshot().reports // one report per source: status, entries, rejected items, failure
```

`find` 返回 `{ entry, score, relevance, trust }`，最佳在前。`get` 对未知 id 返回 `undefined`，`require` 抛出 `CAPABILITY_NOT_FOUND`。

<a id="understand-the-implementation"></a>
## 理解实现

**条目。** 条目包含 `id`（`<kind>:<name>@<version>`，带品牌的 `CapabilityEntryId`）、`kind`（`plugin`、`mcp-server`、`skill`、`environment-image`、`pack`）、`name`、`description`、`publisher`、`version`、`digest`、`permissions`、`network`、`credentials`、`costNotes`，以及 bench 评测过该条目时的 `evaluator`。`description` 是对设计记录的补充，因为设计记录中没有可供相关度匹配的文本。来源没有固定内容时 `digest` 为 `undefined`，使用方必须视为未固定。`permissions` 是形如 `effect:write`、`secrets`、`tool:Bash`、`transport:stdio`、`runs-in-environment`、`unverified`、`undeclared` 的标签；`credentials` 只存名称，不存值。

**来源。** 来源是 `{ name, read(signal) }`，通过返回撤销函数的 `registerSource()` 注册；插件自己的来源经 `ctx.effect()` 注册。插件市场来源遍历 `ctx.pluginMarket` 的每个已配置索引，取每个插件的默认版本；只有市场验证了发布者签名，声明的权限才算已验证。注册表来源通过可注入的传输逐页读取 `/v0/servers?version=latest`，保留白名单内的名称，见到全部名称后即停止。技能来源读取 `ctx.skills.snapshot()`，因此本地、插件内置与注册表技能都经技能注册表的提供方到达，第三方技能带有发布者、版本与摘要。镜像来源读取 `ctx.environmentImages.list()`。领域包来源读取每个目录的 `package.json` 与 `eval/manifest.json`，并通过 `ctx.bench` 取该包套件与版本最近一次已结束的 bench 运行，按包自身的阈值判定。

**逐来源失败。** 整体读取失败的来源成为带类型化 `CAPABILITY_SOURCE_*` 代码的 `SourceReport`，并附中英文消息，写明来源名以及其上一次成功的条目继续使用。来源无法使用的单项会被逐项拒绝，原因从不引用出错的值：记录格式错误的注册表服务器、已弃用的服务器、没有可读清单的包目录、没有兼容版本的插件。意外失败的原始错误文本不会复制进报告。

**刷新。** `refresh()` 在 `sourceTimeoutSeconds` 限制下并行读取所有来源；并发调用共享同一次运行，运行期间注册的来源由同一次运行的后续一轮读取。运行结束时整体替换快照，因此期间 `snapshot()` 与 `find()` 继续提供上一次成功的索引。读取失败的来源保留其先前条目并标记为 `stale`。一批注册只触发一次后台刷新。定时刷新调用同一个 `refresh()`。

**排序。** 得分 = `ranking.relevance` × 文本相关度 + `ranking.evaluator` × 评测结论 + `ranking.trust` × 发布者等级的权重。查询的每个词元：命中名称中的词得 1，命中名称内部得 0.8，命中描述或费用说明得 0.5，命中发布者得 0.4；相关度是各不同词元的平均值，一个词元都未命中的条目被丢弃。评测部分对通过的运行取通过率，对失败的运行取其与 1 的差值的负数，没有运行则为 0。得分四舍五入到九位小数，并列时按 id 排序，因此每次运行顺序一致。

**卸载。** 释放时清除定时器，通过信号中止所有读取，等待正在运行的刷新，并让它与之后的调用以 `CAPABILITY_CLOSED` 拒绝。

失败代码与报告字段见[能力子系统](../../../docs/subsystems/capabilities.zh.md)。

<a id="further-exploration"></a>
## 延伸阅读

- [能力子系统](../../../docs/subsystems/capabilities.zh.md)：条目字段、来源约定、失败代码、排序。
- [原子能力与自我扩展设计](../../../.agents/notes/proposed/feature/2026-12-03-atomic-capabilities-and-self-extension.zh.md)：目录为何是独立索引，以及安装审批将如何使用它。
- [编写领域包](../../../docs/cookbook/writing-a-domain-pack.zh.md)：领域包来源读取的包布局。
- [环境镜像](../environment-images/README.zh.md)：镜像来源背后的目录。

<a id="model-experience"></a>
## 模型体验

### 能力目录

#### 模型看到什么

暂时没有。本包不注册提示词文本与工具模式；`capability_find` 与 `capability_request` 在后续工作包中加入，并返回本索引中的条目。

#### Token 影响

没有直接的 token 影响。

#### KV Cache 影响

本包不追加或修改任何模型可见消息，因此已有的提示词前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **未使用 `capability_index` 存储域。** 快照保存在内存中并在启动时重建，因此重启后在首次刷新结束前索引为空；持久化需要带自己确认记录的存储域。
- **索引对模型不可见。** `capability_find`、`capability_request` 与 `capability/installed` 事件属于后续工作包。
- **领域包的评测结论只来自 `ctx.bench`。** 在其包版本上没有已结束运行的包没有 `evaluator`；其他类型从不带 `evaluator`。
- **npm 插件没有摘要。** 插件市场索引按提交固定 git 来源，而 npm 版本没有任何固定，因此这些条目的 `digest` 为 `undefined`。
- **注册表列表需完整读取。** 注册表不能按名称过滤，因此一次读取会逐页翻到见全所有白名单名称，或在 `registry.maxPages` 处以 `CAPABILITY_SOURCE_INCOMPLETE` 结束。
- **注册表格式是官方注册表的 `v0` 服务器列表。** 返回其他文档的注册表以 `CAPABILITY_SOURCE_INVALID` 失败。
- **领域包目录由配置给出，不会自动发现。** 不在 `packs` 中的包不会被索引。
- **不直接读取远程技能注册表。** 已配置的技能注册表中的技能，在技能注册表的提供方暴露它们时才会出现。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作背景——点击展开</summary>

测试使用 `tests/fixtures` 中录制的注册表页面，从不打开套接字；生产环境的 `fetchTransport` 通过替换 `fetch` 覆盖。定时器测试使用假时钟，并在卸载后断言 `pendingTimers`。

</details>
