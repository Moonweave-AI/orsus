# 账单账本与商务暂存

[English](life.md) | 中文

生活包（[`@moonweaveai/cantilune-experimental-pack-life`](../../packages/experimental/pack-life/README.zh.md)）提供两个服务。`ctx.billsLedger` 在常驻智能体所在的空间中维护“账单与订阅”数据库，用收据、发票和对账单填充它，并把针对它的检查转成[心跳](heartbeat.zh.md)议程项。`ctx.commerceGuard` 让执行暂存的智能体停留在商店的购物车一侧，并把购物车交给所有者。该包从不转移资金：受管浏览器配置文件不保存任何支付方式，点击完成购买或具有约束力的确认的控件会在工具管线中被拒绝。

<a id="importing-documents"></a>

## 导入文档

`ledger_import` 和 `ctx.billsLedger.importText` 读取一段文本，并通过[工作空间域](workspace.zh.md)动作 `createDoc`、`saveDbViews` 和 `importDbCsv` 把其中的新支出作为数据库行加入。行 id 由日期、商家、金额、币种和出现次数计数派生，因此重复导入同一文档不会新增内容。

| 格式 | 读取内容 |
|---|---|
| `bank-csv`、`card-csv` | 银行和信用卡 CSV 导出；表头行在任何前导说明之后查找。银行导出把支出记为负数，信用卡导出记为正数；单独的借方列始终表示支出。 |
| `alipay`、`wechat` | 支付宝和微信支付账单导出。只有已结算的支出（`支出`）成为条目，币种为 CNY。 |
| `statement-text` | 每行一笔交易的对账单文本，例如 PDF 对账单的文本。 |
| `receipt`、`invoice` | 带有商家、日期、总额，以及可选到期日、试用结束日、计费周期和编号的邮件正文。 |

金额按币种的小数位数转为整数最小单位，因此条目中不存储浮点金额。收入、退款以及失败或待处理的付款会被跳过并计数。PDF 文件只通过 Host 用 `registerDocumentText` 注册的文本提取器读取；该包没有自己的 PDF 读取器。

<a id="checks"></a>

## 检查

五项检查在每次心跳 `check` 议程收集和 `ledger_review` 时对已存储条目运行。每条发现都有稳定的键，键中包含它所涉及的日期，因此已处理的续费只会在下一个续费日重新出现。

| 检查 | 发现 |
|---|---|
| `renewal` | 下一个日期落在 `renewalWindowDays` 之内的周期性扣款。当扣款间隔为一个计费周期，或某条目声明了周期时，该序列为周期性。 |
| `price-increase` | 最近一次扣款在 `recentChargeDays` 内比上一次高出超过 `priceIncreasePercent` 的周期性商家。 |
| `duplicate` | 同一商家、币种和金额的两笔已付款在 `duplicateWindowDays` 内出现。 |
| `trial-converting` | 在 `trialWindowDays` 内结束的试用。 |
| `due-date` | 在 `dueWindowDays` 内到期或已逾期的未付发票。 |

`ledger_review` 的 `action: acknowledge` 把键存到条目行上，之后的 tick 不再报告该发现。

<a id="commerce-guard"></a>

## 商务守卫

暂存技能比较商品、填充购物车或打开取消页面，然后停下。守卫在工具管线而不是提示词中强制这一停止：

| 控件类别 | 示例 | 决定 |
|---|---|---|
| `other`、`add-to-cart`、`cancel-entry`、`checkout-proceed` | 加入购物车、取消订阅、去结算 | 允许。在标记为一键购买的商家上，`checkout-proceed` 也会被拒绝，因此智能体停留在购物车。 |
| `confirmation`、`one-click`、`final-purchase` | 确认取消、立即购买、提交订单、支付页上的通用“继续” | 作为 `purchase-confirm` 拒绝。 |

点击工具是名称匹配 `clickToolPatterns` 的任何已注册工具。守卫根据调用参数中模型对控件的描述分类，也根据浏览器提供者用 `registerProbe` 注册的探针从实时页面读取控件来分类。探针抛出错误会让点击以失败关闭的方式处理。分类只是尽力而为的屏障；保证不会扣款的是受管浏览器配置文件策略，该包在加载时检查它。

<a id="checkout-handoff"></a>

## 结账交接

`commerce_checkout` 记录购物车已暂存。它的批准请求携带商家、带价格的商品、折扣、总额和币种，客户端批准卡片提供“在接管中打开”。批准只记录交接；所有者在实时浏览器视图中完成付款或确认。被报告为一键购买的商家会为该智能体打上标记，因此之后对它的结账点击会被拒绝。

## 错误

