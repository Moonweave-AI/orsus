# Autonomy

English | [中文](autonomy.zh.md)

The autonomy subsystem limits what resident Agents can do with tools. `ctx.autonomy` classifies each call into a charter `ActionClass` and computes the effective level. A `tools/pre-execute` listener turns it into a result, and a body guard checks it again when the tool body starts. The [resident Agent Note](../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.md) records the design, and the [package contract](../../packages/experimental/autonomy/README.md) records configuration and limits.

## Scope

The policy applies to calls whose Agent Session is bound to a resident through `ctx.residentBindings`, including an archived resident. Other Agents and agent-less calls pass through. The outer `run_code` transport is denied for residents because its inner calls cannot be confined. The listener is prepended, so a later listener cannot turn a denial into an allow.

## Action classes and levels

`ActionClass` and `AutonomyLevel` (L0 to L4) belong to the [resident subsystem](resident.md); the policy caps (external send, merge/deploy, spend at L2; workforce changes at L3) are enforced when a charter is saved, not here.

A class comes from the first match among dynamic classifiers, declarations (`declare`), and built-in mappings. The built-ins cover file writes (`write`, `edit`, `str_replace_editor`), shell commands (`bash`, `pwsh`), read tools, and `todo_write`. Anything else, including an MCP tool whose server declares no class, is `external-send`.

A file write or shell `workdir` outside the permitted directories (the Session worktree plus registered write scopes) is a scope violation. It is rejected before any level applies, so a charter at L4 cannot permit it. Shell commands matching a configured merge/deploy pattern are `merge-deploy`.

Stage 2 adds classes beyond the charter's nine, named by `Stage2ActionClass` and derived from the call by built-in rules (`environment` with `request_change` or `restore`, `image_generate`, `image_edit`, `speech_synthesize`, `capability_request`, and `campaign` with `package`) or declared with `declare`. Each has an `ActionClassPolicy`: its kind and the charter class that bounds its level. The plugin registers every policy with `registerActionClass`; a `routine` class follows its charter class (`media-generate` follows spend, `commerce-stage` follows write-domain), and a deployment may replace a routine or sensitive policy. A `sensitive` class (`environment-widen`, `environment-destroy`, `egress-widen`, `capability-install`, `external-send`, `calendar-accept`, `publish`, `deploy`, `hardware-flash`) asks a human for each call at every level, and the approval stores no allowance. `external-send` is also a charter class, so its level still bounds the call; it applies to a tool that declares it and to an undeclared tool without an effect lease that may write (an MCP tool without a declared class), while an undeclared tool with an effect lease, under a task owner's admission, or read-only keeps the level-bound class. `registerActionClass` rejects `routine` for a sensitive class with `AutonomySensitiveClassRelaxed`. A `never` class (`trade`, `payment`, `transfer`, `purchase-confirm`) is denied with `AUTONOMY_NEVER_CLASS` at every level and after any approval; `registerActionClass` rejects another kind for it with `AutonomyNeverClassChanged`. A sensitive class without an inbox is denied with `AUTONOMY_NO_INBOX`.

## Effective level

