---
description: "Full-screen computer-use session Service Definition (ctx.screenSession), teach-vs-do lifecycle and mark timers, takeover timers, double-Escape stop chord, global preferences, and fake display provider."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-screen-session

English | [中文](README.zh.md)

## Summary

`ctx.screenSession` owns the full-screen computer-use session state machine on the local computer. It resolves caller requests into frozen specifications from validated configuration, binds each full-screen run to an existing or newly created work Session, logs required `screen/opened` and `screen/closed` Session events, emits root-bus `screen/state` updates for bar and overlay windows, manages teach-vs-do guidance and configurable teaching-mark lifetimes, transitions `"Do it, and …"` follow-ups from `teaching` to `working`, stores global pinned user preferences in `ctx.memoryEngine` and recalls them into logged session context on open, manages pointer and keyboard takeover timers on an injectable clock, enforces the double-Escape stop chord, routes sensitive steps through shared approval ids, and ships a deterministic `FakeDisplayProvider` for keyless tests and snapshots.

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

Choose this package when a Host composition needs a single owner for full-screen computer-use lifecycle state (`ready`, `teaching`, `working`, `paused`, `review`, `finished`), teach-vs-do first-step guidance and expiring `cua.annotate` callout marks, global pinned user preferences backed by `ctx.memoryEngine`, person takeover detection and auto-resume timing, double-Escape stop handling, orb visibility, and durable Session audit markers for full-screen spans.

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
    teachMarkLifetimeMs: 20000
    preferences:
      scopeId: default
      maxFacts: 32
      includeProfileSummary: true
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
| `teachMarkLifetimeMs` | `20000` | Milliseconds before active `cua.annotate` teaching marks automatically expire and clear from the overlay. |
| `preferences.scopeId` | `'default'` | Global memory scope id queried and written by the screen-session preferences CRUD API. |
| `preferences.maxFacts` | `32` | Maximum active global preference facts recalled into logged session context when a screen session opens. |
| `preferences.includeProfileSummary` | `true` | Whether `listPreferences()` and session-open recall include the compact preference list in model-visible runtime context. |
| `defaultAgent` | `'default'` | Resident identifier filled by `resolve()` when the request omits `agent`. |
| `computerUseProvider` | `'computer-use-host-screen'` | Computer-use provider name bound in resolved full-screen specifications. |

The plugin requires `sessions` and integrates optionally with `systemPrompt` and `memoryEngine`. Unknown keys, non-finite thresholds, out-of-range delays, and blank strings fail at load.

### Using the service

`ctx.screenSession` exposes `ScreenSessionService`:

| Method | Purpose |
|---|---|
| `registerDisplayProvider(provider)` / `displayProvider()` | Registers a `ScreenDisplayProvider` until its disposer runs, or reads the active display provider. |
| `resolve(request)` / `resolveWithModelCheck(request, signal?)` | Resolves defaults explicitly into a frozen `ScreenSessionSpec`; fails loudly on missing display, unknown Session, or a model route lacking image input. |
| `open(spec, actor)` | Binds to an existing Session or creates a new work Session, recalls global preferences from `ctx.memoryEngine`, logs `screen/opened`, emits `screen/state`, and returns a `ScreenSessionHandle` carrying an `AbortSignal`. |
| `get(id)` / `list()` | Reads immutable snapshots of open full-screen sessions, including active teaching marks, expiry timestamp, and recalled preferences. |
| `startTeaching(id, marks)` / `refreshTeachingMarks(id, marks)` / `clearTeachingMarks(id)` | Enters or refreshes `teaching` marks on the overlay with an automatic `teachMarkLifetimeMs` expiry timer, or clears active marks immediately. |
| `continueFromTeaching(id, options?)` | Transitions `teaching` to `working` on a `"Do it, and …"` follow-up, clearing active teaching marks and returning the prior marks as reusable initial targets. |
| `startWorking(id, step?)` / `updateStep(id, step)` | Advances into `working`, clears stale teaching marks, and updates overlay captions. |
| `markInputDispatched(id, input)` / `markInputVerified(id)` | Tracks an unverified input action so an intervening stop reports that the input may have arrived and nothing is retried. |
| `personInput(id, input)` / `pin(id, pinned)` / `waitUntilNotPaused(id, signal?)` | Pauses on pointer travel crossing `thresholdPx` or any key or button press, manages the `resumeAfterMs` stillness timer and manual pinning, and lets agent dispatches await return of control. |
| `escPress(id, actor?)` | Arms the single-Escape hint within `stopChordMs` on the first press, stops on the second press within the window, resets after expiry, and never decides or cancels an active `review`. |
| `enterReview(id, approval)` / `resolveReview(id, approval, outcome, options?)` | Binds the `review` state to one shared `ApprovalId` resolved by both the screen bar card and Inbox. |
| `setHidden(id, hidden)` | Toggles orb collapse without changing state or cancelling timers. |
| `finish(id, outcome, summary?)` / `stop(id, actor, reason)` / `close(id)` | Terminates the screen session, aborts its `AbortController` on stop, clears active overlay marks, logs `screen/closed` once, and releases timers and listeners. |
| `listPreferences(options?)` / `addPreference(options)` / `updatePreference(options)` / `removePreference(options)` / `clearPreferences(options?)` | Lists, adds, supersedes, deletes, or clears global pinned preferences ("How you like things done") in `ctx.memoryEngine`; edits supersede the prior fact without in-place mutation, and removals run `forgetWithClosure` returning deletion receipts. |

<a id="understand-the-implementation"></a>
## Understand the implementation

