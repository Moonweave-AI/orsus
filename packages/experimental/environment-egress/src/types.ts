/**
 * Types shared across the environment egress subsystem: gateway services,
 * git credential entries, egress policy records, audit events, and the
 * `ctx.egress` service interface. Contains only types — no runtime code.
 * @module @moonweaveai/dsh-experimental-environment-egress/types
 */

import type { Socket } from 'node:net'
import type { CredentialRef } from '@moonweaveai/dsh-credentials'
import type { EgressPolicyRef, EgressPosture, EnvironmentId } from '@moonweaveai/dsh-experimental-environment'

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
  /** Agent or owner identifiers allowed to invoke this service by default. */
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
  /** Agent identifiers granted access by deployment configuration. */
  readonly allowedAgents: ReadonlySet<string>
  /** Permitted uppercase HTTP methods, or `undefined` when all standard methods are allowed. */
  readonly allowedMethods: ReadonlySet<string> | undefined
  /** Lowercase request header names stripped before forwarding. */
  readonly stripRequestHeaders: ReadonlySet<string>
  /** Whether non-idempotent writes remain permitted while the environment is tainted. */
  readonly allowWriteWhenTainted: boolean
}

/** One git host credential mapping configured on the Host credential gateway (unvalidated input). */
export interface GitCredentialServiceInput {
  /** Target git hostname (for example `'github.com'`). */
  host: string
  /** Optional repository path prefix matched against the git `path` attribute. */
  pathPrefix?: string
  /** Name of the `ctx.credentials` reference resolved per request. */
  credentialRef: string
  /** Git username returned alongside the resolved secret (defaults to `'x-access-token'`). */
  username?: string
  /** Agent or owner identifiers permitted to obtain credentials for this host. */
  allowedAgents: string[]
  /** Whether the credential is still issued during tainted turns; defaults to `false` because git cannot tell reads from pushes. */
  allowWhenTainted?: boolean
}

/** One validated git credential mapping held by the Host credential gateway. */
export interface GitCredentialServiceSpec {
  /** Stable entry identifier from configuration. */
  readonly name: string
  /** Normalized lowercase git hostname. */
  readonly host: string
  /** Optional normalized repository path prefix (without leading slash). */
  readonly pathPrefix: string | undefined
  /** Branded credential reference resolved per request via `ctx.credentials`. */
  readonly credentialRef: CredentialRef
  /** Git username returned to the credential helper. */
  readonly username: string
  /** Agent identifiers permitted to request credentials for this host. */
  readonly allowedAgents: ReadonlySet<string>
  /** Whether the credential is still issued during tainted turns. */
  readonly allowWhenTainted: boolean
}

/** Host facts read once at plugin load so config resolution never inspects `process.env` later. */
export interface EgressHostFacts {
  /** Value of `XDG_RUNTIME_DIR`, or `undefined` when unset. */
  readonly runtimeDir: string | undefined
  /** Operating-system temporary directory. */
  readonly tmpDir: string
}

