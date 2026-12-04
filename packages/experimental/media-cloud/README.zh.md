---
description: "ctx.media 的托管媒体提供方：OpenAI、Google 与 Black Forest Labs（直连或经由 fal），以 Cordis 插件形式提供，密钥取自凭据存储，失败均为类型化错误。"
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-media-cloud

[English](README.md) | 中文

## 概述

向 `ctx.media` 注册托管提供方：`openai`（`gpt-image-1` 图像与 `gpt-4o-mini-tts` 语音）、`google`（Imagen 与 Gemini 图像、Gemini 语音）和 `bfl`（FLUX 图像，经由 `api.bfl.ai` 或 fal）。每个提供方都是各自子路径下的插件。每次调用都从 `ctx.credentials` 读取 API 密钥，在配置的超时、重试和大小限制下运行，并以 `@moonweaveai/dsh-experimental-media` 的类型化错误失败。包根只导出共享的传输辅助工具。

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

当部署方向托管提供方付费生成图像或语音时，选择本包。挂载 `@moonweaveai/dsh-experimental-media`，将 `provider` 设为某个适配器的 id，再挂载 `@moonweaveai/dsh-credentials-local` 之类的凭据存储，并把提供方密钥存放在适配器读取的引用名下。适配器运行在 Host 上；环境永远拿不到密钥。

### 最小配置

```yaml
- name: '@moonweaveai/dsh-experimental-media-cloud/openai'
- name: '@moonweaveai/dsh-experimental-media'
  config:
    provider: openai
```

| 子路径模块 | 提供方 id | 模型 | 凭据引用 |
|---|---|---|---|
| `./openai` | `openai` | `gpt-image-1`（生成、编辑）、`gpt-4o-mini-tts`（语音） | `OPENAI_API_KEY` |
| `./google` | `google` | `imagen-4.0-generate-001`（生成）、`gemini-2.5-flash-image`（生成、编辑）、`gemini-2.5-flash-preview-tts`（语音） | `GEMINI_API_KEY` |
| `./bfl` | `bfl` | `flux-pro-1.1`（生成）、`flux-kontext-pro`（编辑）、`flux-pro-1.0-fill`（在蒙版内编辑） | `BFL_API_KEY`，或在 `route: fal` 时为 `FAL_KEY` |

每个适配器都接受以下设置。未知键、未知模型和越界数值会在加载时失败。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `id` | 因适配器而异 | `media` 配置所选择的提供方 id。要同时挂载同一种适配器的两份实例时修改它。 |
| `apiKeyRef` | 因适配器而异 | 凭据引用名，是 `OPENAI_API_KEY` 这样的 POSIX 标识符。密钥本身绝不是配置。 |
| `baseUrl` | 因适配器而异 | 到版本号为止的端点。`https`，或回环主机上的 `http`，不得带凭据、查询串或片段。 |
| `models` | 目录全部 | 提供的模型 id。第一个支持某操作的已启用模型是该操作的默认模型。 |
| `priceMicros` | `{}` | 按模型 id 覆盖价格，单位为百万分之一美元：每张图像，或每 1000 个语音字符。 |
| `timeoutMs` | 120000 | 一次 HTTP 请求的最长等待，1000 到 600000。 |
| `maxRetries` | 2 | 限流或不可用应答的重试次数，0 到 5。 |
| `retryDelayMs` | 1000 | 首次重试前的延迟；之后每次重试加倍。最大 60000。 |
| `maxResponseBytes` | 33554432 | 响应体的最大字节数。 |

`openai` 还接受 `imageQuality`（`low`、`medium` 或 `high`，默认 `medium`）。`bfl` 还接受 `route`（`direct` 或 `fal`，默认 `direct`）、`safetyTolerance`（0 到 6，默认 2）、`pollIntervalMs`（默认 1000）和 `pollTimeoutMs`（默认 120000）。设置 `route: fal` 时，`baseUrl` 默认为 `https://queue.fal.run`，`apiKeyRef` 默认为 `FAL_KEY`。

这些插件需要 `media` 和 `credentials`。

### 凭据

每次调用都通过 `ctx.credentials.resolve()` 解析 `apiKeyRef`，因此轮换后的密钥无需重启即可用于下一次调用。缺少密钥时，调用在发出任何请求之前以 `MEDIA_PROVIDER_NOT_CONFIGURED` 失败。密钥只进入提供方自己 API 主机的请求头。错误消息、日志和录制的夹具都不含密钥，提供方返回的错误文本会抹去密钥并截短到 200 个字符。

### 失败

