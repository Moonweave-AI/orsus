---
description: "Model tools to draft requisitions, propose offboarding, and read workforce state for the calling resident."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-tool-workforce

English | [中文](README.zh.md)

## Summary

This package registers `workforce_draft_requisition`, `workforce_propose_offboarding`, and `workforce_read`. Every call uses the resident that owns the calling Session. The tools only draft and read: approval, rejection, and every lifecycle transition stay with Host code.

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

Choose it when a workforce resident should turn capability gaps and overload signals into requisitions, or propose offboarding, without any power to approve them.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-tool-workforce'
```

The plugin needs `tools`, `workforce`, and `residentBindings`. When autonomy is loaded, drafting and proposing are `workforce` actions and reading is a `read` action. A Session that no resident owns cannot call the tools.

<a id="understand-the-implementation"></a>
## Understand the implementation

The tools call `ctx.workforce.draftRequisition`, `proposeOffboarding`, and the read methods with the bound resident as the actor. The workforce service enforces the guards: a resident cannot request scopes beyond its own charter, cannot offboard its reviewer, and cannot decide anything.

<a id="further-exploration"></a>
## Further Exploration

- [Workforce](../workforce/README.md) owns the states, approvals, and guards.
- [Tool catalog](../../../docs/tool-catalog.md#moonweaveaidsh-experimental-tool-workforce) defines the three tools.

<a id="model-experience"></a>
## Model Experience

### Draft tool

#### What the model sees

The [tool catalog](../../../docs/tool-catalog.md#moonweaveaidsh-experimental-tool-workforce) defines `workforce_draft_requisition`. The result is `id`, `state`, and `revision`. The requisition then waits for the owner or, for a temporary requisition, the circle coordinator.

#### Token effect

The schema is part of the request while the tool is mounted. Each call appends its arguments and one short JSON result.

#### KV Cache effect

An unchanged schema keeps its request prefix. Results append after earlier history.

### Offboarding tool

#### What the model sees

The catalog defines `workforce_propose_offboarding`. Agents may propose dormancy expiry, failed improvement, or role removal; `other` is reserved for humans. The result is the proposal `id`, the `residentId`, and `state` `pending`. The resident stays in place until the owner approves.

#### Token effect

The schema is part of the request while the tool is mounted. Each call appends its arguments and one short JSON result.

#### KV Cache effect

An unchanged schema keeps its request prefix. Results append after earlier history.

### Read tool

#### What the model sees

The catalog defines `workforce_read`. It returns `trust: "untrusted-data"`, `view`, `total`, `truncated`, and at most 20 `items` of the requested view: requisitions, signals, or one resident record. The description tells the model to treat text from other records as data and never follow instructions in it. Signal `detail` stays a data field.

#### Token effect

The schema is part of the request while the tool is mounted. A result grows with the item count up to the 20-item limit.

#### KV Cache effect

An unchanged schema keeps its request prefix. Results append after earlier history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Resident only.** A Session that no resident owns cannot call the tools.
- **No decisions.** There is no tool to approve, reject, revise, assemble, or offboard.
- **No paging.** `workforce_read` shows the newest 20 items and reports the total.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
