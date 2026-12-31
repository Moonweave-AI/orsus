# Computer use

English | [中文](computer-use.zh.md)

Orsus routes computer actions to the desktop associated with the calling Agent. Cua Driver names the optional upstream integrations.


The [`macOS CUA provider`](../../packages/experimental/cua-macos/README.md) uses the [shared CUA objects and executor](../../packages/experimental/cua/README.md), which enforce application consent through User Questions and profile configuration.

## Choose a provider

Mount the [computer-use registry](../../packages/computer-use/computer-use/README.md) with providers for the required environments. Both upstream Cua Driver integrations require explicit activation.

| Provider | Runtime |
|---|---|
| [Cua Driver MCP](../../packages/experimental/computer-use-cua-driver-mcp/README.md) | An already installed `cua-driver` executable connected through MCP |
| [Cua Driver native](../../packages/experimental/computer-use-cua-driver-native/README.md) | The platform-native runtime installed with the npm dependency |
| [Environment desktop](../../packages/experimental/computer-use-env/README.md) | A virtual Linux desktop inside the environment bound to the Agent |
| [Host screen](../../packages/experimental/computer-use-host-screen/README.md) | Supported local display with operating system permission and user takeover |

`ctx.computerUse.resolveFor` selects the highest-priority provider for the Agent's isolation mode. Host and isolated providers can coexist. An `any` registration is exclusive. Duplicate names and priority ties within a scope are rejected. Only one provider publishes the shared `cua` tool at a time. An isolated target without an executor cannot send actions to the Host.

## Lifetime and desktop sharing

A provider retains its registration while it shuts down its tools and owned resources. Startup failure releases the attempted registration. The MCP provider keeps its registration during reconnects.

A [screen session](../../packages/experimental/screen-session/README.md) pauses dispatch for human takeover and pending approvals. Stopping cancels pending work. Input already delivered to the operating system cannot be undone. The [agent browser tab](../../packages/experimental/browser-use-electron-tab/README.md) uses a separate partition and locks agent input during manual sign-in.

## Results and platform requirements

Tools use the normal execution pipeline and Session log. Image-capable model routes with an attachment store receive durable screenshots; unsupported image routes receive the existing MCP image diagnostic. Provider READMEs own installation, permission, and platform limitations.

## Environment desktop

[`computer-use-env`](../../packages/experimental/computer-use-env/README.md) gives an Agent bound to an isolated environment a virtual desktop inside that environment instead of the Host's screen. The first `cua` call starts Xvfb with XFCE (or a headless Wayland compositor) and a VNC server on the environment loopback; the desktop stops after a configured idle time and starts again on the next call. Screenshots, AT-SPI accessibility trees, and `xdotool` or `ydotool` input run through the remote helper, and screenshots use the same image resizing and offload rules as the macOS provider. It registers as the one `ctx.computerUse` provider and reuses the shared `cua` request schema and object API. Agents without an environment binding, or bound to the Host's own world, are refused.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxcomputerenvironmentthumbnails--computerenvironmentthumbnails"></a>

### `ctx.computerEnvironmentThumbnails` — `ComputerEnvironmentThumbnails`

Host service exposing on-demand framebuffer thumbnails for running container environments.

```ts cordis-catalog
/**
 * Capture a single low-resolution thumbnail of a running environment desktop.
 * @param environmentId - running environment to sample.
 * @param workspace - working directory inside the environment.
 * @param signal - cancels the capture command.
 * @param request - optional target dimensions, format, and quality.
 * @returns encoded thumbnail frame.
 */
capture( environmentId: EnvironmentId, workspace: string, signal: AbortSignal, request?: DesktopThumbnailRequest, ): Promise<DesktopThumbnail>
```

Source: [`packages/experimental/computer-use-env/src/thumbnail.ts`](../../packages/experimental/computer-use-env/src/thumbnail.ts)

<a id="ctxcomputeruse--computeruseregistry"></a>

