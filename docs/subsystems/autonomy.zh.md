# 自治

[English](autonomy.md) | 中文

自治子系统限制常驻 Agent 能用工具做什么。`ctx.autonomy` 把每次调用归入章程的 `ActionClass` 并计算有效级别。`tools/pre-execute` 监听器把它变成结果，工具主体开始执行时，主体守卫再检查一次。[常驻智能体 Agent Note](../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.zh.md)记录设计，[包契约](../../packages/experimental/autonomy/README.zh.md)记录配置与限制。

## 范围

策略作用于其 Agent Session 通过 `ctx.residentBindings` 绑定到常驻智能体的调用，已归档的常驻智能体也包括在内。其他 Agent 和无 Agent 的调用原样通过。常驻智能体的外层 `run_code` 传输被拒绝，因为无法限定其内部调用。监听器以前置方式挂载，后面的监听器无法把否决改成放行。

## 动作类别与级别

`ActionClass` 与 `AutonomyLevel`（L0 到 L4）属于[常驻智能体子系统](resident.zh.md)；策略上限（外部发送、合并部署、支出为 L2，编制和章程变更为 L1）在保存章程时强制执行，不在此处。

类别取自动态分类器、声明（`declare`）和内置映射中第一个匹配项。内置映射覆盖文件写入（`write`、`edit`、`str_replace_editor`）、shell 命令（`bash`、`pwsh`）、读取工具和 `todo_write`。其余一切，包括所属服务器未声明类别的 MCP 工具，都是 `external-send`。

允许目录（Session 工作树加上已注册的写入范围）之外的文件写入或 shell `workdir` 属于范围违规。它在任何级别生效之前就被拒绝，所以 L4 章程也无法放行。匹配已配置合并/部署模式的 shell 命令属于 `merge-deploy`。

## 有效级别

`effective = min(charter.autonomy[class], 职责级别, 任务覆盖)`，轮次带有不可信输入时不超过 1。不可信输入通过 `noteInput` 记录；`verified` 输入将其清除，`internal` 输入不改变它。职责和任务级别来自 `bindTurn`。

## 结果

只有通过 `registerReadTool` 注册的确切定义才能执行。其他工具没有已验证的执行能力，所以即使 L4 也会变成草稿或否决。

| 级别 | 结果 |
|---|---|
| L0 | 以 `AUTONOMY_L0` 否决。 |
| L1 | 通过收件箱端口保存草稿，并在原因里带草稿 id 否决。模型看到工具错误，没有任何执行。 |
| L2 | 询问审批瀑布。human-inbox 的应答器发布审批项，只有一次性授权才让主体运行。 |
| L3 | 不经审批放行，主体运行后向收件箱发布报告。没有收件箱的调用在开始前被否决。无法保存的报告会记录日志，并作为通知追加到工具结果。 |
| L4 | 放行。 |

收件箱端口（`AutonomyInboxPort`）发布草稿和报告。挂载 `humanInbox` 与 `residents` 服务后，插件会注册一个端口，把项目发给常驻智能体章程升级链中的人类，或已配置的 `fallbackApprovers`；两者都没有时发布失败。

## 限制

`tools/pre-execute` 收到的是解析后的参数，所以闸门依据调用将要做的事而不是模型的说法来判断。参数里声称已获批准不起作用，没有自己授权就到达主体的调用会被主体守卫否决。符号链接逃逸、命令内的 `cd` 和混淆命令超出词法路径检查。轮次上下文和不可信标记按 Host 进程保存在内存中；duty 包必须调用 `bindTurn` 和 `noteInput`，职责级别和不可信上限才会生效。进程在 L3 主体与其报告之间停止会丢失该报告；只有只读租约工具能在 L3 执行，所以损失限于一次本地读取。包装器跳过 post-execute 时，`tools/result` 观察者会发布报告或记录 `AUTONOMY_REPORT_FAILED`。在 Host 代码调用 `bindTurn` 和 `noteInput` 之前，每个轮次都不可信，有效级别至多为 1。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [ActionClass](resident.zh.md) · [Agent](core.zh.md) · [Charter](resident.zh.md) · [Session](session.zh.md) · [ToolDefinition](tools.zh.md)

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

Types: [ApprovalRef](resident.zh.md) · [ResidentId](resident.zh.md)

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

Types: [ResidentId](resident.zh.md)

Source: [`packages/experimental/autonomy/src/index.ts`](../../packages/experimental/autonomy/src/index.ts)
<!-- END GENERATED cordis-surface -->
