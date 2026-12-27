# 自治

[English](autonomy.md) | 中文

自治子系统限制常驻 Agent 能用工具做什么。`ctx.autonomy` 把每次调用归入章程的 `ActionClass` 并计算有效级别。`tools/pre-execute` 监听器把它变成结果，工具主体开始执行时，主体守卫再检查一次。[常驻智能体 Agent Note](../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.zh.md)记录设计，[包契约](../../packages/experimental/autonomy/README.zh.md)记录配置与限制。

## 范围

策略作用于其 Agent Session 通过 `ctx.residentBindings` 绑定到常驻智能体的调用，已归档的常驻智能体也包括在内。其他 Agent 和无 Agent 的调用原样通过。常驻智能体的外层 `run_code` 传输被拒绝，因为无法限定其内部调用。监听器以前置方式挂载，后面的监听器无法把否决改成放行。

## 动作类别与级别

`ActionClass` 与 `AutonomyLevel`（L0 到 L4）属于[常驻智能体子系统](resident.zh.md)；策略上限（外部发送、合并部署、支出为 L2，编制变更为 L3）在保存章程时强制执行，不在此处。

类别取自动态分类器、声明（`declare`）和内置映射中第一个匹配项。内置映射覆盖文件写入（`write`、`edit`、`str_replace_editor`）、shell 命令（`bash`、`pwsh`）、读取工具和 `todo_write`。其余一切，包括所属服务器未声明类别的 MCP 工具，都是 `external-send`。

允许目录（Session 工作树加上已注册的写入范围）之外的文件写入或 shell `workdir` 属于范围违规。它在任何级别生效之前就被拒绝，所以 L4 章程也无法放行。匹配已配置合并/部署模式的 shell 命令属于 `merge-deploy`。

第二阶段在宪章的九个类别之外增加若干类别，由 `Stage2ActionClass` 命名，由内置规则从调用推导（`environment` 的 `request_change` 或 `restore`、`image_generate`、`image_edit`、`speech_synthesize`、`capability_request`，以及 `campaign` 的 `package`），或用 `declare` 声明。每个类别有一条 `ActionClassPolicy`：其种类，以及约束其级别的宪章类别。插件用 `registerActionClass` 注册全部策略；`routine` 类别跟随其宪章类别（`media-generate` 跟随 spend，`commerce-stage` 跟随 write-domain），部署可以替换 routine 或 sensitive 策略。`sensitive` 类别（`environment-widen`、`environment-destroy`、`egress-widen`、`capability-install`、`external-send`、`calendar-accept`、`publish`、`deploy`、`hardware-flash`）在任何级别都对每次调用询问人类，批准不留下任何许可。`external-send` 同时是宪章类别，其级别仍然约束调用；它适用于声明了它的工具，以及没有效果租约且可能写入的未声明工具（未声明类别的 MCP 工具），而持有效果租约、在任务所有者准入下运行或只读的未声明工具保留受级别约束的类别。`registerActionClass` 对把 sensitive 类别注册为 `routine` 的请求抛出 `AutonomySensitiveClassRelaxed`。`never` 类别（`trade`、`payment`、`transfer`、`purchase-confirm`）在任何级别、任何批准之后都以 `AUTONOMY_NEVER_CLASS` 拒绝；`registerActionClass` 对它设置其他种类时抛出 `AutonomyNeverClassChanged`。没有收件箱时，sensitive 类别以 `AUTONOMY_NO_INBOX` 拒绝。

## 有效级别