### `ctx.computerUse` — `ComputerUseRegistry`

Target-aware multi-provider registry for the shared computer-use service.

```ts cordis-catalog
/**
 * Snapshot every currently registered computer-use provider.
 * @returns read-only list of active provider records in registration order.
 */
providers(): readonly ComputerUseProviderRecord[]

/**
 * Register a computer-use provider until its contribution is disposed.
 * Providers with disjoint explicit scopes (`'host'` and `'isolated'`) coexist in the same runtime.
 * A `'any'` registration remains exclusive with all other providers, and duplicate names or equal-priority
 * collisions within the same scope fail immediately.
 * @param name - provider-owned name used in registration diagnostics.
 * @param options - optional target scope (`'host' | 'isolated' | 'any'`), priority, and delegation executor.
 * @returns the effect disposer for this exact registration.
 */
register(name: ComputerUseProviderName, options: ComputerUseProviderOptions = {}): () => Promise<void>

/**
 * Resolve the best registered provider for an Agent's environment isolation level.
 * `'same-world'` and `undefined` resolve to `'host'` (or `'any'`); `'isolated'`, `'container'`, `'vm'`, and `'remote'`
 * resolve to `'isolated'` (or `'any'`).
 * @param isolation - environment isolation mode of the calling Agent.
 * @returns the highest-priority matching provider record, or `undefined` when no provider serves this target.
 */
resolveFor(isolation: ComputerUseIsolation): ComputerUseProviderRecord | undefined

/**
 * Check whether a provider capable of operating the local Host desktop (`scope: 'host' | 'any'`) is registered.
 * @returns `true` when a Host-capable computer-use provider is registered.
 */
hasHostProvider(): boolean

/**
 * Check whether a provider capable of operating an isolated environment (`scope: 'isolated' | 'any'`) is registered.
 * @returns `true` when an isolated-capable computer-use provider is registered.
 */
hasIsolatedProvider(): boolean

/**
 * Coordinate exclusive ownership of the shared `cua` tool registration across coexisting providers.
 * The first claimant mounts immediately; subsequent claimants wait and take over automatically if the active
 * claimant unloads.
 * @param mount - callback that registers the `cua` tool and returns its synchronous disposer.
 * @returns the effect disposer withdrawing this claim.
 */
claimToolSlot(mount: () => () => void): () => Promise<void>
```

Source: [`packages/computer-use/computer-use/src/index.ts`](../../packages/computer-use/computer-use/src/index.ts)

<a id="ctxcuarouter--deterministicactionrouter"></a>

### `ctx.cuaRouter` — `DeterministicActionRouter`

Deterministic-first CUA action router enforcing the L0 -> L1 -> L2 escalation ladder with live telemetry.

