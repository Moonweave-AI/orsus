---
description: "Ultra-lightweight local Zipformer+Silero and opt-in cloud realtime streaming speech providers."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-speech-to-text-stream

English | [中文](README.zh.md)

## Summary

The local stream uses Zipformer for partial text. With the verified SenseVoice model installed, it decodes each completed utterance again for the final text. Without that model, the streaming result is final.

This package registers two real-time streaming providers on `ctx.speechToText`: a fast local bilingual Chinese-English streaming Zipformer transducer paired with Silero VAD (`sherpa-streaming-local`), and an opt-in cloud realtime WebSocket provider (`cloud-realtime-stream`) that reads API keys solely through `ctx.credentials`. Activation inspects disk caches only and performs zero downloads, model loads, or outbound network connections.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Supply an absolute `dataRoot` (such as `$ORSUS_HOME/models/speech`). Plugin activation inspects cached model files without creating directories, downloading weights, or initializing ONNX Runtime. Intact verified caches enter `standby` immediately and wake on the first stream or explicit `prepare()`. Missing or corrupted managed files enter `unprepared` until `ctx.speechToText.prepare(localProviderId)` downloads and verifies them.

Local recognition uses greedy decoding by default (`decoderPaths: 1`). Values from 2 to 8 enable modified beam search and can increase latency. New installations pair the INT8 encoder with the FP32 decoder and joiner. Complete INT8 caches remain usable offline until either new file appears. Preparation verifies the pair together and reuses the encoder and vocabulary. Removing managed models clears both pairs.

`runtime/manifest.json` pins exact file sizes and SHA-256 digests for `sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20` weights and vocabulary and `silero_vad.onnx`. Downloads support origin probing across `modelOrigins`, manual single-origin selection without fallback, resumable `.part` transfers using HTTP `Range` requests, cancellation, integrity rejection, and full managed cache removal through `removeModels()`.

Only successful opens count against `maxLocalStreams`. A failed native initialization leaves the slot available for retry. Finishing, aborting or disposing a stream releases its slot once.

The opt-in cloud provider (`enableCloudProvider: true`) registers under `cloudProviderId` without making network requests. Opening a cloud stream resolves `cloudCredentialName` per operation via `ctx.credentials` and fails closed when `ctx.credentials` or the credential is absent. Audio frames remain strictly in memory and are never written to disk.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

`resolveConfig()` validates every path, URL protocol, credential reference name, and operational threshold before registration. `PcmResampler` performs phase-continuous linear resampling across `16000`, `24000`, and `48000` Hz mono PCM-16 frames with zero copy when source and target rates match.

`VadSpeechStream` implements an explicit four-state VAD and endpointing machine (`idle`, `onset`, `speaking`, `trailing-silence`). Voice activity must persist for at least `minSpeechDurationMs` before `speech-start` is emitted, filtering transient clicks. Monotonic `partial` updates emit immediately on first decoded text and thereafter at intervals of at least `partialEmitIntervalMs`. Continuous silence of `endpointSilenceMs` (default `600` ms), `maxSpeechDurationMs`, or `finish()` emits `speech-end` followed by `final` with exact audio `startMs` and `endMs` timestamps. Both providers also implement batch `transcribe()` over the same in-memory streaming pipeline.

Silero evaluates individual 32 ms windows. The stream applies the onset and silence durations once. Each utterance gets a new decoder stream, up to 320 ms of preceding audio held in memory, and silent context at both ends. Decoder padding does not extend the reported speech timestamps.

`LocalStreamingSpeechProvider` loads `sherpa-onnx-node` (`OnlineRecognizer` and 512-sample windowed Silero `Vad`) lazily only after verified files exist on disk, and accepts an injectable `StreamingRecognizerBackend` for deterministic offline testing. `CloudRealtimeSpeechProvider` resamples incoming PCM-16 frames to 24 kHz, streams `input_audio_buffer.append` messages over WebSocket, validates server events with Zod, and bounds close and idle teardown using configured timeouts.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Voice input subsystem](../../../docs/subsystems/voice-input.md)

-----

<a id="model-experience"></a>
## Model Experience

None, as streaming audio frames, model preparation, and recognition results remain outside Agent model requests until an ordinary consumer submits text.

#### KV Cache effect

No direct effect; ordinary submission owns any message content added to a Session.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Local streaming runs on CPU through `sherpa-onnx-node` on supported macOS, Linux glibc, and Windows x64 targets and covers Chinese, English, and automatic bilingual detection (about 210 MB including Silero VAD). Cloud realtime streaming requires an active WebSocket endpoint compatible with the configured realtime transcription protocol and a credential stored in `ctx.credentials`.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
