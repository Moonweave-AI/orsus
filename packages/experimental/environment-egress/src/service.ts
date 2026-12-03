/**
 * Implementation of `ctx.egress` (`EgressService`): durable per-environment policies,
 * taint state, per-environment credential gateway, non-intercepting SNI/CONNECT forward
 * proxy, DNS policy forwarder, and contained audit stream.
 * @module @moonweaveai/dsh-experimental-environment-egress/service
 */

import { lookup } from 'node:dns/promises'
import type { Context } from '@moonweaveai/cordis'
import type { CredentialProvider, CredentialUsage } from '@moonweaveai/dsh-credentials'
import type { EgressPosture, EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { startDnsForwarder, type DnsForwarderHandle } from './dns.ts'
import { EgressError } from './errors.ts'
import { startForwardProxy, type ForwardProxyHandle } from './forward-proxy.ts'
import { startGatewayServer, type GatewayServerHandle } from './gateway.ts'
import { evaluateEgressDomain, isValidServiceName, normalizeDomainList, resolvePolicyRequest } from './policy.ts'
import type { EgressPolicyDomain } from './schema.ts'
import type {
  DnsForwarderEndpointInfo,
  DnsResolver,
  EgressAttachRequest,
  EgressAttachment,
  EgressAuditEvent,
  EgressAuditFilter,
  EgressDecision,
  EgressPolicyRecord,
  EgressPolicyRequest,
  EgressPolicyWidening,
  EgressService,
  EgressSpec,
  EvaluateDomainOptions,
  ForwardProxyEndpointInfo,
  GatewayEndpointInfo,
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
  /** Host credential service resolved per gateway request. */
  readonly credentials: CredentialProvider
  /** Validated deployment settings. */
  readonly spec: EgressSpec
  /** Clock owning audit and policy timestamps. */
  readonly clock: Clock
  /** Optional Host-only CA PEM certificates trusted when the gateway dials configured HTTPS upstreams. */
  readonly upstreamCaPems?: readonly string[] | undefined
  /** Optional custom upstream TCP dialer for loopback tests. */
  readonly dialUpstream?: UpstreamDialer | undefined
  /** Optional custom DNS resolver for loopback tests. */
  readonly dnsResolver?: DnsResolver | undefined
}

interface ActiveAttachment {
  readonly environmentId: EnvironmentId
  readonly gateway: GatewayServerHandle
  readonly forwardProxy: ForwardProxyHandle
  readonly dnsForwarder: DnsForwarderHandle | undefined
  readonly release: () => Promise<void>
}

/** Provider of `ctx.egress`: owns per-environment egress listeners, policies, taint state, and audit records. */
export class EgressServiceImpl implements EgressService {
  private readonly ctx: Context
  private readonly domain: EgressPolicyDomain
  private readonly credentials: CredentialProvider
  private readonly spec: EgressSpec
  private readonly clock: Clock
  private readonly upstreamCaPems: readonly string[] | undefined
  private readonly dialUpstream: UpstreamDialer | undefined
  private readonly dnsResolver: DnsResolver

  private readonly policies = new Map<string, EgressPolicyRecord>()
  private readonly taintedEnvironments = new Set<string>()
  private readonly attachments = new Map<string, ActiveAttachment>()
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
    this.domain = options.domain
    this.credentials = options.credentials
    this.spec = options.spec
    this.clock = options.clock
    this.upstreamCaPems = options.upstreamCaPems
    this.dialUpstream = options.dialUpstream
    this.dnsResolver = options.dnsResolver ?? defaultDnsResolver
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

  /** @inheritdoc */
  setTainted(environmentId: EnvironmentId, tainted: boolean, reason?: string): void {
    this.assertOpen()
    if (tainted) this.taintedEnvironments.add(environmentId)
    else this.taintedEnvironments.delete(environmentId)

    const policy = this.readPolicyOrDefault(environmentId)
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

  /** @inheritdoc */
  isTainted(environmentId: EnvironmentId): boolean {
    return this.taintedEnvironments.has(environmentId)
  }

  /** @inheritdoc */
  evaluateDomain(environmentId: EnvironmentId, host: string, options?: EvaluateDomainOptions): EgressDecision {
    const policy = this.readPolicyOrDefault(environmentId)
    const tainted = this.taintedEnvironments.has(environmentId)
    return evaluateEgressDomain(host, this.spec, policy, tainted, options)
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

    return await this.dnsResolver(decision.host, signal)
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

    const resolvedAgentId = this.resolveAgentId(request)
    if (!this.policies.has(request.environmentId)) {
      await this.setPolicy(request.environmentId, {
        agentId: resolvedAgentId,
        posture: request.policy.posture,
        allow: request.policy.allow,
        deny: request.policy.deny,
      })
    } else if (request.agentId !== undefined) {
      const existing = this.policies.get(request.environmentId)
      if (existing !== undefined && existing.agentId !== resolvedAgentId) {
        await this.setPolicy(request.environmentId, {
          agentId: resolvedAgentId,
          posture: existing.posture,
          allow: existing.allow,
          deny: existing.deny,
          allowedWriteDomains: existing.allowedWriteDomains,
          grantedServices: existing.grantedServices,
        })
      }
    }

    const previous = this.attachments.get(request.environmentId)
    if (previous !== undefined) {
      await previous.release()
    }
    if (signal?.aborted) throw abortError(signal)
    this.assertOpen()

    let gateway: GatewayServerHandle | undefined
    let forwardProxy: ForwardProxyHandle | undefined
    let dnsForwarder: DnsForwarderHandle | undefined

    try {
      gateway = await startGatewayServer({
        environmentId: request.environmentId,
        spec: this.spec,
        credentials: this.credentials,
        readPolicy: () => this.readPolicyOrDefault(request.environmentId),
        isTainted: () => this.taintedEnvironments.has(request.environmentId),
        recordAudit: (event) => { this.recordAudit(event) },
        upstreamCaPems: this.upstreamCaPems,
        dialUpstream: this.dialUpstream,
      })
      if (signal?.aborted) throw abortError(signal)

      forwardProxy = await startForwardProxy({
        environmentId: request.environmentId,
        spec: this.spec,
        readAgentId: () => this.readPolicyOrDefault(request.environmentId).agentId,
        evaluateDomain: (host, opts) => this.evaluateDomain(request.environmentId, host, opts),
        recordAudit: (event) => { this.recordAudit(event) },
        dialUpstream: this.dialUpstream,
      })
      if (signal?.aborted) throw abortError(signal)

      if (this.spec.dnsForwarderEnabled) {
        dnsForwarder = await startDnsForwarder({
          bindHost: this.spec.dnsBindHost,
          bindPort: this.spec.dnsBindPort,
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
      throw error
    }

    let releasePromise: Promise<void> | undefined
    const active: ActiveAttachment = {
      environmentId: request.environmentId,
      gateway,
      forwardProxy,
      dnsForwarder,
      release: (): Promise<void> => {
        if (releasePromise !== undefined) return releasePromise
        releasePromise = (async () => {
          if (this.attachments.get(request.environmentId) === active) {
            this.attachments.delete(request.environmentId)
          }
          await Promise.allSettled([
            dnsForwarder?.close(),
            forwardProxy.close(),
            gateway.close(),
          ])
        })()
        return releasePromise
      },
    }

    if (this.disposed) {
      await active.release()
      throw this.closedError()
    }
    this.attachments.set(request.environmentId, active)

    const gatewayTcpPort = gateway.endpoint.tcpUrl !== undefined ? new URL(gateway.endpoint.tcpUrl).port : ''
    const gatewayUrl = gatewayTcpPort !== '' && gatewayTcpPort !== '80'
      ? `http://${this.spec.gatewayHostname}:${gatewayTcpPort}`
      : `http://${this.spec.gatewayHostname}`

    // Container environment variables contain ONLY in-container paths, proxy addresses, and service hostnames —
    // never credential values and never Host filesystem paths.
    const env: Record<string, string> = {
      CANTILUNE_GATEWAY_SOCKET: this.spec.containerSocketPath,
      CANTILUNE_GATEWAY_URL: gatewayUrl,
      HTTP_PROXY: forwardProxy.endpoint.url,
      HTTPS_PROXY: forwardProxy.endpoint.url,
      NO_PROXY: `localhost,127.0.0.1,${this.spec.gatewayHostname}`,
      GIT_CREDENTIAL_HELPER: this.spec.gitCredentialHelperPath,
    }
    if (dnsForwarder !== undefined) {
      env.CANTILUNE_DNS_SERVER = `${dnsForwarder.endpoint.host}:${dnsForwarder.endpoint.port}`
    }

    return {
      env: Object.freeze(env),
      extraHosts: Object.freeze([`${this.spec.gatewayHostname}:${this.spec.gatewayAdvertiseIp}`]),
      mounts: Object.freeze([
        {
          source: gateway.endpoint.socketPath,
          target: this.spec.containerSocketPath,
          readOnly: false,
        },
      ]),
      release: active.release,
    }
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
    const active = [...this.attachments.values()]
    this.attachments.clear()
    await Promise.allSettled(active.map(item => item.release()))
    await Promise.allSettled([...this.writeLocks.values()])
    this.auditListeners.clear()
    this.taintedEnvironments.clear()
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
    if (envRecord !== undefined) return envRecord.owner.id
    return String(request.environmentId)
  }

  private readPolicyOrDefault(environmentId: EnvironmentId): EgressPolicyRecord {
    const existing = this.policies.get(environmentId)
    if (existing !== undefined) return existing
    return {
      environmentId,
      agentId: String(environmentId),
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

async function defaultDnsResolver(hostname: string, signal?: AbortSignal): Promise<readonly string[]> {
  if (signal?.aborted) throw abortError(signal)
  const records = await lookup(hostname, { all: true })
  return records.map(record => record.address)
}

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  if (reason instanceof Error) return reason
  const err = new Error('Operation was aborted.')
  err.name = 'AbortError'
  return err
}
