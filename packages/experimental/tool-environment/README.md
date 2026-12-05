---
description: "The environment tool: status, snapshot, approved restore and change requests, and Host port forwards for the bound environment."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-tool-environment

English | [中文](README.zh.md)

## Summary

Give an Agent one tool, `environment`, to inspect the environment its tools run in, save and restore its state, ask for a wider network, more GPUs or another image, ask a human to take over its browser to sign in, and expose a dev server to the Host browser. `restore` and `request_change` always ask for approval with an environment change diff.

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

`resolveRequest` is the only place arguments are validated or defaulted, and one preflight (binding, provider mode, snapshot ownership, egress policy, no-op comparison) runs in both the approval gate and the tool body, so a call the body would refuse never asks. Action classes follow the Stage 2 identifier table: `restore` and `request_change` are `environment-widen`, the rest are routine. A `tools/pre-execute` listener asks for approval on the first two, with the diff as the approval reason, after every other listener allowed the call; a denial from another listener stays a denial, and an `ask` from another listener (for example taint) keeps its text with the diff appended. The taint package already names this tool and these two actions as its `environment-widen` sink.

`request_change` with `takeover: browser` asks a human to take over the browser, for example to sign in. The approval card shows Open in takeover. After approval the tool starts the takeover through `ctx.environmentTakeover` of the environment view, which holds the Agent's later tool calls until the human returns control; the tool never types a password. In an unattended activation the ask becomes an Inbox item like any approval, and the call waits for it. The service is read by name, so the request fails with a fixed message when the environment view is not mounted, the Session is unbound, or the binding is the Host world.

`widen_network` snapshots the environment when `snapshotBeforeActions` lists `environment-widen`, widens the egress policy through `ctx.egress.widenPolicy` (applied at the next request), and copies the resulting allow list into the environment record. Domains are lowercased and lose a trailing dot before they are shown or written. The egress audit records the principal that approved the call, read from the `approval/decided` event of that call (`human:<id>`, or `system:approval:<source>` when a policy or allowance decided), and the approval request id; a call with no logged approval is refused. Restore, GPU and image changes cannot run while the Agent holds a lease, so each is a maintenance step of `ctx.environmentBindings`: the binding releases the lease at the next turn boundary, the step closes the Agent's forwards (each holds a placement lease), suspends the environment, snapshots it when configured, applies the change, and the binding leases the environment again, which starts it with the new settings. The restore step answers the `environment/restore-approval` question for that one snapshot, because the tool approval already covered it; every other restore stays unanswered and is refused. The change logs `environment/changed` with the new facts, and `status` lists the queued steps and the outcome of the last run.

`forward_port` asks the placement provider for the bound environment's subprocess runtime, listens on a free port of `127.0.0.1`, and starts one relay process inside the environment per accepted connection. The URL it returns is for the Host browser pane. A forward ends when its owner calls `close`, the Agent is disposed, the placement target ends (a rebinding restarts the environment), or the plugin stops. Each end releases the listener, every relay process, and the placement target, even when one release fails; failures of an end nobody awaits (Agent disposal, an ended placement) go to the Host log. The listener is unauthenticated: any local process, and any web page that reaches `127.0.0.1` (DNS rebinding included), can connect to the forwarded server.

<a id="further-exploration"></a>
## Further Exploration

[Environments subsystem](../../../docs/subsystems/environments.md) describes records, leases, snapshots and the restore approval.

<a id="model-experience"></a>
## Model Experience

### environment

#### What the model sees

One tool, `environment`, with an `action` of `status`, `snapshot`, `restore`, `request_change` or `forward_port`. `status` returns the environment id, provider, state, image, resources, network allow and deny lists, snapshots, forwarded ports, queued changes and the outcome of the last change. `snapshot` returns the snapshot id and label. Failures show fixed text only: provider, egress, and placement error text (which can name Host paths) goes to the Host log, and the model sees a message such as `restore good failed: The provider could not complete the request; the Host log has the details.` `request_change` takes `change` (`widen_network` with `domains`, `add_gpu` with the total `gpus`, or `change_image` with a digest-pinned `image`) and a `reason`, or `takeover: browser` and a `reason` instead of `change`. A takeover result reports `applied: "now"` and the takeover id; later tool calls then wait until the human returns, and the summary of what the human did reaches the next step. A call that needs approval waits for it, and a rejection returns the usual rejection error. A queued change reports `applied: "queued"`; it takes effect when the next turn starts, and the environment's running processes end then.

#### Token effect

The tool description is about 320 tokens. A result is compact JSON; `status` grows with the number of snapshots and allowed domains.

#### KV Cache effect

The takeover description line is part of the tool description, so changing it changes the tool block once. Each result appends to the Session and leaves existing messages intact. A change that restarts the environment logs `environment/changed`, which changes the environment facts in the next runtime-context message.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Autonomy has no `environment-widen` class.** The matrix of `ctx.autonomy` does not list the class yet, so the approval ask is unconditional rather than governed by a charter level.
- **No Host, ephemeral or project-wide changes.** `restore`, `add_gpu` and `change_image` refuse the Host environment and ephemeral bindings, and fail when another lease (a shared project environment, a job) keeps the environment from suspending. The Agent's own forwards are closed first.
- **`forward_port` needs a placement provider.** It reuses `ctx.mcpPlacement`, so it is unavailable without `mcp-environment`, a forward ends when the binding changes, and the forward listener has no authentication.
- **Docker e2e is not covered.** Forwarding is tested through the local subprocess runtime; no container runtime is started.

<a id="dev-note"></a>
### Dev Note

The tool holds no state besides the forward registry, the restore approvals that last one step, and the approving principal of each call until that call finishes. Environment records, snapshots and bindings stay in `ctx.environments` and `ctx.environmentBindings`.
