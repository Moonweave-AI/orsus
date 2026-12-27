---
description: "OpenSSH connection configuration and remote helper lifecycle for deployments composing POSIX file, process and sandbox providers."
kind: "package-reference"
---

# @moonweaveai/orsus-ssh

English | [中文](README.zh.md)

## Summary

`@moonweaveai/orsus-ssh` connects a macOS, Linux, or Windows Harness host to an installed or bootstrapped helper on a POSIX SSH host. One deployment-owned OpenSSH alias or validated connection supplies authentication and host identity; the paired filesystem, subprocess and sandbox providers use that connection. The connection verifies installed artifact digests before readiness; the helper owns remote cleanup when the connection closes or its lease expires.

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

Compose this service with [`fs-remote-helper`](../fs-remote-helper/README.md), [`subprocess-remote-helper`](../subprocess-remote-helper/README.md) and [`sandbox-remote-helper`](../sandbox-remote-helper/README.md) in a custom `orsus` profile. The host runs the Harness, model transport and Session storage; the remote machine supplies the files and processes. Headless profiles support this arrangement.

### Deployment prerequisites

The remote endpoint requires Linux or macOS; the local client supports Linux, macOS (using Unix-socket ControlMaster multiplexing), and Windows (`ssh.exe` with `stream-bridge` channels). Configure the alias, credentials and known-host entry before startup: the service enforces `PermitLocalCommand=no`, defaults to `StrictHostKeyChecking=yes` and `ForwardAgent=no`, clears unrequested forwardings (`ClearAllForwardings=yes`), and enables `BatchMode=yes` unless a lazy `resolveSecret` (`SSH_ASKPASS`) provider is supplied.

On Linux and macOS clients, process output and interactive terminals require permission to forward local connections to remote Unix sockets. Login and file access can succeed without this permission. If a stream closes before authentication with `TRANSPORT_STREAM_FAILED`, check that the helper is running and ask the administrator to verify `AllowStreamLocalForwarding`, `DisableForwarding` and forwarding restrictions on the account and key. The client does not retry through a different channel.

Install an [SSH helper executable archive](../ssh-helper-runtime/README.md), or the built helper script with its matching Node dependencies. Keep the runtime outside the workspace and writable temporary roots. They must also remain outside a backend’s replaced temporary tree, such as bwrap’s private `/tmp`; the workspace may still be under `/tmp`. Digest verification detects an unexpected installed artifact after helper startup; it does not make writable deployment files safe to execute or authenticate a malicious SSH host.

| Field | Default | Meaning |
|---|---|---|
| `host` | required | Existing OpenSSH host alias |
| `knownHostsFile` | omitted | Absolute path to verified host keys supplied by the deployment. Requires a direct hostname or IP, ignores OpenSSH configuration and other host key files, rejects `accept-new` and `proxyJump`, and leaves the file unchanged. |
| `launch` | required | `{ kind: "executable" }`, or `{ kind: "node-script", node: "/absolute/node" }` |
| `helper`, `workspace` | required | Absolute remote helper entry and default workspace |
| `helperHash` | required | Lowercase SHA-256 of the installed helper entry |
| `launch.bootstrapPath`, `launch.bootstrapHash` | omitted | Paired remote PTC script and digest; only for `node-script` |
| `requestTimeoutMs` | `30000` | Connection and administrative-request deadline, from 1 through 2,147,483,647 ms |
| `maxFrameBytes` | `67108864` | Per-message JSON payload ceiling, at most 64 MiB |
| `maxPending` | `128` | Ordinary outstanding requests; heartbeat and bounded cleanup requests have reserved capacity |
| `leaseMs` | `30000` | Helper heartbeat lease, from 3000 to 600000 ms |

Pass the verified `ctx.ssh.ptcLaunch` as the `launch` configuration of [`NodePtcRuntime`](../../ptc-runtime/ptc-runtime-node/README.md). Executable deployments include their worker. Script deployments require both bootstrap fields for PTC; filesystem and Bash use may omit them. The getter refuses an unconfigured script bootstrap. `bootstrapRemoteHelper` fills both fields when the caller supplies `ptcBootstrap`: it uploads the worker source beside the helper in `~/.cache/orsus`, and the handshake verifies its digest. The client rejects mismatched protocol versions, runtime kinds and helper digests before readiness.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The OpenSSH master carries private administrative RPC. Each program stream uses a separate forwarded Unix socket and an independent SSH channel. Program stdout cannot forge administrative replies or occupy the control stream’s channel window. SSH transport congestion still affects the shared connection.

Each stream reservation has a random 256-bit TLS pre-shared key carried only by administrative RPC. TLS authenticates both endpoints and protects every stream byte; the key is never sent as a stream preface. Socket directories are private (`0700`) and sockets use `0600`. Replacing a writable socket path cannot impersonate an endpoint or reveal the stream key; an attacker can still interrupt service or relay opaque TLS records.

Connection disposal joins forwarding and cancellation subprocesses and partially established streams before removing local resources. Transport loss rejects pending operations and invalidates the active session. The helper starts managed cleanup on SSH EOF, termination signals or heartbeat expiry. When `autoReconnect` is enabled, `ReconnectingRemoteHelperConnection` reconnects only the control/administrative session with bounded exponential backoff; in-flight irreversible operations are never replayed automatically because their remote outcomes remain unknown until reconciled.

Failed startup and process results release their reservations after native quiescence; the bounded completion cache preserves the original rejection for later result reads. Helper shutdown also joins endpoint and directory cleanup already in progress.

For terminals opting into shell activity observation, root exit retains the reservation and its remaining work. Activity RPC continues to reach the provider; explicit termination awaits quiescence before releasing endpoints and recording the completed result. Helper connection disposal and lease expiry retain their existing termination authority.

The connection disables the helper’s SIGUSR1 debugger activation: the script invocation uses `--disable-sigusr1`, and the executable invocation supplies that flag through `NODE_OPTIONS`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [SSH subsystem](../../../docs/subsystems/ssh.md) — execution coordinates, transport semantics and lifecycle ownership.
- [POSIX SSH decision](../../../.agents/notes/implemented/architecture/2026-09-11-posix-ssh-runtime.md) — rationale, alternatives and required verification.

-----

<a id="model-experience"></a>
## Model Experience

None, as host aliases, authentication and stream capabilities are private deployment details and consumers own every model-visible operation.

#### KV Cache effect

This provider contributes no request-prefix content. Its consumers own model-visible tools and results.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- In-flight irreversible operations are never auto-replayed across reconnects; callers must reconcile unknown outcomes explicitly.
- Helper bootstrap targets POSIX (`linux`/`darwin`) remote hosts only. A host with neither Node nor an installed helper gets a fallback that serves file operations only; commands, terminals, and PTC fail there.
- Web workspace UI paths still assume host filesystem access; use headless or a custom composition whose consumers honor provider paths.
- TLS stream keys do not protect against remote OS process-memory inspection or debugging. File-effect policy retains the selected sandbox backend’s limits.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
