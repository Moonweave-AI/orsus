# Autonomy

English | [中文](autonomy.zh.md)

The autonomy subsystem limits what resident Agents can do with tools. `ctx.autonomy` classifies each call into a charter `ActionClass` and computes the effective level. A `tools/pre-execute` listener turns it into a result, and a body guard checks it again when the tool body starts. The [resident Agent Note](../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.md) records the design, and the [package contract](../../packages/experimental/autonomy/README.md) records configuration and limits.

## Scope

The policy applies to calls whose Agent Session is bound to a resident through `ctx.residentBindings`, including an archived resident. Other Agents and agent-less calls pass through. The outer `run_code` transport is denied for residents because its inner calls cannot be confined. The listener is prepended, so a later listener cannot turn a denial into an allow.

## Action classes and levels

`ActionClass` and `AutonomyLevel` (L0 to L4) belong to the [resident subsystem](resident.md); the policy caps (external send, merge/deploy, spend at L2; workforce and charter changes at L1) are enforced when a charter is saved, not here.

A class comes from the first match among dynamic classifiers, declarations (`declare`), and built-in mappings. The built-ins cover file writes (`write`, `edit`, `str_replace_editor`), shell commands (`bash`, `pwsh`), read tools, and `todo_write`. Anything else, including an MCP tool whose server declares no class, is `external-send`.

A file write or shell `workdir` outside the permitted directories (the Session worktree plus registered write scopes) is a scope violation. It is rejected before any level applies, so a charter at L4 cannot permit it. Shell commands matching a configured merge/deploy pattern are `merge-deploy`.

## Effective level

`effective = min(charter.autonomy[class], duty level, task override)`, and at most 1 while the turn carries untrusted input. Untrusted input is recorded with `noteInput`; a `verified` input clears it and an `internal` input leaves it unchanged. The duty and task levels come from `bindTurn`.

## Results

Only an exact definition registered with `registerReadTool` can execute. Every other tool has no verified execution capability, so even L4 turns it into a draft or a denial.

| Level | Result |
|---|---|
| L0 | Deny with `AUTONOMY_L0`. |
| L1 | Store a draft through the inbox port and deny with the draft id in the reason. The model sees a tool error; nothing runs. |
| L2 | Ask the approval waterfall. The human-inbox answerer posts the approval item, and only a one-time grant lets the body run. |
| L3 | Allow without approval, and after the body ran post a report to the inbox. A call without an inbox is denied before it starts. A report that cannot be stored is logged and added to the tool result as a notice. |
| L4 | Allow. |

The inbox port (`AutonomyInboxPort`) posts drafts and reports. With the `humanInbox` and `residents` services mounted, the plugin registers a port that addresses the humans in the resident's charter escalation, or the configured `fallbackApprovers`, and fails the post when neither exists.

## Limits

`tools/pre-execute` receives parsed arguments, so the gate decides on what the call will do, not on what the model says about it. Arguments that claim approval have no effect, and the body guard denies a call that reaches the body without its own grant. Symlink escapes, `cd` inside a command, and obfuscated commands are outside lexical path checks. Turn context and untrusted flags are in memory per Host process; the duty package must call `bindTurn` and `noteInput` for duty levels and the untrusted cap to apply. A process stop between an L3 body and its report loses the report; only read-lease tools execute at L3, so the loss is bounded to a local read. If a wrapper skips post-execute, a `tools/result` observer posts the report or logs `AUTONOMY_REPORT_FAILED`. Until Host code calls `bindTurn` and `noteInput`, every turn is untrusted and the effective level is at most 1.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxautonomy--autonomyservice"></a>

### `ctx.autonomy` — `AutonomyService`

Action-class classification, turn context, and the inbox seam for resident Agents.

