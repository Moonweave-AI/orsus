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

Choose this package when an agent or work Session needs a reachable POSIX host, such as a GPU server or a build machine, as its persistent computer through the same `ctx.environments` leases that container providers use. A static alias needs a preinstalled helper. With `aliases: []`, import a concrete OpenSSH alias or save a profile. For a server this computer does not know, `testConnection` returns its key type and SHA-256 fingerprint in `hostKey`; compare it with the server administrator's, then pass it back as `trustFingerprint` to store it in OpenSSH's known_hosts. A password or passphrase saved with `remember: false` stays in memory until the Host ends; changing `remember` without sending a secret moves the saved one between memory and the credential vault. Supply a usable agent, a local private-key path with any required passphrase, or a password. Changing host, port, user, or authentication method clears the inherited credential. Test the connection, browse to an absolute remote workspace, then bind the Session. The first lease installs the helper, and first brings the pinned Node.js to a host that has none, kept on this computer under `$ORSUS_HOME`; `listProfiles()` reports the step as `setup`, `cancelConnection()` stops it, and `limit` says why a host serves files only. Running commands also requires SSH stream forwarding. A successful probe alone does not verify command execution. A saved password or passphrase belongs to one profile and its user, host, port and key file; changing one of them needs the secret again. Callers never name a vault entry: a request with `credentialRef` is refused with `ssh-profiles/secret-reference-refused`.

The Host imports missing profiles from `$ORSUS_HOME/ssh-profiles.json` when storage mounts, keeps existing database rows by ID, and archives the JSON after the writes succeed. Set `profilesJsonPath` to use a separate JSON store exclusively. A stale probe cannot restore a deleted profile or mark an edited profile healthy.

`removeHost` deletes a saved host, closes its connections and forgets its password; a host named by the OpenSSH config file is hidden instead, the file is never changed, and `restoreHost` shows it again. `renameHost` sets a display name. A second entry for the same server, port, login, jump host and key is refused, and code hosting services such as `github.com` are not offered. `checkHosts` dials saved hosts four at a time without signing in. A released connection stays open for `idleConnectionSeconds` so that using the host again needs no new sign-in; editing or removing the host closes it. Removing or hiding a host also destroys its environment records, so no list keeps showing it; while a conversation or agent holds one, the removal is refused with `ssh-profiles/in-use`. A check or folder listing that signs in on its own allows the sign-in 60 seconds before its step limit starts; listing the folders of a saved host uses its shared session.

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
| `aliases` | optional | Static OpenSSH aliases or an empty list for dynamic profiles. The device picker imports only the chosen alias with `importSshConfig({ alias })` when no saved profile exists. Alias names start with a letter or digit and use only letters, digits, `_`, `.`, and `-`. |
| `knownHostsFile` | OpenSSH defaults | Absolute deployment-owned known_hosts file. Uses strict checking for direct connections, ignores local SSH configuration and disallows ProxyJump. `knownHostFingerprint` is display metadata only. |
| `sshConfigPath` | `~/.ssh/config` | File read by alias import. |
| `idleConnectionSeconds` | `300` | Seconds a released connection stays open for the next use of the host; `0` closes it at once. Default 300. |
| `overlayCacheTtlMs` | `30000` | Milliseconds discovered Tailscale and ZeroTier overlay peers stay fresh in memory before a background refresh; `0` disables overlay peer discovery. |
| `overlayTimeoutMs` | `3000` | Timeout in milliseconds for each background local Tailscale or ZeroTier CLI status read. |
| `aliases.<alias>.launch` | required | `{ kind: executable }` or `{ kind: node-script, node, bootstrapPath?, bootstrapHash? }`, with absolute remote paths and a paired bootstrap path and hash. |
| `aliases.<alias>.helper` | required | Absolute remote path of the installed helper entry. |
| `aliases.<alias>.helperHash` | required | Lowercase SHA-256 of that helper; a different digest refuses the connection. |
| `aliases.<alias>.workspace` | required | Absolute remote default workspace, reported as the environment's workspace path. |
| `aliases.<alias>.requestTimeoutMs`, `maxFrameBytes`, `maxPending`, `leaseMs` | `@moonweaveai/orsus-ssh` defaults | Passed through to the SSH connection unchanged. |
| `aliases.<alias>.gpus` | `0` | GPUs the host offers to environments bound to the alias, an integer from 0 to 1024. An environment may request at most this many in `resources.gpus`; `create()` and `reconfigure()` refuse more with `ENVIRONMENT_INPUT_INVALID`. The host's GPUs are shared by every environment bound to the alias. |

The plugin requires the `environments` service, so mount `@moonweaveai/orsus-experimental-environment` first. Unknown keys (also inside an alias or its `launch`), duplicate or invalid alias names, relative paths, malformed hashes, out-of-range timeouts and frame limits, and unpaired bootstrap fields fail at load. Include `ssh` in `sessionProviders` for Session binding or in `providers` for general provisioning.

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

`listConfigHosts()` of the profiles service returns the host names of the person's SSH configuration, caching parsed results across `Include` targets by file metadata. `listProfiles()` answers immediately from stored profiles and cached overlay peer discovery, refreshing stale overlay state in the background and streaming invalidations through `follow()`. A profile imported from the SSH config file connects by its alias, so the system OpenSSH client applies the whole host entry, with the person's agent and known_hosts; with `sshConfigPath` set it reads that file instead. Forwardings and `RemoteCommand` of the entry are not used. Changing the host, port, user, key or jump host of such a profile makes it manual. A failed session binding is reported as `ssh-profiles/connect-failed` with the words of the SSH client. Every change also emits the root-bus event `ssh-profiles/changed` with `kind` (what changed) and, when it concerns one host, `profileId` or `alias`.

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
- **Reconnect never replays irreversible operations.** Dynamic profiles default to `autoReconnect: true` for the control link, but in-flight requests whose transport drops fail rather than replaying automatically. Re-handshaking always re-verifies `helperHash`. After retries run out, the next `connect()` opens a new link.
- **No snapshots, volumes, or isolation.** `snapshot()` and `restore()` fail with `ENVIRONMENT_UNSUPPORTED_OPERATION`, `keepVolumes` has no meaning, and the egress `network` posture is recorded but not enforced on a remote host.
- **Dynamic profiles require explicit opt-in for non-strict host-key checking.** `upsertProfile`, `importSshConfig`, `testConnection`, and `listRemoteDirectories` default to `strictHostKeyChecking: 'yes'`; editing connection settings or deleting a profile releases the previous helper links. `testConnection` and `listRemoteDirectories` also accept unsaved connection fields with a `secret` for that request, which is never stored.
- **One helper session per environment.** Two environments bound to the same alias open two SSH sessions.
- **Dynamic profiles need Node on the host.** Connecting uploads the helper and the PTC worker to `~/.cache/orsus`. A host with neither Node nor an installed helper still connects, but serves file operations only; commands, terminals, and PTC fail.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
