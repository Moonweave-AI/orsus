---
description: "Full-screen computer-use session Service Definition (ctx.screenSession), state machine, takeover timers, double-Escape stop chord, and fake display provider."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-screen-session

English | [中文](README.zh.md)

## Summary

`ctx.screenSession` owns the full-screen computer-use session state machine on the local computer. It resolves caller requests into frozen specifications from validated configuration, binds each full-screen run to an existing or newly created work Session, logs required `screen/opened` and `screen/closed` Session events, emits root-bus `screen/state` updates for bar and overlay windows, manages pointer and keyboard takeover timers on an injectable clock, enforces the double-Escape stop chord, routes sensitive steps through shared approval ids, and ships a deterministic `FakeDisplayProvider` for keyless tests and snapshots.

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

### When to choose it

Choose this package when a Host composition needs a single owner for full-screen computer-use lifecycle state (`ready`, `teaching`, `working`, `paused`, `review`, `finished`), person takeover detection and auto-resume timing, double-Escape stop handling, orb visibility, and durable Session audit markers for full-screen spans.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-screen-session'
  config:
    defaultSpeed: balanced
    speedProfiles:
      deliberate:
        interStepDelayMs: 600
        verifyCadence: every-step
      balanced:
        interStepDelayMs: 250
        verifyCadence: commit-and-every-third
      fast:
        interStepDelayMs: 0
        verifyCadence: change-or-commit
    takeover:
      thresholdPx: 40
      resumeAfterMs: 2500
    stopChordMs: 1000
    defaultAgent: default
    computerUseProvider: computer-use-host-screen
