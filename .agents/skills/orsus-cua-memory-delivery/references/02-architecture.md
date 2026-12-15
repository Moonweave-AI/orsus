# 02 Target architecture

This chapter fixes the shape of the system: processes, services, events, new packages, and where each lab concept lands. Chapters 03 and 04 give the work in detail.

## Contents

- [Processes](#processes)
- [Services and seams](#services-and-seams)
- [New packages and modules](#new-packages-and-modules)
- [Service Definition sketches](#service-definition-sketches)
- [Events](#events)
- [Flow: full screen on this computer](#flow-full-screen-on-this-computer)
- [Flow: the agent's browser tab](#flow-the-agents-browser-tab)
- [Flow: the agent's own computer](#flow-the-agents-own-computer)
- [Flow: memory in every turn](#flow-memory-in-every-turn)
- [Design Lab to product mapping](#design-lab-to-product-mapping)
- [Architecture rules to re-read](#architecture-rules-to-re-read)

## Processes

```text
┌──────────────────────── Orsus desktop (Electron) ─────────────────────────┐
│ main process (apps/desktop/src)                                           │
│   global shortcuts · tray/menu bar item · permission checks               │
│   windows: primary · screen bar (top center) · screen overlay (per display│
│            click-through) · agent browser tabs (WebContentsView,          │
│            partition persist:agent-<resident>)                            │
│   webContents.debugger ─► CDP relay                                       │
│        │ host-protocol (IPC)                 │ preload IPC                │
│ host process (apps/desktop-host + Cordis plugins)   renderer(s): client UI│
│   ctx.screenSession · ctx.computerUse · cua tool · user-approval ·        │
│   human-inbox · autonomy · ctx.environments · ctx.browserUse ·            │
│   ctx.speechToText · ctx.memory / ctx.memoryEngine · Session log          │
│        │ stdio / socket                                                   │
│ native helpers: cua-macos (Swift) · Windows helper · Linux X11/portal     │
│   display capture (Orsus windows excluded) · input · AX/UIA/AT-SPI ·      │
│   person-input monitor                                                    │
└───────────────────────────────────────────────────────────────────────────┘
          │ Docker Engine API socket (Colima / Docker Desktop / Podman)
┌──────── agent computers: one container per agent (env-gui image) ─────────┐
│ Xvfb + Xfce + x11vnc · Chromium (agent profile) · AT-SPI · xdotool ·      │
│ remote helper · egress proxy and credential gateway (host side)           │
└───────────────────────────────────────────────────────────────────────────┘
```

Rules:

- The main process owns OS integration only: shortcuts, windows, permissions, and the CDP relay. Agent logic, state machines, approvals and logging live in host-process plugins.
- The host process talks to native helpers over the helper protocol that `cua-macos` already uses. No agent logic runs in a native helper.
- Renderers receive state through existing client remotes or a narrow preload API. They never talk to helpers directly.

## Services and seams

| Need | Seam to extend | Do not |
|---|---|---|
| Acting on a screen | `ctx.computerUse` providers and the `cua` tool | Add a second model tool family for the same actions |
| Full-screen session state (ready, teaching, working, paused, review, done) | New Service Definition `ctx.screenSession` | Put state machines in Electron main or in React |
| Human takeover | `experimental/environment/src/input-lease.ts` semantics, generalized to the host target | Write a second lease model |
| Sensitive steps | `packages/interaction/user-approval` → `experimental/human-inbox` item, gated by `experimental/autonomy` | Build a separate approval UI or store |
| Agent computers | `ctx.environments`, `environment-docker`, `env-gui`, `computer-use-env`, resident charter `environment` section | Invent "desks" as a separate entity in storage |
| Browser in a tab | `ctx.browserUse` provider contract and the `browser-use-env` CDP gateway pattern | Turn on Chromium's global remote debugging port |
| Voice | `ctx.speechToText` Service Definition, extended with streaming | Call a cloud API from the renderer |
| Memory | `ctx.memoryEngine` (`OrsusMemoryEngineService`), `ctx.memory`, `tool-memory` | Keep a second memory store anywhere |
| Steering mid-run | Agent-loop steering (logged) | Change `agent-loop` without updating `docs/architecture.md` |

## New packages and modules

All new packages are experimental (`packages/experimental/<name>`, published as `@moonweaveai/orsus-experimental-<name>`), each with the README triplet (`README.md`, `README.zh.md`, `README.i18n.yaml`), a `cordis` entry, tests, and a row in `org-system-profile/cordis.patch.yml`.

| Package or module | Role | Kind |
|---|---|---|
| `experimental/screen-session` | Service Definition and default provider for `ctx.screenSession`. Holds the full-screen state machine: binding to a work Session, takeover timers, double-Esc, hide/show, review routing, finish, and the session events. | Capability seam (definition + provider + consumers) |
| `experimental/computer-use-host-screen` | `ctx.computerUse` provider with scope `host` and capability `fullDisplay`. Drives display capture with Orsus windows excluded, input at three tiers, the person-input monitor, and `annotate`. Delegates to native drivers per OS. | Provider |
| `experimental/computer-use-guard` | Sensitive-step classification and the never-operate rules. It listens on a new `cua/before-action` waterfall and raises approvals. | Plugin |
| `experimental/speech-to-text-stream` | Streaming providers for `ctx.speechToText.openStream`: local (sherpa-onnx with Silero VAD) and an opt-in cloud provider | Providers |
| `experimental/browser-use-electron-tab` | `ctx.browserUse` provider for agent tabs inside Orsus: a partition per resident, CDP relayed from Electron through a loopback endpoint with a per-session token | Provider |
| `experimental/client-ui-screen-bar` | React UI for the bar, the review card under it, the first-use sheet and the orb, loaded into the bar window | Client package |
| `experimental/client-ui-environment-view` (existing) | Becomes the dock: chip, docked panel, expanded view, desktop strip, desk lifecycle menus | Existing client package |
| `apps/desktop/src/screen-bar-window.ts` | Pre-created, hidden, frameless, transparent, always-on-top bar window at top center, with content protection | Desktop module |
| `apps/desktop/src/screen-overlay-window.ts` | One click-through, transparent, full-display window per display, with content protection. Draws the agent cursor, labels, teach circles and edge glow from `cua/activity` and `screen/state`. | Desktop module |
| `apps/desktop/src/global-shortcuts.ts` | Registers ⌃⌥Space (configurable) always, and Escape only while a run is active and the person does not have control | Desktop module |
| `apps/desktop/src/screen-permissions.ts` | Screen Recording, Accessibility and Microphone status and prompts per OS | Desktop module |
| `apps/desktop/src/agent-tab-views.ts` | `WebContentsView` lifecycle for agent tabs; `webContents.debugger` attach; CDP relay to the host | Desktop module |

Before adding `computer-use-host-screen`, compare two alternatives and record the choice in the PR:

- **Option A: extend the existing helpers.** Extend `cua-macos`'s Swift helper with display capture and person-input monitoring, and give Windows a native helper in place of PowerShell.
- **Option B: reuse the Cua Driver.** The product already has `experimental/computer-use-cua-driver-native` and `experimental/computer-use-cua-driver-mcp` adapters for the trycua Cua Driver.

The repository's dependency policy prefers a maintained dependency when it deletes owned code and tests. For person-input monitoring and global key taps, evaluate `uiohook-napi` against native code.

## Service Definition sketches

Follow the request/spec split: defaults are resolved in an explicit `resolve()` step, never with hidden `?? default` inside `run()`. Brand every cross-boundary id.

```ts
/** Branded id of one full-screen session on this computer. */
type ScreenSessionId = Branded<'ScreenSessionId'>

type ScreenState =
  | { readonly kind: 'ready' }
  | { readonly kind: 'teaching'; readonly marks: readonly ScreenMark[] }
  | { readonly kind: 'working'; readonly step?: StepCaption }
  | { readonly kind: 'paused'; readonly by: 'mouse' | 'keyboard' | 'manual'; readonly pinned: boolean; readonly since: number }
  | { readonly kind: 'review'; readonly approval: ApprovalId }
  | { readonly kind: 'finished'; readonly outcome: 'done' | 'stopped' | 'failed' }

interface ScreenSessionRequest {
  readonly session?: SessionId              // continue a conversation, or create a work Session
  readonly agent?: ResidentId               // resolve() picks the person's default agent
  readonly display?: DisplayId              // resolve() picks the display under the pointer
  readonly speed?: 'deliberate' | 'balanced' | 'fast'
}

interface ScreenSessionSpec {               // resolved, logged with screen/opened
  readonly session: SessionId
  readonly agent: ResidentId
  readonly display: DisplayInfo             // id, bounds in points, scale factor
  readonly speed: SpeedProfile              // inter-step delay, verify cadence
  readonly takeover: { readonly thresholdPx: number; readonly resumeAfterMs: number }
  readonly stopChordMs: number              // Esc Esc window, 1000
}

interface ScreenSessionService {
  resolve(request: ScreenSessionRequest): ScreenSessionSpec
  open(spec: ScreenSessionSpec, actor: Actor): Promise<ScreenSessionHandle>
  get(id: ScreenSessionId): ScreenSessionSnapshot | undefined
  /** Person input from the native monitor; starts or extends a pause. */
  personInput(id: ScreenSessionId, input: PersonInput): void
  pin(id: ScreenSessionId, pinned: boolean): void
  stop(id: ScreenSessionId, actor: Actor, reason: StopReason): Promise<void>
  close(id: ScreenSessionId): Promise<void>
}
```

```ts
/** Streaming speech recognition, added to the existing ctx.speechToText Service Definition. */
interface SpeechStreamRequest { readonly language?: string; readonly provider?: string; readonly sampleRate: 16000 | 24000 | 48000 }
interface SpeechStream extends AsyncDisposable {
  push(frame: Int16Array): void            // 20 ms frames
  readonly results: AsyncIterable<
    | { kind: 'partial'; text: string }
    | { kind: 'final'; text: string; startMs: number; endMs: number }
    | { kind: 'speech-start' }
    | { kind: 'speech-end' }
  >
}
```

```ts
/** New waterfall in cua, before any input is dispatched. Listeners MUST call next(). */
interface CuaBeforeAction {
  readonly session: SessionId
  readonly agent: ResidentId
  readonly target: { readonly app: AppIdentity; readonly role?: string; readonly title?: string; readonly bounds?: Rect }
  readonly action: 'click' | 'typeText' | 'pressKey' | 'setValue' | 'paste' | 'drag' | 'performSecondaryAction'
  readonly declaredIntent?: 'send' | 'submit' | 'delete' | 'publish' | 'pay' | 'none'  // model-declared
}
type CuaBeforeActionResult = { kind: 'allow' } | { kind: 'ask'; approval: ApprovalRequest } | { kind: 'refuse'; code: string; message: string }
```

The `cua` protocol gains:

- an optional `intent` parameter on input methods;
- an `annotate({ marks: [{ x, y, w, h, label, n }] })` method that draws without acting and returns the marks in its result;
- capability `fullDisplay` in `getCapabilities()`, with display-level `screenshot`, `click` and `drag` that need no app handle when the provider has that capability.

These are pre-stable API changes. Update every consumer in the same change, update the tool catalog, and write an upgrade guide.

## Events

Model-visible implies logged. Every input that reaches a model request must be reconstructable from the Session log.

| Event | Where | Payload | Why |
|---|---|---|---|
| `screen/opened` | Session | spec (agent, display, speed) | Explains that the following turns act on the person's screen |
| `screen/closed` | Session | outcome | End of the full-screen span |
| `computer/takeover` | Session | `{ target: 'host' \| 'environment' \| 'tab', reason: 'mouse' \| 'keyboard' \| 'manual' \| 'signin', startedAt, endedAt, durationMs }` | The model is told the person had control; generalize the existing `environment/takeover` family rather than adding a parallel one |
| Steering messages | Session (existing) | Spoken or typed corrections during a run | Already logged by the agent loop |
| `cua` tool results | Session (existing) | Screenshot attachments, plus result metadata for marks (target bounds, label, tier, intent) | The transcript row expands to the frame with its marks |
| Approval request and decision | Session (existing audit) + Inbox item | `computerAct` payload: target crop attachment and "what goes out" | Review card and Inbox share one item |
| `cua/preview-frame`, `cua/activity` | Root bus only (existing) | Live frames, cursor positions | Never model-visible; not logged |
| `screen/state` | Root bus only (new) | `ScreenState` | Drives the bar and the overlay |
| `memory/*` | Session (existing tool results) | Recall and remember results | Drive memory chips |

Adding Session events means three things:

- update `SessionEventMap` with JSDoc (`@mode`, `@param`);
- update the TypeScript and Python SDK expected outputs;
- add keyless recorded-session snapshots.

Bump `SESSION_FORMAT_VERSION` only if existing discriminators cannot keep old readers safe. Follow `docs/session-format-status.md` and the persistence acknowledgement process.

## Flow: full screen on this computer

```text
person: ⌃⌥Space ─► main: globalShortcut ─► bar window .showInactive() (pre-created)
bar ─► host: screenSession.resolve/open ─► Session bound to target host, provider computer-use-host-screen
bar: mic stream (AudioWorklet 20 ms PCM) ─► host: speechToText.openStream ─► partials ─► bar
final utterance ─► classify(teach | do) ─► Session prompt (user message logged)
  teach: model calls cua.screenshot ─► cua.annotate(marks) ─► overlay draws numbered circles ─► answer in bar
  do:    model loop: screenshot ─► click/type (intent) ─► cua/before-action waterfall
             guard: allow ─► driver: AX action, else per-process event, else HID event (tagged)
             guard: ask   ─► user-approval ─► human-inbox item ─► state review ─► bar card ⌘↵/D
         cua/activity ─► overlay cursor + label;  result metadata (marks) ─► Session log
person moves mouse ─► native monitor (ignores tagged synthetic events) ─► screenSession.personInput
  ─► host input lease to person; agent dispatch waits ─► still 2.5 s ─► lease back ─► computer/takeover logged
Esc Esc (Escape registered only while working) ─► screenSession.stop ─► turn abort; no replay
finish ─► state finished ─► bar: result, Open conversation (focus main window on the Session) / New task
```

## Flow: the agent's browser tab

```text
agent turn needs the web ─► ctx.browserUse resolves provider browser-use-electron-tab
host ─► main: create WebContentsView(partition persist:agent-<resident>) ─► debugger.attach('1.3')
main ◄─► host: CDP relay over host-protocol ─► loopback ws endpoint with per-session token
Playwright MCP / Chrome DevTools MCP / Stagehand attach to that endpoint (unchanged tools)
live view: CDP Page.startScreencast ─► dock ScreencastSurface
password field (input[type=password] focused or about to be typed) ─► stop, ask "Sign in in the tab"
  ─► input lease to person ─► composer becomes takeover bar ─► Hand back ─► computer/takeover logged
```

## Flow: the agent's own computer

```text
Settings switch on / dock "+" ─► AgentLifecycle charter revision: environment { mode: 'own', request }
  ─► ctx.environments.provision(env-gui spec) ─► binding at next activation
dock strip ─► list environments bound to residents (display: true) + this computer + tabs
thumbnail ─► low-rate framebuffer snapshot from computer-use-env (only while the strip is visible)
Wake ─► lease (resume) · Sleep ─► suspend · Restart ─► restart GUI services (ensureGui) or container
Reset ─► destroy(keepVolumes: false) + provision(same spec)  [confirm]
Remove ─► charter revision environment none + destroy  [confirm]
live view ─► noVNC (VncSurface) · Take over ─► input lease (existing) ─► environment/takeover events
```

## Flow: memory in every turn

```text
turn start ─► memory_recall (tool-memory) ─► ctx.memoryEngine.searchWithEvidenceGaps / compose
          ─► tool result with receipts (logged) ─► chip "Recalled 3 facts"
model decides to remember ─► memory_remember ─► engine retain (observation + job) ─► chip "Remembered: …"
turn and session end ─► ctx.memoryEngine.flushSession (async, never blocks the reply)
background ─► reconcile ─► conflicts (Needs review) · reflect ─► Summaries
cua_compile_skill verified trajectory ─► procedural skill candidate (environment fingerprint) ─► Needs review
Settings "How you like things done" ─► pinned preference facts (scope global) ─► recalled in full screen
```

## Design Lab to product mapping

| Lab concept | Product home | Notes |
|---|---|---|
| `player.ts` run modes `idle, run, ask, you, stopped, done` | `ScreenState` kinds in `ctx.screenSession`; the dock reads the Session's run state | `idle` maps to `ready`; `ask` maps to `review` or sign-in |
| `desks.ts` Desk and Box | `ctx.environments` records bound to residents, plus synthetic entries for this computer and agent tabs | No new storage domain |
| Box statuses `idle, asleep, starting` | Environment lifecycle: running, suspended, provisioning | |
| `desks.add/remove/reset/restart/sleep/wake` | Charter revision + `provision`, charter revision + `destroy`, `destroy` + `provision`, GUI restart, `suspend`, `lease` | Charter changes go through `AgentLifecycle` |
| `useApproval` / `computerAct` | `user-approval` request routed to `human-inbox` | Same item in card and Inbox |
| `TakeoverBar`, "You have control" | Input lease (environment) and host lease (`screen-session`) | Logged as `computer/takeover` |
| `LiveChip`, `Dock`, `DeskStrip`, `Sizes` | `client-ui-environment-view` | Three sizes are client state, remembered per Session |
| `Screen.tsx` bar, sheet, orb, intro | `client-ui-screen-bar` in the bar window | Overlay drawing goes to `screen-overlay-window` |
| `TEACH.marks` | `cua.annotate` results | Logged tool results |
| Settings `ComputerUse.tsx` | Settings › Computer use (settings remotes; `settings-controller`) | Values validated as Config or member preferences |
| Memory page (to design) | Memory page in `client-ui-knowledge`, simplified | Chapter 04 and 05 |

## Architecture rules to re-read

Read these before the first package:

- `AGENTS.md` in the product checkout.
- `docs/architecture.md`, including application launch and the agent loop.
- `docs/defensive-patterns/README.md`, before any package surface, remote, client state, lifecycle, concurrency, subprocess or teardown change.
- `docs/cookbook/adding-a-tool.md`.
- `docs/cookbook/reviewing-persistence-type-changes.md`.
- `docs/testing.md`.
- `docs/development.md`.

The rules that bite most often:

- Registrations are effects.
- Waterfall listeners must call `next()`.
- Closed unions end in `assertNever`.
- Explicit `resolve()`.
- No hardcoded tunables: thresholds such as 40 px, 2.5 s, 1000 ms and the frame rates are validated Config fields.
- Misconfiguration fails loudly.
- No new `as unknown`.