/** Validated deployment settings of `@moonweaveai/dsh-experimental-environment-egress`. */
export interface EgressSpec {
  /** Default egress posture applied by `resolve()` when a request omits `posture`. */
  readonly posture: EgressPosture
  /** Host directory holding per-environment Unix socket subdirectories. */
  readonly socketRoot: string
  /** In-container mount path of the per-environment credential gateway Unix socket. */
  readonly containerSocketPath: string
  /** Hostname exposed inside environments for HTTP gateway access (default `'gateway.cantilune.internal'`). */
  readonly gatewayHostname: string
  /** IPv4/IPv6 bind address for optional loopback TCP gateway listeners; empty disables TCP gateway listeners. */
  readonly gatewayTcpHost: string
  /** TCP port for the gateway TCP listener (`0` allocates an ephemeral loopback port). */
  readonly gatewayTcpPort: number
  /** IP advertised in `extraHosts` for `gatewayHostname` (defaults to `gatewayTcpHost` or `'127.0.0.1'`). */
  readonly gatewayAdvertiseIp: string
  /** Bind address for per-environment SNI/CONNECT forward proxy listeners. */
  readonly proxyBindHost: string
  /** TCP port for the forward proxy listener (`0` allocates an ephemeral port). */
  readonly proxyBindPort: number
  /** Address environments use to reach the forward proxy; empty advertises the bound address. */
  readonly proxyAdvertiseHost: string
  /** Whether to bind a per-environment UDP DNS forwarder enforcing domain policy. */
  readonly dnsForwarderEnabled: boolean
  /** Bind address for per-environment UDP DNS forwarder listeners. */
  readonly dnsBindHost: string
  /** UDP port for the DNS forwarder listener (`0` allocates an ephemeral port). */
  readonly dnsBindPort: number
  /** Address environments use to reach the DNS forwarder; empty advertises the bound address. */
  readonly dnsAdvertiseHost: string
  /** TTL in seconds of DNS answers returned by the forwarder. */
  readonly dnsTtlSeconds: number
  /** In-container path of the installed `git` credential helper executable. */
  readonly gitCredentialHelperPath: string
  /** Domain patterns allowed under `'strict'` posture and during tainted turns. */
  readonly strictAllowDomains: readonly string[]
  /** Additional domain patterns allowed under untainted `'balanced'` posture. */
  readonly balancedAllowDomains: readonly string[]
  /** Domain patterns where non-GET/HEAD plain HTTP writes are allowed under `'balanced'`. */
  readonly balancedWriteDomains: readonly string[]
  /** Globally denied domain patterns (always take precedence over allow lists). */
  readonly denyDomains: readonly string[]
  /** Whether untainted `'balanced'` posture allows plain HTTP `GET`/`HEAD` to non-denied public domains. */
  readonly balancedAllowGeneralHttpRead: boolean
  /** TCP destination ports permitted through the forward proxy. */
  readonly allowedPorts: readonly number[]
  /** Deadline in milliseconds for upstream gateway and forward-proxy connections. */
  readonly upstreamTimeoutMs: number
  /** Deadline in milliseconds for reading the initial TLS ClientHello or HTTP request header. */
  readonly handshakeTimeoutMs: number
  /** Maximum bytes buffered while inspecting a TLS ClientHello for SNI. */
  readonly maxClientHelloBytes: number
  /** Maximum request body bytes accepted by the credential gateway. */
  readonly maxGatewayBodyBytes: number
  /** Maximum `/_git/credential` request body bytes. */
  readonly gitCredentialMaxBodyBytes: number
  /** Maximum `/_git/credential` response bytes accepted by the git credential client. */
  readonly gitCredentialMaxResponseBytes: number
  /** Deadline in milliseconds for one git credential client request to the gateway. */
  readonly gitCredentialTimeoutMs: number
  /** Host-only CA certificates (PEM) trusted when the gateway dials configured HTTPS upstreams. */
  readonly upstreamCaPems: readonly string[]
  /** Maximum retained in-memory audit events per service instance (FIFO ring bound). */
  readonly maxAuditEntries: number
  /** Validated reverse-proxy credential services keyed by route segment. */
  readonly services: ReadonlyMap<string, GatewayServiceSpec>
  /** Validated git credential services in deterministic configuration order. */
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
  /** Agent or owner identifier evaluated against gateway service `allowedAgents`. */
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
 * Structurally compatible with `@moonweaveai/dsh-experimental-environment-docker`'s `EgressRequest`.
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
 * Structurally compatible with `@moonweaveai/dsh-experimental-environment-docker`'s `EgressAttachment`.
 */
export interface EgressAttachment {
  /** Container environment variables: proxy URLs, gateway socket path and token, git helper settings; never credential values. */
  readonly env: Readonly<Record<string, string>>
  /** `host:ip` entries added to the container hosts file (for example `gateway.cantilune.internal:127.0.0.1`). */
  readonly extraHosts: readonly string[]
  /** Bind mounts added to the container (the per-environment credential gateway Unix socket). */
  readonly mounts: readonly EgressMount[]
  /**
   * Detach the environment and close all listeners and sockets owned for it.
   * @returns resolution once every listener and socket has settled.
   */
  release(): Promise<void>
}

/** Bound addresses of one attached environment's Host credential gateway. */
export interface GatewayEndpointInfo {
  /** Absolute Host path of the Unix domain socket. */
  readonly socketPath: string
  /** Bound TCP HTTP address (`http://host:port`), when the TCP gateway listener is enabled. */
  readonly tcpUrl: string | undefined
}

/** Bound address of one attached environment's SNI/CONNECT forward proxy. */
export interface ForwardProxyEndpointInfo {
  /** Bound IP address. */
  readonly host: string
  /** Bound TCP port. */
  readonly port: number
  /** HTTP proxy URL (`http://host:port`). */
  readonly url: string
}

/** Bound address of one attached environment's UDP DNS forwarder. */
export interface DnsForwarderEndpointInfo {
  /** Bound IP address. */
  readonly host: string
  /** Bound UDP port. */
  readonly port: number
}

/** Parsed query attributes read from `git credential` stdin. */
export interface GitCredentialQuery {
  /** Transport protocol such as `'https'`. */
  readonly protocol: string
  /** Target host (may include `:port`). */
  readonly host: string
  /** Optional repository path. */
  readonly path?: string | undefined
  /** Optional username hint provided by git. */
  readonly username?: string | undefined
}

/** Credential pair returned by the gateway's git credential endpoint. */
export interface GitCredentialResponse {
  /** Username returned to git. */
  readonly username: string
  /** Password or token returned to git for the current operation only. */
  readonly password: string
}

/** Endpoint locator used by the git credential helper to reach the Host gateway. */
export type GitCredentialEndpoint =
  | { readonly kind: 'unix'; readonly socketPath: string }
  | { readonly kind: 'http'; readonly baseUrl: string; readonly token?: string | undefined }

/** Bounds applied by the git credential client to one gateway request. */
export interface GitCredentialClientLimits {
  /** Maximum response bytes accepted. */
  readonly maxResponseBytes: number
  /** Deadline in milliseconds for the whole request. */
  readonly timeoutMs: number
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
 * Satisfies `@moonweaveai/dsh-experimental-environment-docker`'s `EgressSeam` directly.
 */
export interface EgressService {
  /**
   * Resolve a caller policy request into normalized, explicit policy fields using validated plugin config.
   * @param request - optional posture and domain overrides.
   * @returns frozen, normalized policy fields.
   * @throws EgressError `EGRESS_INPUT_INVALID` when any domain pattern or service name is malformed.
   */
  resolve(request: EgressPolicyRequest): ResolvedEgressPolicy

  /**
   * Attach one environment to its per-environment Host credential gateway, SNI/CONNECT forward proxy,
   * and optional UDP DNS forwarder.
   * @param request - environment id, network name, policy reference, and optional agent id.
   * @param signal - cancels attachment setup before listeners bind.
   * @returns container environment variables, hosts entries, socket mount, and quiescent `release()` handle.
   * @throws EgressError `EGRESS_INPUT_INVALID` or `EGRESS_CLOSED`.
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
   * Inspect the bound Host gateway addresses for a currently attached environment.
   * @param environmentId - attached environment id.
   * @returns Unix socket path and optional TCP URL, or `undefined` when not attached.
   */
  getGatewayAddress(environmentId: EnvironmentId): GatewayEndpointInfo | undefined

  /**
   * Inspect the bound forward-proxy address for a currently attached environment.
   * @param environmentId - attached environment id.
   * @returns host, port, and proxy URL, or `undefined` when not attached.
   */
  getForwardProxyAddress(environmentId: EnvironmentId): ForwardProxyEndpointInfo | undefined

  /**
   * Inspect the bound UDP DNS forwarder address for a currently attached environment.
   * @param environmentId - attached environment id.
   * @returns host and UDP port, or `undefined` when not attached or disabled.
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
