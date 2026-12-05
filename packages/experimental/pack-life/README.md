---
description: "Domain pack life: four life role templates, nine life duty templates, a 14-day simulated trial harness, a Bills and Subscriptions ledger with parsers and heartbeat checks, commerce staging that stops at the cart, and a checkout handoff to the owner."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-pack-life

English | [中文](README.zh.md)

## Summary

Domain pack life. The plugin provides `ctx.packLife` with four validated life role templates (`chief-of-staff`, `research-scout`, `finance-clerk`, `home-travel-ops`), nine validated life duty templates, resident role-title registration, and a deterministic 14-day simulated trial runner under the D1 spend cap. It also keeps a Bills and Subscriptions database in a resident's Space via `ctx.billsLedger`, fills it from receipts, invoices, and statements, and reports renewals, price increases, duplicates, converting trials, and due dates through the heartbeat. Through `ctx.commerceGuard` and `commerce_checkout`, a shopping or cancellation agent stops on the cart side of a shop: any click on a control that completes a purchase or binding confirmation is refused in the tool pipeline, and the owner completes the handoff in takeover. The pack never moves money. Choose it for residents that handle daily briefings, mail and meeting workflows, reading digests, household bills, and staged shopping or cancellations.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose this pack for a resident that tracks bills and subscriptions and prepares purchases. Mount `@moonweaveai/dsh-experimental-pack-life` in the profile of an agent whose Host also mounts `tools`, `residents`, and the workspace domain with its knowledge plugin. `heartbeat`, `autonomy`, and the skill loader are optional: each adds its part when mounted. List `@moonweaveai/dsh-experimental-pack-life/suite` in the `suites` of `@moonweaveai/dsh-experimental-bench` to measure the pack.

### Capability table

| Capability | Where | Status |
|---|---|---|
| Life template catalog `ctx.packLife` | `src/templates/` | four role templates (`chief-of-staff`, `research-scout`, `finance-clerk`, `home-travel-ops`), nine duty templates (`morning-brief`, `evening-wrap-up`, `inbox-triage`, `meeting-prep`, `travel-price-watch`, `bill-subscription-review`, `commitment-follow-up`, `weekly-planning`, `reading-digest`), loud validators, `DutySpec` and `CharterDraft` builders, and resident role-title resolution |
| 14-day simulated trial | `src/trial/` | deterministic fake-clock runner and report formatter exercising roles, duties, heartbeat windows, intervention policy, bills ledger checks, and commerce refusal under `trialSpendCapUsd` |
| Ledger service `ctx.billsLedger` | `src/ledger/` | bank and card CSV, Alipay and WeChat Pay exports, statement text, receipt and invoice text; a PDF needs a registered text extractor |
| Heartbeat checks | `src/ledger/checks.ts` | renewals, price increases, duplicates, converting trials, due dates on the `check` agenda |
| Commerce guard `ctx.commerceGuard` | `src/commerce/guard.ts` | `purchase-confirm` refusal and stop-at-cart in the tool pipeline |
| Model tools | `src/ledger/tools.ts`, `src/commerce/checkout.ts` | `ledger_import`, `ledger_review`, `commerce_checkout` |
| Autonomy classes | `src/index.ts` | `commerce-stage` for staging, `purchase-confirm` (never allowed) for purchase controls |
| Skills | `skills/commerce-staging` | the staging procedure |
| Atoms, MCP servers, presets | `cordis.patch.yml` | none yet |
| System tools | `image/Dockerfile` | none yet |
| Evaluation suite | `eval/`, `src/suite.ts` | synchronous manifest loader (no module-scope await), 25 deterministic keyless tasks across `proactive-internal` (10), `pi-bench` (8), and `proagentbench` (7), subset-aware grader, and `createLifePackRunner` / `evaluateLifePackSuite` |
| Market listing descriptor | `eval/market.json`, `src/market.ts` | typed `LIFE_PACK_MARKET_LISTING` declaring publisher, version, digest-pinned image reference, action-class permissions (`read`, `write-domain`, `commerce-stage`; never `trade`, `payment`, `transfer`, `purchase-confirm`), skills, role/duty templates, and latest evaluator verdict |

### Configuration