| 情形 | 错误 |
|---|---|
| 提供方内容策略拦截请求 | `MEDIA_PROVIDER_REFUSED`，原因 `provider` |
| 缺少密钥，或 HTTP 401、403 | `MEDIA_PROVIDER_NOT_CONFIGURED`；消息指明凭据引用 |
| HTTP 400、413、422 | `MEDIA_INVALID_REQUEST`，附带已清理的提供方消息 |
| 模型无法使用蒙版，或填充模型缺少蒙版 | 在发出任何请求之前返回 `MEDIA_UNSUPPORTED` 或 `MEDIA_INVALID_REQUEST` |
| 重试后仍被限流、其他 HTTP 错误、超时、网络失败、响应过大或无法读取、任务未完成 | `MEDIA_PROVIDER_FAILED` |

取消调用会中止进行中的请求、重试延迟或轮询延迟，并以中止原因拒绝。

### 录制测试

测试通过注入的 `fetch` 重放文档记载的提供方响应，不发起网络调用，也不持有密钥。真实 API 测试 `tests/*.e2e.ts` 默认跳过，只有设置了 `CANTILUNE_MEDIA_CLOUD_E2E=1` 且环境中有提供方密钥时才运行；它们会花钱。

<a id="understand-the-implementation"></a>
## 理解实现

**传输。** `CloudHttp` 在自有计时器和调用方信号下发送一次请求，按大小限制读取响应体，并且只重试不会重复计费的情形：所有请求遇到 HTTP 429 和 503，以及可重复请求（状态轮询和下载）遇到任何服务器错误或网络失败。超时永远不重试，因为提供方可能仍在工作。`CloudClient` 加入凭据读取，并通过 `httpFailure` 映射非 2xx 应答。

**线上解析。** 每个适配器用模式解析提供方 JSON，并把每张图像的字节视为不可信：媒体类型取自文件签名，而不是响应头或字段。

**尺寸。** media 服务按 `WIDTHxHEIGHT` 校验尺寸。OpenAI 和 BFL 按像素尺寸接收。Google 把每个声明的尺寸映射为宽高比，由 API 决定像素。

**批次。** OpenAI 每次请求最多返回 10 张图像，Imagen 最多 4 张；更大的数量会拆成多次请求。Gemini 和 BFL 每张图像一次请求。

**BFL 任务。** 任务提交后每隔 `pollIntervalMs` 轮询，最长 `pollTimeoutMs`，其带签名的结果 URL 在不带密钥的情况下下载。状态 URL 和结果 URL 必须与 `baseUrl` 同源，密钥因此不会发往其他主机。经由 fal 时，任务提交到队列，在其状态 URL 轮询，并在其响应 URL 读取。

**价格。** 目录中的价格是对提供方标价的估计。计费按 media 服务定义的单位进行；实际价格不同时（例如更换 `imageQuality`）请设置 `priceMicros`。

<a id="further-exploration"></a>
## 延伸阅读

- [Media 包](../media/README.zh.md)：服务、提供方接口和类型化错误。
- [Media 子系统](../../../docs/subsystems/media.zh.md)：提供方契约与托管适配器。
- [Credentials 包](../../credentials/credentials/README.zh.md)：`ctx.credentials` 与凭据引用。

<a id="model-experience"></a>
## 模型体验

### 托管媒体提供方

#### 模型看到什么

这些提供方不注册提示文本或工具模式。Media 包的 `image_generate`、`image_edit` 和 `speech_synthesize` 工具保持其名称与模式。失败会作为该工具的错误到达模型；其消息指明提供方和需要修改的内容，绝不包含凭据值。

#### Token 影响

无直接 token 影响。图像 token 来自 media 工具返回的图像块。

#### KV Cache 影响

本包不追加或修改任何模型可见消息，因此已有的提示前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **不支持放大。** 三个适配器都不声明 `upscale`。放大由单独的提供方提供。
- **夹具是文档记载的线上格式。** 录制的交换遵循各提供方的公开 API 参考；它们并非来自实际调用，因为实际调用需要付费密钥。真实 API 测试在 Lead 启用后检查实际格式。
- **价格是估计值。** 提供方按质量、分辨率和 token 计费；media 服务按每张图像或每 1000 个字符的固定价格计费。
- **重试偏保守。** 提交请求遇到服务器错误时不会重试，因此一次瞬时 500 会使调用失败。不读取 `Retry-After` 头。
- **Google 编辑不接受蒙版。** `gemini-2.5-flash-image` 只遵循指令；传入蒙版会以 `MEDIA_UNSUPPORTED` 失败。该模型声明输出 PNG，适配器保留 Gemini 返回的图像字节。
- **BFL 编辑需选择模型。** `flux-kontext-pro` 按指令编辑，`flux-pro-1.0-fill` 在蒙版内编辑；默认编辑模型是 Kontext，由 media 配置的 `models.editImage` 选择另一个。
- **没有网关模式。** 适配器运行在 Host 上并读取 `ctx.credentials`。不支持把 `baseUrl` 指向环境凭据网关。
- **提供方的审核由提供方负责。** 适配器原样传递拒绝，不筛查提示词。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景——点击展开</summary>

无。

</details>
