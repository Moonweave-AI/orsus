---
description: "Tools that let a resident read its current charter and draft changes for human review."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-tool-resident

English | [中文](README.zh.md)

## Summary

Give a resident two tools to read its current charter and propose changes for human review. Calls require a live resident binding for the calling Session. Proposals are stored separately from applied revisions.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Mount the tool package alongside the [resident registry](../resident/README.md) and the tool registry. The tools use `ctx.residentCharters`. The package accepts no configuration.

```yaml
- id: tool-resident
  name: '@moonweaveai/dsh-experimental-tool-resident'
```

<a id="understand-the-implementation"></a>
## Understand the implementation

The tool arguments carry no resident id. The registry uses the calling Agent's Session id to look up the durable resident thread and refuses unbound Sessions and archived residents. The tools return compact JSON in the logged result.

<a id="further-exploration"></a>
## Further Exploration

[Resident subsystem](../../../docs/subsystems/resident.md) describes the durable resident and thread records.

<a id="model-experience"></a>
## Model Experience

### Read charter

#### What the model sees

`resident_charter_read {}` returns the applied charter, including its revision, duties, scopes, and autonomy limits.

#### Token effect

The current charter is returned in full. Its size depends on the charter fields.

#### KV Cache effect

The result appends to the Session and leaves existing messages intact.

### Propose a charter change

#### What the model sees

`resident_charter_propose { patch, reason }` replaces the specified fields in a candidate charter. The result gives a proposal id, the base revision, and the state `draft`. The applied charter keeps its current revision.

#### Token effect

The result is a compact receipt. It omits the candidate charter.

#### KV Cache effect

The result appends to the Session and leaves existing messages intact.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Applying a draft requires human approval.** A Host workflow supplies the approval. Inbox routing is deferred.
- **Cancellation ends at transaction staging.** A cancelled call stops before staging the draft write. A staged transaction may finish.

<a id="dev-note"></a>
### Dev Note

The registry owns charter validation and the transition from proposal to applied revision.
