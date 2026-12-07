---
description: "ctx.media 的托管媒体提供方：OpenAI、Google 与 Black Forest Labs（直连或经由 fal），以 Cordis 插件形式提供，密钥取自凭据存储，失败均为类型化错误。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-media-cloud

[English](README.md) | 中文

## 概述

向 `ctx.media` 注册托管提供方：`openai`（`gpt-image-1` 图像与 `gpt-4o-mini-tts` 语音）、`google`（Imagen 与 Gemini 图像、Gemini 语音）和 `bfl`（FLUX 图像，经由 `api.bfl.ai` 或 fal）。每个提供方都是各自子路径下的插件。每次调用都从 `ctx.credentials` 读取 API 密钥，在配置的超时、重试和大小限制下运行，并以 `@moonweaveai/cantilune-experimental-media` 的类型化错误失败。包根只导出共享的传输辅助工具。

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

当部署方向托管提供方付费生成图像或语音时，选择本包。挂载 `@moonweaveai/cantilune-experimental-media`，将 `provider` 设为某个适配器的 id，再挂载 `@moonweaveai/cantilune-credentials-local` 之类的凭据存储，并把提供方密钥存放在适配器读取的引用名下。适配器运行在 Host 上；环境永远拿不到密钥。

### 最小配置

```yaml
- name: '@moonweaveai/cantilune-experimental-media-cloud/openai'
- name: '@moonweaveai/cantilune-experimental-media'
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
| `maxRetries` | 2 | 可重复请求的重试次数，0 到 5。 |
| `retryDelayMs` | 1000 | 首次重试前的延迟；之后每次重试加倍。最大 60000。 |
| `maxResponseBytes` | 33554432 | 响应体的最大字节数。 |

`openai` 还接受 `imageQuality`（`low`、`medium` 或 `high`，默认 `medium`）。`bfl` 还接受 `route`（`direct` 或 `fal`，默认 `direct`）、`safetyTolerance`（0 到 6，默认 2）、`pollIntervalMs`（默认 1000）和 `pollTimeoutMs`（默认 120000）。设置 `route: fal` 时，`baseUrl` 默认为 `https://queue.fal.run`，`apiKeyRef` 默认为 `FAL_KEY`。

这些插件需要 `media` 和 `credentials`。

### 凭据

每次调用都通过 `ctx.credentials.resolve()` 解析 `apiKeyRef`，因此轮换后的密钥无需重启即可用于下一次调用。缺少密钥时，调用在发出请求前以 `MEDIA_PROVIDER_NOT_CONFIGURED` 失败。请求在 API 请求头中发送密钥，并拒绝重定向。

### 失败

| 情形 | 错误 |
|---|---|
| 提供方内容策略拦截请求 | `MEDIA_PROVIDER_REFUSED`，原因 `provider` |
| 缺少密钥，或 HTTP 401、403 | `MEDIA_PROVIDER_NOT_CONFIGURED`；消息指明凭据引用 |
| HTTP 400、413、422 | `MEDIA_INVALID_REQUEST`，包含 HTTP 状态码和检查请求设置的提示 |
| 模型无法使用蒙版，或填充模型缺少蒙版 | 在发出任何请求之前返回 `MEDIA_UNSUPPORTED` 或 `MEDIA_INVALID_REQUEST` |
| 限流、重定向、其他 HTTP 错误、超时、网络失败、响应过大或无法读取、任务未完成 | `MEDIA_PROVIDER_FAILED` |

取消调用会中止进行中的请求、重试延迟或轮询延迟，并以中止原因拒绝。

### 录制测试

录制的交换代替提供方的 HTTP 响应。针对构建产物的 Loader 冒烟测试从测试专用的 `cordis.yml` 启动，并通过每个已发布的适配器运行 `image_generate`。付费适配器测试使用 `CANTILUNE_MEDIA_CLOUD_E2E=1` 和提供方密钥。Lead 按 D1 和 D9 管理这些付费运行。

<a id="understand-the-implementation"></a>
## 理解实现

**传输。** 每个请求都有配置的超时和响应大小限制。声明长度或已接收字节数超限时，Fetch 会取消响应体。状态轮询和下载会重试网络失败及 HTTP 429、500、502、503 和 504。计费提交请求和超时请求只尝试一次。

**线上解析。** 每个适配器用模式解析提供方 JSON，并把每张图像的字节视为不可信：媒体类型取自文件签名，而不是响应头或字段。

**尺寸。** media 服务按 `WIDTHxHEIGHT` 校验尺寸。OpenAI 和 BFL 按像素尺寸接收。Google 把每个声明的尺寸映射为宽高比，由 API 决定像素。

**批次。** OpenAI 每次请求最多返回 10 张图像，Imagen 最多 4 张；更大的数量会拆成多次请求。Gemini 和 BFL 每张图像一次请求。

**BFL 任务。** 提交后，`pollTimeoutMs` 限制轮询、重试与获取结果记录的总耗时。轮询和结果记录请求仅发往配置的源。直连 BFL 官方端点时，也允许使用 BFL 官方 API 的其他源。签名图像仅通过标准端口上的 HTTPS 从对应路由的交付主机下载（直连 BFL 时为 `delivery.bfl.ai`、`delivery.<region>.bfl.ai` 或 `delivery-<region>.bfl.ai`，经由 fal 时为 `fal.media` 及其子域名）。下载不携带 API 密钥。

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

这些提供方不注册提示文本或工具模式。`image_generate`、`image_edit` 和 `speech_synthesize` 由 Media 包提供。工具错误使用适配器编写的消息。提供方诊断信息仅用于识别策略拒绝。

#### Token 影响

无直接 token 影响。图像 token 来自 media 工具返回的图像块。

#### KV Cache 影响

本包不追加或修改任何模型可见消息，因此已有的提示前缀仍可复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **不支持放大。** 三个适配器都不声明 `upscale`。放大由单独的提供方提供。
- **夹具是文档记载的线上格式。** 录制的交换遵循各提供方的公开 API 参考；它们并非来自实际调用，因为实际调用需要付费密钥。真实 API 测试在 Lead 启用后检查实际格式。
- **价格是估计值。** 提供方按质量、分辨率和 token 计费；media 服务按每张图像或每 1000 个字符的固定价格计费。
- **退避。** 可重复的请求使用配置的指数退避延迟。适配器忽略 `Retry-After` 响应头。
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