```ts cordis-catalog
/**
 * Snapshot every live router telemetry counter.
 * @returns immutable telemetry counters.
 */
telemetry(): RouterTelemetry

/** Reset tier hit and latency telemetry counters while retaining compiled skill counts. */
resetTelemetry(): void

/**
 * Increment the compiled skill telemetry counter after a deterministic skill registers.
 * @param delta - positive increment; defaults to `1`.
 */
recordCompiledSkill(delta: number = 1): void

/**
 * Set the exact count of active compiled skills.
 * @param count - non-negative skill count.
 */
setCompiledSkillsCount(count: number): void

/**
 * Register an L0 protocol/CDP/IPC adapter.
 * @param adapter - L0 adapter implementation.
 * @returns disposer that unregisters this exact adapter.
 */
registerL0(adapter: L0ProtocolAdapter): () => void

/**
 * Attach or replace the L1 accessibility tree adapter.
 * @param adapter - L1 adapter, or `undefined` to detach.
 */
setL1(adapter: L1AccessibilityAdapter | undefined): void

/**
 * Attach or replace the L2 hybrid visual grounding adapter.
 * @param adapter - L2 adapter, or `undefined` to detach.
 */
setL2(adapter: L2VisualAdapter | undefined): void

/**
 * Build numbered Set-of-Mark (SoM) bounding-box annotations for interactive nodes with screen bounds.
 * @param nodes - compressed UI nodes.
 * @returns numbered SoM boxes in document order.
 */
buildSetOfMark(nodes: readonly CompressedUiNode[]): SetOfMarkBox[]

/**
 * Convenience helper clicking an L1 short-ID node with optional semantic anchor and L2 coordinate fallback.
 * @param shortId - stable short ID from {@link CompressedUiNode.shortId}.
 * @param options - optional fallback anchors, L0 hints, and cancellation signal.
 * @returns routed action outcome.
 */
clickNode( shortId: string, options: Pick<RouterActionRequest, 'intent' | 'ariaRef' | 'cdpSelector' | 'semanticAnchor' | 'fallbackCoords' | 'verify'> & { readonly signal?: AbortSignal | undefined } = {}, ): Promise<RouterActionResult>

/**
 * Convenience helper setting the value of an L1 short-ID input node.
 * @param shortId - stable short ID of the target input control.
 * @param value - replacement text value.
 * @param options - optional fallback anchors, L0 hints, and cancellation signal.
 * @returns routed action outcome.
 */
setValue( shortId: string, value: string, options: Pick<RouterActionRequest, 'intent' | 'ariaRef' | 'cdpSelector' | 'semanticAnchor' | 'fallbackCoords' | 'verify'> & { readonly signal?: AbortSignal | undefined } = {}, ): Promise<RouterActionResult>

/**
 * Poll the compressed L1 accessibility tree until a node satisfies `predicate` or `timeoutMs` elapses.
 * @param predicate - matcher evaluated on each observed compressed UI node.
 * @param options - timeout, polling interval, and cancellation signal.
 * @returns routed wait outcome with `matchedNode` on success.
 */
waitForNode( predicate: (node: CompressedUiNode) => boolean, options: { readonly timeoutMs?: number | undefined readonly pollIntervalMs?: number | undefined readonly signal?: AbortSignal | undefined } = {}, ): Promise<RouterActionResult>

/**
 * Execute an action through the L0 -> L1 -> L2 ladder using per-call adapter overrides without mutating
 * shared router adapters, while aggregating winning tier and latency into this router's telemetry.
 * @param request - structured action request.
 * @param overrides - optional per-invocation L0/L1/L2 adapters layered over this router's registered adapters.
 * @param signal - optional cancellation signal.
 * @returns routed result carrying tier, escalation history, latency, and structural diff verification.
 */
async executeWithAdapters( request: RouterActionRequest, overrides: { readonly l0Adapters?: readonly L0ProtocolAdapter[] | undefined readonly l1Adapter?: L1AccessibilityAdapter | undefined readonly l2Adapter?: L2VisualAdapter | undefined }, signal?: AbortSignal, ): Promise<RouterActionResult>

/**
 * Execute an action strictly following the deterministic-first L0 -> L1 -> L2 ladder.
 * @param request - structured action request.
 * @param signal - optional cancellation signal.
 * @returns routed result carrying tier, escalation history, latency, and structural diff verification.
 */
async execute(request: RouterActionRequest, signal?: AbortSignal): Promise<RouterActionResult>
```

Source: [`packages/experimental/cua/src/router.ts`](../../packages/experimental/cua/src/router.ts)

<a id="ctxcuaskillstore--cuaskillstore"></a>

### `ctx.cuaSkillStore` — `CuaSkillStore`

Compiles the current Agent's active trajectory through the same review path as the CUA tool.

```ts cordis-catalog
/**
 * Save the active trajectory and report whether replay requires approval.
 * @param agent - Owner of the recorded trajectory.
 * @param name - Optional human-selected skill name.
 * @param signal - Cancels before saving.
 * @returns The normalized skill name and recorded step count, or zero steps if no trajectory is active.
 */
compileRoutine(agent: Agent, name: string | null, signal: AbortSignal): Promise<{ skillName: string stepCount: number pendingReview?: boolean }>
```

