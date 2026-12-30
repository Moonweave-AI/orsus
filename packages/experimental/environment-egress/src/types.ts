/**
 * Types shared across the environment egress subsystem: gateway services,
 * git credential entries, egress policy records, audit events, and the
 * `ctx.egress` service interface. Contains only types — no runtime code.
 * @module @moonweaveai/orsus-experimental-environment-egress/types
 */

import type { Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import type { CredentialRef } from '@moonweaveai/orsus-credentials'
import type { EgressPolicyRef, EgressPosture, EnvironmentId } from '@moonweaveai/orsus-experimental-environment'

/** How the credential gateway injects a resolved secret into an outbound upstream request. */
export type CredentialInjectionRule =
  | {
    /** Inject the credential into a single HTTP request header. */
    kind: 'header'
    /** Lowercase or mixed-case HTTP header name (for example `'Authorization'` or `'x-api-key'`). */
    name: string
    /** Optional literal prefix placed before the secret (for example `'Bearer '`). */
    prefix?: string
  }
  | {
    /** Inject the credential as a URL query parameter on the upstream request. */
    kind: 'query'
    /** Query parameter name appended to the upstream URL. */
    param: string
  }
  | {
    /** Inject the credential as HTTP Basic authentication with a configured username. */
    kind: 'basic'
    /** Username paired with the secret password in the Basic header. */
    username: string
  }

/** One reverse-proxy service configured on the Host credential gateway (unvalidated input). */
export interface GatewayServiceInput {
  /** Upstream HTTPS base URL (for example `'https://api.openai.com/v1'`). */
  upstream: string
  /** Name of the `ctx.credentials` reference resolved per request. */
  credentialRef: string
  /** Rule describing how the resolved secret is attached to the upstream request. */
  inject: CredentialInjectionRule
  /**
   * Principals allowed to invoke this service by default. Each entry is `<owner.kind>:<owner.id>` of the environment's
   * owner (for example `resident:researcher-1`), or the `agentId` given to `attach()`.
   */
  allowedAgents: string[]
  /** Optional list of permitted HTTP methods (uppercase); omitted allows standard methods. */
  allowedMethods?: string[]
  /** Additional request header names stripped from container requests before forwarding. */
  stripRequestHeaders?: string[]
  /** Whether writes (`POST`, `PUT`, `PATCH`, `DELETE`) remain allowed during tainted turns; defaults to `false`. */
  allowWriteWhenTainted?: boolean
}

/** One validated reverse-proxy service held by the Host credential gateway. */
export interface GatewayServiceSpec {
  /** Stable service route segment (`/<service>/...`). */
  readonly name: string
  /** Validated HTTPS upstream base URL. */
  readonly upstream: URL
  /** Branded credential reference resolved per request via `ctx.credentials`. */
  readonly credentialRef: CredentialRef
  /** Validated credential injection rule. */
  readonly inject: CredentialInjectionRule
  /** Principals granted access by deployment configuration, in the `<owner.kind>:<owner.id>` form of the policy `agentId`. */
  readonly allowedAgents: ReadonlySet<string>
  /** Permitted uppercase HTTP methods, or `undefined` when all standard methods are allowed. */
  readonly allowedMethods: ReadonlySet<string> | undefined
  /** Lowercase request header names stripped before forwarding. */
  readonly stripRequestHeaders: ReadonlySet<string>
  /** Whether non-idempotent writes remain permitted while the environment is tainted. */
  readonly allowWriteWhenTainted: boolean
}

/** One git remote served through the Host credential gateway (unvalidated input). */
export interface GitCredentialServiceInput {
  /** Target git hostname (for example `'github.com'`). */
  host: string
  /** Optional repository path prefix; the service serves only repositories at or below it. */
  pathPrefix?: string
  /** Name of the `ctx.credentials` reference resolved per request. */
  credentialRef: string
  /** HTTP Basic username the gateway pairs with the resolved secret upstream (defaults to `'x-access-token'`). */
  username?: string
  /**
   * Principals permitted to use this remote. Each entry is `<owner.kind>:<owner.id>` of the environment's owner
   * (for example `resident:researcher-1`), or the `agentId` given to `attach()`.
   */
  allowedAgents: string[]
  /** Whether git requests are still forwarded during tainted turns; defaults to `false` because a push and a fetch share one service. */
  allowWhenTainted?: boolean
}

/** One validated git remote held by the Host credential gateway. */
export interface GitCredentialServiceSpec {
  /** Stable entry identifier from configuration; also the gateway route segment (`/<name>/...`). */
  readonly name: string
  /** Normalized lowercase git hostname. */
  readonly host: string
  /** HTTPS origin of `host`; the upstream of every request routed to this service. */
  readonly upstream: URL
  /** Optional normalized repository path prefix (without leading slash). */
  readonly pathPrefix: string | undefined
  /** Branded credential reference resolved per request via `ctx.credentials`. */
  readonly credentialRef: CredentialRef
  /** HTTP Basic username the gateway pairs with the secret on upstream requests. */
  readonly username: string
  /** Principals permitted to use this remote, in the `<owner.kind>:<owner.id>` form of the policy `agentId`. */
  readonly allowedAgents: ReadonlySet<string>
  /** Whether git requests are still forwarded during tainted turns. */
  readonly allowWhenTainted: boolean
}

/** Host facts read once at plugin load so config resolution never inspects `process.env` later. */
export interface EgressHostFacts {
  /** Value of `XDG_RUNTIME_DIR`, or `undefined` when unset. */
  readonly runtimeDir: string | undefined
  /** Operating-system temporary directory. */
  readonly tmpDir: string
  /** Effective POSIX user id of the Host process, or `undefined` on platforms without `process.geteuid`. */
  readonly uid?: number | undefined
  /** Host platform; this process's own by default. */
  readonly platform?: NodeJS.Platform | undefined
}

/** Validated deployment settings of `@moonweaveai/orsus-experimental-environment-egress`. */
export interface EgressSpec {
  /** Default egress posture applied by `resolve()` when a request omits `posture`. */
  readonly posture: EgressPosture
  /** Host directory holding per-environment Unix socket subdirectories. */
  readonly socketRoot: string
  /** In-container directory where the per-environment socket directory is mounted. */
  readonly containerSocketDirectory: string
  /** Hostname exposed inside environments for HTTP gateway access (default `'gateway.orsus.internal'`). */
  readonly gatewayHostname: string
  /** Loopback TCP port inside the environment where the relay serves the forward proxy. */
  readonly containerProxyPort: number
  /** Whether to run a per-environment DNS forwarder enforcing domain policy. */
  readonly dnsForwarderEnabled: boolean
  /** Loopback UDP port inside the environment where the relay serves the DNS forwarder. */
  readonly containerDnsPort: number
  /** Loopback TCP port inside the environment where the relay serves the credential gateway. */
  readonly containerGatewayPort: number
  /** TTL in seconds of DNS answers returned by the forwarder. */
  readonly dnsTtlSeconds: number
  /** Maximum byte length of one RFC 1035 DNS message accepted by the DNS stream forwarder. */
  readonly dnsMaxMessageBytes: number
  /** Maximum buffered unread or outgoing bytes per DNS forwarder connection. */
  readonly dnsMaxPendingBytes: number
  /** Maximum concurrent in-flight DNS queries per connection. */
  readonly dnsMaxInFlightPerSocket: number
  /** Maximum concurrent connections accepted by one environment's DNS forwarder. */
  readonly dnsMaxConnections: number
  /** Domain patterns allowed under `'strict'` posture and during tainted turns. */
  readonly strictAllowDomains: readonly string[]
  /** Additional domain patterns allowed under untainted `'balanced'` posture. */
  readonly balancedAllowDomains: readonly string[]
  /** Domain patterns where plain HTTP writes other than `GET`, `HEAD`, and `OPTIONS` are allowed under `'balanced'`. */
  readonly balancedWriteDomains: readonly string[]
  /** Globally denied domain patterns (always take precedence over allow lists). */
  readonly denyDomains: readonly string[]
  /** Whether untainted `'balanced'` posture allows plain HTTP `GET`, `HEAD`, and `OPTIONS` to non-denied public domains. */
  readonly balancedAllowGeneralHttpRead: boolean
  /** Whether untainted `'balanced'` posture allows general outbound HTTPS (`CONNECT`/`tls-sni`) and DNS to non-denied public domains. */
  readonly balancedAllowGeneralHttps: boolean
  /** TCP destination ports permitted through the forward proxy. */
  readonly allowedPorts: readonly number[]
  /** Deadline in milliseconds for upstream gateway and forward-proxy connections. */
  readonly upstreamTimeoutMs: number
  /** Deadline in milliseconds for reading the initial TLS ClientHello or HTTP request header. */
  readonly handshakeTimeoutMs: number
  /** Longest wait in milliseconds for this computer's own lookup of an unlisted name before a Host proxy receives it. */
  readonly proxyNameCheckMs: number
  /** Maximum bytes buffered while inspecting a TLS ClientHello for SNI. */
  readonly maxClientHelloBytes: number
  /** Maximum request body bytes accepted by the credential gateway. */
  readonly maxGatewayBodyBytes: number
  /** Largest request body the forward proxy and the gateway read after refusing a request, so the refusal reaches the client. */
  readonly deniedBodyDrainBytes: number
  /** Longest time in milliseconds the forward proxy and the gateway wait for the body of a refused request. */
  readonly deniedBodyDrainTimeoutMs: number
  /** Host-only CA certificates (PEM) trusted when the gateway dials configured HTTPS upstreams. */
  readonly upstreamCaPems: readonly string[]
  /** Maximum retained in-memory audit events per service instance (FIFO ring bound). */
  readonly maxAuditEntries: number
  /** Validated reverse-proxy credential services keyed by route segment. */
  readonly services: ReadonlyMap<string, GatewayServiceSpec>
  /** Validated git remotes in deterministic configuration order. */
  readonly gitServices: readonly GitCredentialServiceSpec[]
}

/** Principal approving a policy widening or update. */
export interface EgressPolicyApprover {
  /** Approver kind. */
  readonly kind: 'human' | 'system'
  /** Stable identifier of the approver. */
  readonly id: string
}

/** Durable per-environment egress policy stored in the `egress_policy` domain. */
export interface EgressPolicyRecord {
  /** Target environment identifier. */
  readonly environmentId: EnvironmentId
  /** Principal evaluated against gateway service `allowedAgents`: `<owner.kind>:<owner.id>`, for example `resident:researcher-1`. */
  readonly agentId: string
  /** Base egress posture (`'balanced'`, `'strict'`, or `'disabled'`). */
  readonly posture: EgressPosture
  /** Per-environment additional allowed domain patterns. */
  readonly allow: readonly string[]
  /** Per-environment denied domain patterns; deny always wins over allow. */
  readonly deny: readonly string[]
  /** Per-environment domains where HTTP write methods are permitted. */
  readonly allowedWriteDomains: readonly string[]
  /** Gateway service names explicitly granted to this environment via widening. */
  readonly grantedServices: readonly string[]
  /** Monotonic compare-and-swap revision starting at 1. */
  readonly revision: number
  /** Epoch milliseconds of the last committed policy change. */
  readonly updatedAt: number
}

/** Caller input passed to {@link EgressService.resolve}. */
export interface EgressPolicyRequest {
  /** Optional base posture override; defaults to `spec.posture`. */
  readonly posture?: EgressPosture | undefined
  /** Optional per-environment allowed domains; defaults to `[]`. */
  readonly allow?: readonly string[] | undefined
  /** Optional per-environment denied domains; defaults to `[]`. */
  readonly deny?: readonly string[] | undefined
  /** Optional per-environment write-allowed domains; defaults to `[]`. */
  readonly allowedWriteDomains?: readonly string[] | undefined
  /** Optional per-environment explicitly granted gateway services; defaults to `[]`. */
  readonly grantedServices?: readonly string[] | undefined
}

/** Resolved, normalized policy parameters returned by {@link EgressService.resolve}. */
export interface ResolvedEgressPolicy {
  /** Resolved base egress posture. */
  readonly posture: EgressPosture
  /** Normalized unique per-environment allowed domain patterns. */
  readonly allow: readonly string[]
  /** Normalized unique per-environment denied domain patterns. */
  readonly deny: readonly string[]
  /** Normalized unique per-environment write-allowed domain patterns. */
  readonly allowedWriteDomains: readonly string[]
  /** Unique granted gateway service names. */
  readonly grantedServices: readonly string[]
}

/** Input accepted by {@link EgressService.setPolicy}. */
export interface SetEgressPolicyInput extends EgressPolicyRequest {
  /** Agent or owner identifier bound to the environment for gateway credential grants. */
  readonly agentId: string
}

/** Approved widening applied atomically via {@link EgressService.widenPolicy}. */
export interface EgressPolicyWidening {
  /** Domain patterns added to the environment's `allow` list. */
  readonly allowDomains?: readonly string[] | undefined
  /** Domain patterns added to the environment's `allowedWriteDomains` list. */
  readonly allowWriteDomains?: readonly string[] | undefined
  /** Gateway service names added to the environment's `grantedServices` list. */
  readonly grantServices?: readonly string[] | undefined
  /** Optional replacement base posture. */
  readonly posture?: EgressPosture | undefined
  /** Principal who approved the widening. */
  readonly approvedBy: EgressPolicyApprover
  /** Optional short human-readable note recorded in the audit stream. */
  readonly reason?: string | undefined
}

/** Per-environment state an egress decision reads besides the policy record. */
export interface EgressAccess {
  /** Whether the environment is in a tainted turn, which enforces the strict allow list. */
  readonly tainted: boolean
  /** Whether a person approved web browsing for the environment's current turn ({@link EgressService.openWebBrowsing}). */
  readonly webBrowsing: boolean
}

/** A person's approval of web browsing for one environment's current turn. */
export interface EgressBrowsingGrant {
  /** Person who approved it. */
  readonly approvedBy: EgressPolicyApprover
  /** Short human-readable note recorded in the audit stream. */
  readonly reason: string
}

/** Options accepted by {@link EgressService.evaluateDomain}. */
export interface EvaluateDomainOptions {
  /** Destination TCP port (defaults to `443`). */
  readonly port?: number | undefined
  /** Transport protocol being evaluated (defaults to `'tls-sni'`). */
  readonly protocol?: 'tls-sni' | 'http-connect' | 'http' | 'dns' | undefined
  /** Uppercase HTTP method when `protocol === 'http'` (defaults to `'GET'`). */
  readonly method?: string | undefined
}

/** Machine-readable reason code describing why a domain policy check allowed or denied a request. */
export type EgressDecisionReasonCode =
  | 'allowed-strict'
  | 'allowed-balanced'
  | 'allowed-env-allow'
  | 'allowed-general-http-read'
  | 'allowed-general-https'
  | 'allowed-web-browsing'
  | 'denied-disabled'
  | 'denied-invalid-host'
  | 'denied-port'
  | 'denied-private-address'
  | 'denied-explicit-deny'
  | 'denied-tainted-strict'
  | 'denied-not-allowed'
  | 'denied-write-not-allowed'

/** Result of evaluating one domain against an environment's active egress policy. */
export interface EgressDecision {
  /** Whether the request is permitted to proceed. */
  readonly allowed: boolean
  /** Normalized hostname evaluated, or empty string when input was invalid. */
  readonly host: string
  /** Effective posture applied (`'strict'` whenever tainted). */
  readonly effectivePosture: EgressPosture
  /** Whether the environment is currently marked tainted. */
  readonly tainted: boolean
  /** Machine-readable rule outcome. */
  readonly reasonCode: EgressDecisionReasonCode
  /** Model-safe summary containing no secrets or Host filesystem paths. */
  readonly message: string
}

/** Component emitting an egress audit record. */
export type EgressAuditComponent = 'gateway' | 'forward-proxy' | 'dns' | 'git-credential' | 'policy'

/** Action recorded in an egress audit entry. */
export type EgressAuditAction =
  | 'http-forward'
  | 'tls-sni'
  | 'http-connect'
  | 'http-proxy'
  | 'dns-resolve'
  | 'git-credential'
  | 'policy-update'
  | 'taint-change'
  | 'browsing-change'
  | 'tunnel-revoke'

/** Stable machine-routable failure codes raised by `ctx.egress`. */
export type EgressErrorCode =
  | 'EGRESS_DENIED'
  | 'CREDENTIAL_NOT_GRANTED'
  | 'EGRESS_POLICY_NOT_FOUND'
  | 'EGRESS_CONFLICT'
  | 'EGRESS_INPUT_INVALID'
  | 'EGRESS_UPSTREAM_ERROR'
  | 'EGRESS_CLOSED'
  | 'EGRESS_VPN_CONSENT_REQUIRED'

/** Why a computer cannot reach the internet, for the person to act on. */
export type EgressNetworkCause =
  | 'vpn-consent'
  | 'proxy-dns-consent'
  | 'proxy-unreachable'
  | 'proxy-refused'
  | 'proxy-unsupported'
  | 'pac-unsupported'
  | 'settings-unreadable'
  | 'offline'

/** How environments on this PC reach the internet at the moment. */
export interface EgressNetworkStatus {
  /** `direct` follows the operating system's routes; `vpn` does so through a tunnel; `none` has no route. */
  readonly route: 'direct' | 'proxy' | 'vpn' | 'none'
  /** Present exactly when `route` is `none`. */
  readonly cause?: EgressNetworkCause
  /** Whether the person allowed computers to use a VPN's stand-in addresses. */
  readonly vpnConsent: boolean
}

/** One structured egress audit event (never carries secret values or Host paths). */
export interface EgressAuditEvent {
  /** Monotonic audit sequence number starting at 1. */
  readonly seq: number
  /** Epoch milliseconds when the decision was made. */
  readonly timestamp: number
  /** Subsystem component that made the decision. */
  readonly component: EgressAuditComponent
  /** Environment the decision applies to. */
  readonly environmentId: EnvironmentId
  /** Bound agent identifier, when known. */
  readonly agentId?: string | undefined
  /** Evaluated action. */
  readonly action: EgressAuditAction
  /** Service name or normalized `host` / `host:port` target; never includes query values or secrets. */
  readonly target: string
  /** HTTP method when applicable. */
  readonly method?: string | undefined
  /** Policy decision. */
  readonly decision: 'allow' | 'deny'
  /** Effective egress posture at decision time. */
  readonly posture: EgressPosture
  /** Whether the environment was tainted at decision time. */
  readonly tainted: boolean
  /** Error code on denials, absent on allows. */
  readonly errorCode?: EgressErrorCode | undefined
  /** Model-safe, secret-free diagnostic summary. */
  readonly reason: string
}

/** Filter predicates accepted by {@link EgressService.listAudit}. */
export interface EgressAuditFilter {
  /** Match records belonging to this environment. */
  readonly environmentId?: EnvironmentId | undefined
  /** Match records from this component. */
  readonly component?: EgressAuditComponent | undefined
  /** Match records with this decision. */
  readonly decision?: 'allow' | 'deny' | undefined
}

/**
 * One loopback forward of an egress attachment, run inside the container.
 * `'tcp'` copies a TCP stream to a Unix stream socket; `'dns'` receives UDP datagrams and exchanges each with the
 * Unix socket as one length-prefixed message (RFC 1035 section 4.2.2). Structurally matches `environment-docker`'s `EgressRelay`.
 */
export interface EgressRelay {
  /** Forward kind. */
  readonly kind: 'tcp' | 'dns'
  /** Loopback port (`127.0.0.1`) the relay listens on, TCP for `'tcp'` and UDP for `'dns'`. */
  readonly port: number
  /** Absolute in-container path of the Unix socket the relay connects to. */
  readonly socket: string
}

/** Bind mount an egress attachment adds to a container (structurally matches `environment-docker`'s `EgressMount`). */
export interface EgressMount {
  /** Absolute Host path. */
  readonly source: string
  /** Absolute in-container path. */
  readonly target: string
  /** Whether the mount is read-only inside the container. */
  readonly readOnly: boolean
}

/**
 * Inputs for attaching one environment's internal network to the egress gateway and proxy.
 * Structurally compatible with `@moonweaveai/orsus-experimental-environment-docker`'s `EgressRequest`.
 */
export interface EgressAttachRequest {
  /** Environment the network belongs to. */
  readonly environmentId: EnvironmentId
  /** Name of the environment's internal network. */
  readonly networkName: string
  /** Policy recorded in the environment's spec. */
  readonly policy: EgressPolicyRef
  /** Optional agent identifier; falls back to stored policy, `ctx.environments` owner, or `environmentId`. */
  readonly agentId?: string | undefined
}

/**
 * Container settings and teardown handle returned by {@link EgressService.attach}.
 * Structurally compatible with `@moonweaveai/orsus-experimental-environment-docker`'s `EgressAttachment`.
 */
export interface EgressAttachment {
  /**
   * Container environment variables: loopback proxy, DNS and gateway addresses, gateway socket path, git remote
   * rewrites; never credential values.
   */
  readonly env: Readonly<Record<string, string>>
  /** `host:ip` entries added to the container hosts file (for example `gateway.orsus.internal:127.0.0.1`). */
  readonly extraHosts: readonly string[]
  /** Bind mounts added to the container: the per-environment socket directory. */
  readonly mounts: readonly EgressMount[]
  /**
   * Loopback forwards the container must run: each listens on `127.0.0.1:<port>` inside the container and connects
   * to `socket`. No egress listener binds a Host or bridge address.
   */
  readonly relays: readonly EgressRelay[]
  /**
   * Open the Host side of one relay connection for a Docker Engine that cannot share Unix sockets with the Host. The
   * connection is the one a relay on the mounted socket would make, so the proxy, gateway, or DNS forwarder applies the
   * same policy, audit, credential injection, and taint to it.
   * @param socket - in-container socket path of one of `relays`.
   * @returns a half-open-capable connection to the listener serving that route.
   * @throws EgressError `EGRESS_INPUT_INVALID` for a path that is no relay's socket; `EGRESS_CLOSED` after `release()` or
   *   when the service was disposed.
   */
  connect(socket: string): Duplex
  /**
   * Detach the environment, close all listeners and sockets owned for it, and remove its socket directory.
   * The directory stays when the service is disposed or the environment is attached again, so a container that
   * already mounts it keeps reaching the sockets of the next attachment.
   * @returns resolution once every listener and socket has settled and the directory is gone.
   */
  release(): Promise<void>
}

/** Unix socket of one attached environment's Host credential gateway. */
export interface GatewayEndpointInfo {
  /** Absolute Host path of the Unix domain socket. */
  readonly socketPath: string
}

/** Unix socket of one attached environment's SNI/CONNECT forward proxy. */
export interface ForwardProxyEndpointInfo {
  /** Absolute Host path of the Unix domain socket. */
  readonly socketPath: string
}

/** Unix socket of one attached environment's DNS forwarder (length-prefixed DNS messages). */
export interface DnsForwarderEndpointInfo {
  /** Absolute Host path of the Unix domain socket. */
  readonly socketPath: string
}

/**
 * Custom upstream TCP dialer injected in tests to route domain names to local loopback listeners
 * without relaxing IP-literal or SSRF policy rules.
 * @param host - policy-approved destination hostname.
 * @param port - policy-approved destination TCP port.
 * @returns a connected Node TCP socket.
 */
export type UpstreamDialer = (host: string, port: number) => Socket

/**
 * Opens a TCP connection to an already-resolved, policy-approved address. The forward proxy resolves a hostname
 * once, refuses non-public addresses, and connects to that address; tests replace this to reach loopback listeners.
 * Structurally matches `net.connect` for TCP options.
 * @param target - resolved public IP address and destination port.
 * @returns a connecting Node TCP socket.
 */
export type AddressConnector = (target: { readonly host: string; readonly port: number }) => Socket

/**
 * Custom DNS resolver injected in tests to answer policy-approved DNS lookups deterministically
 * without network access beyond loopback.
 * @param hostname - policy-approved lowercase hostname.
 * @param signal - cancels the lookup.
 * @returns resolved IPv4/IPv6 address strings.
 */
export type DnsResolver = (hostname: string, signal?: AbortSignal) => Promise<readonly string[]>

/**
 * Service interface mounted on `ctx.egress`.
 * Satisfies `@moonweaveai/orsus-experimental-environment-docker`'s `EgressSeam` directly.
 */
export interface EgressService {
  /**
   * Read the Host's current proxy settings and describe the route, without contacting an external service.
   * @returns the route, the cause when there is none, and the stored VPN permission.
   */
  networkStatus(): Promise<EgressNetworkStatus>

  /**
   * Store or withdraw the person's permission to use a VPN's stand-in addresses (`198.18.0.0/15`). Call only for the
   * person's own action; no model tool may reach it. Withdrawal closes the connections that relied on it.
   * @param allowed - the person's choice.
   * @returns resolution once the choice is stored.
   */
  setVpnConsent(allowed: boolean): Promise<void>

  /**
   * The proxy the Host uses for one URL, for Host-side installation steps that run outside this process.
   * @param url - requested URL.
   * @returns the proxy URL with any credentials, or undefined for a direct connection.
   * @throws EgressError `EGRESS_UPSTREAM_ERROR` when the configured route cannot be used.
   */
  hostProxy(url: URL): Promise<string | undefined>

  /**
   * Resolve a caller policy request into normalized, explicit policy fields using validated plugin config.
   * @param request - optional posture and domain overrides.
   * @returns frozen, normalized policy fields.
   * @throws EgressError `EGRESS_INPUT_INVALID` when any domain pattern or service name is malformed.
   */
  resolve(request: EgressPolicyRequest): ResolvedEgressPolicy

  /**
   * Attach one environment to its per-environment Host credential gateway, SNI/CONNECT forward proxy,
   * and optional DNS forwarder.
   * @param request - environment id, network name, policy reference, and optional agent id.
   * @param signal - cancels attachment setup before listeners bind.
   * @returns container environment variables, hosts entries, socket directory mount, loopback relays, and quiescent
   * `release()` handle. Listeners are Unix sockets in the environment's socket directory only.
   * `GIT_CONFIG_PARAMETERS` covers only the git remotes granted to the environment when it attaches.
   * @throws EgressError `EGRESS_INPUT_INVALID` (network name or agent id), `EGRESS_UPSTREAM_ERROR`
   * (a listener could not bind), or `EGRESS_CLOSED`.
   */
  attach(request: EgressAttachRequest, signal?: AbortSignal): Promise<EgressAttachment>

  /**
   * Read the persisted egress policy record of one environment.
   * @param environmentId - target environment id.
   * @returns the stored policy record, or `undefined` when none is stored.
   */
  getPolicy(environmentId: EnvironmentId): EgressPolicyRecord | undefined

  /**
   * Create or replace an environment's persisted egress policy record.
   * @param environmentId - target environment id.
   * @param input - agent id, optional posture, allow/deny/write domain lists, and granted services.
   * @returns the committed policy record with an incremented revision.
   */
  setPolicy(environmentId: EnvironmentId, input: SetEgressPolicyInput): Promise<EgressPolicyRecord>

  /**
   * Atomically apply an approved widening to an environment's persisted policy using compare-and-swap on `revision`.
   * The widened policy takes effect immediately on the very next gateway, forward-proxy, or DNS request.
   * @param environmentId - target environment id.
   * @param expectedRevision - revision observed by the caller before approval.
   * @param widening - approved domain additions, service grants, or posture update.
   * @returns the updated policy record with `revision === expectedRevision + 1`.
   * @throws EgressError `EGRESS_POLICY_NOT_FOUND`, `EGRESS_CONFLICT`, `EGRESS_INPUT_INVALID`, or `EGRESS_CLOSED`.
   */
  widenPolicy(
    environmentId: EnvironmentId,
    expectedRevision: number,
    widening: EgressPolicyWidening,
  ): Promise<EgressPolicyRecord>

  /**
   * Mark an environment's active turn as tainted (switching effective egress posture to `'strict'`
   * immediately) or clear taint on the next verified human input.
   * @param environmentId - target environment id.
   * @param tainted - `true` to enforce `'strict'` allow list; `false` to restore the base posture.
   * @param reason - optional short explanation recorded in the audit stream.
   */
  setTainted(environmentId: EnvironmentId, tainted: boolean, reason?: string): void

  /**
   * Report whether an environment is currently marked tainted.
   * @param environmentId - target environment id.
   * @returns `true` when tainted (`strict` posture forced).
   */
  isTainted(environmentId: EnvironmentId): boolean

  /**
   * Open web browsing for an environment on behalf of one holder, such as the Session whose person approved it for the
   * current turn. While any holder keeps it open, forward-proxy and DNS requests to any public domain pass the posture
   * and taint allow lists. Explicit deny rules, private and IP-literal destinations, the allowed ports, the `disabled`
   * posture, and the credential gateway's taint refusals still apply.
   * @param environmentId - target environment id.
   * @param holder - identity of the holder; one holder holds at most one grant per environment.
   * @param grant - the approval, recorded in the audit stream.
   * @throws EgressError `EGRESS_CLOSED` after disposal.
   */
  openWebBrowsing(environmentId: EnvironmentId, holder: string, grant: EgressBrowsingGrant): void

  /**
   * Release one holder's web browsing. When no holder remains, open tunnels and in-flight requests are re-evaluated
   * at once. Releasing a holder that holds nothing, or after disposal, does nothing.
   * @param environmentId - target environment id.
   * @param holder - identity the browsing was opened for.
   * @param reason - short explanation recorded in the audit stream.
   */
  closeWebBrowsing(environmentId: EnvironmentId, holder: string, reason: string): void

  /**
   * Report whether any holder keeps web browsing open for an environment.
   * @param environmentId - target environment id.
   * @returns `true` while browsing is open.
   */
  isWebBrowsingOpen(environmentId: EnvironmentId): boolean

  /**
   * Evaluate one domain against an environment's current policy and taint state without making a network call.
   * @param environmentId - target environment id.
   * @param host - candidate hostname.
   * @param options - optional port, protocol, and HTTP method.
   * @returns structured allow/deny decision with model-safe message.
   */
  evaluateDomain(environmentId: EnvironmentId, host: string, options?: EvaluateDomainOptions): EgressDecision

  /**
   * Enforce egress policy on a DNS lookup before resolving, auditing the decision.
   * @param environmentId - target environment id.
   * @param hostname - destination hostname to resolve.
   * @param signal - cancels the upstream resolver call.
   * @returns resolved IP addresses when permitted.
   * @throws EgressError `EGRESS_DENIED` when policy refuses `hostname`.
   */
  resolveDns(environmentId: EnvironmentId, hostname: string, signal?: AbortSignal): Promise<readonly string[]>

  /**
   * Subscribe to the egress audit stream. Listener failures are contained and never fail the audited request.
   * @param listener - invoked synchronously on every emitted {@link EgressAuditEvent}.
   * @returns disposer that unsubscribes `listener`.
   */
  onAudit(listener: (event: EgressAuditEvent) => void): () => void

  /**
   * Read retained egress audit events in append order.
   * @param filter - optional environment, component, and decision predicates.
   * @returns matching audit events.
   */
  listAudit(filter?: EgressAuditFilter): readonly EgressAuditEvent[]

  /**
   * Inspect the credential gateway socket of a currently attached environment.
   * @param environmentId - attached environment id.
   * @returns Unix socket path, or `undefined` when not attached.
   */
  getGatewayAddress(environmentId: EnvironmentId): GatewayEndpointInfo | undefined

  /**
   * Inspect the forward-proxy socket of a currently attached environment.
   * @param environmentId - attached environment id.
   * @returns Unix socket path, or `undefined` when not attached.
   */
  getForwardProxyAddress(environmentId: EnvironmentId): ForwardProxyEndpointInfo | undefined

  /**
   * Inspect the DNS forwarder socket of a currently attached environment.
   * @param environmentId - attached environment id.
   * @returns Unix socket path, or `undefined` when not attached or disabled.
   */
  getDnsForwarderAddress(environmentId: EnvironmentId): DnsForwarderEndpointInfo | undefined
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Credential reverse-proxy gateway, SNI/DNS forward proxy, egress policy, and audit stream. */
    egress: EgressService
  }

  interface Events {
    /**
     * Emitted after every credential gateway, forward-proxy, DNS, git-credential, policy, or taint decision.
     * Event payloads never carry credential values or Host filesystem paths. Listener failures are contained.
     * @param event - structured egress audit record.
     * @mode emit
     */
    'egress/audit'(event: EgressAuditEvent): void
  }
}
