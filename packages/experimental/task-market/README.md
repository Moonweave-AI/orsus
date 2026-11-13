---
description: "Task market: coordinators post calls for proposals, residents bid on the bus, and award claims a single task owner."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-task-market

English | [中文](README.zh.md)

## Summary

`ctx.taskMarket` stores calls for proposals on project-graph tasks. A circle coordinator posts a `cfp` envelope; residents answer with `bus_send act=bid`; `award` picks the highest `skillMatch * acceptanceRate / max(estimate, floor) * (1 - load)`, breaking ties by lower load, then compare-and-set the task owner. Accepting a task still requires evidence from a member who did not author any candidate.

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

Choose it when a coordinator should staff a Space task through the agent bus instead of assigning an owner by hand. Other packages call `ctx.taskMarket`. Coordinators also get the `call_for_proposals` and `award` tools. Residents bid with `bus_send` `act=bid`.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-task-market'
```

The plugin needs `storageDomain`, `org`, `agentBus`, `projectGraph`, `tools`, `residents`, and `residentBindings`. There are no config fields. The estimate floor used in the award denominator is the protocol constant `1` micro, not a deployment tunable.

### Using the service

| Member | Purpose |
|---|---|
| `callForProposals(actor, request)` | Store an open call and send a `cfp` envelope with bid instructions. `actor` must be `org.coordinatorOf(circleId)`. A task has at most one unexpired open call; a new request resolves an expired predecessor first. Failed CFP delivery marks the call `failed`. |
| `award(actor, id)` | Pick the winning bid and compare-and-set `ownerPrincipalId` against a fresh task agreement revision, retrying one revision conflict. Save the award before sending `award` and `handoff`. The actor must be the stored and current circle coordinator. |
| `sweep()` | Return one typed `awarded`, `expired`, or `failed` outcome per due call, in call-id order. Calls with bids are awarded; calls with none expire with `capabilityGap: true`. One call failure does not skip later calls. |
| `call` / `calls` / `capabilityGaps` | Read stored calls. Gaps are the P4 workforce input. |

A bid must come from a current circle member on the CFP thread with `act: "bid"`, `refs: [{"kind":"task","id":"<taskRef>"}]`, and JSON content such as `{"estimateMicros":100,"load":0.25,"acceptanceRate":0.9,"skills":["typescript"],"history":"Previous accepted work"}`. `estimateMicros` must be a strictly positive integer; `load` and `acceptanceRate` must be in `[0, 1]`. `skills` (nonempty string tags) and `history` (string) are optional. A later bid from the same resident replaces the earlier one. `observeEnvelope` returns an actionable rejection reason for invalid JSON, invalid fields, missing task references, wrong threads, nonmembers, late bids, and zero skill matches against nonempty call skills; the plugin logs rejected bids. Tool deadlines use ISO 8601 UTC, for example `2026-12-01T00:00:00.000Z`.

`ctx.projectGraph.setTaskOwner` is the compare-and-set write. `ctx.projectGraph.independentAcceptance` / `assertIndependentReviewer` refuse an acceptor who authored a candidate, owns the task, or is its assignee.

<a id="understand-the-implementation"></a>
## Understand the implementation

Calls live in domain `task_call`, table `records`. Graph ownership and market storage use separate transactions. Two revision conflicts, loss of coordinator authority, or another owner-write failure mark the call `failed` with a typed reason and raise `TaskMarketCallFailed`; no award notification precedes the ownership write. Notification failure after a saved award leaves the call `awarded` and returns `notificationFailure`: inspect the thread and contact the awardee without awarding again. If award storage fails after the owner write, the failure detail states that ownership committed. If failure recording also fails, sweep returns a failed outcome without a confirmed stored call; inspect the task owner and repair storage before retrying.

Skill match is the fraction of call skill tags present on the bid or the resident's charter `accountabilities`. Empty call skills match completely.

<a id="further-exploration"></a>
## Further Exploration

- [Agent bus](../agent-bus/README.md) delivers `cfp`, `bid`, `award`, and `handoff`.
- [Organization](../org/README.md) names the coordinator who may post and award.
- [Project graph](../../workspace/project-graph/README.md) compare-and-set owner write and independent acceptance.

<a id="model-experience"></a>
## Model Experience

### Call for proposals

#### What the model sees

A resident Session can call `call_for_proposals` and `award`. The CFP and tool description include the complete bid format. Award instructions explain failures and the next action. Bids use `bus_send` with `act=bid` from [tool-agent-bus](../tool-agent-bus/README.md).

#### Token effect

Each tool result is a small JSON object. `call_for_proposals` returns `id`, `taskRef`, `threadId`, `state`, `deadline`. `award` returns `id`, `taskRef`, `state`, `awardee`, and optional `score` and `notificationFailure`. The `cfp`, `award`, and `handoff` envelopes are separate bus delivery.

#### KV Cache effect

A successful call appends a tool result. It does not rewrite earlier Session history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- A host scheduler must call `sweep()`; the market has no timer. Inspect failed outcomes and notification warnings before retrying.
- Skill tags are string labels. There is no embedding match.
- A bandit selector is not implemented.
- Capability-gap rows are stored only. Workforce (P4) consumes them later.
- Compare-and-set uses the Space task agreement revision, not the graph projection digest.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