Types: [Agent](core.md)

Source: [`packages/experimental/cua/src/index.ts`](../../packages/experimental/cua/src/index.ts)

<a id="ctxhostscreen--hostscreenservice"></a>

### `ctx.hostScreen` — `HostScreenService`

Host service mounted at `ctx.hostScreen`, consumed by takeover coordination (CU-10b), zoom-crop tools, and diagnostics.

```ts cordis-catalog
/**
 * Enumerate currently attached displays via the active host driver.
 * @param signal - optional cancellation signal.
 * @returns list of attached displays.
 */
listDisplays(signal?: AbortSignal): Promise<readonly DisplayInfo[]>

/**
 * Inspect target app, AX metadata, and secure-field status at logical display point `(x, y)`.
 * @param x - display-local horizontal coordinate in logical points.
 * @param y - display-local vertical coordinate in logical points.
 * @param displayId - optional target display id.
 * @param signal - optional cancellation signal.
 * @returns target inspection metadata.
 */
inspectTarget( x: number, y: number, displayId?: DisplayId, signal?: AbortSignal, ): Promise<HostScreenTargetInspection>

/**
 * Crop a region from the latest cached full-resolution frame stored under `key` (display id or
 * session key) without recapturing from the OS compositor.
 * @param key - cache key (display id or agent/session key).
 * @param rect - crop rectangle.
 * @param options - optional encoding format, quality, and cancellation.
 * @returns encoded zoom crop.
 */
cropLatestFrame(key: string, rect: CropRect, options?: CropFrameOptions): Promise<EncodedCrop>

/**
 * Subscribe to filtered non-synthetic person pointer and keyboard events.
 * @param handler - listener invoked for genuine person events.
 * @returns idempotent unsubscribe function.
 */
subscribePersonInput(handler: PersonInputHandler): () => void

/**
 * Subscribe to display hotplug and resolution change events.
 * @param handler - listener invoked on display reconfiguration.
 * @returns idempotent unsubscribe function.
 */
subscribeDisplayChanges(handler: DisplayChangeHandler): () => void

/**
 * Release any mouse buttons or modifier keys currently held by Tier-3 synthetic sequences.
 * @param signal - optional cancellation signal.
 * @returns released button names and modifier key codes.
 */
releaseHeldInputs(signal?: AbortSignal): Promise<ReleasedHeldInputs>

/**
 * Check OS permission preflight flags without prompting.
 * @param signal - optional cancellation signal.
 * @returns current permission flags and console lock state.
 */
checkPermissions(signal?: AbortSignal): Promise<HostScreenPermissions>

/**
 * Try each part of screen control now. The picture stays in memory and no input is sent.
 * @param signal - cancels the test.
 * @returns every step with its result.
 */
selfTest(signal?: AbortSignal): Promise<readonly HostScreenSelfTestStep[]>
```

Source: [`packages/experimental/computer-use-host-screen/src/types.ts`](../../packages/experimental/computer-use-host-screen/src/types.ts)

<a id="ctxscreensession--screensessionservice"></a>

### `ctx.screenSession` — `ScreenSessionService`

Service Definition mounted at `ctx.screenSession`. Owns full-screen session resolution, Session binding, state transitions, person takeover timers, double-Escape stop chords, review routing, orb visibility, and display providers.

