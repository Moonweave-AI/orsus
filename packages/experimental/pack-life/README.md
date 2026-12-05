---
description: "Domain pack life: a Bills and Subscriptions ledger with statement and receipt parsers and heartbeat checks, commerce staging that stops at the cart, and a checkout handoff to the owner."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-pack-life

English | [中文](README.zh.md)

## Summary

Domain pack life. The plugin keeps a Bills and Subscriptions database in a resident's Space, fills it from receipts, invoices, and statements, and reports renewals, price increases, duplicates, converting trials, and due dates through the heartbeat. It also keeps a shopping agent on the cart side of a shop: a click on a control that completes a purchase or a binding confirmation is refused in the tool pipeline, and `commerce_checkout` hands the cart to the owner. The pack never moves money. Choose it for a resident that watches household bills and prepares purchases or cancellations for the owner to finish.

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
| Ledger service `ctx.billsLedger` | `src/ledger/` | bank and card CSV, Alipay and WeChat Pay exports, statement text, receipt and invoice text; a PDF needs a registered text extractor |
| Heartbeat checks | `src/ledger/checks.ts` | renewals, price increases, duplicates, converting trials, due dates on the `check` agenda |
| Commerce guard `ctx.commerceGuard` | `src/commerce/guard.ts` | `purchase-confirm` refusal and stop-at-cart in the tool pipeline |
| Model tools | `src/ledger/tools.ts`, `src/commerce/checkout.ts` | `ledger_import`, `ledger_review`, `commerce_checkout` |
| Autonomy classes | `src/index.ts` | `commerce-stage` for staging, `purchase-confirm` (never allowed) for purchase controls |
| Skills | `skills/commerce-staging` | the staging procedure |
| Atoms, MCP servers, presets | `cordis.patch.yml` | none yet |
| System tools | `image/Dockerfile` | none yet |
| Evaluation | `eval/` | one placeholder task |

### Configuration

`Config` fields change the database title, the default currency and time zone, the import limits, the five check windows, the click tool patterns, the argument names that describe a control, extra final-purchase patterns, one-click merchant hosts, and the largest cart a handoff lists. Each field is validated at load; a bad value stops the plugin with `PACK_LIFE_CONFIG` before anything registers. The [generated configuration catalog](../../../docs/config-catalog.md) lists the fields and defaults.

### Latest evaluation results

None recorded; the evaluation holds one placeholder task.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The ledger stores one database row per charge. A row id is a hash of the date, merchant, amount, currency, and an occurrence counter, so an import is idempotent. Amounts are integer minor units. The parsers are pure functions of text; `SpaceLedgerStore` is the only code that touches the Space, through `createDoc`, `saveDbViews`, `importDbCsv`, and `updateDbRow`, and it serializes its writes. The checks read the rows and return findings whose keys include the date they are about, so the heartbeat agenda and `ledger_review` share one list and an acknowledged finding stays quiet until its date changes. The agenda items carry the reference `ledger:<entry>:<key>`.

The commerce guard registers on `tools/pre-execute` and classifies a click by its label text (normalized with NFKC so full-width letters and zero-width characters do not hide a phrase), the page path, and the form action. A probe that a browser provider registers reads the same facts from the live page. The guarantee that no stored card exists comes from the browser profile policy; the plugin refuses to load when that policy stops disabling autofill of cards and addresses and the payment method query. [Bills ledger and commerce staging](../../../docs/subsystems/life.md) describes the behavior.

`eval/manifest.json` declares the suite id, version, image, setup script, preset, tasks file, thresholds, and the upper-bound cost of one task. `src/suite.ts` loads it with `loadPackSuite` and grades by exact answer.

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
- **Placeholders remain in the scaffold.** The patch, image, `pixi` manifest, and evaluation task are placeholders, and `eval/manifest.json` names `cantilune/pack-life` with an all-zero digest until the image is built.
- **No `pixi.lock`.** Run `pixi lock` after adding dependencies.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