```ts cordis-catalog
/**
 * Declare the class of a tool by name.
 * @param toolName - registered tool name.
 * @param actionClass - class the tool belongs to.
 * @returns an idempotent disposer that removes this declaration if it is current.
 */
declare(toolName: string, actionClass: ActionClass): () => void

/**
 * Add a dynamic classifier; the latest registration is asked first.
 * @param classifier - the classifier.
 * @returns an idempotent disposer for this registration.
 */
registerClassifier(classifier: ToolClassifier): () => void

/**
 * Add directories beyond the task worktree to draft classification.
 * @param resolver - maps a Session and charter to directories.
 * @returns an idempotent disposer for this registration.
 */
registerWriteScope(resolver: WriteScopeResolver): () => void

/**
 * Register one exact definition whose body only observes local state. The
 * provider must perform its own read authorization and must not launch code,
 * write, or contact an external endpoint through this definition.
 * @param tool - the same definition registered with the tool runtime.
 * @returns an idempotent disposer for this registration.
 * @throws TypeError when the definition lacks an own execution function.
 */
registerReadTool(tool: Readonly<ToolDefinition>): () => void

/**
 * Read the current identity of a registered read tool.
 * @param tool - the exact definition resolved by the tool runtime.
 * @returns the process-local registration identity, if present.
 */
readToolLease(tool: Readonly<ToolDefinition>): symbol | undefined

/**
 * Provide the inbox operations; at most one provider is active.
 * @param port - the inbox operations.
 * @returns an idempotent disposer for this provider registration.
 * @throws AutonomyInboxConflict when a provider is already registered.
 */
registerInbox(port: AutonomyInboxPort): () => void

/**
 * Classify one call in the context of a Session.
 * @param agent - calling Agent, for write scope lookup.
 * @param toolName - registered tool name.
 * @param input - parsed model arguments.
 * @param charter - the calling resident's charter.
 * @param tool - the definition the Agent resolves for the name, when known.
 * @returns the class, or the scope violation.
 */
classify(agent: Agent, toolName: string, input: unknown, charter: Charter, tool?: Readonly<ToolDefinition>): ActionClassification

/**
 * Capture the current turn before starting a producer operation that can wait.
 * @param session - exact live Session that owns the input.
 * @returns the committed live turn's token, if a turn is open.
 */
turnToken(session: Session): AutonomyTurnToken | undefined

/**
 * Bind duty and task limits and reset input trust within the captured turn.
 * @param session - exact live Session that owns the turn.
 * @param token - token captured by the producer before it could wait.
 * @param limits - current duty and task limits, or undefined to clear them.
 * @returns whether the update was accepted for the current turn.
 */
bindTurn(session: Session, token: AutonomyTurnToken, limits: TurnAutonomy | undefined): boolean

/**
 * Record trust authenticated by the current Host producer. Unknown and
 * untrusted input cap the effective level at L1. Internal input preserves
 * the cap and only a verified input lifts it.
 * @param session - exact live Session that claimed the input.
 * @param token - token captured by the producer before it could wait.
 * @param trust - the producer's trust decision.
 * @returns whether the update was accepted for the current turn.
 */
noteInput(session: Session, token: AutonomyTurnToken, trust: InputTrust): boolean

/**
 * Compute the effective level of one call.
 * @param agent - calling Agent.
 * @param toolName - registered tool name.
 * @param input - parsed model arguments.
 * @param charter - the calling resident's charter.
 * @param readTool - whether a live lease attests the exact resolved definition as read-only.
 * @param tool - the definition the Agent resolves for the name, when known.
 * @returns every level that went into the result.
 */
evaluate( agent: Agent, toolName: string, input: unknown, charter: Charter, readTool?: boolean, tool?: Readonly<ToolDefinition>, ): AutonomyEvaluation

/**
 * Decide an external action from the authorizer's allowance and the policy cap.
 * Allowance 0 denies the action. Any higher allowance still requires a standing or fresh approval.
 * @param input - the action class, trust, and approvals already on record.
 * @returns allow, approval, or deny.
 */
decideExternal?(input: ExternalAutonomyInput): ExternalAutonomyDecision

/**
 * Remember ceilings for the Session and bind them when a turn is already open.
 * A later `turn/start` copies ceilings stored before the turn opened.
 * @param session - the resident Session the trigger will run on.
 * @param limits - duty and task ceilings. `budgetCap` counts tokens that assistant messages report from this call on;
 * once spent, every action evaluates to level 0.
 * @returns false when a live turn rejected the binding.
 */
applyTriggerLimits?(session: Session, limits: TriggerLimitInput): boolean

/**
 * The registered inbox operations.
 * @returns the port, or undefined when no provider is registered.
 */
inbox(): AutonomyInboxPort | undefined
```

