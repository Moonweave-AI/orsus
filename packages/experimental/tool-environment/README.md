---
description: "The environment tool: status, snapshot, approved restore and change requests, and Host port forwards for the bound environment."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-tool-environment

English | [中文](README.zh.md)

## Summary

Give an Agent one tool, `environment`, to inspect the environment its tools run in, save and restore its state, ask for a wider network, more GPUs or another image, and expose a dev server to the Host browser. `restore` and `request_change` always ask for approval with an environment change diff.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Mount the package after the [environment service and its binding row](../environment/README.md) and the tool registry. It acts on the environment of the calling Agent's binding, so an Agent without one gets `bound: false` from `status` and an error from every other action. Approval needs `ctx.approval`; without it a `restore` or `request_change` call is denied. `request_change` with `widen_network` needs the [egress service](../environment-egress/README.md), and `forward_port` needs a placement provider such as [`mcp-environment`](../mcp-environment/README.md).

```yaml
- id: tool-environment
  name: '@moonweaveai/dsh-experimental-tool-environment'
  config:
    maxForwards: 4
    maxForwardedConnections: 16
    relayCommand: node
    relayGraceMs: 2000
```

| Key | Default | Meaning |
|---|---|---|
| `maxForwards` | `4` | Forwards one Agent may hold at once. |
| `maxForwardedConnections` | `16` | Open connections one forward serves at once. |
| `relayCommand` | `node` | Executable inside the environment that runs the relay; an empty value fails at load. |
| `relayGraceMs` | `2000` | Milliseconds a relay process may take to exit before it is terminated. |

<a id="understand-the-implementation"></a>
## Understand the implementation

`resolveRequest` is the only place arguments are validated or defaulted. The approval gate and the tool body both call it, so a call that cannot run never asks. Action classes follow the Stage 2 identifier table: `restore` and `request_change` are `environment-widen`, the rest are routine. A `tools/pre-execute` listener asks for approval on the first two, with the diff as the approval reason, after every other listener allowed the call; a denial from another listener stays a denial. The taint package already names this tool and these two actions as its `environment-widen` sink.

`widen_network` snapshots the environment when `snapshotBeforeActions` lists `environment-widen`, widens the egress policy through `ctx.egress.widenPolicy` (applied at the next request), and mirrors the allow list into the environment record. Restore, GPU and image changes cannot run while the Agent holds a lease, so each is a maintenance step of `ctx.environmentBindings`: the binding releases the lease at the next turn boundary, the step suspends the environment, snapshots it when configured, applies the change, and the binding leases the environment again, which starts it with the new settings. The restore step answers the `environment/restore-approval` question for that one snapshot, because the tool approval already covered it; every other restore stays unanswered and is refused. The change logs `environment/changed` with the new facts, and `status` lists the queued steps and the outcome of the last run.

`forward_port` asks the placement provider for the bound environment's subprocess runtime, listens on a free port of `127.0.0.1`, and starts one relay process inside the environment per accepted connection. The URL it returns is for the Host browser pane. A forward ends when its owner calls `close`, the Agent is disposed, the placement target ends (a rebinding restarts the environment), or the plugin stops. Each end releases the listener, every relay process, and the placement target.

<a id="further-exploration"></a>
## Further Exploration

[Environments subsystem](../../../docs/subsystems/environments.md) describes records, leases, snapshots and the restore approval.

<a id="model-experience"></a>
## Model Experience

### environment

#### What the model sees

One tool, `environment`, with an `action` of `status`, `snapshot`, `restore`, `request_change` or `forward_port`. `status` returns the environment id, provider, state, image, resources, network allow and deny lists, snapshots, forwarded ports, queued changes and the outcome of the last change. `snapshot` returns the snapshot id and label. `request_change` takes `change` (`widen_network` with `domains`, `add_gpu` with the total `gpus`, or `change_image` with a digest-pinned `image`) and a `reason`. A call that needs approval waits for it, and a rejection returns the usual rejection error. A queued change reports `applied: "queued"`; it takes effect when the next turn starts, and the environment's running processes end then.

#### Token effect

The tool description is about 250 tokens. A result is compact JSON; `status` grows with the number of snapshots and allowed domains.

#### KV Cache effect

Each result appends to the Session and leaves existing messages intact. A change that restarts the environment logs `environment/changed`, which changes the environment facts in the next runtime-context message.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Autonomy has no `environment-widen` class.** The matrix of `ctx.autonomy` does not list the class yet, so the approval ask is unconditional rather than governed by a charter level.
- **No Host, ephemeral or project-wide changes.** `restore`, `add_gpu` and `change_image` refuse the Host environment and ephemeral bindings, and fail when another lease (a shared project environment, a job) keeps the environment from suspending.
- **`forward_port` needs a placement provider.** It reuses `ctx.mcpPlacement`, so it is unavailable without `mcp-environment`, and a forward ends when the binding changes.
- **Docker e2e is not covered.** Forwarding is tested through the local subprocess runtime; no container runtime is started.

<a id="dev-note"></a>
### Dev Note

The tool holds no state besides the forward registry and the restore approvals that last one step. Environment records, snapshots and bindings stay in `ctx.environments` and `ctx.environmentBindings`.
