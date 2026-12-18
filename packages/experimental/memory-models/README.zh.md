---
description: "提供 Orsus Memory 的模型注册表、HTTP 与本地适配器、本地模型管理、结构化输出校验、用量记录和诊断。"
kind: "package-reference"
---

# `@moonweaveai/orsus-experimental-memory-models`

[English](README.md) | 中文

## 概述

此库提供 Orsus Memory 的模型运行时、网关和本地模型生命周期管理。它使用纯 ESM TypeScript，覆盖 Windows、macOS 和 Linux 的 x64 与 arm64。命名配置分别定义规范基线和适合实际部署的模型组合。默认 Orsus 安装可在没有独立模型 API、Docker 或 Python 的环境中使用。

## 目录

- [命名配置](#named-profiles)
- [核心接口](#core-contracts)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="named-profiles"></a>
## 命名配置

| 配置 | 用途 |
|---|---|
| `orsus_desktop_embedded_default` | 默认桌面和 Web 配置，使用 Orsus `ctx.llm`。第 0 层提供免下载词法检索，第 1 层可使用轻量 GGUF 模型包。 |
| `api_gemini_balanced_local_light` | 实际接口评估配置。截至当前定义，不同 Gemini Flash 模型分别承担路由、回答、写入、推理与核验。本地工作模型提供嵌入、重排和自然语言推断。 |
| `spec_qwen_local_reference` | 规范 9.1 和 9.12 的 Qwen 系列本地参考配置。 |
| `api_deepseek_local_06b` | 使用 `deepseek-flash`、`deepseek-v4-pro` 和不超过 3B 参数的本地工作模型。 |
| `api_gpt_deepseek_local_06b` | 组合 OpenAI GPT 与 DeepSeek，让写入和推理、回答和核验使用不同的模型家族。 |
| `comparison_bge_m3` | 对照配置。使用 CLS 池化的 `BAAI/bge-m3`、可选稀疏词法信号和 `BAAI/bge-reranker-v2-m3`，采用独立的 `embedding_space_id`。 |
| `vllm_cluster` | 自托管 vLLM，支持 `/v1/chat/completions`、`/v1/embeddings` 和 `/score`。 |
| `llamacpp_cross_platform` | 跨平台自托管 `llama-server`，使用 OpenAI 兼容 HTTP 接口。 |

<a id="core-contracts"></a>
## 核心接口

- **运行时清单（`runtime-manifest.json`、`runtime-manifest.ts`）**固定官方 llama.cpp `b13132` 版本的归档地址、大小和 SHA-256，并记录 GGUF 权重及硬件条件。不受支持的平台记录原因并使用第 0 层。
- **本地模型管理（`local-manager.ts`）**通过 `resolveLocalModelManagerConfig()` 解析资源阈值，并提供 `Off` / `Eco` / `Balanced` 模型包描述符与生命周期接口（`getModelPackDescriptors`、`selectQualityTier`、`verifyTierAssets`、`removeTierPack`）。第 1 层包括使用 378 MiB 量化嵌入模型的节能配置，以及结合嵌入与重排模型的均衡配置。管理器支持 HTTP 断点续传、流式校验、安全解包、原子安装、离线优雅降级、切换嵌入空间时的非阻塞可取消后台重建索引（`triggerBackgroundReindex`、`cancelBackgroundReindex`），并管理本地进程的空闲退出和崩溃重启。
- **适配器和网关（`adapters.ts`、`gateway.ts`）**覆盖 Gemini、DeepSeek、OpenAI、vLLM、llama.cpp 和本地工作模型。可设置 `defaultRerankerModel`，并通过 `createRetrievalPort()` 提供给记忆流水线。
- **结构化校验（`validator.ts`）**依次检查语法、JSON Schema、业务限制和来源证据。语法或 Schema 最多修复一次，证据校验失败时按路由、写入、推理和延期的路径处理。
- **预算和结果缓存（`budget_and_cache.ts`）**先计入必需提示词并预留输出令牌，然后按余量纳入可选历史文本。网关发送和计算摘要时使用保留的提示词及其历史文本标记。若流水线请求的输出上限与必需输入无法同时容纳，可使用该角色配置的较小预留量。直接调用网关时，显式预留量有效，调用方也可以主动启用协商。缓存键绑定实际预留量、模型修订、策略、权限和快照。删除来源时清理关联缓存。
- **嵌入空间隔离（`model_registry.ts`）**按模型、版本、维度、池化方法和查询及文档的编码指令区分向量。托管 GGUF 资产也以其仓库、版本和文件身份派生独立空间。查询已入索引的向量时，使用本地管理器当前空间。
- **诊断（`doctor.ts`）**使用 `runDoctor()` 或 `runDoctorCli()` 检查本地工作模型、嵌入条件、重排得分方向、推断标签和接口健康，并输出机器可读报告。

启用 Structured Outputs 的 OpenAI 绑定使用封闭的响应 Schema，传输时包含全部字段。网关用 null 表示省略的可选字段，恢复其规范表示后按调用方的 Schema 再次校验结果。此路径不支持显式允许任意属性的开放对象。网关在本地校验嵌套的 `anyOf` 分支，并将这些分支转换为 OpenAI 和 Gemini 的响应 Schema。OpenAI 要求根节点为对象，并限制各分支对象的属性。所有分支都不匹配时，校验返回联合节点的路径及最接近分支的字段问题。用量账本记录每次生成尝试的结束原因和 Schema 路径，不保存输出文本或字段值。HTTP 截止时间涵盖响应正文读取。本地超时返回 `TIMEOUT`，调用方取消返回 `CANCELLED`。传输故障诊断仅包含脱敏的耗时、请求大小估算、角色和发送状态。网关在截止时间内重试明确的生成限流响应；提供方处理结果未知时停止。

结构化输出是经过校验的 JSON，在 TypeScript 中以 `unknown` 提供。解码 `parsed` 前先检查 `FourLayerValidationResult.valid`。使用任务已有的解析器解码 `StructuredGenerationResult.data`，或缩窄所需字段的类型。网关和流水线模型端口负责校验响应，类型由调用方根据所用字段确认。

启用已安装的包时，管理器会先逐项校验本地文件，只在需要下载时联系镜像。Tier 0 检索跳过模型文件扫描。一次状态刷新可以让模型包列表与运行时诊断共用同一份文件清单。

<a id="model-experience"></a>
## 模型体验

### 提供方请求

#### 模型看到的内容

处理 `generateStructured` 调用时，适配器以选用的提供方格式发送调用者提供的消息和响应 Schema。[记忆流水线](../memory-pipeline/README.zh.md#model-experience)负责传给适配器的记忆任务指令及证据。

#### 令牌影响

网关在执行前应用调用者提供的预算。支持用量报告的托管提供方提供记录所用的令牌数。

#### KV 缓存影响

结果缓存键包含请求的修订和策略输入。提供方的 KV 复用取决于所选提供方和请求前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 本地层需要受支持的平台、足够的内存和磁盘，以及经过校验的运行时和模型包。条件不足时，管理器选择第 0 层。
- 查询必须使用与索引向量相同的嵌入空间。更改模型版本或编码指令后，要为新空间建立独立索引。 托管检索端口为查询和文档结果返回该空间对应的仓库、GGUF 文件和版本标识。

<a id="dev-note"></a>
### 开发备注

使用[网关](src/gateway.ts)运行模型任务。通过[本地管理器](src/local-manager.ts)查询当前本地嵌入空间。
