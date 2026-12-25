---
description: "SSH environment provider: binds configured SSH aliases as persistent remote environments over the existing SSH helper."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-environment-ssh

English | [中文](README.zh.md)

## Summary

Registers the `ssh` provider (`isolation: 'remote'`) with `ctx.environments`. Each configured SSH alias becomes a persistent environment record whose `connect()` returns a `remote-helper` connection with transport `ssh`, backed by one `@moonweaveai/orsus-ssh` helper session per running environment, as the `RemoteHelperConnection` of `@moonweaveai/orsus-remote-helper`. Suspend, stop, and destroy release that session, which makes the helper clean up the remote ranges it manages; the remote host, its files, and its processes outside those ranges are never created, deleted, or stopped.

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

Choose this package when an agent or work Session needs a reachable POSIX host, such as a GPU server or a build machine, as its persistent computer through the same `ctx.environments` leases that container providers use. The host needs the version-matched helper artifact that `@moonweaveai/orsus-ssh` already deploys, and the SSH alias needs working non-interactive authentication and known-host entries in the local OpenSSH configuration.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-environment-ssh'
  config:
    aliases:
      gpu-box:
        launch:
          kind: executable
        helper: /opt/orsus/helper
        helperHash: '<64 lowercase hex characters>'
        workspace: /srv/work
```

| Field | Default | Meaning |
|---|---|---|
| `aliases` | required | Map from OpenSSH host alias to its helper coordinates. At least one alias; names start with a letter or digit and use only letters, digits, `_`, `.`, and `-`. |
| `aliases.<alias>.launch` | required | `{ kind: executable }` or `{ kind: node-script, node, bootstrapPath?, bootstrapHash? }`, with absolute remote paths and a paired bootstrap path and hash. |
| `aliases.<alias>.helper` | required | Absolute remote path of the installed helper entry. |
| `aliases.<alias>.helperHash` | required | Lowercase SHA-256 of that helper; a different digest refuses the connection. |
| `aliases.<alias>.workspace` | required | Absolute remote default workspace, reported as the environment's workspace path. |
| `aliases.<alias>.requestTimeoutMs`, `maxFrameBytes`, `maxPending`, `leaseMs` | `@moonweaveai/orsus-ssh` defaults | Passed through to the SSH connection unchanged. |
| `aliases.<alias>.gpus` | `0` | GPUs the host offers to environments bound to the alias, an integer from 0 to 1024. An environment may request at most this many in `resources.gpus`; `create()` and `reconfigure()` refuse more with `ENVIRONMENT_INPUT_INVALID`. The host's GPUs are shared by every environment bound to the alias. |

The plugin requires the `environments` service, so mount `@moonweaveai/orsus-experimental-environment` first. Unknown keys (also inside an alias or its `launch`), an empty alias map, invalid alias names, relative paths, malformed hashes, out-of-range timeouts and frame limits, and unpaired bootstrap fields fail at load. Add `ssh` to the `providers` list of the environment plugin to let `resolve()` select it.

### Binding an alias

An environment names its alias through its image reference. `sshImageRef(alias)` builds the digest-pinned reference `ssh/<alias>@sha256:0…0`; the all-zero digest satisfies the service's pinning rule because an SSH host has no OCI image.

```ts
import type { Context } from '@moonweaveai/cordis'
import type { EnvironmentActor, EnvironmentLeaseHolder, EnvironmentOwner } from '@moonweaveai/orsus-experimental-environment'
import { sshImageRef } from '@moonweaveai/orsus-experimental-environment-ssh'

declare const ctx: Context
declare const owner: EnvironmentOwner, actor: EnvironmentActor, holder: EnvironmentLeaseHolder

