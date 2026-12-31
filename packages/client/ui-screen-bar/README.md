---
description: "Floating full-screen control bar, review card, first-use permissions sheet, and streaming voice UI for computer use on this computer."
kind: "package-reference"
---

# @moonweaveai/orsus-client-ui-screen-bar

English | [中文](README.zh.md)

## Summary

The floating bar receives the Desktop language with the session state. Changing the language preserves the voice connection and any pending review. This dual-face client package provides the floating 390 px full-screen control bar (`ScreenBar`, `ScreenBarApp`), attached `<= 360 px` review card (`ReviewCard`), first-use permissions sheet (`FirstUseSheet`), and streaming voice pipeline (`ScreenBarVoiceCapture`, `SpeculativeVoiceController`, `ScreenVoiceStreamBridge`). All product copy lives in typed English and Chinese dictionaries (`locales.ts`), styling consumes canonical `--dsw-*` theme tokens, and binary `OAF1` frames stream 16 kHz 20 ms PCM audio into Host `ctx.speechToText.openStream`.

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

The standard first-use sheet shows each permission beside its purpose. Narrow windows put the purpose below the permission. The content scrolls independently of the actions. Closing the sheet or choosing Not now returns to the workspace without starting voice capture. Setup appears again on the next open.

AudioWorklet supplies PCM frames to the renderer. A sink that directly accepts a MessagePort can use a dedicated channel. The isolated Desktop preload exposes the binary frame sender only.

At turn end the Host releases control and leaves the result open. The next task reuses the same work Session. After dismissal, reopening the bar can resume its own Session while that object remains live in the Host. A stopped or replaced task cannot finish its successor.

Mount `mountScreenBarApp` inside the dedicated Electron `orsus-app://screen-bar/` window, where `window.orsusScreenBar` supplies state snapshots, commands, live OS permission probes, first-use onboarding state, and binary audio framing without loading the primary client store. The bar renders `ready`, `teaching`, `working`, `paused`, `review`, `finished`, and collapsed icon modes while preserving focus discipline: it never steals focus from the user's active desktop app during `working`, `paused`, or `finished`, and `Escape` never approves or denies a pending review. Dragging the grip handle snaps the pill to top-left, top-center, or top-right using CSS transforms. Call `createScreenBarPreferencesStore().showFirstUseAgain()` from Settings or the bar help button to reopen the first-use onboarding and live permissions sheet.

During a task, hiding the bar keeps the compact icon visible. The renderer draws the icon whenever the snapshot reports `docked`, which the Desktop window also sets while the pointer is away from the bar. Clicking an icon that rests only because the pointer is away, or pressing the toggle shortcut, asks the window to open it without a Host command; otherwise the renderer sends a single hide or show command for each user action. The renderer reports expanded progress, a finished result, a draft, a focused input, a drag, or interim speech through `setDockHold`, and interim speech opens a resting icon. Applying a window update never requests another resize. Expanding a completed task leaves it completed.

The bar holds the avatar grip, the instruction field, a disclosure, and Stop, microphone, pause or send, and Return to Orsus buttons. Clicking the grip collapses the bar to its icon, and dragging it moves the bar. Progress opens automatically while working or paused. The disclosure toggles progress or the pending review. Collapsing a review disables decision shortcuts and preserves the target for comparison when reopened. The grip animates the latest operation unless reduced motion is enabled. Pause is disabled, with the reason as its tooltip, during a review and while Orsus explains, where the Host pauses nothing.

While the agent works or is paused, the caption shows the task and two rows under the pill show the agent's latest progress and latest computer operation. The Host uses only visible assistant text for progress and the completed task summary, and keeps its last `liveTextMaxChars` characters (default 280, range 40–2000). It takes the operation from `cua/activity`. A new turn clears both. A finished, ready, or closed task drops them. On macOS the bar is a panel window, so it stays in front of other apps' full-screen Spaces. Opening the conversation or the Orsus window does not hide a running task's bar. The answer is written into a card below the pill as the agent produces it and stays there after the task, scrolled to its newest line. The pill keeps its place and size, and the bar stays on screen until the person closes it.

Hide task details or minimize the bar without stopping work. Reopen progress to scroll through **Earlier steps**, newest first. The bar keeps up to 64 recent public updates in memory for the current task, including the latest progress and operation. Earlier entries contain visible assistant text and operation types only. The list clears when a new turn starts, the task or session changes, or the task finishes or closes.

The Host binds a Session Controller agent to the selected display. Typed prompts and final transcripts start a turn or steer a running turn across `ready`, `teaching`, `working`, `paused`, `review`, and `finished` states; voice never approves or declines a review. Configured whole-utterance `stopWords` (`停`, `停下`, `停一下`, `停止`, `暂停`, `等等`, `等一下`, `等一等`, `stop`, `wait`, `pause`, `hold on` by default) pause input immediately from a partial transcript during `working` or unpinned `paused`. Every approval and user question of the bound Session and its delegated sub-agents queues in FIFO order (`1 of N`) in the single-scroll `<= 360 px` review card (`Allow once`, `Decline`, and `…` for standing scopes, takeover, and opening Orsus), and answering in either the bar or the Orsus window withdraws the other immediately. When a turn starts or continues from the Orsus window, the bound bar enters `working` automatically. Stop cancels the turn. When the Host cannot confirm delivery, its error carries the instruction: the bar says so and puts the text back in the field, or shows it on a finished task until a new task brings the field back. Check the conversation before retrying.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The Host face (`src/index.ts`, `tsconfig.host.json`) exports validated Schemastery configuration (`resolveScreenBarConfig`, including `stopWords` and `speechProviderId`), localized plain-language review card formatting (`review-copy.ts`), whole-utterance stop-word matching (`stop-words.ts`), the binary `OAF1` codec (`oaf1.ts`), `DesktopScreenHostBridge` (streaming `ctx.speechToText.follow()` readiness, auto-loading `standby` models when the bar opens, holding `attachWait` claims on timed questions, queuing parent and sub-agent approvals and questions, and reporting `continueNow` / `askAgain` post-approval recovery notices), and `ScreenVoiceStreamBridge` (deduplicating stream-open errors per `streamId`). The Client face (`src/client/index.ts`, `tsconfig.client.json`) registers the `screen-bar` locale namespace and provides `Pcm20msFramer` / `ScreenBarVoiceCapture` (`AudioWorklet` -> `MessagePort` transfer, saved `audioDeviceId` selection with default-device fallback, and 30 Hz RMS waveform), `resolveMicStatus` (`mic-status.ts`, pairing each speech-model, permission, or device block with one sentence and one corrective button), `SpeculativeVoiceController`, and React presentation components styled exclusively via `--dsw-*` CSS tokens.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Full-screen computer-use session](../../experimental/screen-session/README.md)

-----

<a id="model-experience"></a>
## Model Experience

None, as this UI and audio-transport package registers no model-facing input directly; submitted prompts and steering text pass through the bound Session as ordinary user messages.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- When the bar cannot do what was asked it shows one sentence, one action and the technical text behind "Details", from the table in `src/notices.ts`. While screen control or the Host is still starting it says so and goes on by itself; `screenReadyWaitMs` (default 30000) bounds that wait. `agentReadyWaitMs` (default 20000) bounds how long the agent for this computer may take to get ready, and a Host that never starts is reported after a minute. Only a missing macOS permission is called a permission.
- Screen control requires a registered display provider. Voice input also requires a streaming speech provider and microphone access.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