```

| Field | Default | Meaning |
|---|---|---|
| `defaultSpeed` | `'balanced'` | Speed preset filled by `resolve()` when the request omits `speed`. |
| `speedProfiles.deliberate` | `{ interStepDelayMs: 600, verifyCadence: 'every-step' }` | Pacing delay and verification cadence for the `deliberate` preset. |
| `speedProfiles.balanced` | `{ interStepDelayMs: 250, verifyCadence: 'commit-and-every-third' }` | Pacing delay and verification cadence for the `balanced` preset. |
| `speedProfiles.fast` | `{ interStepDelayMs: 0, verifyCadence: 'change-or-commit' }` | Pacing delay and verification cadence for the `fast` preset. |
| `takeover.thresholdPx` | `40` | Accumulated pointer travel in logical pixels required to pause the agent. |
| `takeover.resumeAfterMs` | `2500` | Milliseconds of stillness after person input before control returns unless pinned. |
| `stopChordMs` | `1000` | Milliseconds within which a second Escape press stops an active `working` run. |
| `defaultAgent` | `'default'` | Resident identifier filled by `resolve()` when the request omits `agent`. |
| `computerUseProvider` | `'computer-use-host-screen'` | Computer-use provider name bound in resolved full-screen specifications. |

The plugin requires `sessions`. Unknown keys, non-finite thresholds, out-of-range delays, and blank strings fail at load.

### Using the service

`ctx.screenSession` exposes `ScreenSessionService`:

| Method | Purpose |
|---|---|
| `registerDisplayProvider(provider)` / `displayProvider()` | Registers a `ScreenDisplayProvider` until its disposer runs, or reads the active display provider. |
| `resolve(request)` / `resolveWithModelCheck(request, signal?)` | Resolves defaults explicitly into a frozen `ScreenSessionSpec`; fails loudly on missing display, unknown Session, or a model route lacking image input. |
| `open(spec, actor)` | Binds to an existing Session or creates a new work Session, logs `screen/opened`, emits `screen/state`, and returns a `ScreenSessionHandle` carrying an `AbortSignal`. |
| `get(id)` / `list()` | Reads immutable snapshots of open full-screen sessions. |
| `startTeaching(id, marks)` / `startWorking(id, step?)` / `updateStep(id, step)` | Advances between `ready`, `teaching`, and `working` states and updates overlay captions. |
| `markInputDispatched(id, input)` / `markInputVerified(id)` | Tracks an unverified input action so an intervening stop reports that the input may have arrived and nothing is retried. |
| `personInput(id, input)` / `pin(id, pinned)` / `waitUntilNotPaused(id, signal?)` | Pauses on pointer travel crossing `thresholdPx` or any key or button press, manages the `resumeAfterMs` stillness timer and manual pinning, and lets agent dispatches await return of control. |
| `escPress(id, actor?)` | Arms the single-Escape hint within `stopChordMs` on the first press, stops on the second press within the window, resets after expiry, and never decides or cancels an active `review`. |
| `enterReview(id, approval)` / `resolveReview(id, approval, outcome, options?)` | Binds the `review` state to one shared `ApprovalId` resolved by both the screen bar card and Inbox. |
| `setHidden(id, hidden)` | Toggles orb collapse without changing state or cancelling timers. |
| `finish(id, outcome, summary?)` / `stop(id, actor, reason)` / `close(id)` | Terminates the screen session, aborts its `AbortController` on stop, logs `screen/closed` once, and releases timers and listeners. |

<a id="understand-the-implementation"></a>
## Understand the implementation

**Request and specification split.** Every default (`agent`, `display`, `speed`, `takeover`, `stopChordMs`, `computerUseProvider`) is resolved explicitly in `resolve()` from validated `Config` and the active `ScreenDisplayProvider`. `open()` consumes the frozen `ScreenSessionSpec` with no hidden defaults. Model routes declaring `inputModalities` without `'image'` are refused with `SCREEN_MODEL_NO_IMAGE_INPUT` naming `Settings › Models`.

**State machine and timers.** All pause stillness timers and double-Escape chord timers run on one injectable `Clock` (`systemClock` in production, `createFakeClock` via `createScreenSessionPlugin()` in tests). While `working`, pointer deltas accumulate via Euclidean distance until reaching `takeover.thresholdPx`, while pointer button presses and key presses pause immediately. Further input while unpinned resets `takeover.resumeAfterMs`. Pinning cancels the timer until unpinned. On stop during an unverified input, `screen/closed` and the `finished` state record an explicit notice stating that input may have arrived and nothing is retried.

**Events and disposal.** `screen/opened` and `screen/closed` augment `SessionEventMap` as required-on-read events so readers never silently drop full-screen boundaries. `screen/state` is emitted on the root Cordis bus with listener exception containment and is never written to the Session log. On plugin disposal, `ctx.screenSession` withdraws before `dispose()` closes every active session, logs `screen/closed` for any still-open span, rejects pending pause waiters, and clears every timer.

<a id="further-exploration"></a>
## Further Exploration

- [Computer use registry](../../computer-use/computer-use/README.md) — target-aware multi-provider registry coordinating `host` and `isolated` computer-use providers.
- [User approval](../../interaction/user-approval/README.md) — approval lifecycle and `ApprovalRequestId` identifiers shared with the `review` state.

<a id="model-experience"></a>
## Model Experience

### Screen session lifecycle events

#### What the model sees

`ctx.screenSession` registers no prompt sections or model tools directly. Its durable `screen/opened` and `screen/closed` Session events remain in the Session log outside the message surface so transcript presenters, SDK consumers, and downstream context providers can reconstruct every full-screen span.

#### Token effect

The service adds zero tokens directly to model requests.

#### KV Cache effect

The service does not mutate system prompts or cached request prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Native display drivers ship in separate packages.** This package provides the `ScreenDisplayProvider` interface and deterministic `FakeDisplayProvider`; platform capture and native input drivers (`computer-use-host-screen`) attach through `registerDisplayProvider()`.
- **Desktop bar and overlay windows live in the desktop shell.** Root-bus `screen/state` events carry the state and orb visibility flag consumed by `apps/desktop` and `client-ui-screen-bar` in later work packages.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