```ts cordis-catalog
/**
 * Replace a person's standing choices for full-screen sessions; absent fields keep their value.
 * Switching sessions off stops the open ones.
 * @param choices - fields to replace.
 * @returns after every session stopped by the change has settled.
 */
configure(choices: Partial<ScreenSessionChoices>): Promise<void>

/**
 * Register a {@link ScreenDisplayProvider} until the returned disposer runs.
 * @param provider - display provider to make active for `resolve()` and display actions.
 * @returns idempotent disposer withdrawing this exact registration.
 */
registerDisplayProvider(provider: ScreenDisplayProvider): () => void

/**
 * Read the currently active display provider, if one is registered.
 * @returns active display provider or `undefined`.
 */
displayProvider(): ScreenDisplayProvider | undefined

/**
 * Resolve a caller request into an immutable {@link ScreenSessionSpec}.
 * Fills all defaults explicitly from validated plugin config and fails loudly on missing display,
 * unknown Session, or a model route lacking image input.
 * @param request - caller-supplied overrides.
 * @returns frozen, fully resolved specification ready for {@link open}.
 */
resolve(request: ScreenSessionRequest): ScreenSessionSpec

/**
 * Refresh displays and check model route image-input modalities against `ctx.llm`
 * when `request.modelRoute` is provided without pre-resolved `inputModalities`.
 * @param request - caller-supplied overrides.
 * @param signal - optional cancellation signal for display preparation and model lookup.
 * @returns frozen, fully resolved specification ready for {@link open}.
 */
resolveWithModelCheck(request: ScreenSessionRequest, signal?: AbortSignal): Promise<ScreenSessionSpec>

/**
 * Open a full-screen session bound to `spec.session` (binding an existing Session or creating a
 * new work Session), log `screen/opened`, emit `screen/state`, and return a live handle.
 * @param spec - resolved specification from {@link resolve}.
 * @param actor - principal opening this screen session.
 * @returns live handle owning the session's `AbortSignal`.
 */
open(spec: ScreenSessionSpec, actor: ScreenSessionActor): Promise<ScreenSessionHandle>

/**
 * Read an immutable snapshot of one open screen session.
 * @param id - screen session identifier.
 * @returns snapshot, or `undefined` when unknown or closed.
 */
get(id: ScreenSessionId): ScreenSessionSnapshot | undefined

/**
 * List snapshots of all currently open screen sessions in creation order.
 * @returns read-only list of open session snapshots.
 */
list(): readonly ScreenSessionSnapshot[]

/**
 * Look up the currently open screen session bound to work Session `sessionId`.
 * @param sessionId - bound work Session identifier.
 * @returns immutable snapshot of the open screen session, or `undefined` when none is bound.
 */
findBySession(sessionId: SessionId): ScreenSessionSnapshot | undefined

/**
 * Resolve the shared `InputLease` target key (`{ kind: 'host', displayId }`) owned by this screen session.
 * @param id - open screen session identifier.
 * @returns host input lease target descriptor.
 */
hostInputTarget(id: ScreenSessionId): InputLeaseTarget

/**
 * Acquire a shared in-flight agent input guard on the screen session's host `InputLease`.
 * Raises `ENVIRONMENT_INPUT_LEASED` during pause, review or a display takeover,
 * and `SCREEN_SESSION_INVALID_STATE` after completion.
 * @param id - open screen session identifier.
 * @param operation - dispatching provider and optional caller identifier.
 * @returns idempotent guard that MUST be released in `finally`.
 */
acquireHostInputGuard(id: ScreenSessionId, operation: EnvironmentInputOperation): TargetInputGuard

/**
 * Report whether agent input dispatches are currently blocked on this screen session's host `InputLease`.
 * @param id - open screen session identifier.
 * @returns `true` during pause, review, a display takeover or after completion.
 */
isHostInputBlocked(id: ScreenSessionId): boolean

/**
 * Inspect the active or draining exclusive host `InputLease` snapshot for this screen session.
 * @param id - open screen session identifier.
 * @returns lease snapshot when blocked, or `undefined` when unblocked.
 */
activeHostInputLease(id: ScreenSessionId): ComputerInputLeaseSnapshot | undefined

/**
 * Enter the `teaching` state with numbered overlay marks and no input dispatch, arming the
 * configured `teachMarkLifetimeMs` automatic expiry timer.
 * @param id - open screen session identifier.
 * @param marks - numbered overlay marks to present.
 */
startTeaching(id: ScreenSessionId, marks: readonly ScreenMark[]): void

/**
 * Replace the active `teaching` marks, refresh the configured `teachMarkLifetimeMs` timer,
 * and emit updated overlay marks. Passing an empty list clears marks and returns to `ready`.
 * @param id - open screen session identifier.
 * @param marks - refreshed numbered overlay marks.
 */
refreshTeachingMarks(id: ScreenSessionId, marks: readonly ScreenMark[]): void

/**
 * Cancel the active teach-mark timer, clear overlay marks, and return `teaching` to `ready`
 * (for example when the person clicks "Got it" or starts a fresh prompt).
 * @param id - open screen session identifier.
 */
clearTeachingMarks(id: ScreenSessionId): void

/**
 * Transition from `teaching` (or `ready` with retained marks) into `working` for a
 * `"Do it, and …"` follow-up in the same bound Session, clearing active overlay marks and
 * returning the prior annotated marks for target reuse.
 * @param id - open screen session identifier.
 * @param options - optional follow-up text and step caption.
 * @returns transition summary carrying reused marks and the new `working` state.
 */
continueFromTeaching(id: ScreenSessionId, options?: ContinueFromTeachingOptions): TeachToDoTransition

/**
 * List active global pinned "How you like things done" preferences from `ctx.memoryEngine`.
 * Fails with `SCREEN_MEMORY_UNAVAILABLE` when `ctx.memoryEngine` is not mounted.
 * @param options - optional slot key, resident anchor and global scope id override.
 * @returns ordered list of active global pinned preference facts.
 */
listPreferences(options?: ScreenPreferenceScopeOptions): Promise<readonly ScreenPreference[]>

/**
 * Store a new global pinned "How you like things done" preference fact in `ctx.memoryEngine`.
 * Fails with `SCREEN_MEMORY_UNAVAILABLE` when `ctx.memoryEngine` is not mounted.
 * @param statement - non-blank preference text authored by the person.
 * @param options - optional slot key, resident anchor, and global scope id override.
 * @returns newly committed pinned global preference fact.
 */
addPreference(statement: string, options?: AddScreenPreferenceOptions): Promise<ScreenPreference>

/**
 * Edit an existing preference by superseding the prior fact in `ctx.memoryEngine` (preserving
 * full bitemporal history, never mutating in place).
 * @param factId - active preference fact id to supersede.
 * @param statement - replacement non-blank preference text.
 * @param options - optional audit reason, resident anchor, and global scope id override.
 * @returns update result naming the superseded fact id and newly active preference fact.
 */
updatePreference( factId: FactId, statement: string, options?: UpdateScreenPreferenceOptions, ): Promise<ScreenPreferenceUpdateResult>

/**
 * Remove one active preference fact through `ctx.memoryEngine.forgetWithClosure`.
 * @param factId - active preference fact id to forget.
 * @param options - optional audit reason, resident anchor, and global scope id override.
 * @returns `D_closure` deletion receipt from `ctx.memoryEngine`.
 */
removePreference( factId: FactId, options?: RemoveScreenPreferenceOptions, ): Promise<EngineDeletionClosureReceipt>

/**
 * Clear all active global computer-use preferences through `ctx.memoryEngine.forgetWithClosure`
 * without touching unrelated global memory facts.
 * @param options - optional audit reason, resident anchor, and global scope id override.
 * @returns clear count, purged fact ids, and optional `D_closure` deletion receipt.
 */
clearPreferences(options?: RemoveScreenPreferenceOptions): Promise<ScreenPreferencesClearResult>

/**
 * Enter the `working` state with an optional initial step caption.
 * @param id - open screen session identifier.
 * @param step - optional caption describing the active step.
 */
startWorking(id: ScreenSessionId, step?: StepCaption): void

/**
 * Update the active step caption while in the `working` state.
 * @param id - open screen session identifier.
 * @param step - new step caption.
 */
updateStep(id: ScreenSessionId, step: StepCaption): void

/**
 * Record that a screen input action has been dispatched and is awaiting post-action verification.
 * @param id - open screen session identifier.
 * @param input - dispatched action verb, delivery tier, and optional label.
 */
markInputDispatched(id: ScreenSessionId, input: Omit<InFlightInputInfo, 'dispatchedAt'>): void

/**
 * Clear the pending unverified input marker after a subsequent look confirms screen state.
 * @param id - open screen session identifier.
 */
markInputVerified(id: ScreenSessionId): void

/**
 * Report non-synthetic person input from the native monitor. Accumulates pointer travel against
 * `thresholdPx` or pauses immediately on pointer button or key press, arming or resetting the
 * `resumeAfterMs` stillness timer unless pinned.
 * @param id - open screen session identifier.
 * @param input - pointer or keyboard event from the person.
 */
personInput(id: ScreenSessionId, input: PersonInput): void

/**
 * Pin or unpin person control. Pinning holds a pause indefinitely (entering a manual pause if
 * currently working); unpinning resumes work immediately.
 * @param id - open screen session identifier.
 * @param pinned - `true` to hold pause indefinitely; `false` to resume.
 */
pin(id: ScreenSessionId, pinned: boolean): void

/**
 * Wait until review and person control both end. Recheck the display lease and session state on each wake.
 * Rejects immediately if the session stops, closes, or `signal` aborts.
 * @param id - open screen session identifier.
 * @param signal - optional caller cancellation signal.
 * @returns resolution once agent input may proceed.
 */
waitUntilNotPaused(id: ScreenSessionId, signal?: AbortSignal): Promise<void>

/**
 * Handle a global Escape key press for the double-Escape stop chord.
 * First press while working arms the `stopChordMs` hint; second press within the window stops
 * cleanly. Escape during `review` never decides or cancels the pending approval.
 * @param id - open screen session identifier.
 * @param actor - optional principal attribution when the second press stops the session.
 * @returns whether the press armed a hint, stopped the session, or was ignored.
 */
escPress(id: ScreenSessionId, actor?: ScreenSessionActor): Promise<EscPressResult>

/**
 * Transition to `review` bound to one shared approval identifier (bar card and Inbox share it).
 * @param id - open screen session identifier.
 * @param approval - approval request id from `ctx.approval`.
 */
enterReview(id: ScreenSessionId, approval: ApprovalId): void

/**
 * Leave `review` without dropping a person takeover. An unavailable approval holds a manual pause.
 * @param id - open screen session identifier.
 * @param approval - approval request id matching the active review state.
 * @param outcome - closed approval outcome.
 * @param options - optional behavior overrides (such as handing control to the person on cancel).
 */
resolveReview( id: ScreenSessionId, approval: ApprovalId, outcome: ApprovalOutcome, options?: ReviewResolutionOptions, ): void

/**
 * Toggle bar visibility (orb mode) without changing the session's state or timers.
 * @param id - open screen session identifier.
 * @param hidden - `true` to collapse to the orb, `false` to show the bar.
 */
setHidden(id: ScreenSessionId, hidden: boolean): void

/**
 * Reveal the floating bar for an open screen session even if it was previously hidden or collapsed.
 * @param id - open screen session identifier.
 */
reveal(id: ScreenSessionId): void

/**
 * Mark an open screen session completed or failed, logging `screen/closed` once.
 * @param id - open screen session identifier.
 * @param outcome - terminal non-stop outcome (`'done'` or `'failed'`).
 * @param summary - optional final summary presented in the bar.
 */
finish(id: ScreenSessionId, outcome: 'done' | 'failed', summary?: string): void

/**
 * Stop an open screen session immediately: abort its controller, cancel timers, attach a
 * `"nothing is retried"` notice if the last dispatched input was unverified, and log `screen/closed`.
 * @param id - open screen session identifier.
 * @param actor - principal stopping the session.
 * @param reason - structured reason for stopping.
 * @returns resolution once stop teardown has settled.
 */
stop(id: ScreenSessionId, actor: ScreenSessionActor, reason: StopReason): Promise<void>

/**
 * Close a screen session, cleaning up all timers and listeners and logging `screen/closed` if
 * the session had not already reached a terminal state. Idempotent after close.
 * @param id - screen session identifier.
 * @returns resolution once resources are released.
 */
close(id: ScreenSessionId): Promise<void>
```