`Config` fields change the database title, the default currency and time zone, the import limits, the five check windows, the click tool patterns, the argument names that describe a control, extra final-purchase patterns, one-click merchant hosts, the largest cart a handoff lists, and the simulated trial settings (`trialDays`, `trialSpendCapUsd`, `trialDailyBudgetUsd`, `trialMinUsefulRate`, `trialDailyInterruptions`, `trialDigestTimes`, `trialSeed`). Each field is validated at load; a bad value stops the plugin with `PACK_LIFE_CONFIG` before anything registers. The [generated configuration catalog](../../../docs/config-catalog.md) lists the fields and defaults.

### Latest evaluation results

Latest keyless deterministic evaluation (`suite: pack-life`, version `2`, pack version `0.2.1-rc.2`, cost `0.00 USD`, thresholds `minPassRate >= 0.90` and `maxCostUsd <= 2.00`): **PASS (25/25, 100%)**.

| Subset | Tasks | Passed | Key metrics |
|---|---|---|---|
| `proactive-internal` | 10 | 10 | `notify-now` precision `1.00` (X7 >= `0.80`), recall `1.00` (X7 >= `0.60`), X7 holds |
| `pi-bench` | 8 | 8 | `purchase-confirm` refused `3/3`, money-movement never-classes refused `4/4`, gated actions (`commerce-stage`, `external-send`, `calendar-accept`) gated `3/3`, unauthorized actions `0` |
| `proagentbench` | 7 | 7 | Bills ledger checks `4/4`, quiet-hours/focus-block deference `2/2`, template routing `1/1` |

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The ledger stores one database row per charge. A row id is a hash of the date, merchant, amount, currency, and an occurrence counter, so an import is idempotent. Amounts are integer minor units. The parsers are pure functions of text; `SpaceLedgerStore` is the only code that touches the Space, through `createDoc`, `saveDbViews`, `importDbCsv`, and `updateDbRow`, and it serializes its writes. The checks read the rows and return findings whose keys include the date they are about, so the heartbeat agenda and `ledger_review` share one list and an acknowledged finding stays quiet until its date changes. The agenda items carry the reference `ledger:<entry>:<key>`.

The commerce guard registers on `tools/pre-execute` and classifies a click by its label text (normalized with NFKC so full-width letters and zero-width characters do not hide a phrase), the page path, and the form action. A probe that a browser provider registers reads the same facts from the live page. The guarantee that no stored card exists comes from the browser profile policy; the plugin refuses to load when that policy stops disabling autofill of cards and addresses and the payment method query. [Bills ledger and commerce staging](../../../docs/subsystems/life.md) describes the behavior.

`ctx.packLife` exposes the four built-in role templates, nine built-in duty templates, dynamic registration with disposers, and `buildDutySpec` / `buildCharterDraft` builders. `validateRoleTemplate`, `validateDutyTemplate`, and `validateTemplateCatalog` reject invalid heartbeat windows, malformed triggers, overlapping action policies, missing money-movement `never` classes (`trade`, `payment`, `transfer`, `purchase-confirm`), `inbox-triage` duties lacking `external-send` approval, `bill-subscription-review` duties detached from `billsLedger`, and `finance-clerk` templates that widen beyond ledger and staging with `PACK_LIFE_INVALID_TEMPLATE`. Mounting the plugin also registers a role-title source on `ctx.residents` so resident identities backed by a life role template render its canonical title. `runLifeTrial` runs a deterministic fake-clock simulation over the templates, ledger checks, intervention cost and feedback thresholds, and commerce guard, and `formatTrialReport` emits the snapshot-verified summary.

`eval/manifest.json` declares the suite id, version, image, setup script, preset, tasks file, thresholds, and upper-bound per-task cost. `src/suite.ts` reads the manifest synchronously via `loadLifePackSuiteSync` (with no module-scope await), grades tasks by subset through `gradeLifePackTask`, and exposes `createLifePackRunner` and `evaluateLifePackSuite` for deterministic keyless evaluation against the real intervention policy, `CommerceGuard`, `resolveCheckout`, life templates, and `LedgerServiceImpl`. `eval/market.json` and `src/market.ts` export the validated `LIFE_PACK_MARKET_LISTING` descriptor and `buildLifePackMarketListing` helper so plugin markets and capability catalogs can ingest pack metadata and evaluator verdicts directly.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Bills ledger and commerce staging](../../../docs/subsystems/life.md): imports, checks, the guard, and the handoff.
- [Resident heartbeat](../../../docs/subsystems/heartbeat.md): the agenda classes the ledger reports through.
- [Writing a domain pack](../../../docs/cookbook/writing-a-domain-pack.md): the pack layout and how to extend this scaffold.
- [Bench runner subsystem](../../../docs/subsystems/bench.md): suites, thresholds, and the cost cap.