**Request and specification split.** Every default (`agent`, `display`, `speed`, `takeover`, `stopChordMs`, `computerUseProvider`) is resolved explicitly in `resolve()` from validated `Config` and the active `ScreenDisplayProvider`. `open()` consumes the frozen `ScreenSessionSpec` with no hidden defaults. Model routes declaring `inputModalities` without `'image'` are refused with `SCREEN_MODEL_NO_IMAGE_INPUT` naming `Settings › Models`.

**State machine, teach-vs-do, and timers.** All pause stillness timers, double-Escape chord timers, and `teachMarkLifetimeMs` mark-expiry timers run on one injectable `Clock` (`systemClock` in production, `createFakeClock` via `createScreenSessionPlugin()` in tests). Teaching marks drawn via `startTeaching()`, `refreshTeachingMarks()`, or `cua/activity` `annotate` events sync to `displayProvider().annotate()` and automatically clear after `teachMarkLifetimeMs`, on `clearTeachingMarks()`, on step updates, on `continueFromTeaching()` (`teaching` -> `working`), or on session exit. While `working`, pointer deltas accumulate via Euclidean distance until reaching `takeover.thresholdPx`, while pointer button presses and key presses pause immediately. Further input while unpinned resets `takeover.resumeAfterMs`. Pinning cancels the timer until unpinned. On stop during an unverified input, `screen/closed` and the `finished` state record an explicit notice stating that input may have arrived and nothing is retried.

**Global pinned preferences.** Preferences CRUD (`listPreferences`, `addPreference`, `updatePreference`, `removePreference`, `clearPreferences`) stores each preference in `ctx.memoryEngine` as a global pinned fact (`layer: 'global'`, `pinned: true`, tagged `screen-session:preference`) and fails with typed `SCREEN_MEMORY_UNAVAILABLE` if `ctx.memoryEngine` is not mounted. `updatePreference()` calls `resolveConflict(..., { resolution: 'supersede_with_statement' })` so prior versions stay in temporal history rather than mutating in place, and fails with `SCREEN_PREFERENCE_NOT_FOUND` for unknown ids. `removePreference()` and `clearPreferences()` call `forgetWithClosure()` targeting only the selected preference fact ids (leaving unrelated global memories intact) and return structured deletion receipts. Whenever a screen session opens, active preferences are recalled into the session snapshot and exposed through `screen-session:preferences` runtime context; mutations refresh open sessions automatically.

**Events and disposal.** `screen/opened` and `screen/closed` augment `SessionEventMap` as required-on-read events so readers never silently drop full-screen boundaries. `screen/state` is emitted on the root Cordis bus with listener exception containment and is never written to the Session log. On plugin disposal, `ctx.screenSession` withdraws before `dispose()` closes every active session, logs `screen/closed` for any still-open span, rejects pending pause waiters, and clears every timer.

<a id="further-exploration"></a>
## Further Exploration

- [Computer use registry](../../computer-use/computer-use/README.md) — target-aware multi-provider registry coordinating `host` and `isolated` computer-use providers.
- [User approval](../../interaction/user-approval/README.md) — approval lifecycle and `ApprovalRequestId` identifiers shared with the `review` state.
- [Memory engine](../memory/README.md) — bitemporal fact store (`ctx.memoryEngine`) providing global pinned preference retention, superseding conflict resolution, and `forgetWithClosure` deletion receipts.

<a id="model-experience"></a>
## Model Experience

### Screen session lifecycle, teach-vs-do prompt, and logged runtime context

#### What the model sees

`ctx.screenSession` registers one system-prompt section (`screen-session:teach-or-do`) and two logged runtime-context sections (`screen-session:preferences` and `screen-session:takeover-notice`) when `ctx.systemPrompt` is available. The `screen-session:teach-or-do` section guides the model to classify each full-screen request from context as `teach` (screenshot + `cua` `annotate` numbered marks with zero OS input) or `do` (direct `cua` execution, reusing prior annotated targets on `"Do it, and …"` follow-ups). The `screen-session:preferences` section injects the active global pinned preferences recalled on session open into the logged runtime-context snapshot on Turn 1, and `screen-session:takeover-notice` logs any person takeover notice. Durable `screen/opened` and `screen/closed` Session events remain in the Session log outside the message surface.

#### Token effect

When a bound screen session opens in `ready` or `teaching`, `screen-session:teach-or-do` adds approximately 180 tokens to the system prompt. Active global preferences recalled into `screen-session:preferences` add roughly 10–25 tokens per preference (capped by `preferences.maxFacts`, zero tokens when no preferences exist). Conversations without an active screen session incur zero prompt or context tokens.

#### KV Cache effect

`screen-session:teach-or-do` latches on the first prompt assembly for an eligible screen session so the system prompt prefix stays byte-identical across `ready`, `teaching`, and `"Do it, and …"` `working` turns with zero KV-cache invalidation. Preferences and takeover notices flow through logged runtime-context snapshots rather than mutating the system prompt.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Native display drivers ship in separate packages.** This package provides the `ScreenDisplayProvider` interface and deterministic `FakeDisplayProvider`; platform capture and native input drivers (`computer-use-host-screen`) attach through `registerDisplayProvider()`.
- **Desktop bar and overlay windows live in the desktop shell.** Root-bus `screen/state` events carry the state, active teaching marks, expiry timestamp, and orb visibility flag consumed by `apps/desktop` and `client-ui-screen-bar`.
- **Global preferences require `ctx.memoryEngine`.** Preference CRUD methods fail with `SCREEN_MEMORY_UNAVAILABLE` when no memory engine is mounted, while screen-session open degrades gracefully with an empty preference list and `preferencesContextDegraded: true`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