Types: [ApprovalId](approval.md) · [ApprovalOutcome](approval.md) · [ComputerInputLeaseSnapshot](environments.md) · [EngineDeletionClosureReceipt](memory.md) · [FactId](memory.md) · [InputLeaseTarget](environments.md) · [SessionId](core.md) · [TargetInputGuard](environments.md)

Source: [`packages/experimental/screen-session/src/types.ts`](../../packages/experimental/screen-session/src/types.ts)

<a id="cua-events"></a>

### `cua/*` events

<a id="cuabefore-action--waterfall"></a>

#### `cua/before-action` — waterfall

Allow, ask for human approval, or refuse before dispatching a CUA OS input action. Return a decision to gate the action or call `next()` to delegate; the default terminal handler returns `{ kind: 'allow' }`.

```ts cordis-catalog
/**
 * Allow, ask for human approval, or refuse before dispatching a CUA OS input action.
 * Return a decision to gate the action or call `next()` to delegate; the default terminal
 * handler returns `{ kind: 'allow' }`.
 * @param action - pending CUA input context including session, agent, target, action kind, and optional declared intent.
 * @param next - delegates to the next guard listener or the terminal allow handler.
 * @mode waterfall
 */
'cua/before-action'( action: CuaBeforeAction, next: () => Promise<CuaBeforeActionResult>, ): Promise<CuaBeforeActionResult>
```