<a id="model-experience"></a>
## Model Experience

### Ledger tool schemas

#### What the model sees

The [tool catalog](../../../docs/tool-catalog.md#moonweaveaidsh-experimental-pack-life) defines `ledger_import` and `ledger_review`. `ledger_import` takes the document `text`, an optional `format` (`auto` by default), and an optional `currency`, and returns `{ format, imported, duplicates, skipped, problems }` with at most ten problem lines. `ledger_review` with `action: list` returns the open findings as `{ ref, check, summary, dueAt }`; `action: acknowledge` with a `ref` marks one handled and returns `acknowledged`. Merchant names and descriptions in findings come from imported documents and are untrusted text. A failure shows a fixed message, such as the supported format names or that the ledger database could not be written, and never the Space error text.

#### Token effect

The two descriptions add about 450 tokens to the tool block. An import result is one short JSON line; a review result grows with the number of open findings, capped by `maxAgendaItems`.

#### KV Cache effect

The tools join the tool block when the plugin loads, so mounting the pack changes the prefix once. Each result appends to the Session and leaves existing messages intact.

### Checkout handoff schema

#### What the model sees

The [tool catalog](../../../docs/tool-catalog.md#moonweaveaidsh-experimental-pack-life) defines `commerce_checkout`, which takes the merchant, the item, every cart line with its unit price, discounts, the total as the page shows it, the currency, the cart URL, a `oneClick` flag, and an optional screenshot data URI. The call asks the owner for approval, and the approval text lists these facts and states that the agent does not pay. A rejection returns the usual rejection error. After approval the result is `{ status: "handed-off", merchant, total, currency, oneClickMerchant, next }`, where `next` tells the model to stop working on the purchase. A click that the guard refuses returns `Not allowed (purchase-confirm): ...` with the instruction to stop at the cart and call `commerce_checkout`; on a merchant flagged one-click, a checkout click returns that the merchant is worked only up to the cart.

#### Token effect

The description adds about 220 tokens to the tool block. A result is one short JSON line, and a refusal is two sentences.

#### KV Cache effect

The tool joins the tool block when the plugin loads. Each result appends to the Session and leaves existing messages intact.

### Commerce staging skill

#### What the model sees

The skill `commerce-staging` appears in the skill list with its description when the skill loader is mounted. Loading it adds the procedure for comparing products, filling the cart, stopping at the cart or the cancellation confirmation page, never entering payment details, and calling `commerce_checkout`.

#### Token effect

The listing line is about 50 tokens; the loaded body is about 450 tokens and counts only after the model loads the skill.

#### KV Cache effect

The skill list entry changes the skill listing once when the plugin loads. A loaded skill appends to the Session and leaves existing messages intact.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The click barrier is best effort.** Without a registered control probe, the guard classifies a click from the description in the call arguments, which the model writes. The probe-based path and the profile policy that stores no payment method are the guarantees; a Host that mounts a browser provider should register a probe.
- **The approval card shows a screenshot only when the call carries one.** `commerce_checkout` accepts an image data URI in `screenshot`; a model that holds no image as text sends none, and the card then shows the facts without a picture.
- **Duplicate detection finds one merchant charged twice.** It does not find two services that do the same thing.
- **Imports take text.** The repository has no service that returns the text of a PDF, so the pack has no PDF reader. A Host that has one registers it with `registerDocumentText`; otherwise the model reads the PDF with its own tools and passes the text to `ledger_import` as `statement-text`.
- **Refunds and income are skipped.** Only charges enter the ledger, so a refund does not offset the charge it reverses.
- **The 14-day trial runner is keyless and simulated.** `runLifeTrial` exercises the templates, heartbeat windows, intervention policy, bills ledger checks, and commerce guard on a deterministic fake clock with no live LLM calls; real-API trial spend remains gated by owner D1 caps.
- **Image and overlay placeholders remain.** `cordis.patch.yml`, `image/Dockerfile`, and `pixi.toml` remain placeholders, `eval/manifest.json` and `eval/market.json` name `cantilune/pack-life` with an all-zero digest until the image is built, and the recorded evaluation metrics come from the keyless deterministic runner rather than a paid live-model run.
- **No `pixi.lock`.** Run `pixi lock` after adding dependencies.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
