---
kind: upgrade-guide
description: "`ctx.speechToText` 新增 `resolveStream()` 与 `openStream()` 流式识别接口、可选的 `SpeechProvider.openStream`，以及新的 `@moonweaveai/orsus-experimental-speech-to-text-stream` Provider 包。"
---

# 语音转文本流式 API 与 Provider

[English](guide.md) | 中文

## 变更

`@moonweaveai/orsus-experimental-speech-to-text` 为 `SpeechToText` 新增 `resolveStream(request)` 与 `openStream(specOrRequest, signal?)`，并增加 `SpeechSampleRate`（`16000 | 24000 | 48000`）、`SpeechStreamEvent`（`speech-start`、`partial`、`speech-end`、`final`）、`SpeechStream`、`SpeechStreamRequest`、`SpeechStreamInput` 和 `SpeechStreamSpec`。`SpeechProviderInfo` 新增可选字段 `streaming?: boolean`，`SpeechProvider` 新增可选方法 `openStream?(input, signal): SpeechStream`。该包还通过根入口和 `@moonweaveai/orsus-experimental-speech-to-text/fake-stream` 导出 `FakeSpeechStreamProvider`，用于确定性离线测试。

此前，`ctx.speechToText` 仅通过 `resolve()` 与 `transcribe()` 提供完整录音转写。现有仅支持批处理的 Provider 保持兼容，但对未实现 `openStream` 的 Provider 调用 `resolveStream()` 或 `openStream()` 现会明确报错。卸载 Provider 或释放 `ctx.speechToText` 时，现会中止并等待每个活跃 `SpeechStream` 完成异步清理后再完成注销。

新包 `@moonweaveai/orsus-experimental-speech-to-text-stream` 注册了本地 INT8 中英双语 Zipformer 加 Silero VAD 流式 Provider（`sherpa-streaming-local`），以及仅通过 `ctx.credentials` 认证的可选云端实时 WebSocket Provider（`cloud-realtime-stream`）。

任何实现自定义 `SpeechProvider` 插件、在实时语音工作流中调用 `ctx.speechToText` 或部署低延迟流式语音识别的使用方均受影响。

## 迁移

1. 若无需流式能力，现有仅支持批处理的 `SpeechProvider` 实现无需改动；在调用 `ctx.speechToText.resolveStream()` 或 `openStream()` 前检查 `provider.info.streaming === true`。
2. 如需为自定义 `SpeechProvider` 添加流式支持，请设置 `info.streaming: true`，实现 `openStream(input, signal): SpeechStream`，响应 `signal` 取消信号，并在 `[Symbol.asyncDispose]()` 中完整释放资源。
3. 如需启用实时本地双语与可选云端流式识别，请加载 `@moonweaveai/orsus-experimental-speech-to-text-stream` 并提供绝对路径 `dataRoot`，按需调用 `ctx.speechToText.prepare(localProviderId)` 准备本地模型，并在打开云端流前于 `ctx.credentials` 中配置 `cloudCredentialName` 引用的凭证。
4. 运行 `./node_modules/.bin/vitest run --maxWorkers=1 packages/experimental/speech-to-text/tests packages/experimental/speech-to-text-stream/tests packages/experimental/api-speech-to-text/tests` 确认迁移生效。
