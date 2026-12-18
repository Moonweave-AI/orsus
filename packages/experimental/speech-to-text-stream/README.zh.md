---
description: "超轻量本地 Zipformer+Silero 与可选云端实时流式语音识别 Provider。"
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-speech-to-text-stream

[English](README.md) | 中文

## 概述

本地语音流用 Zipformer 生成临时文本。安装并验证 SenseVoice 模型后，系统会在每段话结束时重新解码生成最终文本。未安装该模型时使用流式识别结果。

此包向 `ctx.speechToText` 注册两个实时流式 Provider：一个结合 Silero VAD 的快速本地中英双语流式 Zipformer 识别器（`sherpa-streaming-local`），以及一个仅通过 `ctx.credentials` 读取密钥的可选云端实时 WebSocket 识别器（`cloud-realtime-stream`）。插件启用时只检查本地磁盘缓存，不执行下载、不加载模型，也不发起任何外网连接。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

配置绝对路径 `dataRoot`（例如 `$ORSUS_HOME/models/speech`）。插件启用时仅检查缓存模型文件，不创建目录、不下载权重，也不初始化 ONNX Runtime。完整且校验通过的缓存会立即进入 `standby` 状态，并在首次打开流或显式调用 `prepare()` 时唤醒；缺失或损坏的托管文件处于 `unprepared` 状态，直到调用 `ctx.speechToText.prepare(localProviderId)` 下载并校验完成。

本地识别默认采用贪心解码（`decoderPaths: 1`）。设为 2 至 8 时采用改进的束搜索，可能增加延迟。新安装使用 INT8 编码器及 FP32 解码器和连接器。只要两份新权重都不存在，完整的 INT8 缓存仍可离线使用。准备模型时会成对验证输出权重并复用编码器和词表。移除托管模型会清理新旧两组权重。

`runtime/manifest.json` 固定了 `sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20` 权重、词表以及 `silero_vad.onnx` 的精确字节数与 SHA-256 摘要。下载流程支持在 `modelOrigins` 间并发探测、单源手动固定且不回退、基于 HTTP `Range` 的 `.part` 断点续传、取消、完整性校验拒绝，以及通过 `removeModels()` 完整删除托管缓存。

只有成功打开的流会占用 `maxLocalStreams` 并发名额。原生初始化失败后可重试。流结束、取消或释放时，名额只归还一次。

可选云端 Provider（`enableCloudProvider: true`）在 `cloudProviderId` 下注册，注册阶段不发起任何网络请求。打开云端流时，每次操作均通过 `ctx.credentials` 解析 `cloudCredentialName`；若 `ctx.credentials` 不可用或凭证缺失则直接失败关闭。音频帧全程仅保留在内存中，从不写入磁盘。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>维护者信息 — 点击展开</summary>

`resolveConfig()` 在注册前校验所有路径、URL 协议、凭证引用名称和运行阈值。`PcmResampler` 对 `16000`、`24000` 和 `48000` Hz 单声道 PCM-16 帧执行相位连续线性重采样，在源采样率与目标采样率一致时直接零拷贝返回。

`VadSpeechStream` 实现显式四态 VAD 与端点检测状态机（`idle`、`onset`、`speaking`、`trailing-silence`）。语音活动需持续至少 `minSpeechDurationMs` 才发出 `speech-start`，从而过滤短暂杂音。单调递进的 `partial` 在首次译出文本时立即发出，此后按至少 `partialEmitIntervalMs` 的音频间隔节流。连续静默达到 `endpointSilenceMs`（默认 `600` 毫秒）、达到 `maxSpeechDurationMs` 或调用 `finish()` 时，发出 `speech-end` 以及带精确音频 `startMs` 与 `endMs` 时间戳的 `final`。两个 Provider 还复用同一套内存流式流水线实现批处理 `transcribe()`。

Silero 每次判定 32 毫秒的音频。语音流只计算一次起音和静默时长。每句话使用独立的解码流，保留起音前最多 320 毫秒的内存音频，并在解码时为首尾补充静音。补充的静音不改变语音时间戳。

`LocalStreamingSpeechProvider` 仅在磁盘文件校验通过后才惰性加载 `sherpa-onnx-node`（`OnlineRecognizer` 与 512 采样窗口 Silero `Vad`），并支持注入 `StreamingRecognizerBackend` 以进行确定性离线测试。`CloudRealtimeSpeechProvider` 将输入 PCM-16 帧重采样至 24 kHz，通过 WebSocket 流式发送 `input_audio_buffer.append` 消息，使用 Zod 校验服务端事件，并依据配置的超时参数约束关闭与空闲清理。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

[语音输入子系统](../../../docs/subsystems/voice-input.zh.md)

-----

<a id="model-experience"></a>
## 模型体验

无，因为流式音频帧、模型准备与识别结果均不进入 Agent 模型请求，直到普通消费者显式提交文字。

#### KV 缓存影响

没有直接影响；普通提交拥有进入会话的消息内容。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 本地流式识别通过 `sherpa-onnx-node` 在受支持的 macOS、Linux glibc 与 Windows x64 CPU 上运行，支持中文、英文与自动双语识别（含 Silero VAD 约 210 MB）。云端实时流式识别需要兼容所配置实时转写协议的 WebSocket 端点以及保存在 `ctx.credentials` 中的凭证。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者信息 — 点击展开</summary>

无。

</details>
