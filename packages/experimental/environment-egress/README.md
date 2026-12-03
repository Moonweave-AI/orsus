---
description: "Host reverse-proxy credential gateway, git credential helper, non-intercepting SNI/DNS forward proxy, egress policy, and audit stream for isolated environments."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-environment-egress

English | [中文](README.zh.md)

## Summary

Mounts `ctx.egress` (`EgressService`) to control all network egress and credential injection for isolated agent environments without TLS interception. A per-environment Host reverse proxy on a mounted Unix socket and optional `gateway.cantilune.internal` endpoint routes `/<service>/…` to configured HTTPS upstreams, resolving credentials per request from `ctx.credentials`, and serves `/_git/credential` for an in-image `git` credential helper. A per-environment forward proxy inspects `CONNECT` hosts, cleartext TLS ClientHello SNI, and DNS queries to enforce `balanced`, `strict`, or `disabled` postures, per-environment allow/deny lists, live approved widenings, and automatic taint-to-`strict` switching while emitting every decision to `egress/audit`.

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
| `gatewayHostname`, `gatewayTcpHost`, `gatewayTcpPort`, `gatewayAdvertiseIp` | `'gateway.cantilune.internal'`, `'127.0.0.1'`, `0`, derived | Optional loopback TCP gateway listener and `/etc/hosts` mapping exposed inside environments. |
| `proxyBindHost`, `proxyBindPort` | `'127.0.0.1'`, `0` | Bind address and port for per-environment SNI/`CONNECT`/HTTP forward proxies. |
| `dnsForwarderEnabled`, `dnsBindHost`, `dnsBindPort` | `true`, `'127.0.0.1'`, `0` | Enables per-environment UDP DNS forwarders that return `REFUSED` for policy-denied domains. |
| `gitCredentialHelperPath` | `'/usr/local/bin/git-credential-cantilune'` | In-container path advertised in `GIT_CREDENTIAL_HELPER`. |
| `strictAllowDomains`, `balancedAllowDomains`, `balancedWriteDomains`, `denyDomains` | package/scholarly defaults, `[]`, `[]` | Validated exact or `*.` domain lists; explicit deny rules always override allow lists. |
| `balancedAllowGeneralHttpRead`, `allowedPorts` | `true`, `[80, 443]` | Controls plain HTTP `GET`/`HEAD` reading under untainted `balanced` posture and permitted TCP destination ports. |
| `upstreamTimeoutMs`, `handshakeTimeoutMs`, `maxClientHelloBytes`, `maxGatewayBodyBytes`, `maxAuditEntries` | `30000`, `10000`, `16384`, `16777216`, `10000` | Validated timeouts, parser buffer limits, request body ceiling, and in-memory audit ring capacity. |
| `services`, `gitServices` | `{}` | Configured HTTPS reverse-proxy services (`/<service>/…`) and `/_git/credential` host entries with per-agent grant lists. |

Unknown config keys, non-`https:` gateway upstreams, embedded URL credentials, malformed domain patterns, invalid `CredentialRef` names, and out-of-range numeric bounds fail at load before any service registers.

### Attaching an environment and applying live policy updates

`ctx.egress` structurally satisfies `@moonweaveai/dsh-experimental-environment-docker`'s `EgressSeam`, so a Docker provider receives it directly without modifying the Docker package.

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

**Per-environment isolation and identity.** Calling `attach()` binds dedicated listeners (a `0o600` Unix socket in a `0o700` per-environment directory, an optional loopback TCP gateway, a TCP SNI/`CONNECT`/HTTP forward proxy, and an optional UDP DNS forwarder) for that single `EnvironmentId`. Because identity is bound to the listener rather than an HTTP header, an environment cannot spoof another agent's grants.

**Credential gateway without secret exposure.** Gateway routes strip hop-by-hop headers and any spoofed auth header, resolve `service.credentialRef` per request via `ctx.credentials.resolve()` so rotations apply immediately, inject the secret as a header, query parameter, or Basic auth header only on the Host-to-upstream HTTPS hop, and return sanitized errors (`CREDENTIAL_NOT_GRANTED`, `EGRESS_DENIED`, `EGRESS_UPSTREAM_ERROR`) with no credential values or Host paths. `git-credential-cantilune` queries `/_git/credential` on demand and treats `store` and `erase` as no-ops.

**Non-intercepting SNI and DNS proxy.** The forward proxy never terminates TLS, holds no private CA, and adds no CA variables or mounts to `EgressAttachment`. On raw TLS connections it inspects only cleartext ClientHello bytes for SNI; on HTTP `CONNECT` it enforces the destination host and verifies the ClientHello SNI matches the `CONNECT` host to prevent domain fronting, then relays the unmodified ClientHello bytes directly to upstream. On `setTainted(id, true)` the effective posture switches immediately to `'strict'`, denying balanced-only domains, general HTTP reads, and credentialed writes until `setTainted(id, false)`.

**Persistence, audit, and teardown.** Policies persist in the `egress_policy` storage domain (`egress_policies` table, CAS on `revision`). Every decision emits an `EgressAuditEvent` to `onAudit()` subscribers and `egress/audit` with contained listener failures. Disposing an attachment or the plugin closes all servers, destroys active sockets, unlinks the Unix socket without following symlinks, and closes the storage domain last.

<a id="further-exploration"></a>
## Further Exploration

- [Environments subsystem](../../../docs/subsystems/environments.md): environment lifecycle, Docker `EgressSeam`, and the generated `ctx.egress` Cordis API reference.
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

- **Container-to-Host routing depends on the provider bridge.** The loopback TCP gateway and forward proxy addresses are reachable directly on Host-networked tests; container providers bridge internal networks to these Host listeners through `EgressAttachment` and provider-specific gateway routing.
- **Clients that cannot override their base URL stay Host-side.** Because no TLS-intercepting CA is installed, any SDK or CLI that requires a secret and refuses a custom base URL must run on the Host as an MCP server rather than inside an isolated environment.
- **Taint signaling is explicit until S8-1 wires turn taint.** Callers currently invoke `ctx.egress.setTainted(environmentId, boolean)` directly; automatic propagation from the `taint` subsystem lands in S8-1.
- **Per-request git helper hands the token to `git` over stdin/stdout.** While secrets never appear in env vars, files, or process arguments and `store`/`erase` are no-ops, a `git` subprocess using the credential helper still holds the token in memory for that single HTTPS operation; repositories that support HTTP reverse-proxy URLs avoid even in-memory git tokens by routing through `/<service>/…`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