const spec = await ctx.environments.resolve({ provider: 'ssh', image: sshImageRef('gpu-box') })
const record = await ctx.environments.provision(spec, owner, actor)
const lease = await ctx.environments.lease(record.id, holder)
const connection = lease.connection // { kind: 'remote-helper', transport: 'ssh', connection, close() }
```

`connection.connection.request(method, params, zodResult, signal?)` sends one helper RPC and returns the response parsed by the caller's `zod` schema; helper failures reach the caller as the `RemoteOperationError` that `@moonweaveai/orsus-remote-helper` raises. `provision()` rejects an image that names no configured alias with `ENVIRONMENT_INPUT_INVALID`.

**GPU hosts and clusters.** An alias that names a GPU server declares its `gpus` offer, and an environment on it asks for a count within it; the count is a ceiling for the work, not a reservation or a device filter, so the commands the agent runs choose their devices (`CUDA_VISIBLE_DEVICES`). An alias that names the head node of a cluster scheduler (Ray, Nomad, Slurm) keeps `gpus` at 0 or at what the node itself holds and submits cluster work with the scheduler's own command, such as `ray job submit --no-wait`; the scheduler places the GPU work. A command started in the environment as a background job keeps running while the Agent's environment lease is held, which the Agent's binding does for its whole life, so a later turn collects its output with `job_output`. Releasing the last lease suspends the environment after `idleSuspendMinutes` and ends the jobs it still runs on the host.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Lifecycle.** `create()` records the alias and its workspace without contacting the host. `start()`, run by the first lease, opens one verified helper link per environment; a host that is unreachable or whose helper digest differs fails the lease with `ENVIRONMENT_PROVIDER_UNAVAILABLE`, which the service records as a `failed` environment. Every connection handle of one environment shares that link. `stop()`, `pause()` (idle suspend), and `remove()` close the handles and dispose the link; the next lease opens a new one. A stop that races an open cancels it and the waiting `start()` or `connect()` fails with `ENVIRONMENT_INVALID_STATE`, and a caller's own `signal` only stops that caller waiting, not the open other callers share.

**Link ownership.** Each link owns one `SshConnection` in a private Cordis context, so any number of aliases coexist without sharing the Host's `ctx.ssh` slot. The provider owns every link it opens and disposes them when the plugin disposes; records stay persisted. An environment persisted as `running` before a process restart reconnects on its next `connect()`.

**Probe.** `probe()` reports `available` on Linux, macOS, and Windows clients (the platforms `@moonweaveai/orsus-ssh` supports) and does not contact any host. Reachability is checked by `start()`.

**Accounting.** `stats()` reports the memory allocated in the spec while running and zero CPU seconds; the remote host's real usage is not sampled. An environment with GPUs also reports `gpuSeconds`, the requested GPU count times the seconds since it started (since the process restart for a record persisted as running), which the environment service meters as GPU time.

<a id="further-exploration"></a>
## Further Exploration

- [Environment package](../environment/README.md): the `ctx.environments` service, leases, and host capacity limits.
- [SSH package](../../ssh/ssh/README.md): the helper protocol, stream security, and connection behavior reused here.
- [Environments subsystem](../../../docs/subsystems/environments.md): lifecycle state machine and the provider interface.

<a id="model-experience"></a>
## Model Experience

### SSH environment provider

#### What the model sees

The `ssh` provider registers no prompt text or tool schemas. Tools mounted over the bound environment keep their names and schemas.

#### Token effect

Zero direct token effect.

#### KV Cache effect

This package appends or modifies no model-visible messages, so an existing prompt prefix stays reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The alias is carried by the image reference.** `EnvironmentSpec` has no provider-specific field, so the `ssh/<alias>@sha256:0…0` reference is the binding. A dedicated spec field needs an `environment` package change.
- **Reconnect never replays irreversible operations.** Dynamic profiles default to `autoReconnect: true` for the control link, but in-flight requests whose transport drops fail rather than replaying automatically. Re-handshaking always re-verifies `helperHash`.
- **No snapshots, volumes, or isolation.** `snapshot()` and `restore()` fail with `ENVIRONMENT_UNSUPPORTED_OPERATION`, `keepVolumes` has no meaning, and the egress `network` posture is recorded but not enforced on a remote host.
- **Dynamic profiles require explicit opt-in for non-strict host-key checking.** `upsertProfile`, `importSshConfig`, `testConnection`, and `listRemoteDirectories` default to `strictHostKeyChecking: 'yes'`; deleting or renaming a profile immediately releases active helper links for the old alias. `testConnection` and `listRemoteDirectories` also accept unsaved connection fields with a `secret` for that request, which is never stored.
- **One helper session per environment.** Two environments bound to the same alias open two SSH sessions.
- **Dynamic profiles need Node on the host.** Connecting uploads the helper and the PTC worker to `~/.cache/orsus`. A host with neither Node nor an installed helper still connects, but serves file operations only; commands, terminals, and PTC fail.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