`effective = min(charter.autonomy[class], duty level, task override)`，当前轮次带有不可信输入时至多为 1。轮次开始时即为不可信。[经验证的所有者提示](../../packages/experimental/autonomy/README.zh.md#input-trust)（部署启用验证时）或生产方通过 `noteInput` 给出的 `verified` 判定解除该限制；`internal` 输入不改变它。任务与职责级别来自 `bindTurn`。

## 结果

只有持有提供方当前效果租约（`ctx.tools.attestEffect`）的定义才能执行，且须在章程的[插件权限](../../packages/experimental/autonomy/README.zh.md#understand-the-implementation)之内。其他工具没有经过验证的执行能力，因此即使在 L4 也会变成草稿或拒绝。

| 级别 | 结果 |
|---|---|
| L0 | 以 `AUTONOMY_L0` 否决。 |
| L1 | 通过收件箱端口保存草稿，并在原因里带草稿 id 否决。模型看到工具错误，没有任何执行。 |
| L2 | 询问审批瀑布。human-inbox 的应答器发布审批项，只有一次性授权才让主体运行。经 `ask` 插件的写入在 L3 和 L4 也需要人类批准该事项。 |
| L3 | 不经审批放行，主体运行后向收件箱发布报告。没有收件箱的调用在开始前被否决。无法保存的报告会记录日志，并作为通知追加到工具结果。 |
| L4 | 放行。 |

收件箱端口（`AutonomyInboxPort`）发布草稿和报告。挂载 `humanInbox` 与 `residents` 服务后，插件会注册一个端口，把项目发给常驻智能体章程升级链中的人类，或已配置的 `fallbackApprovers`；两者都没有时发布失败。

## 收件箱延续

无人值守的激活（由 `applyTriggerLimits` 绑定到职责的轮次）没有可等待的人类。其调用需要批准时，闸门挂起该调用而不是发起询问：`AutonomyContinuationPort.suspend` 存入一个带延续的收件箱批准条目（激活 id、调用的工具与参数，以及参数文本的 SHA-256），并以 `AUTONOMY_SUSPENDED` 拒绝该调用，轮次随之结束。模型看到的是该调用已保存在收件箱。人类批准条目后，插件唤醒该 Session，并指示它重复完全相同的调用。当 `consume` 找到同一 Session、工具和参数哈希的、已批准且未使用、决定时间距今不到人类收件箱 `continuationGrantMinutes` 的条目时，重复的调用才会运行。标记条目已使用与存储事务同属一次提交，因此调用只运行一次，Host 重启后也是如此。参数变化、第二次调用、已拒绝或已过期的条目，以及批准失效，都会用新条目再次挂起。延续批准不存入许可或范围授权。无人应答的条目在 `continuationTtlMinutes` 后过期。轮次携带不可信输入时，条目正文增加“The turn carried untrusted input.”一行；参数超过 `maxApprovalArgumentChars` 的调用在保存前以 `AUTONOMY_APPROVAL_UNREVIEWABLE` 拒绝。放行至多一次：闸门放行调用时这次使用即被消耗，此后在本体检查被拒，或 Host 在两者之间停止，都不会恢复它。只唤醒发起调用的 Session；正在运行轮次的 Session 在授权有效期内于下次空闲时被唤醒，批准在 Host 停止期间到达则不会被唤醒，但已批准的条目仍会放行下一次完全相同的调用，直到授权失效。有人在场的前台批准保持内联请求，不创建延续。没有实现 `suspendToolCall` 与 `consumeContinuation` 的收件箱提供方时，闸门仍按原方式内联询问。

## 限制

`tools/pre-execute` 收到的是解析后的参数，所以闸门依据调用将要做的事而不是模型的说法来判断。参数里声称已获批准不起作用，没有自己授权就到达主体的调用会被主体守卫否决。符号链接逃逸、命令内的 `cd` 和混淆命令超出词法路径检查。轮次上下文和不可信标记按 Host 进程保存在内存中；Host 生产方必须调用 `bindTurn`，职责级别才会生效。进程在 L3 主体与其报告之间停止会丢失该报告；Session 日志仍记录该调用。包装器跳过 post-execute 时，`tools/result` 观察者会发布报告或记录 `AUTONOMY_REPORT_FAILED`。没有经验证的所有者提示或生产方判定时，轮次不可信，有效级别至多为 1。提示验证默认关闭；日志含未验证输入的 Session 不会再获得验证，工具结果也不会降低信任度。

<a id="taint-and-sinks"></a>
## 污点与出口

`ctx.taint`（[包契约](../../packages/experimental/taint/README.zh.md)）为每个会话保存自上次人工验证输入以来影响过模型的最低信任。它独立于上文仅适用于常驻智能体的轮次信任：适用于所有智能体，并由会话日志折叠得出（已接收的消息标签与 `plugin:taint/observed` 记录），因此恢复的会话状态相同。网页、浏览器、MCP、频道、信息流、插件市场、召回记忆、常驻智能体自我摘要（`selfSummaryTrust: 'untrusted'`）、不可信技能、非自己写入的文件、空间、数据/项目图、作业/终端输出、智能体中继聊天、未标记工作运行、未标记总线输入及委派工作的输出会使其变为 `untrusted`；只有真人自己的已验证消息会将其清除，计划触发不会。

状态为 `untrusted` 期间，出口规则与工作区/技能路径闸门先于任何只读捷径执行；工具调用仅在未命中出口规则且已声明只读或列入精确 `routineTools`（拒绝通配符）时免审批运行。其余调用——包括对外抓取/搜索/信息流/MCP 资源工具、`plugin_manager` 的 `review_update`、工作区外文件写入/`working_directory`、技能定义写入以及 `write`/`edit` 放宽 `sandbox_permissions`——归入九类出口之一（`external-send`、`external-write`、`egress-widen`、`credential-use`、`capability-install`、`environment-widen`、要求 `verified` 信任的 `memory-write`、`space-write-shared` 或 `unclassified-tool`），并执行所配置的策略：允许、询问审批服务，或以带类型的拒绝终止。分类器的 `routine` 回答不能放行出口规则或路径规则点名的调用，其他 `tools/pre-execute` 监听器（例如 PreToolUse 钩子）返回的 `ask` 会被污点询问取代，因此已存储的授权无法应答被污染的出口调用。出口询问通过 `ctx.approval.requireFreshApproval` 注册 `freshApproval: true` 并持久化在收件箱条目上：`ui-approval`、`workspace-comms` 与 `InlineApprovalBar` 省略 `pluginId` 与多轮范围，`human-inbox.decide` 拒绝非 `once` 范围，`approveOpenMatching` 与 `autonomy` 的 `disposeAsyncCredits` 跳过 `freshApproval` 条目，且 `ApprovalService.unblockForSession` 绝不会在 `danger-full-access` 或 `setPolicy('never')` 时自动放行。已执行的被污染 shell 与 `run_code` 调用会在 `taint_file` 中按单个文件系统或租用环境 id 污染 `cwd`、`workdir`、工作区根目录、包含它的宿主机 `trustedFileRoots` 根目录及工作目录外的路径标记。决定在执行器中作出，因此模式或提示词无法绕过。同一状态还会把该会话所租用环境的出站切换为 `strict`。非前台轮次的批准保存为收件箱延续（见下文“收件箱延续”一节）。

在计算机使用场景中，`computer-use-guard` 在 `cua/before-action` 上执行同样的不可信输入边界：被污染会话中的敏感步骤即使执行智能体处于 Full 自治模式，也会升级为全新人工询问（`freshApproval: true`）；提交步骤若包含未出现在用户请求中的收件人，则无论自治级别如何都会附带 `recipientFromUntrustedPage: true`（“This recipient came from the page”）升级询问；而永不操作类别（操作 Orsus 自身、密码管理器、系统隐私与安全面板、安全密码输入框、支付、守卫设置以及 CAPTCHA）在任何级别都始终拒绝。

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

Types: [Agent](core.zh.md) · [Charter](resident.zh.md) · [InboxItemId](approval.zh.md) · [PrincipalId](resident.zh.md) · [ResidentId](resident.zh.md) · [Session](session.zh.md) · [SessionId](core.zh.md) · [ToolDefinition](tools.zh.md) · [ToolEffect](tools.zh.md) · [ToolExecution](tools.zh.md)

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

Types: [PrincipalId](resident.zh.md) · [ResidentId](resident.zh.md)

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

Types: [ApprovalRef](resident.zh.md) · [ResidentId](resident.zh.md)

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

Types: [Session](session.zh.md) · [ToolExecution](tools.zh.md)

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

Types: [ResidentId](resident.zh.md) · [SessionId](core.zh.md)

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

Types: [ResidentId](resident.zh.md)

Source: [`packages/experimental/autonomy/src/index.ts`](../../packages/experimental/autonomy/src/index.ts)
<!-- END GENERATED cordis-surface -->
