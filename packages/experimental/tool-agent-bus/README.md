---
description: "Model tools that send, read, and list agent-bus threads for the calling resident."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-tool-agent-bus

English | [中文](README.zh.md)

## Summary

This package registers `bus_send`, `bus_thread_read`, and `bus_list_threads`. Every call uses the resident that owns the calling Session. The bus assigns the sender, hop, and cause.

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

Mount this package with [agent-bus](../agent-bus/README.md) and the resident package, which provides `ctx.residentBindings`.

```yaml
- id: tool-agent-bus
  name: '@moonweaveai/cantilune-experimental-tool-agent-bus'
```

The package has no config fields.

### Tools

- **`bus_send { to, act, content, refs?, deadline?, priority? }`** sends one envelope. `to` is `{ kind, id }` where `kind` is `agent`, `human`, or `circle`. A session that is replying to a bus envelope stays on that thread. Otherwise the tool opens a thread.
- **`bus_thread_read { threadId }`** returns the thread and its envelopes for a participant.
- **`bus_list_threads {}`** lists the caller's threads, newest first.

`from`, `hop`, and `causedBy` are not parameters. A Session that no resident owns is refused.

<a id="understand-the-implementation"></a>
## Understand the implementation

The package attests its tools under the plugin id `@moonweaveai/cantilune-experimental-tool-agent-bus`: `bus_send` writes, and the other two tools read. The resident plugin catalog lists that id, and a resident's plugin permission governs the calls.

When autonomy is mounted, `bus_thread_read` and `bus_list_threads` are `read`. `bus_send` to a human is `message-human`. A send to an agent or a circle is `message-agent`. The declarations are removed when the plugin stops. When taint is mounted, `bus_send` is an `external-send` sink, `bus_thread_read` and `bus_list_threads` are `routine`, and a result is labeled by what it carries: `bus_list_threads` is `untrusted` because senders choose the topics, and `bus_thread_read` is `internal` only when the thread holds at least one envelope and every envelope carries an `internal` stamp from the bus.

<a id="further-exploration"></a>
## Further Exploration

- [Agent bus](../agent-bus/README.md) — envelopes, limits, and delivery.
- [Agent bus subsystem](../../../docs/subsystems/agent-bus.md) — the service reference.

<a id="model-experience"></a>
## Model Experience

### Send tool

#### What the model sees

The [tool catalog](../../../docs/tool-catalog.md#moonweaveaidsh-experimental-tool-agent-bus) defines `bus_send`. The result is `disposition`, `threadId`, `envelopeId`, `hop`, and `act`. An escalated send also returns `target`.

#### Token effect

The schema is part of the request while the tool is mounted. Each call appends its arguments and one short JSON result.

#### KV Cache effect

An unchanged schema keeps its request prefix. Results append after earlier history.

### Read tool

#### What the model sees

The catalog defines `bus_thread_read`. The result holds the thread `id`, `topic`, `state`, `tokensUsed`, and `participants`, plus each envelope's `id`, `from`, `act`, `content`, `hop`, `createdAt`, and `trust` (`untrusted` when the bus stamped none).

#### Token effect

The schema is part of the request while the tool is mounted. A result grows with the number of envelopes in the thread.

#### KV Cache effect

An unchanged schema keeps its request prefix. Results append after earlier history.

### List tool

#### What the model sees

The catalog defines `bus_list_threads`. The result is an array of `id`, `topic`, `state`, and `tokensUsed`.

#### Token effect

The schema is part of the request while the tool is mounted. A result grows with the number of threads.

#### KV Cache effect

An unchanged schema keeps its request prefix. Results append after earlier history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Resident only.** A Session that no resident owns cannot call the tools.
- **No sender controls.** The model cannot set `from`, `hop`, or `causedBy`.
- **New thread after escalation.** A session whose latest bus message is an `escalate` envelope starts a new thread on the next send.
- **Circle class.** A send to a circle is `message-agent` even when the circle has human members.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
