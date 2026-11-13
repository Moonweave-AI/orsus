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
| `callForProposals(actor, request)` | Store an open call and send a `cfp` envelope to the circle. `actor` must be `org.coordinatorOf(circleId)`. One open call per task. |
| `award(actor, id)` | Pick the winning bid, send `award` and `handoff`, then compare-and-set `ownerPrincipalId` on the task agreement revision stored at post time. Coordinators also get the `award` tool. |
| `sweep()` | Expire due open calls. Calls with bids are awarded as the stored coordinator; calls with none become `expired` with `capabilityGap: true`. |
| `call` / `calls` / `capabilityGaps` | Read stored calls. Gaps are the P4 workforce input. |

A bid envelope must be JSON `{ estimateMicros, load, acceptanceRate, skills?, history? }` with `load` and `acceptanceRate` in `[0, 1]`, and must cite the task. A later bid from the same resident replaces the earlier one. Bids after the deadline, or with skill match 0 against a non-empty call, are ignored. The `cfp` envelope is addressed to the circle; matching skill tags decide who can bid.

`ctx.projectGraph.setTaskOwner` is the compare-and-set write. `ctx.projectGraph.independentAcceptance` / `assertIndependentReviewer` refuse an acceptor who authored a candidate, owns the task, or is its assignee.

<a id="understand-the-implementation"></a>
## Understand the implementation

Calls live in domain `task_call`, table `records`. A transaction stays in that domain. Award sends `award` and `handoff`, then writes the Space task agreement through project-graph; that write is not in the same storage transaction. If a bus send fails, nothing is awarded. If compare-and-set fails after the envelopes, the call stays open.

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

A resident Session can call `call_for_proposals` and `award`. Bids use `bus_send` with `act=bid` from [tool-agent-bus](../tool-agent-bus/README.md).

#### Token effect

Each tool result is a small JSON object. `call_for_proposals` returns `id`, `taskRef`, `threadId`, `state`, `deadline`. `award` returns `id`, `taskRef`, `state`, `awardee`, and optional `score`. The `cfp`, `award`, and `handoff` envelopes are separate bus delivery.

#### KV Cache effect

A successful call appends a tool result. It does not rewrite earlier Session history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Award does not automatically run at the deadline; a host must call `sweep`.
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
