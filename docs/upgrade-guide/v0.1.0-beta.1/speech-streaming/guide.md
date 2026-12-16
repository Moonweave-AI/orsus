---
kind: upgrade-guide
description: "`ctx.speechToText` adds `resolveStream()` and `openStream()` streaming recognition APIs, optional `SpeechProvider.openStream`, and the new `@moonweaveai/orsus-experimental-speech-to-text-stream` provider package."
---

# Speech-to-text streaming API and providers

English | [中文](guide.zh.md)

## Change

`@moonweaveai/orsus-experimental-speech-to-text` extends `SpeechToText` with `resolveStream(request)` and `openStream(specOrRequest, signal?)`, and adds `SpeechSampleRate` (`16000 | 24000 | 48000`), `SpeechStreamEvent` (`speech-start`, `partial`, `speech-end`, `final`), `SpeechStream`, `SpeechStreamRequest`, `SpeechStreamInput`, and `SpeechStreamSpec`. `SpeechProviderInfo` gains optional `streaming?: boolean`, and `SpeechProvider` gains optional `openStream?(input, signal): SpeechStream`. The package also exports `FakeSpeechStreamProvider` from the root entry and `@moonweaveai/orsus-experimental-speech-to-text/fake-stream` for deterministic offline tests.

Previously, `ctx.speechToText` exposed only complete-recording transcription via `resolve()` and `transcribe()`. Existing batch-only providers remain compatible, but calling `resolveStream()` or `openStream()` against a provider that omits `openStream` now fails explicitly. Unloading a provider or disposing `ctx.speechToText` now aborts and awaits async disposal of every live `SpeechStream` before deregistration settles.

The new `@moonweaveai/orsus-experimental-speech-to-text-stream` package registers a local INT8 bilingual Zipformer plus Silero VAD streaming provider (`sherpa-streaming-local`) and an opt-in cloud realtime WebSocket provider (`cloud-realtime-stream`) authenticated solely through `ctx.credentials`.

Anyone implementing custom `SpeechProvider` plugins, consuming `ctx.speechToText` in real-time voice workflows, or deploying low-latency streaming recognition is affected.

## Migration

1. Keep existing batch-only `SpeechProvider` implementations unchanged if streaming is not needed; check `provider.info.streaming === true` before selecting a provider for `ctx.speechToText.resolveStream()` or `openStream()`.
2. To implement streaming on a custom `SpeechProvider`, set `info.streaming: true`, implement `openStream(input, signal): SpeechStream`, honor `signal` cancellation, and release resources cleanly in `[Symbol.asyncDispose]()`.
3. To enable real-time local bilingual and optional cloud streaming recognition, load `@moonweaveai/orsus-experimental-speech-to-text-stream` with an absolute `dataRoot`, call `ctx.speechToText.prepare(localProviderId)` on demand for local models, and configure the credential referenced by `cloudCredentialName` in `ctx.credentials` before opening cloud streams.
4. Confirm the migration by running `./node_modules/.bin/vitest run --maxWorkers=1 packages/experimental/speech-to-text/tests packages/experimental/speech-to-text-stream/tests packages/experimental/api-speech-to-text/tests`.