`effective = min(charter.autonomy[class], duty level, task override)`, and at most 1 while the turn carries untrusted input. A turn starts untrusted. A [verified owner prompt](../../packages/experimental/autonomy/README.md#input-trust), when the deployment turns verification on, or a producer's `noteInput` `verified` decision lifts the limit; `internal` input leaves it unchanged. The duty and task levels come from `bindTurn`.

## Results

Only a definition with a live effect lease from its provider (`ctx.tools.attestEffect`) can execute, within the [plugin permission](../../packages/experimental/autonomy/README.md#understand-the-implementation) of the charter. Every other tool has no verified execution capability, so even L4 turns it into a draft or a denial.

| Level | Result |
|---|---|
| L0 | Deny with `AUTONOMY_L0`. |
| L1 | Store a draft through the inbox port and deny with the draft id in the reason. The model sees a tool error; nothing runs. |
| L2 | Ask the approval waterfall. The human-inbox answerer posts the approval item, and only a one-time grant lets the body run. A write through an `ask` plugin also needs a human approval of that item at L3 and L4. |
| L3 | Allow without approval, and after the body ran post a report to the inbox. A call without an inbox is denied before it starts. A report that cannot be stored is logged and added to the tool result as a notice. |
| L4 | Allow. |

The inbox port (`AutonomyInboxPort`) posts drafts and reports. With the `humanInbox` and `residents` services mounted, the plugin registers a port that addresses the humans in the resident's charter escalation, or the configured `fallbackApprovers`, and fails the post when neither exists.

## Inbox continuations

An unattended activation (a turn bound to a duty by `applyTriggerLimits`) has no human to wait for. When one of its calls needs an approval, the gate suspends the call instead of asking: `AutonomyContinuationPort.suspend` stores an inbox approval item that carries a continuation (the activation id, the call's tool and arguments, and the SHA-256 of the arguments text) and the call is denied with `AUTONOMY_SUSPENDED`, so the turn ends. The model sees that the call was held in the inbox. When a human approves the item, the plugin wakes the Session with an instruction to repeat the identical call. The repeated call runs when `consume` finds an approved, unspent item for the same Session, tool, and argument hash that was decided less than the human inbox's `continuationGrantMinutes` ago. Marking the item spent is part of the same storage transaction, so the call runs once, also after a Host restart. A changed argument, a second call, a rejected or expired item, and a lapsed approval are suspended again with a new item. A continuation approval stores no allowance or scope grant. An unanswered item expires after `continuationTtlMinutes`. The item's body adds the line "The turn carried untrusted input." when the turn did, and a call whose arguments exceed `maxApprovalArgumentChars` is refused with `AUTONOMY_APPROVAL_UNREVIEWABLE` before it is held. The admission is at most once: the single use is spent when the gate admits the call, so a refusal at the body check afterward, or a Host stop between the two, does not restore it. Only the originating Session is woken; a Session that is running a turn is woken when it next goes idle while the grant lasts, and an approval that lands while the Host is stopped is not woken, though the approved item still admits the next identical call until the grant lapses. A foreground approval, where a human is present, keeps the inline request and creates no continuation. Without an inbox provider that implements `suspendToolCall` and `consumeContinuation`, the gate asks inline as before.

## Limits

`tools/pre-execute` receives parsed arguments, so the gate decides on what the call will do, not on what the model says about it. Arguments that claim approval have no effect, and the body guard denies a call that reaches the body without its own grant. Symlink escapes, `cd` inside a command, and obfuscated commands are outside lexical path checks. Turn context and untrusted flags are in memory per Host process; a Host producer must call `bindTurn` for duty levels to apply. A process stop between an L3 body and its report loses the report; the Session log still records the call. If a wrapper skips post-execute, a `tools/result` observer posts the report or logs `AUTONOMY_REPORT_FAILED`. Without a verified owner prompt or a producer decision, a turn is untrusted and the effective level is at most 1. Prompt verification is off by default, never applies again to a Session whose log holds unverified input, and is not lowered by tool results.

<a id="taint-and-sinks"></a>
## Taint and sinks

`ctx.taint` ([package contract](../../packages/experimental/taint/README.md)) keeps, for every Session, the lowest trust that influenced the model since the last human-verified input. It is separate from the resident-only turn trust above: it applies to every Agent and is folded from the Session log (admitted message labels and `plugin:taint/observed` records), so a resumed Session has the same state. Web, browser, MCP, channel, feed, plugin-market, recalled-memory, resident self-summary (`selfSummaryTrust: 'untrusted'`), untrusted-skill, unwritten-file, Space, data/project-graph, job/terminal-output, agent-relayed chat, unstamped work, and unstamped bus input, and the output of delegated work make it `untrusted`; only a person's own verified message clears it, not a scheduled trigger.

While the state is `untrusted`, sink rules and workspace/skill path gates run before any read shortcut; a tool call runs without approval only when no sink rule applies and its tool is attested read-only or named in exact `routineTools` (wildcards are rejected). Every other call — including outbound fetch/search/feed/MCP resource tools, `plugin_manager` `review_update`, out-of-workspace file writes/`working_directory`, skill-definition writes, and `write`/`edit` `sandbox_permissions` widening — enters one of nine sink classes (`external-send`, `external-write`, `egress-widen`, `credential-use`, `capability-install`, `environment-widen`, `memory-write` requesting `verified` trust, `space-write-shared`, or `unclassified-tool`) and applies the configured policy: allow, ask the approval service, or refuse with a typed denial. A classifier `routine` answer never lifts a call that a sink rule or path rule names, and an `ask` from another `tools/pre-execute` listener (for example a PreToolUse hook) is replaced by the taint ask, so a stored allowance cannot answer a tainted sink call. Sink asks register `freshApproval: true` with `ctx.approval.requireFreshApproval` and persist it on inbox items: `ui-approval`, `workspace-comms`, and `InlineApprovalBar` omit `pluginId` and multi-use scopes, `human-inbox.decide` rejects non-`once` scopes, `approveOpenMatching` and `autonomy`'s `disposeAsyncCredits` skip `freshApproval` items, and `ApprovalService.unblockForSession` never auto-allows them on `danger-full-access` or `setPolicy('never')`. Executed tainted shell and `run_code` calls taint `cwd`, `workdir`, workspace root, enclosing Host `trustedFileRoots` roots, and out-of-`cwd` path tokens in `taint_file` keyed per individual filesystem or leased environment id. The decision is made in the executor, so a schema or prompt cannot bypass it. The same state switches the egress of the Session's leased environments to `strict`. Approval outside a foreground turn is held as an inbox continuation (see Inbox continuations below).

For computer use, `computer-use-guard` enforces the same untrusted-input boundary on `cua/before-action`: sensitive steps in a tainted Session escalate to a fresh human `Ask` (`freshApproval: true`) even when the executing agent runs under Full autonomy, committing steps whose recipients do not appear in the person's request escalate with `recipientFromUntrustedPage: true` ("This recipient came from the page") regardless of autonomy level, and never-operate classes (Orsus self-operation, password managers, OS privacy panes, secure text fields, payments, guard settings, and CAPTCHAs) remain refused at every level.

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
declare(toolName: string, actionClass: AutonomyActionClass): () => void

/**
 * Register how a Stage 2 class limits calls. The plugin registers every class of `STAGE2_ACTION_POLICIES` when it
 * starts; a deployment or package may replace a routine or sensitive policy, and a never class stays never.
 * @param actionClass - the class.
 * @param policy - its kind and the charter class that bounds it.
 * @returns an idempotent disposer that restores the previous policy if this registration is current.
 * @throws AutonomyNeverClassChanged when the class is a never class and the policy is not `never`.
 */
registerActionClass(actionClass: Stage2ActionClass, policy: ActionClassPolicy): () => void

/**
 * The limit of a class.
 * @param actionClass - any class a tool declares.
 * @returns `routine` with its charter class for the nine charter classes, and the registered policy for a Stage 2 class.
 * An unregistered Stage 2 class is `sensitive`, so a missing registration cannot widen access.
 */
actionClassPolicy(actionClass: AutonomyActionClass): ActionClassPolicy

/**
 * The unattended activation that the open turn of a Session belongs to.
 * @param session - exact live Session.
 * @returns the activation, or undefined for a foreground turn, no open turn, or unreadable turn state.
 */
activationOf(session: Session): AutonomyActivation | undefined

/**
 * Whether a ceiling below Full access binds the current turn: a trigger or duty limit, a persistent resident cap, a
 * spent trigger budget, or unreadable turn state. Full access never lifts such a ceiling.
 * @param session - Session of the resident.
 * @param resident - the resident.
 * @returns whether the matrix and its ceilings must be applied even at Full access.
 */
limitsFullAccess(session: Session, resident: ResidentId): boolean

/**
 * Whether the open turn of a Session works only on prompts the person at this Host typed.
 * @param session - exact live Session.
 * @returns false once a member, room, schedule, trigger, or other agent asked for work in the turn, and for no open
 * turn or unreadable turn state.
 */
promptedByOwner(session: Session): boolean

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
 * Provide the inbox operations; at most one provider is active.
 * @param port - the inbox operations.
 * @returns an idempotent disposer for this provider registration.
 * @throws AutonomyInboxConflict when a provider is already registered.
 */
registerInbox(port: AutonomyInboxPort): () => void

/**
 * Add a provider that names calls needing a decision for a reason outside the autonomy level, such as untrusted input.
 * The autonomy gate then asks once with the provider's reason, with the whole call shown and no standing allowance
 * applied, or defers a refusal to the provider without prompting or changing a charter.
 * @param gate - returns the decision for a pending call (see {@link SinkAsk}), or undefined when the provider has none.
 * @returns an idempotent disposer.
 */
registerSinkGate(gate: (exec: ToolExecution) => { readonly policy: 'refuse' | 'approve' readonly reason?: string readonly displayReason?: { readonly en: string; readonly [locale: string]: string } } | undefined): () => void

/**
 * The decision of the registered sink gates for one call.
 * @param exec - the pending call.
 * @returns the decision (see {@link SinkAsk}): `refuse` when any gate refuses, else the first `approve`, else undefined.
 */
sinkAskOf(exec: ToolExecution): { readonly policy: 'refuse' | 'approve' readonly reason?: string readonly displayReason?: { readonly en: string; readonly [locale: string]: string } } | undefined

/**
 * Record that a human approved this call through the autonomy gate with its sink reason shown.
 * @param exec - the approved call.
 */
noteSinkApproved(exec: ToolExecution): void

/**
 * Whether {@link noteSinkApproved} recorded this call, so the sink provider need not ask again.
 * @param exec - the pending call.
 * @returns true when a human approved it through the autonomy gate.
 */
sinkApproved(exec: ToolExecution): boolean

/**
 * Whether the autonomy gate is currently probing downstream listeners before running its own
 * single fresh-approval prompt for this sink call, so downstream sink providers skip duplicate
 * `describeToolApproval` registration.
 * @param exec - the pending call.
 * @returns true while autonomy owns the in-flight sink approval for this call.
 */
isAwaitingSinkApproval?(exec: ToolExecution): boolean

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
 * List the lifetimes a human may choose when approving one call. A sensitive call, such as a command, an outside
 * send, a merge, or a workforce change, is approved one call at a time and can only be allowed `once` or `always`.
 * @param residentId - resident whose call it is.
 * @param toolName - registered tool name.
 * @param input - parsed model arguments of the call.
 * @returns the scopes in menu order. A tool that only its definition classifies, such as an MCP tool, is judged by
 * the default class, which is sensitive; the gate decides with the definition when the human decides.
 */
approvalScopes(residentId: ResidentId, toolName: string, input: unknown): readonly ApprovalScope[]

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
 * Ask a human to confirm a stored fact as `verified`. Only a human decision on the posted item can apply it.
 * @param request - the resident, fact, statement, and asking Session.
 * @returns the id of the inbox item.
 * @throws AutonomyMemoryConfirmationUnavailable when no inbox provider is registered or the port lacks confirmation support.
 * @throws AutonomyNoRecipient when the resident has no human recipient.
 */
requestMemoryConfirmation(request: MemoryConfirmationRequest): Promise<InboxItemId>

/**
 * Register the one function that applies an approved memory confirmation; at most one is active.
 * @param handler - applies the approval.
 * @returns an idempotent disposer for this registration.
 * @throws AutonomyMemoryConfirmationConflict when a handler is already registered.
 */
registerMemoryConfirmation(handler: MemoryConfirmationHandler): () => void

/**
 * Report whether the open turn of a Session has no verified input, the state in which every effective level is
 * capped at L1. A turn that took any unverified input, a Session without an open turn, and an unreadable turn
 * state all count as untrusted. This is a read; it changes nothing.
 * @param session - exact live Session.
 * @returns true when the turn is capped at L1 for lack of verified input.
 */
turnUntrusted(session: Session): boolean

/**
 * Report the admitted input trust of the open turn of a Session: `verified` when the turn holds verified input,
 * `internal` when it admitted internal input without any untrusted input, and `untrusted` otherwise (including
 * when no turn is open or its state is unreadable). This is a read; it changes nothing.
 * @param session - exact live Session.
 * @returns the turn's admitted input trust.
 */
turnInputTrust(session: Session): InputTrust

/**
 * Compute the effective level of one call.
 * @param agent - calling Agent.
 * @param toolName - registered tool name.
 * @param input - parsed model arguments.
 * @param charter - the calling resident's charter.
 * @param effect - the provider-attested effect of this call. `read` classifies it as a read; `write` never
 * classifies as a read; absent leaves classification to the declarations and classifiers.
 * @param tool - the definition the Agent resolves for the name, when known.
 * @param classified - the result of {@link AutonomyService.classify} for this same call, reused instead of classifying again.
 * @returns every level that went into the result.
 */
evaluate( agent: Agent, toolName: string, input: unknown, charter: Charter, effect?: ToolEffect, tool?: Readonly<ToolDefinition>, classified?: ActionClassification, ): AutonomyEvaluation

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

/**
 * Register a contextual risk reviewer consulted for Tier 2 actions under `auto` ("Approve for me") mode.
 * The most recently registered reviewer wins until disposed.
 * @param reviewer - contextual reviewer implementation.
 * @returns an idempotent disposer that removes this registration.
 */
registerContextualReviewer?(reviewer: ContextualRiskReviewer): () => void

/**
 * Read the active explicitly registered contextual reviewer, if any.
 * @returns the active reviewer, or undefined when none is registered.
 */
contextualReviewer?(): ContextualRiskReviewer | undefined

/**
 * Decide what a command-line agent wants to do, by the rules that apply to a Session's own tools: lasting answers, the
 * risk rules, and the reviewer. For an agent's Session the caller handles full access and the `never` policy. Without
 * those rules the decision is `ask`.
 * @param request - the action, for an agent's Session or for a run without one.
 * @returns the decision; `ask` carries the card fields and stores a lasting answer through `remember`. Never rejects.
 */
decideHarnessAction?(request: HarnessActionRequest): Promise<HarnessActionDecision>

/**
 * Add a static `allow` / `ask` / `deny` rule to the smart risk policy evaluator.
 * @param rule - rule to add.
 * @returns an idempotent disposer that removes this rule.
 */
addRiskRule?(rule: RiskRule): () => void

/**
 * Remember an approved Tier 2 pattern for one session so repeated safe calls do not re-prompt.
 * @param sessionId - Session id.
 * @param pattern - canonical pattern key or glob pattern.
 * @param grantedBy - person whose lasting choice this is, when known; named on the approvals the pattern answers.
 */
rememberSessionPattern?(sessionId: SessionId, pattern: string, grantedBy?: PrincipalId): void

/**
 * List remembered Tier 2 patterns for one session.
 * @param sessionId - Session id.
 * @returns remembered pattern strings.
 */
rememberedPatterns?(sessionId: SessionId): readonly string[]

/**
 * Read the structured risk audit log recorded for one session.
 * @param sessionId - Session id.
 * @returns chronological audit entries.
 */
riskAuditLog?(sessionId: SessionId): readonly RiskAuditEntry[]

/**
 * Read the bounded global risk audit log across sessions (including persisted entries loaded across restarts).
 * @param filter - optional Session, Resident, or tail limit filter.
 * @returns chronological matching audit entries.
 */
allRiskAuditLog?(filter?: { readonly sessionId?: SessionId | undefined readonly residentId?: ResidentId | undefined readonly limit?: number | undefined }): readonly RiskAuditEntry[]
```

Types: [Agent](core.md) · [Charter](resident.md) · [InboxItemId](approval.md) · [PrincipalId](resident.md) · [ResidentId](resident.md) · [Session](session.md) · [SessionId](core.md) · [ToolDefinition](tools.md) · [ToolEffect](tools.md) · [ToolExecution](tools.md)

Source: [`packages/experimental/autonomy/src/types.ts`](../../packages/experimental/autonomy/src/types.ts)

<a id="ctxautonomyallowancecontroller--allowancecontroller"></a>

### `ctx.autonomyAllowanceController` — `AllowanceController`

Controller of the `autonomyAllowance` namespace.

```ts cordis-catalog
/**
 * List the allowances of the caller's Space, newest first.
 * @param request - optional agent and ended-allowance selection.
 * @param signal - cancels the call.
 * @returns the allowances of agents whose persona page is in the caller's Space.
 */
@Remote('list') async list(request: ListAllowancesRequest, signal: AbortSignal): Promise<readonly AllowanceView[]>

/**
 * List the "from now on" answers that still cover calls, newest first.
 * @param signal - cancels the call.
 * @returns the answers for agents of the caller's Space, and for its owner those of ordinary Sessions by folder.
 */
@Remote('listAnswers') async listAnswers(signal: AbortSignal): Promise<readonly LastingAnswerView[]>

/**
 * Take back one "from now on" answer; the next call that it covered asks again. An answer already taken back is
 * accepted, so two open windows do not disagree.
 * @param request - kind and id of the answer.
 * @param signal - cancels the call before the change starts.
 * @throws RemoteError `autonomy-allowance/not-found` when the caller cannot see an answer with that id.
 */
@Remote('withdrawAnswer') async withdrawAnswer(request: WithdrawAnswerRequest, signal: AbortSignal): Promise<void>

/**
 * Revoke one allowance of the caller's Space. Revoking an already revoked allowance returns it unchanged.
 * @param request - the allowance id.
 * @param signal - cancels the call before the revocation starts.
 * @returns the revoked allowance.
 * @throws RemoteError `autonomy-allowance/not-found` when no allowance of the caller's Space has that id.
 */
@Remote('revoke') async revoke(request: RevokeAllowanceRequest, signal: AbortSignal): Promise<AllowanceView>
```

Source: [`packages/experimental/autonomy/src/allowance-controller.ts`](../../packages/experimental/autonomy/src/allowance-controller.ts)

<a id="ctxautonomyallowances--autonomyallowanceservice"></a>

### `ctx.autonomyAllowances` — `AutonomyAllowanceService`

Stored approvals that cover later calls. An allowance never exceeds the resident's autonomy: it replaces only the human approval of a call that reached the approval step, so levels 0 and 1, scope violations, plugin permissions that refuse the call, and persistent caps still apply.

```ts cordis-catalog
/**
 * Store an allowance.
 * @param request - lifetime, resident, tool, and the human decision that authorizes it.
 * @returns the stored record.
 * @throws AllowanceInvalid when the scope and session binding disagree, the resident is missing or archived, the
 *   session is not bound to that resident, or a `session` or `hour` allowance is asked for a sensitive call.
 * @throws AllowanceClosed when the autonomy plugin unloads.
 */
grant(request: GrantAllowanceRequest): Promise<AllowanceRecord>

/**
 * Cover one call with the earliest matching active allowance, and record the use.
 * @param call - resident, Session, tool, and arguments of the call.
 * @returns the allowance that covered the call; undefined when none matches.
 * @throws AllowanceClosed when the autonomy plugin unloads.
 */
use(call: AllowanceCall): Promise<AllowanceRecord | undefined>

/**
 * Cover one call with allowances given for similar calls, and record the use on the one that covers its first key.
 * @param call - resident, Session, and keys of the call.
 * @returns that allowance; undefined when a key is not covered.
 * @throws AllowanceClosed when the autonomy plugin unloads.
 */
useSimilar(call: SimilarCall): Promise<AllowanceRecord | undefined>

/**
 * Revoke one allowance. Repeating the call for a revoked allowance returns it unchanged.
 * @param id - allowance to revoke.
 * @param by - member who revokes.
 * @returns the revoked record.
 * @throws AllowanceNotFound when no allowance has that id.
 * @throws AllowanceClosed when the autonomy plugin unloads.
 */
revoke(id: AllowanceId, by: PrincipalId): Promise<AllowanceRecord>

/**
 * Revoke every active allowance of a resident, for example when the agent is retired.
 * @param residentId - resident whose allowances end.
 * @returns the allowances this call revoked; empty when none was active.
 * @throws AllowanceClosed when the autonomy plugin unloads.
 */
revokeResident(residentId: ResidentId): Promise<readonly AllowanceRecord[]>

/**
 * Read allowances, newest first.
 * @param filter - resident and ended-allowance selection.
 * @returns the matching records.
 */
list(filter?: AllowanceFilter): readonly AllowanceRecord[]

/**
 * Read one allowance.
 * @param id - allowance id.
 * @returns the record, or undefined when none has that id.
 */
get(id: AllowanceId): AllowanceRecord | undefined

/**
 * Derive the current status of a record by the store clock.
 * @param record - a stored record.
 * @returns why the allowance does or does not cover calls now.
 */
statusOf(record: AllowanceRecord): AllowanceStatus

/**
 * Record expiries that the clock has passed and delete ended records older than the retention period.
 * @returns the allowances this sweep newly marked expired.
 */
sweep(): Promise<readonly AllowanceRecord[]>
```

Types: [PrincipalId](resident.md) · [ResidentId](resident.md)

Source: [`packages/experimental/autonomy/src/allowance-types.ts`](../../packages/experimental/autonomy/src/allowance-types.ts)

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

<a id="ctxtaint--taintservice"></a>

### `ctx.taint` — `TaintService`

Per-Session taint state and sink decisions.

```ts cordis-catalog
/**
 * Read the taint of a Session.
 * @param session - the Session.
 * @returns the lowest trust that influenced the model since the last human-verified input.
 */
stateOf(session: Session): TaintState

/**
 * Whether the Session carries untrusted influence.
 * @param session - the Session.
 * @returns true while the level is `untrusted`.
 */
isTainted(session: Session): boolean

/**
 * Report an input a producer labeled. Lowers the level when the label is lower; never raises it.
 * @param session - the Session the input reached.
 * @param observation - label, source tool, call id, and rule.
 * @returns true when the level was lowered.
 */
observe(session: Session, observation: TaintObservation): boolean

/**
 * Read the label that arguments of a call carried when the call was admitted.
 * @param exec - the execution the call ran under.
 * @returns the level, or undefined when the call was not seen by the gate.
 */
labelOf(exec: ToolExecution): TaintLevel | undefined

/**
 * Trust an agent-bus producer stamps on an outgoing envelope so the recipient inherits the sender's taint.
 * @param session - the sending Session.
 * @returns `untrusted` when the sender carries untrusted influence, otherwise `internal`.
 */
envelopeTrust(session: Session): 'internal' | 'untrusted'

/**
 * Decide whether a call is a sink and what its policy is under the current taint.
 * @param exec - the pending call.
 * @returns `pass` when the call is not a sink or the Session is not tainted.
 */
verdictOf(exec: ToolExecution): SinkVerdict

/**
 * Add a sink classifier, asked before configured rules.
 * @param classifier - the classifier.
 * @returns a disposer that removes it.
 */
registerSinkClassifier(classifier: SinkClassifier): () => void

/**
 * Add a describer that names a sink call's action in the approval question.
 * @param describer - the describer.
 * @returns a disposer that removes it.
 */
registerSinkDescriber(describer: SinkDescriber): () => void

/**
 * Add a result labeler, asked before configured rules.
 * @param labeler - the labeler.
 * @returns a disposer that removes it.
 */
registerResultLabeler(labeler: ResultLabeler): () => void
```

Types: [Session](session.md) · [ToolExecution](tools.md)

Source: [`packages/experimental/taint/src/types.ts`](../../packages/experimental/taint/src/types.ts)

<a id="autonomy-events"></a>

### `autonomy/*` events

<a id="autonomyallowance-changed--emit"></a>

#### `autonomy/allowance-changed` — emit

An allowance was granted, used, revoked, or expired. Observers must not block the store.

```ts cordis-catalog
/**
 * An allowance was granted, used, revoked, or expired. Observers must not block the store.
 * @param change - the change and the record after it.
 * @mode emit
 */
'autonomy/allowance-changed'(change: AllowanceChange): void
```

Source: [`packages/experimental/autonomy/src/allowance-types.ts`](../../packages/experimental/autonomy/src/allowance-types.ts)

<a id="autonomyarchived-resident-tool-attempt--emit"></a>

#### `autonomy/archived-resident-tool-attempt` — emit

A Session bound to an archived resident (directly or through an ancestor) attempted a tool call through `ctx.tools`. Observers must not block: the tool result does not wait for them.

```ts cordis-catalog
/**
 * A Session bound to an archived resident (directly or through an ancestor) attempted a tool call through `ctx.tools`.
 * Observers must not block: the tool result does not wait for them.
 * @param residentId - archived resident the Session is bound to.
 * @param sessionId - calling Session id.
 * @param toolName - the requested tool.
 * @mode emit
 */
'autonomy/archived-resident-tool-attempt'(residentId: ResidentId, sessionId: SessionId, toolName: string): void
```

Types: [ResidentId](resident.md) · [SessionId](core.md)

Source: [`packages/experimental/autonomy/src/index.ts`](../../packages/experimental/autonomy/src/index.ts)

<a id="autonomyrisk-audited--emit"></a>

#### `autonomy/risk-audited` — emit

Structured audit event emitted after the unified 4-tier smart risk policy evaluates one tool invocation. Observers must not block execution.

```ts cordis-catalog
/**
 * Structured audit event emitted after the unified 4-tier smart risk policy evaluates one tool invocation.
 * Observers must not block execution.
 * @param entry - risk tier, rule, decision, impact scope, and optional contextual reviewer outcome.
 * @mode emit
 */
'autonomy/risk-audited'(entry: RiskAuditEntry): void
```

Source: [`packages/experimental/autonomy/src/index.ts`](../../packages/experimental/autonomy/src/index.ts)

<a id="autonomyuntrusted-send-drafted--emit"></a>

#### `autonomy/untrusted-send-drafted` — emit

A resident turn that carried untrusted input attempted an external send and the call was stored as an inbox draft or held as an inbox approval without running. Observers must not block: the tool denial does not wait for them.

```ts cordis-catalog
/**
 * A resident turn that carried untrusted input attempted an external send and the call was stored as an inbox draft
 * or held as an inbox approval without running. Observers must not block: the tool denial does not wait for them.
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
