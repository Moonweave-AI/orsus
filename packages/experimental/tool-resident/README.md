---
description: "A tool that lets a resident read its current applied charter."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-tool-resident

English | [中文](README.zh.md)

## Summary

Give a resident a tool to read its current charter, and tools to create, configure, retire, and restore agents. A call requires a live resident binding for the calling Session. The charter tool changes nothing.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Mount the tool package alongside the [resident registry](../resident/README.md) and the tool registry. The charter tool uses `ctx.residentCharters`. The four lifecycle tools exist only while `ctx.autonomy` and `ctx.agentLifecycle` (from the [resident profile controller](../resident-profile-controller/README.md)) are both mounted. The package accepts no configuration.

```yaml
- id: tool-resident
  name: '@moonweaveai/cantilune-experimental-tool-resident'
```

<a id="understand-the-implementation"></a>
## Understand the implementation

The tool arguments carry no resident id. The registry uses the calling Agent's Session id to look up the durable resident thread and refuses unbound Sessions and archived residents. The tool returns compact JSON in the logged result. The lifecycle tools are thin wrappers over `ctx.agentLifecycle`, attested as `write` under this package's plugin id, so an agent needs `ask` or `write` on this plugin to use them. Autonomy classifies them `workforce`: at L2 a member approves the call, and at L3 it runs and is reported.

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

### Create, configure, retire, and restore agents

#### What the model sees

`agent_create`, `agent_configure`, `agent_retire`, and `agent_restore` each take a `requestId`. Creation and configuration list `plugins` as `{ id, permission }` entries that may not exceed the caller's own permissions, and the request carries no role, autonomy, or budget. `agent_retire` returns what was revoked, and `agent_restore` returns what must be granted again. With autonomy mounted, the plugin also registers `classifyCantiluneCall` as the classifier of the Cantilune `canti_*`, project, and data tools, so reads are `read` and each mutating operation takes the action class of its [operation catalog](../../workspace/cantilune-tools/README.md) row.

#### Token effect

Each result is compact JSON; a retire or restore lists a few items.

#### KV Cache effect

Each result appends to the Session and leaves existing messages intact.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No proposal tool.** A resident cannot ask for a charter change through a tool. An owner edits the agent through the resident profile controller.

<a id="dev-note"></a>
### Dev Note

The registry owns charter validation and stored revisions. The read tool holds the effect attestation that lets autonomy classify it as a read.