`PackLifeError`（`Error` 的子类）携带 `PACK_LIFE_CONFIG`、`LEDGER_INVALID_INPUT`、`LEDGER_UNSUPPORTED_FORMAT`、`LEDGER_NO_DOCUMENT_PARSER`、`LEDGER_STORE_FAILED`、`COMMERCE_PURCHASE_CONFIRM`、`COMMERCE_STOP_AT_CART`、`COMMERCE_PROBE_FAILED`、`COMMERCE_INVALID_CHECKOUT` 或 `COMMERCE_PAYMENT_POLICY` 之一。配置或支付策略错误会让插件在加载时停止。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxbillsledger--ledgerservice"></a>

### `ctx.billsLedger` — `LedgerService`

Public service interface provided at `ctx.billsLedger`.

```ts cordis-catalog
/**
 * Parse text and add the new entries to the ledger.
 * @param text - CSV, statement text, receipt, or invoice text.
 * @param format - format name, or `auto`.
 * @param actor - writer; its Space holds the ledger.
 * @param currency - currency of a document that names none; defaults to the configured currency.
 * @returns the counts of the import.
 * @throws PackLifeError `LEDGER_INVALID_INPUT` for empty or oversized text, `LEDGER_UNSUPPORTED_FORMAT` when `auto` finds no
 *   format, and `LEDGER_STORE_FAILED` when the Space does not apply the write.
 */
importText(text: string, format: ImportFormat, actor: WorkspaceActor, currency?: string): Promise<LedgerImportResult>

/**
 * Extract the text of a document with a registered port, then import it.
 * @param document - the document bytes and media type.
 * @param format - format name, or `auto`.
 * @param actor - writer.
 * @param signal - cancels the extraction.
 * @returns the counts of the import.
 * @throws PackLifeError `LEDGER_NO_DOCUMENT_PARSER` when no port serves the media type, plus the errors of `importText`.
 */
importDocument( document: { readonly mediaType: string; readonly data: Uint8Array }, format: ImportFormat, actor: WorkspaceActor, signal: AbortSignal, ): Promise<LedgerImportResult>

/**
 * Add a document text extractor.
 * @param port - the extractor.
 * @returns a disposer that removes it.
 */
registerDocumentText(port: DocumentTextPort): () => void

/**
 * List what the checks find today, minus what was already handled.
 * @param actor - reader.
 * @param today - the local calendar day, `YYYY-MM-DD`.
 * @returns the open findings, at most `maxAgendaItems`.
 */
findings(actor: WorkspaceActor, today: string): Promise<readonly LedgerFinding[]>

/**
 * Mark a finding handled so later ticks stop reporting it.
 * @param actor - writer.
 * @param ref - entry the finding is about.
 * @param key - the finding's key.
 * @returns false when the ledger holds no such entry.
 */
acknowledge(actor: WorkspaceActor, ref: LedgerEntryId, key: string): Promise<boolean>

/**
 * Build the heartbeat `check` agenda provider over the ledger.
 * @param actorOf - the Space actor of a resident, or `undefined` when it has none.
 * @param todayOf - the resident's local calendar day.
 * @returns the provider for `ctx.heartbeat.registerAgenda('check', provider)`.
 */
agenda( actorOf: (resident: ResidentId) => WorkspaceActor | undefined, todayOf: (resident: ResidentId, now: Date) => string, ): AgendaProvider
```

