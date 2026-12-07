# Bills ledger and commerce staging

English | [中文](life.zh.md)

The life pack ([`@moonweaveai/cantilune-experimental-pack-life`](../../packages/experimental/pack-life/README.md)) provides two services. `ctx.billsLedger` keeps a Bills and Subscriptions database in a resident's Space, fills it from receipts, invoices, and statements, and turns the checks over it into [heartbeat](heartbeat.md) agenda items. `ctx.commerceGuard` keeps a staging agent on the cart side of a shop and hands the cart to the owner. The pack never moves money: the managed browser profile stores no payment method, and a click on a control that completes a purchase or a binding confirmation is refused in the tool pipeline.

<a id="importing-documents"></a>

## Importing documents

`ledger_import` and `ctx.billsLedger.importText` read one text and add its new charges as database rows through the [workspace domain](workspace.md) actions `createDoc`, `saveDbViews`, and `importDbCsv`. A row id is derived from the date, merchant, amount, currency, and an occurrence counter, so importing the same document twice adds nothing.

| Format | Reads |
|---|---|
| `bank-csv`, `card-csv` | Bank and card CSV exports; the header row is found after any preamble. A bank export records a charge as a negative amount and a card export as a positive one; a separate debit column always means money spent. |
| `alipay`, `wechat` | Alipay and WeChat Pay bill exports. Only settled payments out (`支出`) become entries, in CNY. |
| `statement-text` | Statement text with one transaction per line, for example the text of a PDF statement. |
| `receipt`, `invoice` | An email body with merchant, date, total, optional due date, trial end, billing cycle, and reference. |

Amounts become integer minor units with the number of decimals of the currency, so no floating-point amount is stored in an entry. Income, refunds, and failed or pending payments are skipped and counted. PDF files are read only through a text extractor that a Host registers with `registerDocumentText`; the pack has no PDF reader of its own.

<a id="checks"></a>

## Checks

Five checks run over the stored entries on each heartbeat `check` agenda collection and in `ledger_review`. Each finding has a stable key that includes the date it is about, so a handled renewal reappears only at the next renewal date.

| Check | Finds |
|---|---|
| `renewal` | A recurring charge whose next date falls within `renewalWindowDays`. A series is recurring when its charges are one billing cycle apart or an entry names its cycle. |
| `price-increase` | A recurring merchant whose latest charge exceeds the previous one by more than `priceIncreasePercent` within `recentChargeDays`. |
| `duplicate` | Two paid charges of one merchant, currency, and amount within `duplicateWindowDays`. |
| `trial-converting` | A trial that ends within `trialWindowDays`. |
| `due-date` | An unpaid invoice due within `dueWindowDays` or overdue. |

`ledger_review` with `action: acknowledge` stores the key on the entry row, and later ticks stop reporting that finding.

<a id="commerce-guard"></a>

## Commerce guard

The staging skill compares products, fills a cart, or opens a cancellation page, and stops. The guard enforces the stop in the tool pipeline instead of the prompt:

| Control class | Examples | Decision |
|---|---|---|
| `other`, `add-to-cart`, `cancel-entry`, `checkout-proceed` | Add to cart, Cancel subscription, Proceed to checkout | Allowed. On a merchant flagged as one-click, `checkout-proceed` is also refused, so the agent stays at the cart. |
| `confirmation`, `one-click`, `final-purchase` | Yes, cancel; Buy now; Place your order; a generic Continue on a payment page | Refused as `purchase-confirm`. |

A click tool is any registered tool whose name matches `clickToolPatterns`. The guard classifies the control from the model's description in the call arguments, and from a probe that a browser provider registers with `registerProbe` to read the control from the live page. A probe that throws makes the click fail closed. The classification is a best-effort barrier; the guarantee that no card can be charged is the managed browser profile policy, which the pack checks at load.

<a id="checkout-handoff"></a>

## Checkout handoff

`commerce_checkout` records that the cart is staged. Its approval request carries the merchant, items with prices, discounts, total, and currency, and the client approval card offers Open in takeover. Approving records the handoff only; the owner completes the payment or confirmation in the live browser view. A merchant reported as one-click is flagged for the agent, so later checkout clicks on it are refused.

## Errors

`PackLifeError` (subclass of `Error`) carries one of `PACK_LIFE_CONFIG`, `LEDGER_INVALID_INPUT`, `LEDGER_UNSUPPORTED_FORMAT`, `LEDGER_NO_DOCUMENT_PARSER`, `LEDGER_STORE_FAILED`, `COMMERCE_PURCHASE_CONFIRM`, `COMMERCE_STOP_AT_CART`, `COMMERCE_PROBE_FAILED`, `COMMERCE_INVALID_CHECKOUT`, or `COMMERCE_PAYMENT_POLICY`. A configuration or payment policy error stops the plugin at load.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [AgendaProvider](duty.md#trigger-source-adapters) · [DocumentTextPort](life.md#importing-documents) · [ImportFormat](life.md#importing-documents) · [LedgerEntryId](life.md#importing-documents) · [LedgerFinding](life.md#checks) · [LedgerImportResult](life.md#importing-documents) · [ResidentId](resident.md)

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

Types: [Agent](core.md) · [ControlClass](life.md#commerce-guard) · [ControlProbe](life.md#commerce-guard) · [PreToolDecision](tools.md) · [ToolExecution](tools.md)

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

Types: [CharterDraft](resident.md)

Source: [`packages/experimental/pack-life/src/templates/service.ts`](../../packages/experimental/pack-life/src/templates/service.ts)
<!-- END GENERATED cordis-surface -->
