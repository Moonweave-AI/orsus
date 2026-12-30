---
description: "Host reverse-proxy credential gateway with credentialed git remotes, non-intercepting SNI/DNS forward proxy, egress policy, and audit stream for isolated environments."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-environment-egress

English | [中文](README.zh.md)

## Summary

Lets isolated agent environments call approved HTTPS APIs, run `git` over HTTPS, and reach allowed hosts without holding credential values or a TLS-intercepting CA. A per-environment credential gateway injects secrets on the Host-to-upstream hop, and a forward proxy and DNS forwarder enforce `balanced`, `strict`, or `disabled` postures with live approved widenings and taint-to-`strict` switching. Every decision reaches `egress/audit`. Every listener is a Unix socket in a per-environment directory the provider mounts into the environment, and an in-container loopback relay forwards to it, so no Host or bridge port is opened. Choose it for any environment that needs outbound access.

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

Choose this package whenever isolated agent environments (`environment-docker` or future VM/container providers) need outbound network access or authenticated API and `git` operations while keeping secrets strictly on the Host and avoiding any MITM root CA inside environments. Mount `@moonweaveai/orsus-storage-domain` and a `ctx.credentials` provider before loading this plugin.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-environment-egress'
  config:
    posture: balanced
    services:
      openai:
        upstream: https://api.openai.com/v1
        credentialRef: OPENAI_API_KEY
        inject:
          kind: header
          name: Authorization
          prefix: 'Bearer '
        allowedAgents:
          - resident:researcher-1
    gitServices:
      github:
        host: github.com
        credentialRef: GITHUB_TOKEN
        allowedAgents:
          - resident:researcher-1
