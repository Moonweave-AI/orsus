/**
 * Implementation of `ctx.egress` (`EgressService`): durable per-environment policies,
 * taint state, per-environment credential gateway, non-intercepting SNI/CONNECT forward
 * proxy, DNS policy forwarder, and contained audit stream.
 * @module @moonweaveai/orsus-experimental-environment-egress/service
 */

import { lookup } from 'node:dns/promises'
import { rm } from 'node:fs/promises'
import { createConnection } from 'node:net'
import type { Context } from '@moonweaveai/cordis'
import type { CredentialProvider, CredentialUsage } from '@moonweaveai/orsus-credentials'
import type { EgressPosture, EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-experimental-workforce'
import { launchEnvironmentOf } from '@moonweaveai/orsus-launch-environment'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { startDnsForwarder, type DnsForwarderHandle } from './dns.ts'
import { hasNetwork, hasVpnTunnel, HostRoute, type HostNetwork } from './host-route.ts'
import { EgressError } from './errors.ts'
import { startForwardProxy, type ForwardProxyHandle } from './forward-proxy.ts'
import { startGatewayServer, type GatewayServerHandle } from './gateway.ts'
import { admitAnswers, evaluateEgressDomain, isValidServiceName, normalizeDomainList, resolvePolicyRequest, type ResolvedAnswers, type VpnAccess } from './policy.ts'
import type { EgressHostDomain, EgressPolicyDomain } from './schema.ts'
import { environmentSocketPaths, socketFilesIn } from './sockets.ts'
import type {
  AddressConnector,
  DnsForwarderEndpointInfo,
  DnsResolver,
  EgressAttachRequest,
  EgressAttachment,
  EgressRelay,
  EgressAuditEvent,
  EgressBrowsingGrant,
  EgressAuditFilter,
  EgressDecision,
  EgressNetworkStatus,
  EgressPolicyRecord,
  EgressPolicyRequest,
  EgressPolicyWidening,
  EgressService,
  EgressSpec,
  EvaluateDomainOptions,
  ForwardProxyEndpointInfo,
  GatewayEndpointInfo,
  GitCredentialServiceSpec,
  ResolvedEgressPolicy,
  SetEgressPolicyInput,
  UpstreamDialer,
} from './types.ts'

/** Same-process dependencies accepted by {@link EgressServiceImpl}. */
export interface EgressServiceOptions {
  /** Cordis context used to emit `egress/audit` and read optional `environments` owner metadata. */
  readonly ctx: Context
  /** Opened `egress_policy` storage domain. */
  readonly domain: EgressPolicyDomain
  /** Opened `egress_host` storage domain holding the person's VPN permission. */
  readonly hostDomain: EgressHostDomain
  /** Operating system whose proxy and VPN settings are followed. */
  readonly network?: HostNetwork | undefined
  /** Host credential service resolved per gateway request. */
  readonly credentials: CredentialProvider
  /** Validated deployment settings. */
  readonly spec: EgressSpec
  /** Clock owning audit and policy timestamps. */
  readonly clock: Clock
  /** Optional custom gateway upstream TCP dialer for loopback tests. */
  readonly dialUpstream?: UpstreamDialer | undefined
  /** Optional custom resolved-address connector for forward-proxy loopback tests. */
  readonly connectAddress?: AddressConnector | undefined
  /** Optional custom DNS resolver for loopback tests. */
  readonly dnsResolver?: DnsResolver | undefined
}

interface ActiveAttachment {
  readonly environmentId: EnvironmentId
  readonly gateway: GatewayServerHandle
  readonly forwardProxy: ForwardProxyHandle
  readonly dnsForwarder: DnsForwarderHandle | undefined
  /** Release serialized with `attach` for the same environment; the handle returned to callers. */
  readonly release: () => Promise<void>
  /** Idempotent teardown of the listeners; runs inside the per-environment attach serialization. */
  readonly teardown: () => Promise<void>
}

/** Row of the `egress_vpn_consent` table: the permission belongs to this PC. */
const THIS_PC = 'this-pc'

/** Policy principal prefix of a resident-owned environment. */
const RESIDENT_PRINCIPAL_PREFIX = 'resident:'

/** Taint reasons arising from interactive screen observation or public web browsing inside an Agent Computer. */
const INTERACTIVE_OBSERVATION_TAINT_REASON = /\b(?:cua|computer_[a-z0-9_]+|browser_[a-z0-9_]+|screen_[a-z0-9_]+|web_fetch|web_search)\b/iu

/** Provider of `ctx.egress`: owns per-environment egress listeners, policies, taint state, and audit records. */
export class EgressServiceImpl implements EgressService {
  private readonly ctx: Context
  private readonly domain: EgressPolicyDomain
  private readonly credentials: CredentialProvider
  private readonly spec: EgressSpec
  private readonly clock: Clock
  private readonly dialUpstream: UpstreamDialer | undefined
  private readonly connectAddress: AddressConnector | undefined
  private readonly dnsResolver: DnsResolver
  private readonly route: HostRoute
  private readonly hostDomain: EgressHostDomain
  private readonly network: HostNetwork
  /** Class of the latest name lookup of an environment. */
  private answers: ResolvedAnswers = 'public'
  private readonly vpn: VpnAccess = {
    allowed: () => this.vpnConsented(),
    seen: (answers) => { this.answers = answers },
  }

  private readonly policies = new Map<string, EgressPolicyRecord>()
  private readonly taintedEnvironments = new Set<string>()
  /** Holders that keep web browsing open, by environment. */
  private readonly browsingHolders = new Map<string, Map<string, EgressBrowsingGrant>>()
  private readonly attachments = new Map<string, ActiveAttachment>()
  private readonly attachLocks = new Map<string, Promise<void>>()
  private readonly writeLocks = new Map<string, Promise<void>>()
  private readonly auditListeners = new Set<(event: EgressAuditEvent) => void>()
  private readonly auditBuffer: EgressAuditEvent[] = []
  private nextAuditSeq = 1
  private disposed = false

  /**
   * @param options - Cordis context, storage domain, credential service, validated settings, clock, and optional test seams.
   */
  constructor(options: EgressServiceOptions) {
    this.ctx = options.ctx
    this.network = options.network ?? {}
    this.route = HostRoute.fromLaunch(launchEnvironmentOf(options.ctx), this.network)
    this.hostDomain = options.hostDomain
    this.domain = options.domain
    this.credentials = options.credentials
    this.spec = options.spec
    this.clock = options.clock
    this.dialUpstream = options.dialUpstream
    this.connectAddress = options.connectAddress
    this.dnsResolver = options.dnsResolver ?? defaultDnsResolver
  }

  /** @inheritdoc */
  async networkStatus(): Promise<EgressNetworkStatus> {
    this.assertOpen()
    const { via, problem } = await this.route.inspect()
    const vpnConsent = this.vpnConsented()
    const interfaces = this.network.interfaces
    const cause = problem
      ?? (via === 'direct' && !hasNetwork(interfaces?.()) ? 'offline' : undefined)
      ?? (this.answers === 'vpn' && !vpnConsent ? 'vpn-consent' : undefined)
      ?? (this.answers === 'unresolved' && !vpnConsent && via === 'proxy' ? 'proxy-dns-consent' : undefined)
    if (cause !== undefined) return { route: 'none', cause, vpnConsent }
    if (via === 'proxy') return { route: 'proxy', vpnConsent }
    return { route: this.answers === 'vpn' || hasVpnTunnel(interfaces?.()) ? 'vpn' : 'direct', vpnConsent }
  }

  /** @inheritdoc */
  async setVpnConsent(allowed: boolean): Promise<void> {
    this.assertOpen()
    const updatedAt = this.clock.now().getTime()
    await this.hostDomain.transaction((tx) => { tx.table('egress_vpn_consent').put(THIS_PC, { allowed, updatedAt }) })
    if (!allowed) for (const environmentId of this.attachments.keys()) this.revalidateAttachment(environmentId as EnvironmentId)
  }

  /** @inheritdoc */
  async hostProxy(url: URL): Promise<string | undefined> {
    this.assertOpen()
    return await this.route.proxyFor(url)
  }

  private vpnConsented(): boolean {
    return this.hostDomain.table('egress_vpn_consent').get(THIS_PC)?.allowed === true
  }

  /**
   * Hydrate persisted policy records from the `egress_policy` storage domain.
   */
  initialize(): void {
    for (const [, record] of this.domain.table('egress_policies').entries()) {
      this.policies.set(record.environmentId, record)
    }
  }

  /**
   * Report every credential reference configured in gateway and git credential services for `ctx.credentials` impact checks.
   * @returns credential dependency records (references only, never values).
   */
  credentialUsage(): readonly CredentialUsage[] {
    const usage: CredentialUsage[] = []
    for (const service of this.spec.services.values()) {
      usage.push({
        credential: String(service.credentialRef),
        consumer: {
          kind: 'environment-egress-service',
          id: service.name,
          label: `Egress gateway service '${service.name}'`,
        },
      })
    }
    for (const entry of this.spec.gitServices) {
      usage.push({
        credential: String(entry.credentialRef),
        consumer: {
          kind: 'environment-egress-git',
          id: entry.name,
          label: `Egress git credential '${entry.name}' (${entry.host})`,
        },
      })
    }
    return usage
  }

  /** @inheritdoc */
  resolve(request: EgressPolicyRequest): ResolvedEgressPolicy {
    return resolvePolicyRequest(request, this.spec)
  }

  /** @inheritdoc */
  getPolicy(environmentId: EnvironmentId): EgressPolicyRecord | undefined {
    return this.policies.get(environmentId)
  }

  /** @inheritdoc */
  async setPolicy(environmentId: EnvironmentId, input: SetEgressPolicyInput): Promise<EgressPolicyRecord> {
    this.assertOpen()
    const agentId = validateAgentId(input.agentId)
    const resolved = resolvePolicyRequest(input, this.spec)

    return await this.commitPolicy(
      environmentId,
      (existing, now): EgressPolicyRecord => ({
        environmentId,
        agentId,
        posture: resolved.posture,
        allow: resolved.allow,
        deny: resolved.deny,
        allowedWriteDomains: resolved.allowedWriteDomains,
        grantedServices: resolved.grantedServices,
        revision: (existing?.revision ?? 0) + 1,
        updatedAt: now,
      }),
      committed => `Policy set to posture '${committed.posture}' (revision ${committed.revision}).`,
    )
  }

  /** @inheritdoc */
  async widenPolicy(
    environmentId: EnvironmentId,
    expectedRevision: number,
    widening: EgressPolicyWidening,
  ): Promise<EgressPolicyRecord> {
    this.assertOpen()
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
      throw new EgressError('`expectedRevision` must be a positive integer.', 'EGRESS_INPUT_INVALID', { environmentId })
    }
    if (widening.approvedBy.id.trim().length === 0) {
      throw new EgressError('`approvedBy.id` must be non-empty.', 'EGRESS_INPUT_INVALID', { environmentId })
    }

    const addedAllow = normalizeDomainList(widening.allowDomains ?? [])
    const addedWrite = normalizeDomainList(widening.allowWriteDomains ?? [])
    const addedServices: string[] = []
    for (const service of widening.grantServices ?? []) {
      if (!isValidServiceName(service)) {
        throw new EgressError(`Invalid gateway service name '${service}'.`, 'EGRESS_INPUT_INVALID', {
          environmentId,
          service,
        })
      }
      if (!addedServices.includes(service)) addedServices.push(service)
    }

    return await this.commitPolicy(
      environmentId,
      (existing, now): EgressPolicyRecord => {
        if (existing === undefined) {
          throw new EgressError(
            `No egress policy exists for environment '${environmentId}'.`,
            'EGRESS_POLICY_NOT_FOUND',
            { environmentId },
          )
        }
        if (existing.revision !== expectedRevision) {
          throw new EgressError(
            `Egress policy revision conflict for environment '${environmentId}': expected ${expectedRevision}, stored ${existing.revision}.`,
            'EGRESS_CONFLICT',
            { environmentId, expectedRevision, actualRevision: existing.revision },
          )
        }
        return {
          environmentId,
          agentId: existing.agentId,
          posture: widening.posture ?? existing.posture,
          allow: mergeUnique(existing.allow, addedAllow),
          deny: existing.deny,
          allowedWriteDomains: mergeUnique(existing.allowedWriteDomains, addedWrite),
          grantedServices: mergeUnique(existing.grantedServices, addedServices),
          revision: existing.revision + 1,
          updatedAt: now,
        }
      },
      committed => widening.reason !== undefined && widening.reason.trim().length > 0
        ? `Approved widening by ${widening.approvedBy.kind}:${widening.approvedBy.id} (${widening.reason.trim()}).`
        : `Approved widening by ${widening.approvedBy.kind}:${widening.approvedBy.id} (revision ${committed.revision}).`,
    )
  }

  private async commitPolicy(
    environmentId: EnvironmentId,
    buildNext: (existing: EgressPolicyRecord | undefined, now: number) => EgressPolicyRecord,
    formatReason: (committed: EgressPolicyRecord) => string,
  ): Promise<EgressPolicyRecord> {
    return await this.serializeWrite(environmentId, async () => {
      this.assertOpen()
      const now = this.clock.now().getTime()
      const committed = await this.domain.transaction((tx): EgressPolicyRecord => {
        const table = tx.table('egress_policies')
        const next = buildNext(table.get(environmentId), now)
        table.put(environmentId, next)
        return next
      })

      this.policies.set(environmentId, committed)
      this.revalidateAttachment(environmentId)
      this.recordAudit({
        component: 'policy',
        environmentId,
        agentId: committed.agentId,
        action: 'policy-update',
        target: `revision:${committed.revision}`,
        decision: 'allow',
        posture: this.effectivePostureOf(committed),
        tainted: this.taintedEnvironments.has(environmentId),
        reason: formatReason(committed),
      })
      return committed
    })
  }

  /**
   * Whether `balanced` posture permits general outbound HTTPS to non-denied public domains.
   * @returns `true` when general outbound HTTPS is allowed in `balanced` posture.
   */
  allowsBalancedGeneralHttps(): boolean {
    return this.spec.balancedAllowGeneralHttps
  }

  /** @inheritdoc */
  setTainted(environmentId: EnvironmentId, tainted: boolean, reason?: string): void {
    this.assertOpen()
    const policy = this.readPolicyOrDefault(environmentId)
    if (
      tainted
      && this.spec.balancedAllowGeneralHttps
      && policy.posture === 'balanced'
      && reason !== undefined
      && INTERACTIVE_OBSERVATION_TAINT_REASON.test(reason)
    ) {
      this.recordAudit({
        component: 'policy',
        environmentId,
        agentId: policy.agentId,
        action: 'taint-change',
        target: 'balanced-preserved',
        decision: 'allow',
        posture: this.effectivePostureOf(policy),
        tainted: this.taintedEnvironments.has(environmentId),
        reason: `${reason.trim()} (kept balanced posture because balancedAllowGeneralHttps is enabled).`,
      })
      return
    }
    if (tainted) this.taintedEnvironments.add(environmentId)
    else this.taintedEnvironments.delete(environmentId)

    if (tainted) this.revalidateAttachment(environmentId)
    this.recordAudit({
      component: 'policy',
      environmentId,
      agentId: policy.agentId,
      action: 'taint-change',
      target: tainted ? 'tainted' : 'verified',
      decision: 'allow',
      posture: this.effectivePostureOf(policy),
      tainted,
      reason: reason !== undefined && reason.trim().length > 0
        ? reason.trim()
        : (tainted ? 'Turn marked tainted; enforcing strict egress allow list.' : 'Turn cleared taint on verified input.'),
    })
  }

  private revalidateAttachment(environmentId: EnvironmentId): void {
    const active = this.attachments.get(environmentId)
    active?.forwardProxy.revalidate()
    active?.gateway.revalidate()
  }

  /**
   * Refusal reason when the environment's owning resident may not use `credential`, or undefined when it may or the
   * environment has no resident owner. A resident-owned environment without the `residents` service is refused.
   */
  private residentCredentialRefusal(environmentId: EnvironmentId, credential: string): string | undefined {
    const residentId = this.owningResident(environmentId)
    if (residentId === undefined) return undefined
    const residents = this.ctx.get('residents')
    if (residents === undefined) return `Resident '${residentId}' cannot be verified because the residents service is not mounted.`
    const resident = residents.get(residentId)
    if (resident === undefined) return `Resident '${residentId}' does not exist.`
    if (resident.state === 'archived') return `Resident '${residentId}' is archived.`
    if (this.ctx.get('residentControls')?.isResidentFrozen(residentId) === true) return `Resident '${residentId}' is frozen.`
    const residentAdmission = residents.denyAdmission?.(residentId)
    if (residentAdmission !== undefined) return residentAdmission
    const admission = this.ctx.get('workforceAdmission')?.refusal(residentId, 'thread')
    if (admission !== undefined) return admission
    const ledger = this.ctx.get('workforceCredentialGrants')
    if (ledger === undefined) return `Resident '${residentId}' cannot use credential '${credential}' because the workforce credential grants service is not mounted.`
    return ledger.permits(residentId, credential) ? undefined : `Resident '${residentId}' holds no active grant for credential '${credential}'.`
  }

  /** The resident that owns the environment, from its owner record or its resident principal, or undefined. */
  private owningResident(environmentId: EnvironmentId): ResidentId | undefined {
    const owner = this.ctx.get('environments')?.get(environmentId)?.owner
    if (owner?.kind === 'resident') return owner.id as ResidentId
    const { agentId } = this.readPolicyOrDefault(environmentId)
    return agentId.startsWith(RESIDENT_PRINCIPAL_PREFIX) ? agentId.slice(RESIDENT_PRINCIPAL_PREFIX.length) as ResidentId : undefined
  }

  /** @inheritdoc */
  isTainted(environmentId: EnvironmentId): boolean {
    return this.taintedEnvironments.has(environmentId)
  }

  /** @inheritdoc */
  openWebBrowsing(environmentId: EnvironmentId, holder: string, grant: EgressBrowsingGrant): void {
    this.assertOpen()
    const holders = this.browsingHolders.get(environmentId) ?? new Map<string, EgressBrowsingGrant>()
    holders.set(holder, grant)
    this.browsingHolders.set(environmentId, holders)
    this.recordBrowsingChange(environmentId, 'open', grant.reason)
  }

  /** @inheritdoc */
  closeWebBrowsing(environmentId: EnvironmentId, holder: string, reason: string): void {
    if (this.disposed) return
    const holders = this.browsingHolders.get(environmentId)
    if (holders?.delete(holder) !== true) return
    if (holders.size > 0) return
    this.browsingHolders.delete(environmentId)
    this.revalidateAttachment(environmentId)
    this.recordBrowsingChange(environmentId, 'closed', reason)
  }

  /** @inheritdoc */
  isWebBrowsingOpen(environmentId: EnvironmentId): boolean {
    return this.browsingHolders.has(environmentId)
  }

  private recordBrowsingChange(environmentId: EnvironmentId, target: 'open' | 'closed', reason: string): void {
    const policy = this.readPolicyOrDefault(environmentId)
    this.recordAudit({
      component: 'policy',
      environmentId,
      agentId: policy.agentId,
      action: 'browsing-change',
      target,
      decision: 'allow',
      posture: this.effectivePostureOf(policy),
      tainted: this.taintedEnvironments.has(environmentId),
      reason,
    })
  }

  /** @inheritdoc */
  evaluateDomain(environmentId: EnvironmentId, host: string, options?: EvaluateDomainOptions): EgressDecision {
    const policy = this.readPolicyOrDefault(environmentId)
    const access = { tainted: this.taintedEnvironments.has(environmentId), webBrowsing: this.browsingHolders.has(environmentId) }
    return evaluateEgressDomain(host, this.spec, policy, access, options)
  }

  /** @inheritdoc */
  async resolveDns(environmentId: EnvironmentId, hostname: string, signal?: AbortSignal): Promise<readonly string[]> {
    this.assertOpen()
    if (signal?.aborted) throw abortError(signal)
    const policy = this.readPolicyOrDefault(environmentId)
    const decision = this.evaluateDomain(environmentId, hostname, { protocol: 'dns' })
    this.recordAudit({
      component: 'dns',
      environmentId,
      agentId: policy.agentId,
      action: 'dns-resolve',
      target: decision.host || hostname,
      decision: decision.allowed ? 'allow' : 'deny',
      posture: decision.effectivePosture,
      tainted: decision.tainted,
      ...(decision.allowed ? {} : { errorCode: 'EGRESS_DENIED' as const }),
      reason: decision.message,
    })

    if (!decision.allowed) {
      throw new EgressError(decision.message, 'EGRESS_DENIED', {
        environmentId,
        domain: decision.host || hostname,
        posture: decision.effectivePosture,
        tainted: decision.tainted,
      })
    }

    const addresses = await this.dnsResolver(decision.host, signal)
    try {
      admitAnswers(decision.host, addresses, this.vpn)
    } catch (error: unknown) {
      if (!(error instanceof EgressError)) throw error
      this.recordAudit({
        component: 'dns',
        environmentId,
        agentId: policy.agentId,
        action: 'dns-resolve',
        target: decision.host,
        decision: 'deny',
        posture: decision.effectivePosture,
        tainted: decision.tainted,
        errorCode: error.code,
        reason: error.message,
      })
      throw new EgressError(error.message, error.code, { environmentId, domain: decision.host })
    }
    return addresses
  }

  /** @inheritdoc */
  async attach(request: EgressAttachRequest, signal?: AbortSignal): Promise<EgressAttachment> {
    this.assertOpen()
    if (signal?.aborted) throw abortError(signal)
    if (request.networkName.trim().length === 0) {
      throw new EgressError('`networkName` must be non-empty.', 'EGRESS_INPUT_INVALID', {
        environmentId: request.environmentId,
      })
    }
    return await this.serializeAttach(request.environmentId, () => this.attachSerialized(request, signal))
  }

  private async attachSerialized(request: EgressAttachRequest, signal: AbortSignal | undefined): Promise<EgressAttachment> {
    this.assertOpen()
    if (signal?.aborted) throw abortError(signal)

    await this.reconcilePolicy(request)

    const previous = this.attachments.get(request.environmentId)
    if (previous !== undefined) {
      await previous.teardown()
    }
    if (signal?.aborted) throw abortError(signal)
    this.assertOpen()

    const sockets = environmentSocketPaths(this.spec.socketRoot, request.environmentId)
    let gateway: GatewayServerHandle | undefined
    let forwardProxy: ForwardProxyHandle | undefined
    let dnsForwarder: DnsForwarderHandle | undefined

    try {
      gateway = await startGatewayServer({
        environmentId: request.environmentId,
        spec: this.spec,
        sockets,
        credentials: this.credentials,
        readPolicy: () => this.readPolicyOrDefault(request.environmentId),
        isTainted: () => this.taintedEnvironments.has(request.environmentId),
        recordAudit: (event) => { this.recordAudit(event) },
        authorizeCredential: credential => this.residentCredentialRefusal(request.environmentId, credential),
        dialUpstream: this.dialUpstream,
        route: this.route,
      })
      if (signal?.aborted) throw abortError(signal)

      forwardProxy = await startForwardProxy({
        environmentId: request.environmentId,
        spec: this.spec,
        socketPath: sockets.proxy,
        readAgentId: () => this.readPolicyOrDefault(request.environmentId).agentId,
        evaluateDomain: (host, opts) => this.evaluateDomain(request.environmentId, host, opts),
        recordAudit: (event) => { this.recordAudit(event) },
        resolveHost: this.dnsResolver,
        connectAddress: this.connectAddress,
        route: this.route,
        vpn: this.vpn,
      })
      if (signal?.aborted) throw abortError(signal)

      if (this.spec.dnsForwarderEnabled) {
        dnsForwarder = await startDnsForwarder({
          socketPath: sockets.dns,
          idleTimeoutMs: this.spec.upstreamTimeoutMs,
          ttlSeconds: this.spec.dnsTtlSeconds,
          maxMessageBytes: this.spec.dnsMaxMessageBytes,
          maxPendingBytes: this.spec.dnsMaxPendingBytes,
          maxInFlightPerSocket: this.spec.dnsMaxInFlightPerSocket,
          maxConnections: this.spec.dnsMaxConnections,
          resolve: (hostname, resolveSignal) => this.resolveDns(request.environmentId, hostname, resolveSignal),
        })
        if (signal?.aborted) throw abortError(signal)
      }
    } catch (error: unknown) {
      await Promise.allSettled([
        dnsForwarder?.close(),
        forwardProxy?.close(),
        gateway?.close(),
      ])
      if (signal?.aborted || error instanceof EgressError) throw error
      throw new EgressError(
        `Egress listeners for environment '${request.environmentId}' could not be opened.`,
        'EGRESS_UPSTREAM_ERROR',
        { environmentId: request.environmentId, cause: error },
      )
    }

    let teardownPromise: Promise<void> | undefined
    const active: ActiveAttachment = {
      environmentId: request.environmentId,
      gateway,
      forwardProxy,
      dnsForwarder,
      teardown: (): Promise<void> => {
        teardownPromise ??= (async () => {
          if (this.attachments.get(request.environmentId) === active) {
            this.attachments.delete(request.environmentId)
          }
          await Promise.allSettled([
            dnsForwarder?.close(),
            forwardProxy.close(),
            gateway.close(),
          ])
        })()
        return teardownPromise
      },
      // A release that runs beside an `attach` of the same environment would remove the successor's socket directory.
      release: async (): Promise<void> => {
        await this.serializeAttach(request.environmentId, async () => {
          await active.teardown()
          // A later attachment of the environment or a disposed service leaves the directory intact for running containers.
          if (!this.disposed && !this.attachments.has(request.environmentId)) {
            await rm(sockets.directory, { recursive: true, force: true })
          }
        })
      },
    }

    if (this.disposed) {
      await active.teardown()
      throw this.closedError()
    }
    this.attachments.set(request.environmentId, active)

    const gatewayUrl = `http://${this.spec.gatewayHostname}:${this.spec.containerGatewayPort}`
    const container = socketFilesIn(this.spec.containerSocketDirectory)
    const proxyUrl = `http://127.0.0.1:${this.spec.containerProxyPort}`

    // Container environment variables contain ONLY in-container paths, loopback addresses of the relay, service
    // hostnames, and git remote rewrites — never credential values and never Host filesystem paths.
    const noProxy = `localhost,127.0.0.1,${this.spec.gatewayHostname}`
    const env: Record<string, string> = {
      ORSUS_GATEWAY_SOCKET: container.gateway,
      ORSUS_GATEWAY_URL: gatewayUrl,
      HTTP_PROXY: proxyUrl,
      HTTPS_PROXY: proxyUrl,
      NO_PROXY: noProxy,
      http_proxy: proxyUrl,
      https_proxy: proxyUrl,
      no_proxy: noProxy,
      NODE_USE_ENV_PROXY: '1',
      GIT_TERMINAL_PROMPT: '0',
    }
    const principal = this.readPolicyOrDefault(request.environmentId)
    const grantedGitServices = this.spec.gitServices.filter(
      entry => entry.allowedAgents.has(principal.agentId) || principal.grantedServices.includes(entry.name),
    )
    Object.assign(env, gitConfigEnv(grantedGitServices, gatewayUrl))
    if (dnsForwarder !== undefined) {
      env.ORSUS_DNS_SERVER = `127.0.0.1:${this.spec.containerDnsPort}`
    }
    const relays: EgressRelay[] = [
      { kind: 'tcp', port: this.spec.containerProxyPort, socket: container.proxy },
      { kind: 'tcp', port: this.spec.containerGatewayPort, socket: container.gateway },
      ...(dnsForwarder === undefined ? [] : [{ kind: 'dns' as const, port: this.spec.containerDnsPort, socket: container.dns }]),
    ]

    const hostSockets = new Map<string, string>([
      [container.gateway, sockets.gateway],
      [container.proxy, sockets.proxy],
      ...(dnsForwarder === undefined ? [] : [[container.dns, sockets.dns] as const]),
    ])
    return {
      env: Object.freeze(env),
      extraHosts: Object.freeze([`${this.spec.gatewayHostname}:127.0.0.1`]),
      mounts: Object.freeze([{ source: sockets.directory, target: this.spec.containerSocketDirectory, readOnly: true }]),
      relays: Object.freeze(relays),
      connect: (socket: string) => {
        const hostPath = hostSockets.get(socket)
        if (hostPath === undefined) {
          throw new EgressError('The path is not an egress relay socket.', 'EGRESS_INPUT_INVALID', { environmentId: request.environmentId })
        }
        if (this.attachments.get(request.environmentId) !== active) {
          throw new EgressError('The egress attachment was released.', 'EGRESS_CLOSED', { environmentId: request.environmentId })
        }
        return createConnection({ path: hostPath, allowHalfOpen: true })
      },
      release: active.release,
    }
  }

  /**
   * Create the policy on first attach. On later attaches the request may only narrow the stored policy (stricter
   * posture, more deny rules); a different principal starts from the request with no runtime grants or widenings.
   */
  private async reconcilePolicy(request: EgressAttachRequest): Promise<void> {
    const resolvedAgentId = this.resolveAgentId(request)
    const existing = this.policies.get(request.environmentId)
    if (existing === undefined || existing.agentId !== resolvedAgentId) {
      await this.setPolicy(request.environmentId, {
        agentId: resolvedAgentId,
        posture: request.policy.posture,
        allow: request.policy.allow,
        deny: request.policy.deny,
      })
      return
    }
    const posture = stricterPosture(existing.posture, request.policy.posture)
    const deny = mergeUnique(existing.deny, normalizeDomainList(request.policy.deny ?? []))
    if (posture === existing.posture && deny.length === existing.deny.length) return
    await this.setPolicy(request.environmentId, {
      agentId: existing.agentId,
      posture,
      allow: existing.allow,
      deny,
      allowedWriteDomains: existing.allowedWriteDomains,
      grantedServices: existing.grantedServices,
    })
  }

  /** @inheritdoc */
  onAudit(listener: (event: EgressAuditEvent) => void): () => void {
    this.auditListeners.add(listener)
    return () => {
      this.auditListeners.delete(listener)
    }
  }

  /** @inheritdoc */
  listAudit(filter?: EgressAuditFilter): readonly EgressAuditEvent[] {
    if (filter === undefined) return [...this.auditBuffer]
    return this.auditBuffer.filter((event) => {
      if (filter.environmentId !== undefined && event.environmentId !== filter.environmentId) return false
      if (filter.component !== undefined && event.component !== filter.component) return false
      if (filter.decision !== undefined && event.decision !== filter.decision) return false
      return true
    })
  }

  /** @inheritdoc */
  getGatewayAddress(environmentId: EnvironmentId): GatewayEndpointInfo | undefined {
    return this.attachments.get(environmentId)?.gateway.endpoint
  }

  /** @inheritdoc */
  getForwardProxyAddress(environmentId: EnvironmentId): ForwardProxyEndpointInfo | undefined {
    return this.attachments.get(environmentId)?.forwardProxy.endpoint
  }

  /** @inheritdoc */
  getDnsForwarderAddress(environmentId: EnvironmentId): DnsForwarderEndpointInfo | undefined {
    return this.attachments.get(environmentId)?.dnsForwarder?.endpoint
  }

  /**
   * Release every attached gateway, forward proxy, and DNS listener, and await pending policy writes.
   * @returns resolution once every listener, socket, and pending write has settled.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    await Promise.allSettled([...this.attachLocks.values()])
    const active = [...this.attachments.values()]
    this.attachments.clear()
    await Promise.allSettled(active.map(item => item.teardown()))
    await Promise.allSettled([...this.writeLocks.values()])
    this.auditListeners.clear()
    this.taintedEnvironments.clear()
    this.browsingHolders.clear()
  }

  private assertOpen(): void {
    if (this.disposed) throw this.closedError()
  }

  private closedError(): EgressError {
    return new EgressError('Egress service has been disposed.', 'EGRESS_CLOSED')
  }

  private resolveAgentId(request: EgressAttachRequest): string {
    if (request.agentId !== undefined) return validateAgentId(request.agentId)
    const existing = this.policies.get(request.environmentId)
    if (existing !== undefined) return existing.agentId
    const envRecord = this.ctx.get('environments')?.get(request.environmentId)
    // Qualify by owner kind so a project or session id can never equal a resident id in `allowedAgents`.
    if (envRecord !== undefined) return `${envRecord.owner.kind}:${envRecord.owner.id}`
    return `environment:${String(request.environmentId)}`
  }

  private readPolicyOrDefault(environmentId: EnvironmentId): EgressPolicyRecord {
    const existing = this.policies.get(environmentId)
    if (existing !== undefined) return existing
    return {
      environmentId,
      agentId: `environment:${String(environmentId)}`,
      posture: this.spec.posture,
      allow: [],
      deny: [],
      allowedWriteDomains: [],
      grantedServices: [],
      revision: 0,
      updatedAt: 0,
    }
  }

  private effectivePostureOf(policy: EgressPolicyRecord): EgressPosture {
    if (policy.posture === 'disabled') return 'disabled'
    return this.taintedEnvironments.has(policy.environmentId) ? 'strict' : policy.posture
  }

  private async serializeAttach<T>(environmentId: EnvironmentId, work: () => Promise<T>): Promise<T> {
    const previous = this.attachLocks.get(environmentId) ?? Promise.resolve()
    const run = previous.then(work, work)
    const marker = run.then(() => undefined, () => undefined)
    this.attachLocks.set(environmentId, marker)
    try {
      return await run
    } finally {
      if (this.attachLocks.get(environmentId) === marker) {
        this.attachLocks.delete(environmentId)
      }
    }
  }

  private async serializeWrite<T>(environmentId: EnvironmentId, work: () => Promise<T>): Promise<T> {
    const previous = this.writeLocks.get(environmentId) ?? Promise.resolve()
    const run = previous.then(work, work)
    const marker = run.then(() => undefined, () => undefined)
    this.writeLocks.set(environmentId, marker)
    try {
      return await run
    } finally {
      if (this.writeLocks.get(environmentId) === marker) {
        this.writeLocks.delete(environmentId)
      }
    }
  }

  private recordAudit(partial: Omit<EgressAuditEvent, 'seq' | 'timestamp'>): void {
    const event: EgressAuditEvent = Object.freeze({
      seq: this.nextAuditSeq++,
      timestamp: this.clock.now().getTime(),
      ...partial,
    })

    this.auditBuffer.push(event)
    if (this.auditBuffer.length > this.spec.maxAuditEntries) {
      this.auditBuffer.splice(0, this.auditBuffer.length - this.spec.maxAuditEntries)
    }

    for (const listener of [...this.auditListeners]) {
      try {
        listener(event)
      } catch (error: unknown) {
        this.ctx.logger.warn('environment-egress: an onAudit listener failed')
        this.ctx.logger.warn(error)
      }
    }

    const args = ['egress/audit', event]
    for (const listener of this.ctx.events.dispatch('emit', args) as Array<(...listenerArgs: unknown[]) => unknown>) {
      try {
        const returned = listener(event)
        if (returned != null && typeof (returned as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(returned as PromiseLike<unknown>).then(undefined, (error: unknown) => {
            this.ctx.logger.warn('environment-egress: an egress/audit listener rejected')
            this.ctx.logger.warn(error)
          })
        }
      } catch (error: unknown) {
        this.ctx.logger.warn('environment-egress: an egress/audit listener threw')
        this.ctx.logger.warn(error)
      }
    }
  }
}

function validateAgentId(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed !== raw) {
    throw new EgressError('`agentId` must be a non-empty string without surrounding whitespace.', 'EGRESS_INPUT_INVALID')
  }
  return trimmed
}

function mergeUnique(base: readonly string[], additions: readonly string[]): readonly string[] {
  const seen = new Set(base)
  const out = [...base]
  for (const item of additions) {
    if (!seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  return Object.freeze(out)
}

/**
 * Resolve a hostname through the operating system resolver, abandoning the wait when `signal` aborts.
 * @param hostname - normalized DNS name to resolve.
 * @param signal - stops waiting for the lookup; `getaddrinfo` itself cannot be cancelled.
 * @returns every resolved IPv4 and IPv6 address.
 */
export async function defaultDnsResolver(hostname: string, signal?: AbortSignal): Promise<readonly string[]> {
  if (signal?.aborted) throw abortError(signal)
  const pending = lookup(hostname, { all: true })
  if (signal === undefined) return (await pending).map(record => record.address)
  // After an abort the race below no longer observes `pending`; its late rejection must not become an unhandled rejection.
  void pending.then(undefined, (error: unknown) => { void error })
  // `getaddrinfo` cannot be cancelled; stop waiting for it as soon as the caller aborts.
  let rejectOnAbort!: (reason: Error) => void
  const aborted = new Promise<never>((_resolve, reject) => { rejectOnAbort = reject })
  const onAbort = (): void => { rejectOnAbort(abortError(signal)) }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return (await Promise.race([pending, aborted])).map(record => record.address)
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/**
 * Git configuration, as a single `GIT_CONFIG_PARAMETERS` environment entry (shell-single-quoted tokens parsed by
 * git's `sq_dequote_to_argv`), that sends `https://<host>/<pathPrefix>` remotes through the gateway route of the
 * matching git service. Using `GIT_CONFIG_PARAMETERS` rather than `GIT_CONFIG_KEY_*` keeps the rewrites intact across
 * `scrubbedParentEnv()`, which strips variables containing `KEY`. The entry holds no credential value. A prefixed
 * service is rewritten only at a path-segment boundary (`<pathPrefix>/` and `<pathPrefix>.git`), so a sibling such
 * as `<pathPrefix>-docs` or `<pathPrefix>anization` keeps its own URL and its public clone does not reach the gateway.
 * @param gitServices - git remotes granted to the environment; ungranted remotes get no entry.
 * @param gatewayUrl - in-container `http://` address of the gateway relay, without a trailing slash.
 * @returns the `GIT_CONFIG_PARAMETERS` entry, or an empty object when no git remote is granted.
 */
export function gitConfigEnv(
  gitServices: readonly GitCredentialServiceSpec[],
  gatewayUrl: string,
): Readonly<Record<string, string>> {
  if (gitServices.length === 0) return {}
  const entries: Array<readonly [key: string, value: string]> = []
  for (const entry of gitServices) {
    const route = `${gatewayUrl}/${entry.name}`
    if (entry.pathPrefix === undefined) {
      entries.push([`url.${route}/.insteadOf`, `https://${entry.host}/`])
      continue
    }
    entries.push(
      [`url.${route}/${entry.pathPrefix}/.insteadOf`, `https://${entry.host}/${entry.pathPrefix}/`],
      [`url.${route}/${entry.pathPrefix}.git.insteadOf`, `https://${entry.host}/${entry.pathPrefix}.git`],
    )
  }
  const parameters = entries
    .map(([key, value]) => quoteGitConfigParameter(`${key}=${value}`))
    .join(' ')
  return { GIT_CONFIG_PARAMETERS: parameters }
}

function quoteGitConfigParameter(parameter: string): string {
  return `'${parameter.replaceAll('\'', '\'\\\'\'')}'`
}

const POSTURE_STRICTNESS: Readonly<Record<EgressPosture, number>> = { balanced: 0, strict: 1, disabled: 2 }

function stricterPosture(left: EgressPosture, right: EgressPosture): EgressPosture {
  return POSTURE_STRICTNESS[right] > POSTURE_STRICTNESS[left] ? right : left
}

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  if (reason instanceof Error) return reason
  const err = new Error('Operation was aborted.')
  err.name = 'AbortError'
  return err
}
