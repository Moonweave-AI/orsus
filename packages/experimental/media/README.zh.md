---
description: "基于提供方的图像与语音生成服务 ctx.media，以及 image_generate、image_edit 和 speech_synthesize 工具。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-media

[English](README.md) | 中文

## 概述

提供 `ctx.media`：通过一个已配置的提供方执行 `generateImage`、`editImage`、`upscale` 和 `synthesizeSpeech`，并提供模型工具 `image_generate`、`image_edit` 和 `speech_synthesize`。提供方声明各自的模型、尺寸、格式、单位价格和审核行为，并通过 `ctx.media.registerProvider()` 注册。本包不含任何厂商适配器；其 `./replay` 子路径提供一个供测试和无密钥快照使用的确定性提供方。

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

当智能体需要生成或编辑图像、放大图像或朗读文本，且部署方通过其指定的提供方付费时，选择本包。请与某个提供方插件一同挂载；没有提供方时，每次调用都会以 `MEDIA_PROVIDER_NOT_CONFIGURED` 失败。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-media'
  config:
    provider: my-provider
    maxJobCostUsd: 0.5
    refuseNamedPersons: ['Ada Example']
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `provider` | 必填 | 为每次调用服务的已注册提供方的 id。缺失或为空会使加载失败。 |
| `models` | `{}` | 每个操作使用的模型 id（`generateImage`、`editImage`、`upscale`、`synthesizeSpeech`）。未列出的操作使用该提供方中第一个支持它的模型。 |
| `maxCount` | 4 | 单次调用最多可请求的图像数，范围 1 到 16。 |
| `maxTextChars` | 4000 | 提示词、风格或朗读文本的最大字符数，上限 100000。 |
| `maxJobCostUsd` | 1 | 单次调用的预估费用上限（美元）。超出的调用会在提供方运行前被拒绝。 |
| `refuseNamedPersons` | `[]` | 部署方不允许描绘的私人人物姓名。提示词或朗读文本包含其中任一姓名即被拒绝。 |

插件需要 `storageDomain`、`attachments` 和 `tools`。未知键、未知的 `models` 键、空模型 id 和空的被拒姓名都会在加载时失败。挂载 `@moonweaveai/dsh-experimental-autonomy` 可按操作类别约束这些工具；挂载 `@moonweaveai/dsh-experimental-budget` 可向常驻成员的会话计费。

### 服务

```ts
import type { Context } from '@moonweaveai/cordis'
import '@moonweaveai/dsh-experimental-media'

declare const ctx: Context
declare const signal: AbortSignal

const result = await ctx.media.generateImage({ prompt: 'a lighthouse at dusk', count: 2 }, { signal })
// result.images[n].attachment is a durable ImageAttachmentRef; result.costMicros is in millionths of a US dollar.
```

| 方法 | 返回值 |
|---|---|
| `resolve(request)` | 将请求绑定到已配置的提供方和模型，补全默认值、校验并计价。不运行任何内容，也不存储任何内容。 |
| `generateImage({ prompt, size?, count?, style?, references?, format? }, call)` | `ImageJobResult`：已存储的图像，附带 `jobId`、`provider`、`model`、`units` 和 `costMicros`。 |
| `editImage({ image, mask?, prompt, references?, format? }, call)` | `ImageJobResult`。 |
| `upscale({ image, factor, format? }, call)` | `ImageJobResult`。 |
| `synthesizeSpeech({ text, voice?, format? }, call)` | `SpeechJobResult`：已存储的音频文件。 |
| `registerProvider(provider)` | 一个撤销函数。当某个模型列出了没有方法或没有价格的操作时，以 `MEDIA_INVALID_PROVIDER` 失败。 |
| `job(id)`、`imageByAttachmentId(id, sessionId?)`、`spendMicros(sessionId)` | 已存储的任务记录、本服务生成的图像，以及一个会话的花费。 |

`call` 为 `{ signal, session? }`。每个失败都是带稳定 `code` 的 `MediaError`：`MEDIA_PROVIDER_REFUSED`（`reason` 为 `policy` 或 `provider`）、`MEDIA_PROVIDER_NOT_CONFIGURED`、`MEDIA_INVALID_PROVIDER`、`MEDIA_UNSUPPORTED`、`MEDIA_INVALID_REQUEST`、`MEDIA_BUDGET_REFUSED`、`MEDIA_PROVIDER_FAILED`、`MEDIA_STORAGE_FAILED` 和 `MEDIA_NOT_FOUND`。消息中不含凭据值和主机路径。

### 编写提供方

提供方形如 `{ id, models, ...methods }`。每个 `MediaModel` 声明 `operations`、`sizes`、`formats`、`voices`、`factors`、`maxReferences`、`prices` 和 `moderation`（`refuses`、`filters` 或 `none`）。图像价格按每张输出图像计，语音价格按每 1000 个字符计，单位为微美元。拒绝请求的提供方抛出 `MediaError('MEDIA_PROVIDER_REFUSED', message, 'provider')`；其他抛出的错误会作为 `MEDIA_PROVIDER_FAILED` 报告并写入日志。输出可携带 `c2pa`，即 C2PA 清单存储；服务将其原样保存为紧邻图像的文件附件。凭据留在提供方包内，绝不从本配置读取。

