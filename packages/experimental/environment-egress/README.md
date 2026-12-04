---
description: "Host reverse-proxy credential gateway with credentialed git remotes, non-intercepting SNI/DNS forward proxy, egress policy, and audit stream for isolated environments."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-environment-egress

English | [中文](README.zh.md)

## Summary

Lets isolated agent environments call approved HTTPS APIs, run `git` over HTTPS, and reach allowed hosts without holding credential values or a TLS-intercepting CA. A per-environment credential gateway injects secrets on the Host-to-upstream hop, and a forward proxy and DNS forwarder enforce `balanced`, `strict`, or `disabled` postures with live approved widenings and taint-to-`strict` switching. Every decision reaches `egress/audit`. Choose it for any environment that needs outbound access. Containers still need a route to the Host listeners, which this package cannot provide alone.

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

Choose this package whenever isolated agent environments (`environment-docker` or future VM/container providers) need outbound network access or authenticated API and `git` operations while keeping secrets strictly on the Host and avoiding any MITM root CA inside environments. Mount `@moonweaveai/dsh-storage-domain` and a `ctx.credentials` provider before loading this plugin.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-environment-egress'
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
          - researcher-1
    gitServices:
      github:
        host: github.com
        credentialRef: GITHUB_TOKEN
        allowedAgents:
          - researcher-1
