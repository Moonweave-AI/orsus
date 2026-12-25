# 03 Computer use: backend, desktop shell and native layers

Work package ids refer to [10-work-packages.md](10-work-packages.md). Every number below (thresholds, rates, sizes) is a default for a validated Config field, not a constant in code.

## Contents

- [Platform matrix](#platform-matrix)
- [Desktop shell (CU-2)](#desktop-shell-cu-2)
- [Display capture without Orsus in the picture (CU-3, CU-4, CU-5)](#display-capture-without-orsus-in-the-picture-cu-3-cu-4-cu-5)
- [Input in three tiers](#input-in-three-tiers)
- [Knowing when the person moves (CU-10)](#knowing-when-the-person-moves-cu-10)
- [The screen session (CU-1)](#the-screen-session-cu-1)
- [cua protocol changes (CU-6)](#cua-protocol-changes-cu-6)
- [Teach versus do (CU-13)](#teach-versus-do-cu-13)
- [Sensitive steps and never-operate rules (CU-12)](#sensitive-steps-and-never-operate-rules-cu-12)
- [Voice (CU-7, CU-15)](#voice-cu-7-cu-15)
- [Speed and model use](#speed-and-model-use)
- [The agent's browser tab (BT-1, BT-2, BT-3)](#the-agents-browser-tab-bt-1-bt-2-bt-3)
- [Agent computers and the dock backend (DK-2, DK-3, DK-4)](#agent-computers-and-the-dock-backend-dk-2-dk-3-dk-4)
- [Step frames in the transcript (DK-5)](#step-frames-in-the-transcript-dk-5)
- [Multiple displays, scaling and coordinates](#multiple-displays-scaling-and-coordinates)
- [Failure handling](#failure-handling)

## Platform matrix

| Capability | macOS 14+ | Windows 10 2004+ / 11 | Linux X11 | Linux Wayland |
|---|---|---|---|---|
| Global shortcut ⌃⌥Space | Electron `globalShortcut` | Electron `globalShortcut` | Electron `globalShortcut` | XDG GlobalShortcuts portal (Electron's portal support for the version in use; check its release notes) |
| Display capture | ScreenCaptureKit (`SCScreenshotManager`, `SCContentFilter` excluding Orsus windows) | Windows.Graphics.Capture or DXGI Desktop Duplication; Orsus windows excluded with `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` (Electron `setContentProtection(true)`) | XShm / `XGetImage`; hide overlays for the capture frame | ScreenCast portal + PipeWire; hide overlays for the capture frame; persist consent with the portal's restore token |
| Accessibility tree | AX (`AXUIElement`) | UI Automation | AT-SPI | AT-SPI |
| Tier 1: semantic action | `AXPress`, `AXValue` set | UIA Invoke / Value patterns | AT-SPI actions | AT-SPI actions |
| Tier 2: per-process input | `CGEventPostToPid` (existing `PIDEventPoster`) | `PostMessageW` (existing) | `XSendEvent` (many apps ignore it) | Not available |
| Tier 3: real pointer and keys | `CGEventPost` at the HID tap, tagged with `kCGEventSourceUserData` | `SendInput`, tagged with `dwExtraInfo` | XTest | RemoteDesktop portal |
| Person-input monitor | Listen-only `CGEventTap`, ignoring tagged events | `WH_MOUSE_LL` / `WH_KEYBOARD_LL`; ignore `LLMHF_INJECTED` events carrying our tag | XInput2 raw events, ignoring the XTEST device | Not available to clients; pause comes from the bar, Esc and keys only |
| Permissions | Screen Recording; Accessibility; Input Monitoring for key taps; Microphone | None; UIPI blocks input to elevated windows | None | Portal consent per session (restore token) |
| Acceptance level | Full | Full | Full | Degraded and documented |

Look at existing code before writing a driver:

- the macOS helper in `experimental/cua-macos/native/Sources/CuaNative/`;
- `experimental/cua/src/drivers/windows-driver.ts` and `linux-driver.ts`;
- the Cua Driver adapters `experimental/computer-use-cua-driver-native` and `experimental/computer-use-cua-driver-mcp`;
- `uiohook-napi` for cross-platform input hooks.

Record in the PR which you reused and why.

## Desktop shell (CU-2)

New modules in `apps/desktop/src/`, registered from `main.ts` with the same lifecycle discipline as `tray.ts`: created once, disposed on quit, and never blocking startup.

**`global-shortcuts.ts`**

- Registers the full-screen shortcut (default `Control+Alt+Space`; the setting is a member preference) at app ready.
- If registration fails because another app holds it, report it in Settings with "Change". Never silently pick another key.
- Registers `Escape` only while a screen session is working, and unregisters it while the person has control, during review, and when idle. A global Escape steals the key from every app, so keep the window short.
- Forwards presses to the host as `screen.shortcut { id }` over the host protocol.

**`screen-bar-window.ts`**

- Creates the bar window at startup, hidden, so showing it costs one `showInactive()`. Window options:
  - `frame: false`, `transparent: true`, `resizable: false`, `skipTaskbar: true`, `hasShadow: false`, `focusable: true`;
  - `alwaysOnTop` at the `screen-saver` level;
  - `visibleOnAllWorkspaces` on macOS, also over full-screen apps;
  - `setContentProtection(true)`.
- Sizes itself to its content: the pill is 560 px wide, and the sheet below grows to at most 360 px.
- Takes keyboard focus only while the text field or the review card needs it. While the agent works, the bar must not steal focus from the app the agent is operating.
- Remembers its position (left, center or right) per display.
- Loads `client-ui-screen-bar` through a dedicated preload that exposes only:
  - `screen.state` (subscribe);
  - `screen.command` (send, stop, pin, hide, open conversation, new task, approve, deny);
  - `audio.frames` (transfer).

**`screen-overlay-window.ts`**

- One window per display, covering the whole display, with `transparent: true`, `focusable: false`, `setIgnoreMouseEvents(true)` and `setContentProtection(true)`.
- Draws the agent cursor, step labels, teach circles and the edge glow on a single canvas at the display refresh rate. It uses `requestAnimationFrame` and runs no React reconciliation per frame.
- Inputs are `cua/activity` (target point, bounds, label, kind) and `screen/state`, delivered as compact binary or small JSON messages.

**`screen-permissions.ts`**

| Platform | What to do |
|---|---|
| macOS | Screen Recording: `systemPreferences.getMediaAccessStatus('screen')`; open `x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture` to fix. Accessibility: `systemPreferences.isTrustedAccessibilityClient(false)` to read, `(true)` to prompt. Input Monitoring is needed when the native monitor taps keys; detect it through the helper. Microphone: reuse `microphone-permissions.ts`. |
| Windows | Report "nothing to grant". Detect when the target window is elevated and the app is not; tell the person to take over that step. |
| Linux | Report the session type (`XDG_SESSION_TYPE`) and whether the portals are present. |

macOS grants permissions to the signed app identity. Development and packaged builds are different identities, and the helper inherits the responsible app's grants only when launched by it. Chapter 08 covers signing.

**Menu bar item.** Extend `tray.ts` with "Show the bar" and "Stop", visible while a screen session exists.

**Host protocol.** Add typed messages to `host-protocol.ts` for shortcut presses, bar commands, overlay updates, permission status and audio frames. Keep large payloads (audio, frames) on binary channels, not JSON strings.

## Display capture without Orsus in the picture (CU-3, CU-4, CU-5)

The agent must never see Orsus's own bar, overlay or main window in its screenshots. Otherwise it reads its own labels as screen content, and the person's conversation leaks into the model's view.

- **macOS:** build an `SCContentFilter` for the chosen display that excludes every `SCWindow` owned by the Orsus process tree. Use `SCScreenshotManager.captureImage` for single frames. Do not rely on the window sharing type alone.
- **Windows:** content protection on the bar and overlay windows excludes them from Windows.Graphics.Capture and Desktop Duplication output. Exclude the main window too while a screen session runs.
- **Linux:** clients cannot exclude windows. Hide the overlay and bar for the capture frame (opacity 0 for one frame, at most 20 ms), then restore them.
- Encode to WebP or JPEG at the size the model route accepts (`imageRequestTarget()`). Admit the image through the attachment store, as `cua` already does.
- Keep the last full-resolution frame in memory for zoom crops (review card, step frames) without capturing again.
- Replace the `screencapture` shell-out in `experimental/client-ui-environment-view/src/host-desktop.ts` with this capture path. Remove its hardcoded fallback text and route it through locales.

## Input in three tiers

The router in `experimental/cua/src/router.ts` already prefers L1 (accessibility element) over L2 (coordinates). Extend it with three tiers.

| Tier | Mechanism | Moves the person's pointer | Use when |
|---|---|---|---|
| 1 | Accessibility action on an element | No | The target is in the accessibility tree and supports the action |
| 2 | Event posted to the target process | No | Tier 1 is unavailable and the app accepts posted events |
| 3 | Real pointer and keyboard events, tagged as ours | Yes | Menus, drags, games, canvas apps, and anything that ignores tiers 1 and 2 |

Rules:

- The overlay always draws the agent's cursor at the target, whatever the tier, so the person sees where the agent acts. Under tier 3 the real pointer also moves.
- Before any tier 3 event, check the person-input monitor. If the person moved within the last `takeover.resumeAfterMs`, wait.
- After an input, report `dispatched: true, verified: false`, as `cua` does today. Verification happens at the next look.
- Never type into secure text fields (`AXSecureTextField`, UIA `IsPassword`, the AT-SPI password role). Chapter 07 covers this.

## Knowing when the person moves (CU-10)

- The native monitor reports pointer movement and key presses that did not come from us; tags identify our synthetic events.
- `screenSession.personInput()` accumulates pointer travel. When travel passes `takeover.thresholdPx` (40) or any key is pressed, the session takes the host input lease for the person within 50 ms. State becomes `paused`.
- The agent's next dispatch waits on the lease. In-flight tier 3 sequences are cancelled between events, never in the middle of a key chord or a drag; release held buttons and modifiers.
- When there has been no person input for `takeover.resumeAfterMs` (2500), the lease returns and the run continues. The bar's ring shows progress toward that point.
- "Stay paused" pins the lease to the person until Continue.
- On resume, log `computer/takeover { target: 'host', reason, durationMs }`. Tell the model, through the logged event, that the person had control for N seconds and the screen may have changed, so it must look again before acting.
- Generalize the lease in `experimental/environment/src/input-lease.ts` so host, environment and tab share one implementation and one event family.

## The screen session (CU-1)

`experimental/screen-session` owns the state machine in chapter 02.

- Opening binds to a Session: the current conversation if the person came from one, otherwise a new work Session. Its execution target is `host` and its computer-use provider is `computer-use-host-screen`. Log `screen/opened` with the resolved spec.
- **Speed profiles** (Config):

  | Profile | Delay between steps | Looks again |
  |---|---|---|
  | Deliberate | 600 ms | After every step |
  | Balanced | 250 ms | After commits, and every third step |
  | Fast | 0 ms | When the screen changes or the run commits |

- **Review:** when the guard returns `ask`, the state becomes `review` with the approval id. The bar card and the Inbox item resolve the same approval.
- **Stop:** turn abort through the existing `AbortController`. The state becomes `finished/stopped`. When the last dispatched input was not yet verified, the stop message says that input may have arrived and nothing is retried.
- **Finish:** the final assistant message and any checks the agent reported become the bar's result. "Open conversation" focuses the primary window on the Session; "New task" returns to `ready` in a new Session.
- **Hide/show:** the state is unchanged; only the bar collapses to the orb.
- Test every transition on a fake clock: threshold crossing, resume timing, pinning, Esc chord timing, stop during review, stop during a tier 3 drag, and close while working.

## cua protocol changes (CU-6)

Change `experimental/cua/src/protocol.ts` and `index.ts`, and update every consumer in the same change:

1. **Capability `fullDisplay`.** When the provider has it, `screenshot`, `click`, `drag`, `scroll`, `typeText` and `pressKey` accept display coordinates without an app handle. `relative: true` (0–1000) stays.
2. **`intent` parameter.** An optional `intent` on input methods (`send`, `submit`, `delete`, `publish`, `pay`, `none`). The tool description tells the model to declare it whenever the input commits something.
3. **`annotate` method.** `annotate({ marks })` draws numbered marks with labels and acts on nothing. Its result echoes the marks, so the transcript can show them.
4. **Result metadata.** Each input result carries `marks` (target bounds, label, kind), `tier`, `intent` and the frame attachment id, so the client can render step frames from persisted metadata (`docs/cookbook/adding-a-tool.md`).
5. **`cua/before-action` waterfall.** Raised before every input dispatch. The guard (CU-12) listens on it. Listeners must call `next()`.

Write the upgrade guide (`orsus-create-upgrade-guide` skill) and refresh the tool catalog. Recorded-session snapshots that include `cua` change too.

## Teach versus do (CU-13)

- Classification is a model decision, not a pattern match. The first model step on a full-screen request returns `teach` or `do` as a structured output, together with the first action. The lab's regex is only a stand-in.
- **Teach.** The agent takes one screenshot, calls `cua.annotate` with numbered marks on the real controls, and answers in one or two lines that refer to the numbers. It performs no input action. Marks stay until the person speaks again, clicks "Got it", or 20 s pass.
- **"Do it"** continues the same Session with the follow-up (for example "Do it, and email it to Yuki"). The agent reuses its marks as the first targets.
- Approved learned procedures (chapter 04) help both: teaching can quote them, and doing can follow them.

## Sensitive steps and never-operate rules (CU-12)

`experimental/computer-use-guard` listens on `cua/before-action`.

**Classification.** Ask when any of these is true:

1. The model declared a committing intent.
2. The target's accessible name or role matches the localized commit vocabulary. This is a Config list per locale, for example Send, Submit, Delete, Remove, Publish, Post, Pay, Buy, Place order, Confirm, 发送, 提交, 删除, 发布, 支付, 购买.
3. An app rule matches. App rules are a shipped, versioned Config file keyed by app identity, for example "Enter sends in this chat app" or "⌘⇧D sends in Mail".

**Decision.**

| Case | Result |
|---|---|
| Never class (below) | Refuse with a structured error, and tell the person in the bar what to do themselves |
| Sensitive, agent autonomy Full | Allow and log |
| Sensitive, agent autonomy Ask | Ask through `user-approval`. The request carries the `computerAct` payload: app, target label, a zoomed crop of the target from the last frame, and "what goes out" (the agent's one-line summary plus recipients or the file name when known). |

**Never class.** Refused for every agent:

- operating Orsus itself;
- operating password managers: a Config list of app identities, for example 1Password, Bitwarden, KeePassXC and Keychain Access;
- operating the operating system's privacy and security settings;
- typing into secure fields;
- completing payments (owner decision D8);
- changing the guard's own settings.

**Approvals.** Approval decisions follow the Inbox rules: human members only, Allow (⌘↵), Deny (D), Esc never decides, and a decided approval cannot be undone. "I'll do it" withdraws the request and gives the person control.

## Voice (CU-7, CU-15)

**Capture.**

- The bar window calls `getUserMedia` with echo cancellation and noise suppression. An `AudioWorklet` produces 16 kHz mono Int16 frames of 20 ms.
- Frames are transferred, not copied, through a `MessagePort` to the main process, then over a binary host-protocol channel to `ctx.speechToText.openStream`.
- Open the stream when the bar shows, and close it when the bar hides or the person switches to typing.

**Recognition.**

- Default provider (pending Q5): local streaming recognition with sherpa-onnx (a bilingual Chinese–English streaming model) plus Silero VAD. The model files come from a pinned manifest with checksums, downloaded on first use with progress, like memory's local model packs.
- Opt-in cloud provider: OpenAI Realtime transcription or Gemini Live, using a credential from `ctx.credentials`. It is shown as a setting and counted in the budget.
- Endpointing: VAD speech-end plus a silence window (600 ms) produces the final transcript.

**Starting while the person is still speaking.**

- When a partial transcript has been stable for 600 ms and is already actionable, start the turn speculatively: take the first screenshot and plan, but dispatch no input.
- Inputs wait for the final transcript. If the final differs materially, send it as steering rather than starting over.

**Steering and storage.**

- Speech during work is sent as a steering message (logged by the agent loop).
- Clicking the waveform stops listening. ⌘D switches to typing.
- The transcript is the user message. No audio is stored.

## Speed and model use

The Session's model plans and acts. Two optional upgrades follow once the base works:

- **Native computer-use tools.** For model routes that provide one, map the display-level `cua` actions onto the provider's native computer-use tool. Anthropic, OpenAI and Gemini each document one; see chapter 11. Keep `cua` as the logged tool surface, and do the mapping inside the `llm` provider adapter.
- **A fast grounding model.** For example UI-TARS, OpenCUA or a Qwen2.5-VL class model, used for click grounding when the Session model's accuracy or latency is not good enough.

Both are Config choices that apply to every agent kind (the one-runtime rule).

## The agent's browser tab (BT-1, BT-2, BT-3)

**BT-1: `experimental/browser-use-electron-tab`.**

- **Views.** One `WebContentsView` per agent tab, on session partition `persist:agent-<resident hash>`.
  - Cookies, storage and sign-ins belong to that agent only. The person's own browser tabs (`client/ui-sidebar-browser`, `apps/desktop/src/browser-guests.ts`) never share the partition.
  - While nobody watches, the view lives in a hidden window with `backgroundThrottling: false`, so pages keep rendering.
- **CDP relay.**
  - Attach with `webContents.debugger.attach('1.3')` and relay messages over the host protocol to a loopback WebSocket endpoint in the host. That endpoint has a per-session token and serves only that tab's targets.
  - Copy the scoping and gateway pattern from `experimental/browser-use-env/src/` (`cdp-scope.ts`, `gateway.ts`, `policy.ts`).
  - Playwright MCP, Chrome DevTools MCP and Stagehand attach unchanged. Never enable Chromium's global remote debugging port.
- **Session policies.**
  - Permission requests (camera, microphone, location, notifications) are denied by default with `setPermissionRequestHandler`.
  - Downloads go to the agent's workspace.
  - Navigation follows the "Sites it can visit" setting through the existing policy module.
  - No payment methods are stored, and nothing is autofilled.
- **Live view.** CDP `Page.startScreencast` feeds the dock's `ScreencastSurface`, at a frame rate tied to visibility: 0 fps while the dock is collapsed.

**BT-2: sign-in handoff.**

- When the agent is about to type into a password field (detected from the DOM and the accessibility tree), the guard refuses the input and the agent asks "Sign in in the tab".
- On takeover the view is reparented into the primary window at the dock's rectangle, so the person types into the real page. IME, passkeys and password managers all work there.
- On hand back the view returns to its hidden window. Log `computer/takeover { target: 'tab', reason: 'signin', durationMs }`.

**BT-3: Settings › Browser.** The separate profile switch and the site policy, bound to the provider's Config and member preferences.

## Agent computers and the dock backend (DK-2, DK-3, DK-4)

**Runtime detection (DK-4).**

- Probe Docker Engine API sockets in a configured order: Docker Desktop, Colima, OrbStack, Podman machine, rootless Podman on Linux, Docker Desktop with WSL2 on Windows.
- If none answers, Settings › Agents' computers shows install guidance per OS and the "+" in the strip explains why it is disabled.
- Never fall back to the host silently. `ENVIRONMENT_PROVIDER_UNAVAILABLE` is the error.

**Images.**

- `env-gui` is pinned by digest from the images catalog. Pull it on the first "give a computer", with progress in the strip tile.
- Images are multi-arch (amd64, arm64).

**Sizes.** Config presets: Small (2 vCPU, 4 GiB), Medium (4 vCPU, 8 GiB, the default) and Large (8 vCPU, 16 GiB). They map to the environment `resources` quota.

**Desk list (DK-2).** The dock lists:

1. the conversation's browser tab, when the Session has one;
2. This computer;
3. each environment with a display bound to a resident.

Each entry carries:

- name;
- status: running, suspended or provisioning;
- the conversation using it, if any (the lease holder's Session) and that Session's run state;
- the last thumbnail.

**Thumbnails.** Only while the strip is visible, take a framebuffer snapshot from `computer-use-env` every 2 s per running desk, scaled to 152×95. Suspended desks keep their last frame, dimmed.

**Lifecycle (DK-3).**

| Dock action | Backend | Confirm | Agent as actor |
|---|---|---|---|
| Give a computer ("+", or Settings switch on) | `AgentLifecycle` charter revision `environment: { mode: 'own', request }`, then `provision` | No | Sensitive (scope change) |
| Wake | `lease` (resumes a suspended environment) | No | Routine |
| Sleep | `suspend` | No | Routine |
| Restart | Restart GUI services (`ensureGui`), or restart the container | No | Routine |
| Reset to a clean computer… | `destroy({ keepVolumes: false })`, then `provision` with the same spec | Yes | Sensitive |
| Remove this computer… (or Settings switch off) | Charter revision `environment` to none, then `destroy({ keepVolumes: setting })` | Yes | Sensitive |
| Sleep when idle | `lifecycle.idleSuspendMinutes` (default 15) | — | — |

Every change syncs across the dock, Settings and the agent's profile, because all three read one source: environment records and charters.

**Live view and takeover.** Use the existing noVNC surface, view-only until takeover. Takeover uses the existing input lease and `environment/takeover` events (to be generalized as `computer/takeover`).

## Step frames in the transcript (DK-5)

- Tool rows render from raw events plus persisted result metadata. Presenters stay pure.
- Expanding a row shows:
  - the frame attachment and the marks drawn from metadata;
  - the time;
  - "delivered; confirmed at the next look" for inputs;
  - "View in the side panel".
- Picking a step switches the dock to the conversation's desktop and shows the recorded frame until "Back to live".
- Frames are attachments under the existing retention rules (chapter 07).

## Multiple displays, scaling and coordinates

- A screen session acts on one display: the one under the pointer when the bar opened. The bar and the overlay live on that display. Moving the bar to another display moves the session there, and the agent's next action looks again.
- Keep coordinates in display points. Screenshots carry the scale factor. `cua/src/coordinates.ts` keeps rejecting stale mappings.
- When the display configuration changes mid-run (a monitor unplugged, the resolution changed), the session pauses and the agent looks again.

## Failure handling

Follow `.agents/skills/orsus-error-handling/SKILL.md`. Specific cases:

| Failure | Behaviour |
|---|---|
| A permission is missing at open | The bar shows the first-use sheet with only the missing rows; no session starts |
| The shortcut cannot register | Settings shows the conflict and the Change button; other entry points still work |
| The native helper crashes | The session pauses and the helper restarts once; if it crashes again, the session stops with a visible reason. Never replay an input whose outcome is unknown. |
| Capture fails (permission revoked mid-run) | Pause, and show the permission row in the bar |
| The model route has no image input | Refuse at resolve with a clear error naming the setting to change |
| The container runtime disappears | Desks show "Unavailable", and actions explain why |
| A recognition model is missing | The bar opens in typing mode and offers the download |