Types: [AgendaProvider](duty.zh.md#trigger-source-adapters) · [DocumentTextPort](life.zh.md#importing-documents) · [ImportFormat](life.zh.md#importing-documents) · [LedgerEntryId](life.zh.md#importing-documents) · [LedgerFinding](life.zh.md#checks) · [LedgerImportResult](life.zh.md#importing-documents) · [ResidentId](resident.zh.md)

Source: [`packages/experimental/pack-life/src/ledger/service.ts`](../../packages/experimental/pack-life/src/ledger/service.ts)

<a id="ctxcommerceguard--commerceguardservice"></a>

### `ctx.commerceGuard` — `CommerceGuardService`

Public service interface provided at `ctx.commerceGuard`.

```ts cordis-catalog
/**
 * Add a probe that reads the clicked control from the live page.
 * @param probe - the probe; a probe that throws makes the click fail closed.
 * @returns a disposer that removes it.
 */
registerProbe(probe: ControlProbe): () => void

/**
 * Classify a call from its arguments alone, as the autonomy classifier does.
 * @param toolName - registered tool name.
 * @param input - parsed model arguments.
 * @returns the class of the clicked control, or `undefined` when the tool is not a click tool.
 */
classifyCall(toolName: string, input: unknown): ControlClass | undefined

/**
 * Mark a merchant as buying with one click on a stored method; the agent then stays on the cart side of it.
 * @param agent - the agent that found it.
 * @param host - merchant host name.
 */
flagMerchant(agent: Agent, host: string): void

/**
 * Whether a merchant is flagged for an agent, by the configuration or by an earlier call.
 * @param agent - the agent.
 * @param host - merchant host name.
 * @returns true when only the cart side of the merchant is allowed.
 */
isFlagged(agent: Agent, host: string): boolean

/**
 * The tool pipeline decision for one call; registered on `tools/pre-execute` by the plugin.
 * @param exec - the pending call.
 * @returns a denial for a refused click, otherwise `undefined`.
 */
decide(exec: ToolExecution): Promise<PreToolDecision | undefined>
```

Types: [Agent](core.zh.md) · [ControlClass](life.zh.md#commerce-guard) · [ControlProbe](life.zh.md#commerce-guard) · [PreToolDecision](tools.zh.md) · [ToolExecution](tools.zh.md)

Source: [`packages/experimental/pack-life/src/commerce/guard.ts`](../../packages/experimental/pack-life/src/commerce/guard.ts)

<a id="ctxpacklife--packlifeservice"></a>

### `ctx.packLife` — `PackLifeService`

Public service interface provided at `ctx.packLife`.

```ts cordis-catalog
/**
 * List every registered daily-life role template.
 * @returns built-in and dynamically registered role templates in registration order.
 */
roles(): readonly LifeRoleTemplate[]

/**
 * Look up one daily-life role template by id.
 * @param id - role template id, such as `chief-of-staff` or `finance-clerk`.
 * @returns the matching template, or `undefined` when not registered.
 */
role(id: string): LifeRoleTemplate | undefined

/**
 * List registered daily-life duty templates, optionally filtered by default role id.
 * @param roleId - optional role template id to filter by.
 * @returns matching duty templates in registration order.
 */
duties(roleId?: string): readonly LifeDutyTemplate[]

/**
 * Look up one daily-life duty template by id.
 * @param id - duty template id, such as `morning-brief` or `bill-subscription-review`.
 * @returns the matching template, or `undefined` when not registered.
 */
duty(id: string): LifeDutyTemplate | undefined

/**
 * Register an additional validated role template.
 * @param template - role template to validate and add.
 * @returns a disposer that removes the template.
 * @throws PackLifeError `PACK_LIFE_INVALID_TEMPLATE` when validation fails or the id is already registered.
 */
registerRole(template: LifeRoleTemplate): () => void

/**
 * Register an additional validated duty template.
 * @param template - duty template to validate and add.
 * @returns a disposer that removes the template.
 * @throws PackLifeError `PACK_LIFE_INVALID_TEMPLATE` when validation fails or the id is already registered.
 */
registerDuty(template: LifeDutyTemplate): () => void

/**
 * Materialize a registered duty template into a resident {@link DutySpec}.
 * @param dutyId - registered duty template id.
 * @param timeZone - optional IANA time zone overriding the pack default.
 * @returns the validated `DutySpec`.
 * @throws PackLifeError `PACK_LIFE_INVALID_TEMPLATE` when the duty is unknown or the time zone is invalid.
 */
buildDutySpec(dutyId: string, timeZone?: string): DutySpec

/**
 * Materialize a registered role template and its registered duties into a resident {@link CharterDraft}.
 * @param roleId - registered role template id.
 * @param options - deployment bindings (preset, persona page, owner, optional scopes and budget).
 * @returns the charter draft ready for `ctx.residents.provision()`.
 * @throws PackLifeError `PACK_LIFE_INVALID_TEMPLATE` when the role or any referenced duty is missing or options are invalid.
 */
buildCharterDraft(roleId: string, options: CharterDraftOptions): CharterDraft

/**
 * Run the deterministic fake-clock simulated daily-life trial over the registered role and duty templates.
 * @param options - optional overrides for days, spend cap, useful rate threshold, seed, or time zone.
 * @returns the structured trial report.
 * @throws PackLifeError `PACK_LIFE_CONFIG`, `PACK_LIFE_INVALID_TEMPLATE`, or `COMMERCE_PAYMENT_POLICY` when configuration
 *   or safety preconditions fail.
 */
runTrial(options?: TrialRunOptions): Promise<LifeTrialReport>
```

Types: [CharterDraft](resident.zh.md)

Source: [`packages/experimental/pack-life/src/templates/service.ts`](../../packages/experimental/pack-life/src/templates/service.ts)
<!-- END GENERATED cordis-surface -->
