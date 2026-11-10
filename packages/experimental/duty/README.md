---
description: "Duty admission pipeline, trigger source registry, quiet hours gating, and admission ledger for resident agents: filter, triage, coalesce, and activate durable duties."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-duty

English | [中文](README.zh.md)

## Summary

`ctx.duties` coordinates the admission pipeline for autonomous resident agents. It registers trigger sources (such as webhook endpoints, scheduled cron jobs, feed monitors, and email inboxes), routes trigger events to resident duty subscriptions, enforces cooldowns, quiet hours, and daily limits, optionally triages candidates through low-cost model evaluation, coalesces concurrent activations into existing threads, and records an append-only admission ledger. Choose it when resident agents need deterministic, policy-governed activation from external and scheduled triggers.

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

Choose this package when resident agents defined in `ctx.residents` must respond autonomously to incoming events or scheduled duties without manual user intervention. It provides a structured 6-stage admission pipeline (`normalize` -> `route` -> `rule-filter` -> `triage` -> `admission` -> `execute`) that prevents runaway token burn, respects quiet hours, coalesces duplicate events, and maintains full auditability in a queryable ledger.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-duty'
  config:
    triageModel: 'anthropic/claude-3-5-haiku-20241022'
    globalDailyActivationCap: 400
    maxConcurrentThreads: 2
    ledgerRetentionDays: 90
```

| Field | Default | Meaning |
|---|---|---|
| `triageModel` | *required* | Low-cost model identifier used for Stage 4 triage evaluation. |
| `heartbeatMinutes` | `30` | Default interval in minutes between resident heartbeat evaluations. |
| `heartbeatJitterMinutes` | `5` | Random jitter applied to heartbeats to avoid thundering-herd spikes. |
| `globalDailyActivationCap` | `400` | Hard cap on total duty activations admitted across all residents in one day. |
| `digestOnlyDays` | `14` | Days after resident creation during which outbound external communication is replaced by digest delivery. |
| `maxConcurrentThreads` | `2` | Maximum simultaneous open work threads per resident before triggers are dropped. |
| `ledgerRetentionDays` | `90` | Number of days admission ledger entries are retained before pruning. |
| `memoryRecallLimit` | `10` | Maximum relevant memory facts recalled and injected into thread context on activation. |

### Using the service

`ctx.duties` is the `DutyService` instance provided on the Cordis context:

| Method | Purpose |
|---|---|
| `registerSource(source)` | Registers an external or timer-based `TriggerSource`, returning a disposer to stop it. |
| `deliver(event)` | Ingests a `TriggerEvent` into the 6-stage admission pipeline and returns the `AdmissionDecision`. |
| `pause(target, reason, actor)` | Stores a pause for `'all'`, a resident, or a circle on behalf of `actor`. |
| `resume(target, actor)` | Deletes the stored pause for the target. |
| `isPaused(resident)` | Returns whether `'all'` or the resident is paused. |
| `ledger(resident, range?)` | Returns the resident's ledger records, newest first, bounded by `since`, `until`, or `limit`. |
| `setTriageHandler(handler)` | Configures a custom triage handler function (or clears it). |

<a id="understand-the-implementation"></a>
## Understand the implementation

### Admission Pipeline Stages

1. **Normalize:** Events with missing or invalid fields drop with `invalid-event`.
2. **Route:** Events match explicit targets, or all non-archived residents, by duty trigger kind. Only the first candidate is evaluated.
3. **Rule Filter:** Applies deduplication, cooldown, quiet hours (deferred to the window end), and duty and global daily activation caps.
4. **Triage:** A handler set through `setTriageHandler` decides whether action is warranted and may supply a topic key. `triageModel` is validated but not read.
5. **Admission Check:** Verifies pause status, the resident daily token limit, and `maxConcurrentThreads`.
6. **Execution:** Resolves or opens the resident work thread via `ctx.residents.openThread`, recalls relevant memory via `ctx.memory.recall` on cold start, and delivers the message via `agent.followup`.

<a id="further-exploration"></a>
## Further Exploration

- Pair with `@moonweaveai/dsh-experimental-resident` to define charters, accountabilities, and quiet hours.
- Pair with `@moonweaveai/dsh-experimental-memory` to enable automatic context recall on duty thread activation.

<a id="model-experience"></a>
## Model Experience

Indirectly, through trigger messages delivered to resident threads and memory recalled on activation.

#### KV Cache effect

This package contributes no prompt text of its own. Consumers own the admitted messages and recalled memory context.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These are current package constraints, not a task backlog:

- **Isolated triage session runner deferred** — Triage evaluation is currently executed inline; the batch triage session runner is scheduled in `P2-B2`.
- **Outbound digest aggregation** — Residents within `digestOnlyDays` will route outbound notifications through the digest aggregator scheduled in `P2-B4`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