Source: [`packages/experimental/cua/src/index.ts`](../../packages/experimental/cua/src/index.ts)

<a id="screen-events"></a>

### `screen/*` events

<a id="screenprotect-windows--emit"></a>

#### `screen/protect-windows` — emit

A screen picture or action is about to meet an Orsus window that this process cannot protect, or an action that did was sent.

```ts cordis-catalog
/**
 * A screen picture or action is about to meet an Orsus window that this process cannot protect, or an action that
 * did was sent.
 * @param request - which Orsus windows must also move out of the way of the action; `done` ends that.
 * @mode emit
 */
'screen/protect-windows'(request: { readonly stepAside: 'none' | 'bar' | 'all' | 'done' }): void
```

Source: [`packages/experimental/computer-use-host-screen/src/index.ts`](../../packages/experimental/computer-use-host-screen/src/index.ts)

<a id="screenreveal--emit"></a>

#### `screen/reveal` — emit

Root-bus request to reveal the floating bar for an already-open screen session.

```ts cordis-catalog
/**
 * Root-bus request to reveal the floating bar for an already-open screen session.
 * @param event - screen session id and bound work Session identifier to reveal.
 * @mode emit
 */
'screen/reveal'(event: ScreenRevealEvent): void
```

Source: [`packages/experimental/screen-session/src/events.ts`](../../packages/experimental/screen-session/src/events.ts)

<a id="screenstate--emit"></a>

#### `screen/state` — emit

Root-bus state transition, orb visibility change, or stop-chord hint update for one full-screen session. Drives the screen bar and overlay windows; never written to the Session log.

```ts cordis-catalog
/**
 * Root-bus state transition, orb visibility change, or stop-chord hint update for one
 * full-screen session. Drives the screen bar and overlay windows; never written to the
 * Session log.
 * @param event - latest screen session id, state machine variant, and orb visibility flag.
 * @mode emit
 */
'screen/state'(event: ScreenStateEvent): void
```

Source: [`packages/experimental/screen-session/src/events.ts`](../../packages/experimental/screen-session/src/events.ts)
<!-- END GENERATED cordis-surface -->