```

| Field | Default | Meaning |
|---|---|---|
| `posture` | `'balanced'` | Base egress posture filled by `resolve()` (`'balanced'`, `'strict'`, or `'disabled'`); tainted turns always enforce `'strict'`. |
| `socketRoot`, `containerSocketPath` | `$XDG_RUNTIME_DIR` or tmpdir, `'/run/cantilune-egress/gateway.sock'` | Host directory for per-environment Unix sockets and the in-container bind-mount target. |
| `gatewayHostname`, `gatewayTcpHost`, `gatewayTcpPort`, `gatewayAdvertiseIp` | `'gateway.cantilune.internal'`, `'127.0.0.1'`, `0`, derived | Optional TCP gateway listener protected by a per-attachment token, and the `/etc/hosts` mapping exposed inside environments. An empty `gatewayTcpHost` disables the listener. |
| `proxyBindHost`, `proxyBindPort`, `proxyAdvertiseHost` | `'127.0.0.1'`, `0`, bound address | Bind address and port of each forward proxy, and the host written into `HTTP_PROXY` when containers reach it at another address. |
| `dnsForwarderEnabled`, `dnsBindHost`, `dnsBindPort`, `dnsAdvertiseHost`, `dnsTtlSeconds` | `true`, `'127.0.0.1'`, `0`, bound address, `5` | Per-environment UDP DNS forwarders that return `REFUSED` for policy-denied domains, the advertised address, and the answer TTL. |
| `strictAllowDomains`, `balancedAllowDomains`, `balancedWriteDomains`, `denyDomains` | package/scholarly defaults, `[]`, `[]` | Validated exact or `*.` domain lists; explicit deny rules always override allow lists. |
| `balancedAllowGeneralHttpRead`, `allowedPorts` | `true`, `[80, 443]` | Controls plain HTTP `GET`/`HEAD`/`OPTIONS` reading under untainted `balanced` posture and permitted TCP destination ports. |
| `upstreamTimeoutMs`, `handshakeTimeoutMs`, `maxClientHelloBytes`, `maxGatewayBodyBytes`, `maxAuditEntries` | `30000`, `10000`, `16384`, `16777216`, `10000` | Validated timeouts, parser buffer limits, request body ceiling, and in-memory audit ring capacity. |
| `upstreamCaPems` | `[]` | Extra PEM certificates trusted for gateway upstreams, for example a private CA; system roots stay trusted. |
| `services`, `gitServices` | `{}` | Configured HTTPS reverse-proxy services and git remotes, each served at `/<name>/…` with a per-agent grant list. A git remote takes an optional `pathPrefix`, `username`, and `allowWhenTainted`; a service takes `allowWriteWhenTainted`. A git remote needs the TCP gateway listener. |

The [configuration catalog](../../../docs/config-catalog.md#moonweaveaidsh-experimental-environment-egress) lists every accepted field. Unknown config keys, non-`https:` gateway upstreams, embedded URL credentials, malformed domain patterns, duplicate git `(host, pathPrefix)` pairs, a git remote named like a service, `gitServices` without a TCP gateway listener, invalid certificates, invalid `CredentialRef` names, a `socketRoot` too long for a Unix socket path, and out-of-range numeric bounds fail at load before any service registers.

### Attaching an environment and applying live policy updates

`ctx.egress.attach()` has the same request and result fields as `@moonweaveai/dsh-experimental-environment-docker`'s `EgressSeam`, so a provider passes `ctx.egress` as that seam. Re-attaching an environment can only narrow its stored policy; a request from a different principal replaces the policy and drops earlier grants. An optional `listen: { host }` binds and advertises that attachment's forward proxy, TCP gateway, and DNS forwarder on one IP literal instead of the deployment addresses; unspecified addresses (`0.0.0.0`, `::`) are refused, loopback is accepted only when `proxyBindHost` is loopback, and a bind failure releases every listener and fails with `EGRESS_UPSTREAM_ERROR`.

```ts
import type { Context } from '@moonweaveai/cordis'
import { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import type {} from '@moonweaveai/dsh-experimental-environment-egress'

declare const ctx: Context

const environmentId = EnvironmentId('env-research-1')
const attachment = await ctx.egress.attach({
  environmentId,
  networkName: 'cantilune-net-1',
  policy: { posture: 'balanced' },
  agentId: 'researcher-1',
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

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**Per-environment isolation and identity.** `attach()` binds dedicated listeners for one `EnvironmentId`: a `0o600` Unix socket at `<socketRoot>/<first 16 hex of sha256(id)>/g.sock` (a fixed-length path that fits `sun_path`), an optional TCP gateway, a forward proxy, and an optional UDP DNS forwarder. Identity belongs to the listener, so an environment cannot claim another agent's grants. The TCP gateway is also reachable by other Host processes, so it requires the per-attachment token that `attach()` returns as `CANTILUNE_GATEWAY_TOKEN`. Concurrent attaches for one environment run one at a time, and `AbortSignal` cancellation releases everything started so far.

**Credential gateway.** A route is `/<service>/<path>`. Each path segment is percent-decoded and refused when it is `.` or `..` or holds a separator, backslash, or NUL byte. The gateway drops hop-by-hop headers, every caller `Authorization` header, and the injected header or query parameter (matched case-insensitively), resolves `credentialRef` per request so rotation applies at once, injects the secret only on the HTTPS hop to the upstream, and redacts the raw, percent-encoded, form-encoded (`+`), Base64, and Basic-header Base64 forms of the secret from upstream response headers. Hop-by-hop headers and headers named by `Connection` are removed from requests and responses by one shared filter. Request bodies over `maxGatewayBodyBytes` get `413` with `Connection: close`. Upstream requests are tracked and destroyed when the client leaves or the gateway closes.

**Resident-owned environments.** When the environment's owner is a resident (the `ctx.environments` owner record, or an `agentId` that starts with `resident:`), every service and git request first checks, through the optional `residents`, `residentControls`, `workforceAdmission`, and `workforceCredentialGrants` services, that the resident exists and is not archived, is not frozen, is not refused by workforce admission, and, when the grant ledger manages the credential, holds an active grant for it. The gateway checks again after the credential resolves and after a buffered body arrives, and every streamed request or response chunk passes the same check. A refusal returns `403 CREDENTIAL_NOT_GRANTED` with an audit record that has no secret; an open stream is destroyed with a `tunnel-revoke` record on its next chunk, so a revoked grant, a freeze, or an offboarding stops later requests at once and open streams at their next data. A resident-owned environment without the `residents` service is refused.

**Git remotes.** Each `gitServices` entry is a gateway route `/<name>/…` to `https://<host>`. `attach()` returns `GIT_CONFIG_*` entries only for the remotes granted to the environment at that moment (a later widening applies after the next attach). They make `git` rewrite `https://<host>/<pathPrefix>/` and `https://<host>/<pathPrefix>.git` to the same paths below `<gateway URL>/<name>/` (`url.<base>.insteadOf`), so a sibling such as `<pathPrefix>-docs` keeps its own URL and a remote must be written with the `.git` suffix or a trailing slash to use the gateway; the entries also send the per-attachment gateway token as `http.extraHeader`; no credential helper, helper script, or credential endpoint exists in the environment. The route serves only smart-HTTP: `GET …/info/refs?service=git-upload-pack` or `git-receive-pack`, and `POST …/git-upload-pack` or `git-receive-pack`. Any other path, method, or query gets `EGRESS_DENIED`; a repository outside `pathPrefix` (the prefix, its children, and the prefix with `.git`) gets `CREDENTIAL_NOT_GRANTED`. After the grant, taint, and credential checks, the gateway resolves `credentialRef`, adds HTTP Basic authentication with `username` on the upstream hop, and streams request and response bodies without buffering, so large and chunked packs pass without the `maxGatewayBodyBytes` limit. Taint refuses git requests unless the entry sets `allowWhenTainted`. Refusals use the same typed errors and `git-credential` audit records as other gateway decisions.

**Forward proxy without TLS interception.** Node's HTTP parser frames plain HTTP, so every request on a kept-alive connection is evaluated against its own method, target, and `Host` header; a mismatched `Host`, URL credentials, and relative targets get `400`. `CONNECT` is TLS-only: the first client bytes must be a ClientHello whose SNI equals the `CONNECT` host, and other protocols on port 80 are refused. The SNI parser scans every extension and refuses ECH and ESNI, repeated `server_name` extensions, and missing names. Names resolve once, the proxy refuses the connection when any answer is loopback, private, link-local, metadata, IPv4-mapped, NAT64, 6to4, or Teredo, and it dials the address it checked, so DNS rebinding cannot redirect an approved name. IP literals and numeric host spellings (`2130706433`, `0x7f.1`, `[::ffff:7f00:1]`) are refused before resolution. `setTainted` and policy changes re-evaluate every exchange from the moment its destination is allowed, including `CONNECT` sockets waiting for their ClientHello and exchanges whose name is still resolving, and every in-flight gateway and git request, and close the ones that are no longer allowed (`tunnel-revoke` audit records). A client that leaves or a proxy that closes while a name resolves opens no upstream connection.

**Persistence, audit, and teardown.** Policies persist in the `egress_policy` storage domain (`egress_policies` table, compare-and-swap on `revision`). Every decision emits an `EgressAuditEvent` to `onAudit()` subscribers and `egress/audit`, and listener failures stay contained. Disposing an attachment or the plugin closes every server and socket, aborts in-flight upstream requests and DNS lookups, unlinks the Unix socket, and closes the storage domain last.

| Source | Role |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.egress`: attach, policy store, taint, audit |
| [`src/gateway.ts`](src/gateway.ts) | Credential gateway, including streamed git remotes |
| [`src/forward-proxy.ts`](src/forward-proxy.ts) | Plain HTTP, `CONNECT`, and raw TLS handling with pinned dials |
| [`src/sni.ts`](src/sni.ts) | ClientHello parser |
| [`src/dns.ts`](src/dns.ts) | UDP DNS forwarder |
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

- **A container cannot reach the default listeners.** They bind and advertise `127.0.0.1`, which is the container's own loopback on an internal Docker network. `environment-docker` passes the network's gateway address as `listen`; any other provider must do the same, or set `proxyBindHost`, `proxyAdvertiseHost`, `gatewayTcpHost`, `gatewayAdvertiseIp`, and the DNS equivalents to an address the network can reach.
- **Clients that cannot override their base URL stay Host-side.** Because no TLS-intercepting CA is installed, any SDK or CLI that requires a secret and refuses a custom base URL must run on the Host as an MCP server rather than inside an isolated environment.
- **Taint signaling is explicit.** Callers invoke `ctx.egress.setTainted(environmentId, boolean)` directly; no subsystem propagates turn taint automatically yet.
- **Git remotes cover smart-HTTP over the TCP gateway only.** Git cannot dial a Unix socket, so it reaches the gateway at `gatewayHostname` with the token from `GIT_CONFIG_*`. Dumb-HTTP, Git LFS, and `ssh://` remotes are refused or unrewritten, and an upstream redirect is not rewritten, so a redirected request leaves the gateway without a credential. Set `allowWhenTainted` only for repositories whose credential tolerates taint, since one remote serves both fetch and push.
- **ClientHello inspection cannot see inside GREASE ECH.** A ClientHello that carries an ECH extension is refused even when the outer SNI is allowed, so clients that always send GREASE ECH need ECH disabled.
- **Gateway TCP port reuse.** A fixed `gatewayTcpPort` serves one attached environment; attaching a second environment on the same port fails.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
