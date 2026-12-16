---
description: "Floating full-screen control bar, review card, first-use permissions sheet, and streaming voice UI for computer use on this computer."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-screen-bar

English | [中文](README.zh.md)

## Summary

This experimental dual-face package provides the floating 560 px full-screen control bar (`ScreenBar`, `ScreenBarApp`), attached `<= 360 px` review card (`ReviewCard`), first-use permissions sheet (`FirstUseSheet`), and Skydive-grade streaming voice pipeline (`ScreenBarVoiceCapture`, `SpeculativeVoiceController`, `ScreenVoiceStreamBridge`). All product copy lives in typed English and Chinese dictionaries (`locales.ts`), styling consumes canonical `--dsw-*` theme tokens, and binary `OAF1` frames stream 16 kHz 20 ms PCM audio into Host `ctx.speechToText.openStream`.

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

Mount `mountScreenBarApp` inside the dedicated Electron `orsus-app://screen-bar/` window, where `window.orsusScreenBar` supplies state snapshots, commands, live OS permission probes, first-use onboarding state, and binary audio framing without loading the primary client store. The bar renders `ready`, `teaching`, `working`, `paused`, `review`, `finished`, and collapsed orb modes while preserving focus discipline: it never steals focus from the user's active desktop app during `working`, `paused`, or `finished`, and `Escape` never approves or denies a pending review. Dragging the grip handle snaps the pill to top-left, top-center, or top-right using CSS transforms. Call `createScreenBarPreferencesStore().showFirstUseAgain()` from Settings or the bar help button to reopen the first-use onboarding and live permissions sheet.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The Host face (`src/index.ts`, `tsconfig.host.json`) exports validated Schemastery configuration (`resolveScreenBarConfig`), the binary `OAF1` codec (`oaf1.ts`), and `ScreenVoiceStreamBridge`, which decodes `OAF1` frames and pipes mono PCM-16 samples into `ctx.speechToText.openStream` while forwarding provider location (`host-local` vs `cloud`) and incremental transcript events. The Client face (`src/client/index.ts`, `tsconfig.client.json`) registers the `screen-bar` locale namespace and provides `Pcm20msFramer` / `ScreenBarVoiceCapture` (`AudioWorklet` -> `MessagePort` transfer + 30 Hz RMS waveform), `SpeculativeVoiceController` (600 ms stable-partial speculative start with clean cancellation, mid-run steering, and `⌘D` push-to-talk/toggle), and pure React presentation components styled exclusively via `--dsw-*` CSS tokens.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Full-screen computer-use session](../screen-session/README.md)

-----

<a id="model-experience"></a>
## Model Experience

None, as this UI and audio-transport package registers no model-facing input directly; submitted prompts and steering text pass through the bound Session as ordinary user messages.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Standalone Electron bar bundle staging into `serveScreenBarDocument({ bundleDir })` and desktop profile registration require host desktop build wiring.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