### 测试提供方

`@moonweaveai/dsh-experimental-media/replay` 是一个插件，会注册一个确定性提供方（默认 id 为 `replay`），含一个 PNG 图像模型和一个 WAV 语音模型。`refusePrompts` 使其拒绝匹配的提示词，`c2pa: true` 使每个输出都携带清单。它不发起任何网络或模型调用。仅用于测试和无密钥快照会话。

<a id="understand-the-implementation"></a>
## 理解实现

**解析。** `resolve()` 是唯一补全默认值的地方。它先选出配置中指名的提供方，再选出该操作的模型，然后根据模型补全 `size`、`count`、`format`、`voice`，并对照模型声明的取值和配置限制进行检查。只有它成功后才会产生任务 id。

**调用顺序。** 先检查策略：提示词若点名了被拒人物，会在任何提供方调用之前被拒绝，并以状态 `refused` 存为一条任务。随后检查单次费用上限，再检查预算准入。输入图像从 `ctx.attachments` 读取，提供方运行，输出通过 `ctx.attachments` 存储（图像用 `saveImages`，音频和 C2PA 清单用 `saveFile`），然后记录费用并写入任务记录。被取消的调用不存任务。

**费用。** `costMicros` 等于单位数乘以模型价格，按提供方实际返回的内容计算。挂载了 `ctx.budget` 且调用方会话属于某位常驻成员时，准入遵循 `budget.admissionRefusal()`，费用通过 `budget.recordUsage()` 写入。账本按账户、会话和轮次为一行建键，对同一键的后续写入会替换该行，因此每个媒体任务使用从 `2^40` 起、任何模型轮次都到不了的轮次编号，并将其存为 `ledgerTurn`。账本写入失败会被记录日志，结果仍会返回，且该任务没有 `ledgerTurn`。Token 计量器像对待其他图像一样，根据会话日志为返回的图像块计价，因此图像 token 会出现在下一次请求的压力中。

**操作类别。** `media-generate` 是第二阶段的类别，`ActionClass` 尚不包含它。挂载 `ctx.autonomy` 时，三个工具声明为现有最接近的类别 `spend`，自主性矩阵已对其设限。后续改动会替换常量 `MEDIA_ACTION_CLASS`。

**存储。** 域 `media_job`（版本 1），表 `jobs`：每个任务一条记录，含操作、状态（`succeeded`、`refused`、`failed`）、提供方、模型、结束时间、会话 id、单位数、费用、账本轮次、已存储的图像引用和文件引用。工具通过在此表中查找附件 id 来定位要编辑的图像，且仅限调用方会话。

<a id="further-exploration"></a>
## 延伸阅读

- [媒体子系统](../../../docs/subsystems/media.zh.md)：服务、提供方、工具和图集卡片。
- [预算包](../budget/README.zh.md)：费用写入的账本。
- [自主性包](../autonomy/README.zh.md)：操作类别。
- [附件包](../../attachment/attachment/README.zh.md)：输出的存放处。

<a id="model-experience"></a>
## 模型体验

### 媒体工具

#### 模型看到什么

三个工具，描述中均注明会产生费用。

- `image_generate { prompt, size?, count?, style?, references? }` 返回一个文本块和每张图像一个图像块。文本写明提供方、模型、费用和附件 id。
- `image_edit { image, prompt, mask?, references? }` 接受同一会话中先前由媒体工具生成的图像的附件 id，并以同样方式返回编辑后的图像。
- `speech_synthesize { text, voice?, format? }` 返回一个文本块和一个音频文件块。

拒绝、费用上限或预算上限会作为工具错误到达模型，消息说明应当修改什么，且绝不点出被拒人物或凭据。

#### Token 影响

每个结果的开销是文本块加上每个图像块按路由计价的 token。含四张图像的结果，会在会话中此后的每次请求里都占用四张图像的输入量，直到压缩将其移除。三个工具的模式会给请求增加几百个 token。

#### KV 缓存影响

三个工具只注册一次且文本固定，因此提示词前缀保持稳定。结果只追加，从不改写。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延后工作

- **尚无托管提供方。** 本包定义提供方接口和一个测试提供方。托管适配器在 `media-cloud` 和 `media-comfyui` 中发布。
- **第二阶段的操作类别尚未进入自主性矩阵。** 在治理工作加入 `media-generate` 之前，工具使用 `spend`。
- **媒体花费记录在合成的账本轮次下。** 预算账本没有非模型条目的原因类别，所以账本把媒体任务显示为 token 为零的 `model-usage` 行。专用原因需要改动预算包。
- **工具只能编辑同一会话中媒体工具生成的图像。** 上传的图像或来自父会话的图像没有可查找的媒体任务记录。服务 API 接受任意 `ImageAttachmentRef`。
- **策略按姓名文本匹配。** `refuseNamedPersons` 匹配的是提示词而不是画面，也抓不到它未列出的昵称或拼写。
- **输出审核由提供方负责。** 服务不检查生成的像素。
- **C2PA 清单只存储，不验证。** 服务保存提供方给出的字节，不校验签名。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作背景 — 点击展开</summary>

无。

</details>