Types: [ActionClass](resident.md) · [Agent](core.md) · [Charter](resident.md) · [Session](session.md) · [ToolDefinition](tools.md)

Source: [`packages/experimental/autonomy/src/types.ts`](../../packages/experimental/autonomy/src/types.ts)

<a id="ctxautonomycaps--autonomycapservice"></a>

### `ctx.autonomyCaps` — `AutonomyCapService`

Persistent cap that limits every action class of one resident to level 1 (draft for human review). The cap applies at every autonomy evaluation, so it also invalidates approvals granted before it.

```ts cordis-catalog
/**
 * Store a level 1 cap after rechecking the observed Session and resident. Repeating the call for a
 * capped resident changes nothing.
 * @param request - resident, observed Session, reason, and optional incident id.
 * @returns the stored cap and whether it already existed.
 * @throws AutonomyCapStale when the Session is not bound to that resident, or the resident is missing or archived.
 * @throws AutonomyCapsClosed when the autonomy plugin unloads.
 */
lower(request: LowerAutonomyRequest): Promise<AutonomyCapReceipt>

/**
 * Remove a cap after verifying that the approval comes from an editor of the resident's persona page.
 * @param residentId - capped resident.
 * @param approval - human approval judged against the resident's current persona page.
 * @returns the removed cap.
 * @throws AutonomyNotCapped when the resident has no cap.
 * @throws CharterApprovalRejected when the approval's principal may not approve; the cap stays.
 * @throws CharterVerificationFailed when the approval cannot be checked; the cap stays.
 * @throws AutonomyCapsClosed when the autonomy plugin unloads.
 */
release(residentId: ResidentId, approval: ApprovalRef): Promise<AutonomyCapRecord>

/**
 * Read a resident's cap.
 * @param residentId - resident to look up.
 * @returns the cap, or undefined when the resident is not capped.
 */
capOf(residentId: ResidentId): AutonomyCapRecord | undefined
```

Types: [ApprovalRef](resident.md) · [ResidentId](resident.md)

Source: [`packages/experimental/autonomy/src/caps-types.ts`](../../packages/experimental/autonomy/src/caps-types.ts)

<a id="autonomy-events"></a>

### `autonomy/*` events

<a id="autonomyuntrusted-send-drafted--emit"></a>

#### `autonomy/untrusted-send-drafted` — emit

A resident turn that carried untrusted input attempted an external send and the call was stored as an inbox draft without running. Observers must not block: the tool denial does not wait for them.

```ts cordis-catalog
/**
 * A resident turn that carried untrusted input attempted an external send and the call was stored as an inbox draft
 * without running. Observers must not block: the tool denial does not wait for them.
 * @param residentId - resident that attempted the send.
 * @param sessionId - calling Session id.
 * @param toolName - the drafted external-send tool.
 * @mode emit
 */
'autonomy/untrusted-send-drafted'(residentId: ResidentId, sessionId: string, toolName: string): void
```

Types: [ResidentId](resident.md)

Source: [`packages/experimental/autonomy/src/index.ts`](../../packages/experimental/autonomy/src/index.ts)
<!-- END GENERATED cordis-surface -->