```

| Field | Default | Meaning |
|---|---|---|
| `posture` | `'balanced'` | Base egress posture filled by `resolve()` (`'balanced'`, `'strict'`, or `'disabled'`); tainted turns always enforce `'strict'`. |
| `socketRoot`, `containerSocketDirectory` | `$XDG_RUNTIME_DIR` or uid-scoped tmpdir, `'/run/orsus-egress'` | Private Host directory holding one socket directory per environment, and the read-only in-container path where that directory is mounted. On Windows the Host directory is a drive path such as `C:\Users\name\egress`. |
| `gatewayHostname`, `containerGatewayPort` | `'gateway.orsus.internal'`, `8123` | Name mapped to `127.0.0.1` in the environment's `/etc/hosts`, and the loopback TCP port where the relay serves the credential gateway and git remotes. |
| `containerProxyPort` | `3128` | Loopback TCP port where the relay serves the forward proxy; written into `HTTP_PROXY` and `HTTPS_PROXY`. |
| `dnsForwarderEnabled`, `containerDnsPort`, `dnsTtlSeconds` | `true`, `5353`, `5` | Per-environment DNS forwarder that returns `REFUSED` for policy-denied domains, the loopback UDP port where the relay serves it, and the answer TTL. |
| `dnsMaxMessageBytes`, `dnsMaxPendingBytes`, `dnsMaxInFlightPerSocket`, `dnsMaxConnections` | `4096`, `65536`, `64`, `64` | Validated DNS stream bounds: max RFC 1035 frame size, max pending/outgoing bytes per socket, max concurrent queries per socket, and max concurrent sockets. |
| `strictAllowDomains`, `balancedAllowDomains`, `balancedWriteDomains`, `denyDomains` | package/scholarly defaults, `[]`, `[]` | Validated exact or `*.` domain lists; explicit deny rules always override allow lists. |
| `balancedAllowGeneralHttpRead`, `allowedPorts` | `true`, `[80, 443]` | Controls plain HTTP reading (`GET`, `HEAD`, and `OPTIONS`) under untainted `balanced` posture and permitted TCP destination ports. |
| `balancedAllowGeneralHttps` | `true` | Lets untainted `balanced` posture reach every public site over HTTPS, and keeps `balanced` after the agent looked at a screen or a web page. `false` admits listed names only and switches to `strict` after such content. |
| `proxyNameCheckMs` | `400` | Longest wait for this PC's own lookup of an unlisted name before a Host proxy receives it. |
| `upstreamTimeoutMs`, `handshakeTimeoutMs`, `maxClientHelloBytes`, `maxGatewayBodyBytes`, `maxAuditEntries` | `30000`, `10000`, `16384`, `16777216`, `10000` | Validated timeouts, parser buffer limits, request body ceiling, and in-memory audit ring capacity. |
| `deniedBodyDrainBytes`, `deniedBodyDrainTimeoutMs` | `1048576`, `2000` | Bounds on reading the body of a refused request before the typed error is sent; past either bound the connection closes without the rest of the body. |
| `upstreamCaPems` | `[]` | Extra PEM certificates trusted for gateway upstreams, for example a private CA; system roots stay trusted. |
| `services`, `gitServices` | `{}` | Configured HTTPS reverse-proxy services and git remotes, each served at `/<name>/…` with a per-agent grant list. A git remote takes an optional `pathPrefix`, `username`, and `allowWhenTainted`; a service takes `allowWriteWhenTainted`. |

The [configuration catalog](../../../docs/config-catalog.md#moonweaveaiorsus-experimental-environment-egress) lists every accepted field. Unknown config keys, non-`https:` gateway upstreams, embedded URL credentials, malformed domain patterns, duplicate git `(host, pathPrefix)` pairs, a git remote named like a service, invalid certificates, invalid `CredentialRef` names, a `socketRoot` too long for a Unix socket path, a `containerSocketDirectory` colliding with `/workspace`, `/opt/orsus`, or `/run/orsus-helper`, a git `pathPrefix` containing `=`, a relay port (`containerProxyPort`, `containerDnsPort`, `containerGatewayPort`) outside `1024`-`65535` or repeated, an `allowedPorts` entry outside `1`-`65535`, and out-of-range numeric bounds fail at load before any service registers.

### Attaching an environment and applying live policy updates

`ctx.egress.attach()` has the same request and result fields as `@moonweaveai/orsus-experimental-environment-docker`'s `EgressSeam`, so a provider passes `ctx.egress` as that seam. Re-attaching an environment can only narrow its stored policy; a request from a different principal replaces the policy and drops earlier grants. The `agentId` and each `allowedAgents` entry use the principal format `<owner.kind>:<owner.id>`, for example `resident:researcher-1`. The result lists `env` entries for the relay targets, the read-only `mounts` entry for the socket directory, `extraHosts`, `relays`, the loopback ports the provider must serve inside the environment, and `connect(socket)`, which opens the Host connection of one relay socket for a provider that cannot mount the directory (see `environment-docker`). A start failure releases every socket and fails with `EGRESS_UPSTREAM_ERROR`. `release()` unlinks the sockets and removes the directory unless a successor attachment uses it or the egress service has been disposed.

```ts
import type { Context } from '@moonweaveai/cordis'
import { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import type {} from '@moonweaveai/orsus-experimental-environment-egress'

declare const ctx: Context

const environmentId = EnvironmentId('env-research-1')
const attachment = await ctx.egress.attach({
  environmentId,
  networkName: 'orsus-net-1',
  policy: { posture: 'balanced' },
  agentId: 'resident:researcher-1',
})

const current = ctx.egress.getPolicy(environmentId)
if (current !== undefined) {
  await ctx.egress.widenPolicy(environmentId, current.revision, {
    allowDomains: ['partner-api.example.com'],
    approvedBy: { kind: 'human', id: 'owner' },
  })
}

ctx.egress.setTainted(environmentId, true, 'untrusted web page')
await attachment.release()
```

`networkStatus()` reports how this computer reaches the internet or why it cannot, `setVpnConsent(allowed)` stores or withdraws the VPN permission, and `hostProxy(url)` returns the proxy the Host would use.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Host routing.** The forward proxy checks every [resolver](https://nodejs.org/api/dns.html#dnslookuphostname-options-callback) answer and pins the permitted address. An explicit `HTTP_PROXY`, `HTTPS_PROXY`, or `ALL_PROXY` wins. Otherwise the system settings of macOS, Windows, or GNOME are read before each new connection, so a proxy or VPN switched on, off, or changed is followed without a restart. HTTP(S) and SOCKS5 proxies receive the public name and resolve it themselves, so a slow or poisoned DNS server of this network does not cut off a site; address literals are passed as they are. An unlisted name that this PC finds at a private, loopback, or link-local address is refused before the proxy receives it. A PAC file is read but never executed: it is used when every proxy it names is the same, and reported as unsupported otherwise. Proxy credentials stay on the Host and require HTTPS or loopback. A failed proxy is never replaced by a direct connection. `networkStatus()` reports `direct`, `proxy`, `vpn`, or `none` with a cause; it contacts only the proxy's port. Tailscale and NetBird routes do not grant private-address access.

**Names only the proxy knows.** Behind some company and national firewalls this PC cannot look a public name up. When the lookup fails and an HTTP or SOCKS proxy is in use, a public name is sent to the proxy, and the Host cannot check where it leads. `localhost`, `.local`, `.internal`, `.lan`, `.home.arpa`, single-label names, and address literals are never sent.

**VPN fake addresses.** A VPN in "fake IP" mode answers every name from `198.18.0.0/15`. A public name whose every answer lies in that range is allowed, and the VPN then decides which site the address reaches: the Host cannot check the real destination. `setVpnConsent(allowed)` still stores a choice for this PC (`egress_host` domain); connections do not depend on it. Address literals, mixed answers, and private, loopback, and link-local ranges stay refused, and domain rules, posture, and taint apply unchanged.

<details>
<summary>Implementation internals — click to expand</summary>

**Per-environment isolation and identity.** `attach()` binds dedicated listeners for one `EnvironmentId`: Unix sockets `g.sock` (credential gateway), `p.sock` (forward proxy), and, with DNS enabled, `d.sock` (DNS forwarder) in `<socketRoot>/<first 16 hex of sha256(id)>/` (a fixed-length path that fits `sun_path`). Both `socketRoot` and the per-environment directory are verified with `lstat` to be non-symlink directories owned by the Host effective UID (`socketRoot` mode `0o700`, environment directory `0o711`), each bound socket is verified with `lstat().isSocket()` before `chmod 0o666`, and the directory mount is `readOnly: true`, so container processes can `connect()` while the kernel refuses `unlink`, `symlink`, and `rename` even when container and Host UIDs match. Identity belongs to the socket, so an environment cannot claim another agent's grants, and no listener binds a TCP or UDP address on the Host. The provider runs the relay from `attach()`'s `relays` inside the container (`environment-docker` mounts the directory read-only and starts the relay as the first process in `sockets` mode, and in `admin-only` mode carries each relay connection through an exec tunnel to `connect(socket)`): it listens on `127.0.0.1` inside the container, forwards TCP ports to the sockets with half-close preservation and an idle timeout, and frames DNS UDP datagrams over `d.sock` with the RFC 1035 two-byte length prefix; `d.sock` enforces `dnsMaxMessageBytes` (rejecting frames shorter than the 12-byte DNS header or larger than the limit), `dnsMaxPendingBytes`, `dnsMaxInFlightPerSocket`, `dnsMaxConnections`, and write backpressure. Concurrent attaches for one environment run one at a time, and `AbortSignal` cancellation releases everything started so far.

**Credential gateway.** A route is `/<service>/<path>`. Each path segment is percent-decoded and refused when it is `.` or `..` or holds a separator, backslash, or NUL byte. The gateway drops hop-by-hop headers, every caller `Authorization` header, and the injected header or query parameter (matched case-insensitively), resolves `credentialRef` per request so rotation applies at once, injects the secret only on the HTTPS hop to the upstream, and redacts the raw, percent-encoded, form-encoded (`+`), Base64, and Basic-header Base64 forms of the secret from upstream response headers. Hop-by-hop headers and headers named by `Connection` are removed from requests and responses by one shared filter. Request bodies over `maxGatewayBodyBytes` get `413` with `Connection: close`. The forward proxy and the gateway read the body of a refused request, up to `deniedBodyDrainBytes` and `deniedBodyDrainTimeoutMs`, before sending the typed error, so closing the connection cannot reset it and discard the reply; past either bound the error is sent with `Connection: close`. Upstream requests are tracked and destroyed when the client leaves or the gateway closes.

**Resident-owned environments.** When the environment's owner is a resident (the `ctx.environments` owner record, or an `agentId` that starts with `resident:`), every service and git request first checks, through the optional `residents`, `residentControls`, `workforceAdmission`, and `workforceCredentialGrants` services, that the resident exists and is not archived, is not frozen, is not refused by `residents.denyAdmission()` (which fails closed when a required workforce or budget admission owner is unmounted) or workforce admission, and holds an active grant for the credential or the credential is in the workforce setting `credentials.residentOpenNames`. A name no grant has ever named is refused. The gateway checks again after the credential resolves, after a buffered body arrives, before writing upstream status and headers, and on every streamed request or response chunk. A refusal returns `403 CREDENTIAL_NOT_GRANTED` with an audit record that has no secret; an open stream is destroyed with a `tunnel-revoke` record before headers or on its next chunk, so a revoked grant, a freeze, or an offboarding stops later requests at once and terminates open requests immediately. A resident-owned environment without the `residents` or `workforceCredentialGrants` service is refused.

**Git remotes.** Each `gitServices` entry is a gateway route `/<name>/…` to `https://<host>`. `attach()` returns a shell-single-quoted `GIT_CONFIG_PARAMETERS` entry only for the remotes granted to the environment at that moment (a later widening applies after the next attach); encoding in `GIT_CONFIG_PARAMETERS` avoids `GIT_CONFIG_KEY_*`, which `/opt/orsus/helper`'s `scrubbedParentEnv()` strips. It makes `git` rewrite `https://<host>/<pathPrefix>/` and `https://<host>/<pathPrefix>.git` to the same paths below `<gateway URL>/<name>/` (`url.<base>.insteadOf`), so a sibling such as `<pathPrefix>-docs` keeps its own URL and a remote must be written with the `.git` suffix or a trailing slash to use the gateway; no credential helper, helper script, or credential endpoint exists in the environment. The route serves only smart-HTTP: `GET …/info/refs?service=git-upload-pack` or `git-receive-pack`, and `POST …/git-upload-pack` or `git-receive-pack`. Any other path, method, or query gets `EGRESS_DENIED`; a repository outside `pathPrefix` (the prefix, its children, and the prefix with `.git`) gets `CREDENTIAL_NOT_GRANTED`. After the grant, taint, and credential checks, the gateway resolves `credentialRef`, adds HTTP Basic authentication with `username` on the upstream hop, and streams request and response bodies without buffering, so large and chunked packs pass without the `maxGatewayBodyBytes` limit. Taint refuses git requests unless the entry sets `allowWhenTainted`. Refusals use the same typed errors and `git-credential` audit records as other gateway decisions.

**Forward proxy without TLS interception.** Node's HTTP parser frames plain HTTP, so every request on a kept-alive connection is evaluated against its own method, target, and `Host` header; a mismatched `Host`, URL credentials, and relative targets get `400`. `CONNECT` is TLS-only: the first client bytes must be a ClientHello whose SNI equals the `CONNECT` host, and other protocols on port 80 are refused. The SNI parser scans every extension and refuses ECH and ESNI, repeated `server_name` extensions, and missing names. Names resolve once, the proxy refuses the connection when any answer is loopback, private, link-local, metadata, IPv4-mapped, NAT64, 6to4, or Teredo, and it dials the address it checked, so DNS rebinding cannot redirect an approved name. IP literals and numeric host spellings (`2130706433`, `0x7f.1`, `[::ffff:7f00:1]`) are refused before resolution. `setTainted` and policy changes re-evaluate every exchange from the moment its destination is allowed, including `CONNECT` sockets waiting for their ClientHello and exchanges whose name is still resolving, and every in-flight gateway and git request, and close the ones that are no longer allowed (`tunnel-revoke` audit records). A client that leaves or a proxy that closes while a name resolves opens no upstream connection.

**Persistence, audit, and teardown.** Policies persist in the `egress_policy` storage domain (`egress_policies` table, compare-and-swap on `revision`). Every decision emits an `EgressAuditEvent` to `onAudit()` subscribers and `egress/audit`, and listener failures stay contained. Disposing an attachment or the plugin closes every server and socket, aborts in-flight upstream requests and DNS lookups, unlinks the sockets, and closes the storage domain last. A provider that restarts re-attaches a live environment before serving it again, because the mounted directory survives the Host process.

| Source | Role |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.egress`: attach, policy store, taint, audit |
| [`src/gateway.ts`](src/gateway.ts) | Credential gateway, including streamed git remotes |
| [`src/forward-proxy.ts`](src/forward-proxy.ts) | Plain HTTP, `CONNECT`, and raw TLS handling with pinned dials |
| [`src/sni.ts`](src/sni.ts) | ClientHello parser |
| [`src/dns.ts`](src/dns.ts) | DNS forwarder on a length-prefixed Unix stream |
| [`src/sockets.ts`](src/sockets.ts) | Per-environment socket directory and paths |
| [`src/policy.ts`](src/policy.ts) | Domain evaluation and address classification |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Environments subsystem](../../../docs/subsystems/environments.md): environment lifecycle, the egress proxy, and the generated `ctx.egress` Cordis API reference.
- [Credentials subsystem](../../../docs/subsystems/credentials.md): `ctx.credentials` per-request resolution, rotation, and usage reporting.
- [Docker environment provider](../environment-docker/README.md): per-environment internal networks that consume `EgressSeam`.

<a id="model-experience"></a>
## Model Experience

### Environment egress and credential gateway

#### What the model sees

This package registers no prompt text and no model tools. When a tool inside an isolated environment hits a refused domain or ungranted gateway service, the gateway or forward proxy returns a structured JSON error carrying a stable code (`EGRESS_DENIED` or `CREDENTIAL_NOT_GRANTED`) and a concise message with no secrets or Host paths; the tool reports that denial as an ordinary tool result.

#### Token effect

Zero direct token effect on prompts or tool schemas. Denials add only the concise error text of the failing tool result.

#### KV Cache effect

This package appends or modifies no system prompt or prior Session messages, so existing prompt prefixes remain reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The relay is the provider's job.** This package serves the sockets only. The provider must run a loopback relay for `relays` inside the environment and either mount `mounts` or pass each relay connection to `connect(socket)`, as `environment-docker` does with the `env-core` image's `egress-relay.mjs`. A provider that does not start the relay leaves the environment without egress.
- **Clients that cannot override their base URL stay Host-side.** Because no TLS-intercepting CA is installed, any SDK or CLI that requires a secret and refuses a custom base URL must run on the Host as an MCP server rather than inside an isolated environment.
- **Taint comes from the taint plugin or explicit callers.** `@moonweaveai/orsus-experimental-taint` calls `ctx.egress.setTainted` for every environment a tainted Session leases and clears only the marks it set after verified input. Other callers may still call `setTainted(environmentId, boolean)`; a mark one caller set is not cleared by another.
- **Web browsing is held per holder for one turn.** `openWebBrowsing(environmentId, holder, { approvedBy, reason })` lets forward-proxy and DNS requests reach any public domain, tainted or not, until the last holder calls `closeWebBrowsing`; then open tunnels and in-flight requests are re-evaluated at once. Explicit deny rules, private and IP-literal destinations, `allowedPorts`, the `disabled` posture, and the credential gateway's taint refusals still apply. `computer-use-host-screen` opens it for the Session whose person approved input on the agent's desktop and closes it when that approval ends; each change is a `browsing-change` audit record. The state is in memory only.
- **Route checks.** `environment-docker/tests/host-route.e2e.ts` uses a local fixture proxy by default. Set `ORSUS_ENV_ROUTE_COMPARE_PORT` to the current Host loopback HTTP proxy port to compare the Host and isolated responses from `https://example.com/`. Also setting `ORSUS_ENV_COMPARE_EXIT=1` contacts [ipify](https://www.ipify.org/) and compares public IPv4 addresses for equality without reporting their values.
- **Acceptance cases are not ordinary tests.** `tests/secret-egress-adversarial.spec.ts` (relay rig, no container engine) and `environment-docker/tests/egress-adversarial.e2e.ts` (real Docker) are the ADV-15 to ADV-18 and page-injection acceptance cases; do not weaken or delete them. Only the Docker provider consumes the egress seam, so the accepted egress surface is Docker-only; the Apple `container` provider is offline-only ([environments](../../../docs/subsystems/environments.md)).
- **Git remotes cover smart-HTTP over the relay only.** Git cannot dial a Unix socket, so it reaches the gateway at `gatewayHostname` on the relay's loopback port from `GIT_CONFIG_PARAMETERS`. Dumb-HTTP, Git LFS, and `ssh://` remotes are refused or unrewritten, and an upstream redirect is not rewritten, so a redirected request leaves the gateway without a credential. Set `allowWhenTainted` only for repositories whose credential tolerates taint, since one remote serves both fetch and push.
- **ClientHello inspection cannot see inside GREASE ECH.** A ClientHello that carries an ECH extension is refused even when the outer SNI is allowed, so clients that always send GREASE ECH need ECH disabled.
- **Fixed relay ports apply to every environment.** `containerProxyPort`, `containerGatewayPort`, and `containerDnsPort` are per-container loopback ports, so changing them does not affect attached environments until their container is recreated.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
