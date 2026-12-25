# 06 Performance: fast interaction

"Fast" is a promise the person feels. Every budget below has an owner, a measurement point, a benchmark or diagnostic, and techniques to meet it.

- Budgets marked **gate** become required benchmarks under `benchmarks/` (rules in `benchmarks/AGENTS.md`).
- Budgets marked **diag** become package-local `.perf.ts` diagnostics.
- Budgets marked **accept** are measured in the desktop acceptance run (chapter 09).
- Use the `orsus-speed-up-perf` skill for profiling and benchmark design.

## Contents

- [Why these numbers](#why-these-numbers)
- [Budgets](#budgets)
- [Techniques](#techniques)
- [Benchmarks to add](#benchmarks-to-add)
- [Measuring in the desktop build](#measuring-in-the-desktop-build)

## Why these numbers

- Responses within about 100 ms feel instantaneous, and up to about 1 s keep the person's flow (Nielsen Norman Group, "Response Times: The 3 Important Limits").
- Google's RAIL model asks for input responses within 100 ms and frames within 16 ms.
- INP counts an interaction as good at 200 ms or less.
- Live control needs the person to see the agent react before they finish reaching for the mouse. Pausing on takeover must beat a person's reaction time by a wide margin.

## Budgets

Numbers are p95 on the reference machine (Apple silicon laptop, macOS 15 or later) unless stated otherwise.

**Full screen on this computer**

| Interaction | Budget | Measured from → to | Kind |
|---|---|---|---|
| Shortcut to bar visible | ≤ 100 ms | Key down in the main process → bar window first paint | accept, diag |
| Bar visible to microphone live | ≤ 150 ms | Bar shown → first audio frame in the host | accept |
| Speech to first partial text | ≤ 300 ms | Speech start (VAD) → first partial in the bar | diag |
| End of speech to final text | ≤ 700 ms | VAD speech-end → final transcript | diag |
| Final request to first visible action | ≤ 1.5 s | Final transcript → first overlay cursor move or teach mark | accept |
| Display capture | ≤ 50 ms | Capture request → frame in host memory (one 5K display) | diag |
| Frame encode for the model | ≤ 30 ms | Raw frame → encoded image at the route's size | diag |
| Takeover pause | ≤ 50 ms | Person pointer event in the native monitor → agent dispatch blocked | gate (fake clock in-process) + accept |
| Resume after stillness | 2.5 s ± 100 ms | Last person input → lease back | gate (fake clock) |
| Overlay drawing | 60 fps, no frame over 16 ms | `requestAnimationFrame` deltas while the cursor glides | diag |
| Esc Esc to stopped | ≤ 150 ms | Second Esc → state `finished/stopped` in the bar | accept |
| Review card shown | ≤ 100 ms | Guard returns `ask` → card painted | accept |

**Dock and conversation**

| Interaction | Budget | Measured from → to | Kind |
|---|---|---|---|
| ⇧⌘\ dock open or collapse | ≤ 100 ms | Key → next frame with the new layout | diag (client) |
| Desk switch | ≤ 100 ms to the switched view; ≤ 500 ms to its live first frame | Click → view; click → first VNC or screencast frame | accept |
| Strip thumbnails | ≤ 2 % of one CPU core with four running desks | Host plus renderer CPU while the strip is visible | diag |
| Step row expand with frame | ≤ 100 ms | Click → frame painted (attachment cached) | diag (client) |
| Agent tab live frame | ≤ 150 ms glass to glass | CDP screencast frame → painted in the dock | diag |

**Agent computers**

| Interaction | Budget | Measured from → to | Kind |
|---|---|---|---|
| Wake a sleeping computer | ≤ 3 s | Wake → first live frame | accept |
| First start of a computer (image present) | ≤ 10 s | Give a computer → first live frame | accept |
| First start with image pull | Progress visible within 1 s | Pull start → progress shown | accept |

**Memory**

| Interaction | Budget | Measured from → to | Kind |
|---|---|---|---|
| Recall at turn start, tier 0 embedded | ≤ 300 ms | Tool call → result, 50 k facts | gate |
| Recall at turn start, tier 1 eco | ≤ 800 ms | Same, with local embedding and rerank | diag |
| Retain on the reply path | 0 ms added | Retain is asynchronous; reply latency is unchanged with memory on or off | gate |
| Memory page first content | ≤ 500 ms | Route change → first list rows, 10 k facts | diag (existing `memory-studio.perf.ts`, updated) |
| Memory search as you type | ≤ 150 ms | Keystroke → filtered rows (local filter); engine search shows its own spinner | diag |
| Fact overlay open | ≤ 100 ms | Click → overlay with statement; history loads after | diag |

**Startup**

| Interaction | Budget | Measured from → to | Kind |
|---|---|---|---|
| App start with new windows | ≤ +100 ms | Cold start to primary window with the bar and overlay windows pre-created, compared to without | gate (extend `session-open` or a new `desktop-start` path) |

## Techniques

**Bar and overlay**

- Pre-create the bar and overlay windows hidden at startup and keep them warm, so showing one is a `showInactive()`. Load the bar's bundle once and swap state, never reload.
- Draw the overlay on one canvas, with no DOM nodes per mark. Batch `cua/activity` messages per frame, and interpolate the cursor glide on the renderer side.

**Capture and input**

- Capture through ScreenCaptureKit single-frame calls or a running stream at a low rate (2–4 fps) while working. That keeps a recent frame ready, so a screenshot costs only an encode.
- Encode on a worker thread, and reuse buffers.
- Do the first action from the accessibility tree when possible (tier 1), with no screenshot round trip. Combine look-and-act in one model step when the route supports it.

**Voice and the first step**

- Start speech recognition before the person speaks: open the stream when the bar shows.
- Use a streaming model with VAD endpointing and act on stable partials speculatively (chapter 03): plan with no input dispatch.
- Run the first model call while the final transcript settles. Use prompt caching for the system prompt and tool definitions, and keep the computer-use tool list stable across steps so the cache hits.

**Takeover**

- The native monitor posts person-input events straight to the host's screen session over a dedicated channel, not through the client.
- Pausing is a flag the dispatcher checks before each event. There is no round trip to the model.

**Dock**

- Thumbnails come from the framebuffer at a low rate only while visible, are scaled in the container, and are sent as small JPEGs.
- The live view connects ahead of time for the conversation's own desk.
- Desk switches keep the previous surface alive for 10 s for instant return.

**Agent computers**

- Keep sleeping computers suspended (frozen), not stopped, for fast wake.
- Pre-pull the `env-gui` image when the person turns on the first agent computer.

**Memory**

- Recall in parallel with the first model token stream where the composition allows. Otherwise prefetch at Session open and refresh incrementally per turn.
- Never block the reply on retain.
- Lists are virtualized, with server-side paging.

## Benchmarks to add

Follow `benchmarks/AGENTS.md`:

- one directory per measured user path;
- workers under plain Node against built `lib/`;
- `recordTimings` with a `BenchmarkCase`;
- reviewed source constants;
- no environment overrides;
- an Agent Note recording the workload and calibration.

| Directory | Measures | Notes |
|---|---|---|
| `benchmarks/screen-takeover/` | `screen-session` pause latency and resume timing under a fake native monitor and a busy dispatcher | Pure in-process; no OS permissions |
| `benchmarks/memory-recall-turn/` | Tier 0 embedded recall at turn start with a synthetic 50 k-fact store; reply latency with memory on and off | Synthetic facts from constants; no recorded Sessions |
| `benchmarks/desktop-start/` (or extend `session-open/`) | Startup cost of the pre-created windows | Only if the main-process path is measurable in CI; otherwise make it an acceptance measurement and say so in the note |

Package-local diagnostics (`*.perf.ts`) go next to their owners:

- capture and encode (`computer-use-host-screen`);
- overlay frame times (desktop);
- speech partial latency (`speech-to-text-stream`);
- memory page (`client-ui-knowledge`).

## Measuring in the desktop build

- Add timing marks with `performance.mark` in the renderer and `process.hrtime.bigint()` in main and host, at the points the tables name. Log them to the developer console only when `ORSUS_DESKTOP_TIMINGS=1` is set (a Config value, not a hidden default).
- The acceptance run (chapter 09, step A13) records each budget five times and reports the median and the worst. A budget fails acceptance when the worst exceeds it by more than 20 %, or the median exceeds it at all.
