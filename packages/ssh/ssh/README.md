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

The remote endpoint requires Linux or macOS; the local client supports Linux, macOS, and Windows (`ssh.exe`). Configure the alias, credentials and known-host entry before startup: the service enforces `PermitLocalCommand=no`, defaults to `StrictHostKeyChecking=yes` and `ForwardAgent=no`, clears unrequested forwardings (`ClearAllForwardings=yes`), and enables `BatchMode=yes` unless a lazy `resolveSecret` (`SSH_ASKPASS`) provider is supplied. With `authentication: 'password'` the client tries password and keyboard-interactive once and no key; with `'key'` only public keys. The askpass program is the running Node executable with a preload set in `NODE_OPTIONS`, so no shell or `.cmd` file reads the question. On Windows, `ssh.exe` finds no askpass program whose path has other characters than ASCII; Orsus then names it alone, puts its folder first in `PATH` and starts `ssh.exe` in a private folder, so relative paths in the person's own SSH configuration start there. A password or passphrase goes only to the question about the configured server or key, once per `ssh` process; jump hosts and two-factor questions get no secret. A client older than OpenSSH 8.4 does not say which server a question is from, so it gets no keyboard-interactive sign-in, and through a jump host or proxy command no askpass program. Automatic reconnecting stops at a refused sign-in or host key. `readHostKey` returns the SHA-256 fingerprint of an unknown server and stores the key only when the accepted fingerprint is passed back; a changed key stays refused.

One OpenSSH client carries a helper session: administrative calls and every program stream. The server needs no port or socket forwarding. `SshSessionPool` keeps the signed-in client between checking a server, preparing it and starting the helper, so a first connection signs in once. The check reports which of the helper files the server already has, compared by SHA-256; a missing or different one is written by the same command line that starts the helper, and the latency it reports is one round trip. A sign-in may take up to 60 seconds; reaching the port is limited to 15 seconds; each preparation command has its own limit on silence. Keepalives every 5 seconds notice a dead connection. HTTP proxy variables are not handed to SSH.

With several VPN tools, a name with more than one address is dialed side by side and OpenSSH is given the one that answers, with the host key still looked up under the name; a `ProxyJump` or `ProxyCommand` is left to the client. `diagnoseSshRoute` names a missing Tailscale or NetBird route (`100.64.0.0/10`), a placeholder address from a proxy tool (`198.18.0.0/15`), a closed port, an unknown name or a slow server.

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

Pass the verified `ctx.ssh.ptcLaunch` as the `launch` configuration of [`NodePtcRuntime`](../../ptc-runtime/ptc-runtime-node/README.md). Executable deployments include their worker. Script deployments require both bootstrap fields for PTC; filesystem and Bash use may omit them. The getter refuses an unconfigured script bootstrap. `bootstrapRemoteHelper` fills both fields when the caller supplies `ptcBootstrap`: it keeps the worker source beside the helper in `~/.cache/orsus`, and the handshake verifies its digest. The client rejects mismatched protocol versions, runtime kinds and helper digests before readiness.

`bootstrapRemoteHelper` looks for a `node` on the server through `/bin/sh`, without starting a login script: `PATH`, the folders of nvm, fnm, volta, asdf, mise, n, conda, Homebrew, snap and `~/.local`, and `~/.cache/orsus`. It asks for the version of each, those in folders named after a release first and newest first, gives one call three seconds, and takes the first that can run the helper (22.14 or later, 23.7 or later on the 23 line). Connections made at once share one download and, to one server, one transfer. On a server with none, a caller that passes `runtime` gets the pinned official release for `linux` or `darwin` on `x64` or `arm64`: this computer downloads it once through the proxy settings of Orsus, checks its SHA-256, and sends the program and its licence over SSH into `~/.cache/orsus/node-<version>`. The server needs no network access or administrator rights, and `gzip` and `tar` must be present. The transfer has no total deadline, reports progress through `onProgress` and ends on cancellation. A server that cannot run it (musl, glibc older than 2.28, macOS older than 13.5, another processor, too little space, `noexec`) is served for files only, and the result's `limit` names the cause.

A start-up file of the server account may print before a command (an `echo` in `.bashrc`, a conda message). The client has the server print a random marker first and reads data only after it, skipping at most 1 MiB; when the marker never comes, the error shows what the server printed.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The helper is started with the `mux` argument: frames of `[length][stream][type][payload]` carry the administrative RPC on stream 0 and one stream per program pipe, each with its own 256 KiB window, so an unread stream holds back only itself. Program stdout cannot forge administrative replies. SSH transport congestion affects all streams.

Each stream reservation has a random 256-bit TLS pre-shared key carried only by administrative RPC. TLS authenticates both endpoints and protects every stream byte; the key is never sent as a stream preface. Socket directories are private (`0700`) and sockets use `0600`. Replacing a writable socket path cannot impersonate an endpoint or reveal the stream key; an attacker can still interrupt service or relay opaque TLS records.

Connection disposal ends the client and joins partially established streams before removing local resources. Transport loss rejects pending operations and invalidates the active session. The helper starts managed cleanup on SSH EOF, termination signals or heartbeat expiry. When `autoReconnect` is enabled, `ReconnectingRemoteHelperConnection` reconnects only the control/administrative session with bounded exponential backoff; in-flight irreversible operations are never replayed automatically because their remote outcomes remain unknown until reconciled.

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
- Helper bootstrap targets POSIX (`linux`/`darwin`) remote hosts only. A host that cannot run the helper gets a fallback that serves file operations only; commands, terminals, and PTC fail there with the cause and what to install.
- The brought Node.js is the release pinned in `node-runtime.ts`; an earlier one stays in `~/.cache/orsus` until someone removes it.
- Web workspace UI paths still assume host filesystem access; use headless or a custom composition whose consumers honor provider paths.
- TLS stream keys do not protect against remote OS process-memory inspection or debugging. File-effect policy retains the selected sandbox backend’s limits.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
