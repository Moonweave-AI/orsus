/**
 * Unified command execution context, branded identities, authority delegation
 * intersection, revocation checks, pre-execute verification, canonical request
 * digests, and structured receipts.
 *
 * This module defines one reusable contract across UI, shortcuts, schedules,
 * agent tools, MCP, channels, and computer-use adapters without introducing a
 * parallel registry or shadow policy engine.
 * @module @moonweaveai/orsus-storage-domain/authority
 */

import { createHash } from 'node:crypto'
import { z } from 'zod'
import { brandNumber, brandString, type Branded, type BrandedNumber } from '@moonweaveai/orsus-brand'
import { assertNever, type JsonValue } from '@moonweaveai/orsus-util-values'

/** Authenticated principal identity (human, agent, or automation); never derived from display names or roles. */
export type PrincipalId = Branded<'PrincipalId'>
/** Organization boundary identifier. */
export type OrgId = Branded<'OrgId'>
/** Workspace/space tenant boundary identifier (matches space-peer-auth's `SpaceId` brand). */
export type SpaceId = Branded<'SpaceId'>
/** Session identity (matches `@moonweaveai/orsus-session/types`'s `SessionId` brand). */
export type SessionId = Branded<'SessionId'>
/** Execution environment identity (matches `@moonweaveai/orsus-experimental-environment`'s `EnvironmentId` brand). */
export type EnvironmentId = Branded<'EnvironmentId'>
/** Individual request correlation identifier. */
export type RequestId = Branded<'RequestId'>
/** Caller-supplied key deduplicating one logical command within a space. */
export type IdempotencyKey = Branded<'IdempotencyKey'>
/** Upstream event or command identity that caused this command. */
export type CausationId = Branded<'CausationId'>
/** Monotonic or versioned policy snapshot identifier evaluated for this command. */
export type PolicyRevision = Branded<'PolicyRevision'>
/** Content digest pinning the exact target state inspected prior to execution. */
export type TargetDigest = Branded<'TargetDigest'>
/** Non-negative safe integer version of the targeted domain resource. */
export type ResourceVersion = BrandedNumber<'ResourceVersion'>
/** Canonical action verb evaluated by policy. */
export type CommandAction = Branded<'CommandAction'>
/** Canonical scope capability atom intersected during delegation. */
export type CommandScope = Branded<'CommandScope'>
/** Strictly positive monotonic generation token fencing lease holders. */
export type FencingToken = BrandedNumber<'FencingToken'>
/** Strictly positive monotonic sequence number ordering long-task transitions. */
export type TaskSeq = BrandedNumber<'TaskSeq'>
/** Unique identity of one acquired lease epoch. */
export type LeaseId = Branded<'LeaseId'>
/** Unique identity of one authority revocation entry. */
export type RevocationId = Branded<'RevocationId'>
/** Unique identity of one transactional outbox event. */
export type OutboxEventId = Branded<'OutboxEventId'>
/** Unique identity of one long-running task tracked by a lease record. */
export type TaskId = Branded<'TaskId'>

/**
 * Validate a non-empty string identifier containing no NUL byte (required for `scopedKey` partitioning).
 * @param value - candidate string identifier.
 * @returns `true` when non-blank and NUL-free.
 */
function isValidOpaqueId(value: string): boolean {
  return value.trim() !== '' && !value.includes('\0')
}

/** Assert an opaque identifier is non-blank and contains no NUL byte, then apply its brand. */
function parseBrandedId<T extends Branded<string>>(value: string, label: string, brand: (v: string) => T): T {
  if (!isValidOpaqueId(value)) {
    throw new AuthorityError('invalid-context', `${label} must be non-empty and contain no NUL byte`)
  }
  return brand(value)
}

/**
 * Admit a validated string as a {@link PrincipalId}.
 * @param value - raw id.
 * @returns branded {@link PrincipalId}.
 */
export const PrincipalId = (value: string): PrincipalId => parseBrandedId(value, 'principalId', brandString<PrincipalId>)
/**
 * Admit a validated string as an {@link OrgId}.
 * @param value - raw id.
 * @returns branded {@link OrgId}.
 */
export const OrgId = (value: string): OrgId => parseBrandedId(value, 'orgId', brandString<OrgId>)
/**
 * Admit a validated string as a {@link SpaceId}.
 * @param value - raw id.
 * @returns branded {@link SpaceId}.
 */
export const SpaceId = (value: string): SpaceId => parseBrandedId(value, 'spaceId', brandString<SpaceId>)
/**
 * Admit a validated string as a {@link SessionId}.
 * @param value - raw id.
 * @returns branded {@link SessionId}.
 */
export const SessionId = (value: string): SessionId => parseBrandedId(value, 'sessionId', brandString<SessionId>)
/**
 * Admit a validated string as an {@link EnvironmentId}.
 * @param value - raw id.
 * @returns branded {@link EnvironmentId}.
 */
export const EnvironmentId = (value: string): EnvironmentId => parseBrandedId(value, 'environmentId', brandString<EnvironmentId>)
/**
 * Admit a validated string as a {@link RequestId}.
 * @param value - raw id.
 * @returns branded {@link RequestId}.
 */
export const RequestId = (value: string): RequestId => parseBrandedId(value, 'requestId', brandString<RequestId>)
/**
 * Admit a validated string as an {@link IdempotencyKey}.
 * @param value - raw id.
 * @returns branded {@link IdempotencyKey}.
 */
export const IdempotencyKey = (value: string): IdempotencyKey => parseBrandedId(value, 'idempotencyKey', brandString<IdempotencyKey>)
/**
 * Admit a validated string as a {@link CausationId}.
 * @param value - raw id.
 * @returns branded {@link CausationId}.
 */
export const CausationId = (value: string): CausationId => parseBrandedId(value, 'causationId', brandString<CausationId>)
/**
 * Admit a validated string as a {@link PolicyRevision}.
 * @param value - raw id.
 * @returns branded {@link PolicyRevision}.
 */
export const PolicyRevision = (value: string): PolicyRevision => parseBrandedId(value, 'policyRevision', brandString<PolicyRevision>)
/**
 * Admit a validated string as a {@link TargetDigest}.
 * @param value - raw id.
 * @returns branded {@link TargetDigest}.
 */
export const TargetDigest = (value: string): TargetDigest => parseBrandedId(value, 'targetDigest', brandString<TargetDigest>)
/**
 * Admit a validated string as a {@link CommandAction}.
 * @param value - raw id.
 * @returns branded {@link CommandAction}.
 */
export const CommandAction = (value: string): CommandAction => parseBrandedId(value, 'action', brandString<CommandAction>)
/**
 * Admit a validated string as a {@link CommandScope}.
 * @param value - raw id.
 * @returns branded {@link CommandScope}.
 */
export const CommandScope = (value: string): CommandScope => parseBrandedId(value, 'scope', brandString<CommandScope>)
/**
 * Admit a validated string as a {@link LeaseId}.
 * @param value - raw id.
 * @returns branded {@link LeaseId}.
 */
export const LeaseId = (value: string): LeaseId => parseBrandedId(value, 'leaseId', brandString<LeaseId>)
/**
 * Admit a validated string as a {@link RevocationId}.
 * @param value - raw id.
 * @returns branded {@link RevocationId}.
 */
export const RevocationId = (value: string): RevocationId => parseBrandedId(value, 'revocationId', brandString<RevocationId>)
/**
 * Admit a validated string as an {@link OutboxEventId}.
 * @param value - raw id.
 * @returns branded {@link OutboxEventId}.
 */
export const OutboxEventId = (value: string): OutboxEventId => parseBrandedId(value, 'outboxEventId', brandString<OutboxEventId>)
/**
 * Admit a validated string as a {@link TaskId}.
 * @param value - raw id.
 * @returns branded {@link TaskId}.
 */
export const TaskId = (value: string): TaskId => parseBrandedId(value, 'taskId', brandString<TaskId>)

/**
 * Admit a non-negative safe integer as a {@link ResourceVersion}.
 * @param value - candidate version integer.
 * @returns branded {@link ResourceVersion}.
 */
export function ResourceVersion(value: number): ResourceVersion {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new AuthorityError('invalid-context', `resourceVersion must be a non-negative safe integer, got ${value}`)
  }
  return brandNumber<ResourceVersion>(value)
}

/**
 * Admit a strictly positive safe integer as a {@link FencingToken}.
 * @param value - candidate generation token integer.
 * @returns branded {@link FencingToken}.
 */
export function FencingToken(value: number): FencingToken {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new AuthorityError('invalid-context', `fencingToken must be a positive safe integer, got ${value}`)
  }
  return brandNumber<FencingToken>(value)
}

/**
 * Admit a strictly positive safe integer as a {@link TaskSeq}.
 * @param value - candidate sequence integer.
 * @returns branded {@link TaskSeq}.
 */
export function TaskSeq(value: number): TaskSeq {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new AuthorityError('invalid-context', `taskSeq must be a positive safe integer, got ${value}`)
  }
  return brandNumber<TaskSeq>(value)
}

/** Closed trust levels classifying command and authority sources. */
export const SOURCE_TRUST_LEVELS = ['verified', 'internal', 'untrusted'] as const
/** Source trust discriminant: `'untrusted'` inputs never authorize actions or delegations. */
export type SourceTrust = (typeof SOURCE_TRUST_LEVELS)[number]
/** Subset of {@link SourceTrust} permitted to carry authority or reconciliation decisions. */
export type AuthoritativeSourceTrust = Exclude<SourceTrust, 'untrusted'>

/** Error codes emitted by authority validation, delegation, revocation, and pre-execute checks. */
export type AuthorityErrorCode =
  | 'invalid-context'
  | 'forbidden-claim'
  | 'untrusted-source'
  | 'scope-mismatch'
  | 'action-denied'
  | 'scope-denied'
  | 'grant-expired'
  | 'policy-revision-drift'
  | 'target-drift'
  | 'resource-version-conflict'
  | 'revoked'
  | 'lease-invalid'
  | 'budget-exceeded'
  | 'deadline-exceeded'
  | 'delegation-empty'
  | 'human-approval-required'
  | 'principal-mismatch'

/** Typed failure raised by authority and pre-execute gates. */
export class AuthorityError extends Error {
  override readonly name = 'AuthorityError'

  /**
   * @param code - stable discriminant identifying the rejected invariant.
   * @param message - human-readable diagnostic explaining the failure.
   * @param options - optional standard error cause.
   */
  constructor(
    readonly code: AuthorityErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
  }
}

/** Keys that represent presentation or untrusted content and must never authorize actions or grants. */
export const AUTHORITY_FORBIDDEN_CLAIM_KEYS = [
  'displayName',
  'display_name',
  'role',
  'roleName',
  'role_name',
  'email',
  'message',
  'messageContent',
  'description',
  'annotation',
  'annotations',
] as const

const FORBIDDEN_CLAIM_SET: ReadonlySet<string> = new Set(AUTHORITY_FORBIDDEN_CLAIM_KEYS)

/**
 * Reject objects carrying display names, role labels, email addresses, message
 * bodies, or tool annotations as authorization input.
 * @param raw - untrusted record received at an authority or delegation boundary.
 * @throws {@link AuthorityError} with code `'forbidden-claim'` when any forbidden key is present.
 */
export function assertNoNonAuthorizingClaims(raw: Readonly<Record<string, unknown>>): void {
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_CLAIM_SET.has(key)) {
      throw new AuthorityError(
        'forbidden-claim',
        `authority claim '${key}' is non-authorizing metadata and cannot authorize actions`,
      )
    }
  }
}

/**
 * Build a strict zod schema for one branded opaque string identifier.
 * @param label - field label included in validation failure messages.
 * @param brand - constructor applying the target nominal string brand.
 * @returns zod schema validating non-blank, NUL-free strings and returning `T`.
 */
function idSchema<T extends Branded<string>>(label: string, brand: (v: string) => T): z.ZodType<T> {
  return z.string()
    .refine(isValidOpaqueId, `${label} must be non-empty and contain no NUL byte`)
    .transform(brand)
}

/** Resource budget attached to an execution context or authority grant (`null` means unbounded). */
export interface ExecutionBudget {
  readonly maxTokens: number | null
  readonly maxWallMs: number | null
  readonly maxActions: number | null
  readonly maxCostUnits: number | null
}

const budgetDimensionSchema = z.number().nonnegative().nullable()

/** Durable zod schema for {@link ExecutionBudget}. */
export const executionBudgetSchema: z.ZodType<ExecutionBudget> = z.object({
  maxTokens: budgetDimensionSchema,
  maxWallMs: budgetDimensionSchema,
  maxActions: budgetDimensionSchema,
  maxCostUnits: budgetDimensionSchema,
})

/**
 * Canonical 17-field execution context required for every authoritative domain command.
 * Every field is explicit; opaque identities are branded and NUL-free.
 */
export interface ExecutionContext {
  readonly actorPrincipalId: PrincipalId
  readonly delegatorPrincipalId: PrincipalId | null
  readonly onBehalfOfPrincipalId: PrincipalId | null
  readonly orgId: OrgId
  readonly spaceId: SpaceId
  readonly sessionId: SessionId
  readonly resourceVersion: ResourceVersion
  readonly action: CommandAction
  readonly scope: readonly CommandScope[]
  readonly sourceTrust: SourceTrust
  readonly environmentId: EnvironmentId
  readonly requestId: RequestId
  readonly idempotencyKey: IdempotencyKey
  readonly causationId: CausationId
  readonly policyRevision: PolicyRevision
  readonly budget: ExecutionBudget
  readonly deadline: number
}

/** Zod schema admitting non-negative safe integers. */
const nonNegativeSafeInt = z.number().int().nonnegative().refine(Number.isSafeInteger, 'must be a safe integer')
/** Zod schema admitting strictly positive safe integers. */
const positiveSafeInt = z.number().int().positive().refine(Number.isSafeInteger, 'must be a safe integer')

/** Durable zod schema validating all 17 required fields of {@link ExecutionContext}. */
export const executionContextSchema: z.ZodType<ExecutionContext> = z.object({
  actorPrincipalId: idSchema('actorPrincipalId', brandString<PrincipalId>),
  delegatorPrincipalId: idSchema('delegatorPrincipalId', brandString<PrincipalId>).nullable(),
  onBehalfOfPrincipalId: idSchema('onBehalfOfPrincipalId', brandString<PrincipalId>).nullable(),
  orgId: idSchema('orgId', brandString<OrgId>),
  spaceId: idSchema('spaceId', brandString<SpaceId>),
  sessionId: idSchema('sessionId', brandString<SessionId>),
  resourceVersion: nonNegativeSafeInt.transform(brandNumber<ResourceVersion>),
  action: idSchema('action', brandString<CommandAction>),
  scope: z.array(idSchema('scope', brandString<CommandScope>)),
  sourceTrust: z.enum(SOURCE_TRUST_LEVELS),
  environmentId: idSchema('environmentId', brandString<EnvironmentId>),
  requestId: idSchema('requestId', brandString<RequestId>),
  idempotencyKey: idSchema('idempotencyKey', brandString<IdempotencyKey>),
  causationId: idSchema('causationId', brandString<CausationId>),
  policyRevision: idSchema('policyRevision', brandString<PolicyRevision>),
  budget: executionBudgetSchema,
  deadline: nonNegativeSafeInt,
}).strict()

/**
 * Parse and validate an untrusted execution context at a wire, queue, or durable boundary.
 * Rejects missing fields, unknown/forbidden claim keys, NUL bytes, and invalid budgets/deadlines.
 * @param raw - untrusted candidate execution context.
 * @returns validated {@link ExecutionContext}.
 */
export function parseExecutionContext(raw: unknown): ExecutionContext {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    assertNoNonAuthorizingClaims(raw as Record<string, unknown>)
  }
  const parsed = executionContextSchema.safeParse(raw)
  if (!parsed.success) {
    throw new AuthorityError('invalid-context', `invalid execution context: ${parsed.error.message}`, {
      cause: parsed.error,
    })
  }
  return parsed.data
}

/**
 * Test whether a source trust level may authorize actions or reconciliations.
 * @param trust - trust level attached to the input source.
 * @returns `true` only for `'verified'` or `'internal'`.
 */
export function isAuthorizedSourceTrust(trust: SourceTrust): trust is AuthoritativeSourceTrust {
  switch (trust) {
    case 'verified':
    case 'internal':
      return true
    case 'untrusted':
      return false
    default:
      return assertNever(trust, 'isAuthorizedSourceTrust')
  }
}

/**
 * Enforce that an execution context is authorized and has not passed its deadline.
 * @param ctx - execution context to check.
 * @param nowMs - caller-supplied current epoch milliseconds.
 * @throws {@link AuthorityError} on untrusted source or exceeded deadline.
 */
export function assertAuthoritativeContext(ctx: ExecutionContext, nowMs: number): void {
  if (!isAuthorizedSourceTrust(ctx.sourceTrust)) {
    throw new AuthorityError('untrusted-source', `sourceTrust '${ctx.sourceTrust}' cannot authorize command '${ctx.action}'`)
  }
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
    throw new AuthorityError('invalid-context', `nowMs must be a non-negative safe integer, got ${nowMs}`)
  }
  if (nowMs > ctx.deadline) {
    throw new AuthorityError('deadline-exceeded', `command '${ctx.action}' missed deadline ${ctx.deadline} (now=${nowMs})`)
  }
}

/** Scoped, expiring authority grant evaluated before execution and intersected on delegation. */
export interface AuthorityGrant {
  readonly principalId: PrincipalId
  readonly orgId: OrgId
  readonly spaceId: SpaceId
  readonly actions: readonly CommandAction[]
  readonly scopes: readonly CommandScope[]
  readonly budget: ExecutionBudget
  readonly expiresAt: number
  readonly policyRevision: PolicyRevision
  readonly sourceTrust: AuthoritativeSourceTrust
  readonly humanApproved: boolean
}

/** Durable zod schema for {@link AuthorityGrant}; rejects `'untrusted'` sources and extra claim keys. */
export const authorityGrantSchema: z.ZodType<AuthorityGrant> = z.object({
  principalId: idSchema('principalId', brandString<PrincipalId>),
  orgId: idSchema('orgId', brandString<OrgId>),
  spaceId: idSchema('spaceId', brandString<SpaceId>),
  actions: z.array(idSchema('action', brandString<CommandAction>)),
  scopes: z.array(idSchema('scope', brandString<CommandScope>)),
  budget: executionBudgetSchema,
  expiresAt: nonNegativeSafeInt,
  policyRevision: idSchema('policyRevision', brandString<PolicyRevision>),
  sourceTrust: z.enum(['verified', 'internal']),
  humanApproved: z.boolean(),
}).strict()

/**
 * Validate an untrusted authority grant payload, explicitly rejecting display names,
 * role names, emails, message bodies, annotations, or `'untrusted'` sources.
 * @param raw - untrusted candidate grant record.
 * @returns validated {@link AuthorityGrant}.
 */
export function parseAuthorityGrant(raw: unknown): AuthorityGrant {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    assertNoNonAuthorizingClaims(raw as Record<string, unknown>)
    const candidate = raw as Record<string, unknown>
    if (candidate['sourceTrust'] === 'untrusted') {
      throw new AuthorityError('untrusted-source', 'untrusted sources cannot hold or issue authority grants')
    }
  }
  const parsed = authorityGrantSchema.safeParse(raw)
  if (!parsed.success) {
    throw new AuthorityError('invalid-context', `invalid authority grant: ${parsed.error.message}`, {
      cause: parsed.error,
    })
  }
  return parsed.data
}

/** Compute the stricter bound across two nullable budget dimensions. */
function intersectBudgetDimension(parent: number | null, child: number | null): number | null {
  if (parent === null) return child
  if (child === null) return parent
  return Math.min(parent, child)
}

/** Test whether `requested` stays within `allowed` for one budget dimension. */
function budgetWithinLimit(requested: number | null, allowed: number | null): boolean {
  if (allowed === null) return true
  if (requested === null) return false
  return requested <= allowed
}

/**
 * Intersect a parent authority grant with a delegated child grant.
 * Child grants can only narrow actions, scopes, budget, expiry, and human approval;
 * cross-org, cross-space, expired, mismatched-policy, or empty delegations fail closed.
 * @param parent - delegating principal's active authority grant.
 * @param child - requested delegated grant for the downstream principal.
 * @param nowMs - caller-supplied current epoch milliseconds.
 * @returns narrowed {@link AuthorityGrant} bound to `child.principalId`.
 */
export function intersectAuthority(parent: AuthorityGrant, child: AuthorityGrant, nowMs: number): AuthorityGrant {
  if (!isAuthorizedSourceTrust(parent.sourceTrust) || !isAuthorizedSourceTrust(child.sourceTrust)) {
    throw new AuthorityError('untrusted-source', 'delegation requires verified or internal grants on both sides')
  }
  if (parent.orgId !== child.orgId || parent.spaceId !== child.spaceId) {
    throw new AuthorityError('scope-mismatch', 'delegation cannot cross org or space boundaries')
  }
  if (parent.policyRevision !== child.policyRevision) {
    throw new AuthorityError(
      'policy-revision-drift',
      `delegation policyRevision mismatch: parent=${parent.policyRevision}, child=${child.policyRevision}`,
    )
  }
  const expiresAt = Math.min(parent.expiresAt, child.expiresAt)
  if (expiresAt <= nowMs) {
    throw new AuthorityError('grant-expired', `delegated grant expired at ${expiresAt} (now=${nowMs})`)
  }
  const parentActions = new Set(parent.actions)
  const actions = [...new Set(child.actions.filter(action => parentActions.has(action)))]
  if (actions.length === 0) {
    throw new AuthorityError('delegation-empty', 'delegated authority intersection left zero permitted actions')
  }
  const parentScopes = new Set(parent.scopes)
  const scopes = [...new Set(child.scopes.filter(scope => parentScopes.has(scope)))]
  const effectiveTrust: AuthoritativeSourceTrust =
    parent.sourceTrust === 'verified' && child.sourceTrust === 'verified' ? 'verified' : 'internal'
  return {
    principalId: child.principalId,
    orgId: parent.orgId,
    spaceId: parent.spaceId,
    actions,
    scopes,
    budget: {
      maxTokens: intersectBudgetDimension(parent.budget.maxTokens, child.budget.maxTokens),
      maxWallMs: intersectBudgetDimension(parent.budget.maxWallMs, child.budget.maxWallMs),
      maxActions: intersectBudgetDimension(parent.budget.maxActions, child.budget.maxActions),
      maxCostUnits: intersectBudgetDimension(parent.budget.maxCostUnits, child.budget.maxCostUnits),
    },
    expiresAt,
    policyRevision: parent.policyRevision,
    sourceTrust: effectiveTrust,
    humanApproved: parent.humanApproved && child.humanApproved,
  }
}

/** Durable revocation entry invalidating a principal, session, lease, or scope within a space. */
export interface RevocationRecord {
  readonly revocationId: RevocationId
  readonly orgId: OrgId
  readonly spaceId: SpaceId
  readonly principalId: PrincipalId | null
  readonly sessionId: SessionId | null
  readonly leaseId: LeaseId | null
  readonly scope: CommandScope | null
  readonly revokedAt: number
  readonly reason: string
  readonly policyRevision: PolicyRevision
}

/** Durable zod schema for {@link RevocationRecord}; requires at least one revocation target. */
export const revocationRecordSchema: z.ZodType<RevocationRecord> = z.object({
  revocationId: idSchema('revocationId', brandString<RevocationId>),
  orgId: idSchema('orgId', brandString<OrgId>),
  spaceId: idSchema('spaceId', brandString<SpaceId>),
  principalId: idSchema('principalId', brandString<PrincipalId>).nullable(),
  sessionId: idSchema('sessionId', brandString<SessionId>).nullable(),
  leaseId: idSchema('leaseId', brandString<LeaseId>).nullable(),
  scope: idSchema('scope', brandString<CommandScope>).nullable(),
  revokedAt: nonNegativeSafeInt,
  reason: z.string().min(1),
  policyRevision: idSchema('policyRevision', brandString<PolicyRevision>),
}).refine(
  record => record.principalId !== null
    || record.sessionId !== null
    || record.leaseId !== null
    || record.scope !== null,
  'revocation must target at least one of principalId, sessionId, leaseId, or scope',
)

/**
 * Find the first active revocation blocking `ctx` (including delegator, on-behalf-of principal,
 * optional grant holder, session, optional lease, or any requested scope).
 * @param ctx - command execution context.
 * @param revocations - active revocation records visible in `ctx.spaceId`.
 * @param leaseId - optional active lease attached to the command.
 * @param grantPrincipalId - optional principal owning the presented authority grant.
 * @returns matching {@link RevocationRecord}, or `undefined` when unrevoked.
 */
export function findMatchingRevocation(
  ctx: ExecutionContext,
  revocations: Iterable<RevocationRecord>,
  leaseId?: LeaseId,
  grantPrincipalId?: PrincipalId,
): RevocationRecord | undefined {
  const requestedScopes = new Set(ctx.scope)
  for (const record of revocations) {
    if (record.orgId !== ctx.orgId || record.spaceId !== ctx.spaceId) continue
    if (record.principalId !== null && (
      record.principalId === ctx.actorPrincipalId
      || record.principalId === ctx.delegatorPrincipalId
      || record.principalId === ctx.onBehalfOfPrincipalId
      || (grantPrincipalId !== undefined && record.principalId === grantPrincipalId)
    )) return record
    if (record.sessionId !== null && record.sessionId === ctx.sessionId) return record
    if (record.leaseId !== null && leaseId !== undefined && record.leaseId === leaseId) return record
    if (record.scope !== null && requestedScopes.has(record.scope)) return record
  }
  return undefined
}

/** Expected preconditions captured when policy and approval evaluated a command. */
export interface ExpectedExecutionGate {
  readonly targetDigest: TargetDigest
  readonly policyRevision: PolicyRevision
  readonly resourceVersion: ResourceVersion
  readonly leaseId?: LeaseId | undefined
  readonly fencingToken?: FencingToken | undefined
  /** When `true`, {@link verifyPreExecute} requires `activeGrant.humanApproved === true`. */
  readonly requireHumanApproval?: boolean | undefined
  readonly activeGrant: AuthorityGrant
}

/** Live authoritative state re-checked immediately before executing a domain write. */
export interface PreExecuteSnapshot {
  readonly targetDigest: TargetDigest
  readonly policyRevision: PolicyRevision
  readonly resourceVersion: ResourceVersion
  readonly lease?: {
    readonly leaseId: LeaseId
    readonly fencingToken: FencingToken
    readonly expiresAt: number
  } | undefined
  readonly revocations: readonly RevocationRecord[]
  readonly nowMs: number
}

/** Closed result of the pre-execute verification gate (step 6 of the execution chain). */
export type PreExecuteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: AuthorityErrorCode; readonly message: string }

/**
 * Re-check source trust, deadline, grant scope/actions/budget/expiry, target digest,
 * policy revision, resource version, active revocations, and lease fencing immediately
 * before executing a domain write. Fails closed on any drift or revocation.
 * @param ctx - command execution context.
 * @param expected - conditions pinned at policy/approval time.
 * @param snapshot - authoritative state observed at execute time.
 * @returns `{ ok: true }` or a typed failure result.
 */
export function verifyPreExecute(
  ctx: ExecutionContext,
  expected: ExpectedExecutionGate,
  snapshot: PreExecuteSnapshot,
): PreExecuteResult {
  if (!isAuthorizedSourceTrust(ctx.sourceTrust)) {
    return { ok: false, code: 'untrusted-source', message: `sourceTrust '${ctx.sourceTrust}' cannot execute commands` }
  }
  if (!isAuthorizedSourceTrust(expected.activeGrant.sourceTrust)) {
    return { ok: false, code: 'untrusted-source', message: 'active grant sourceTrust is not authoritative' }
  }
  if (snapshot.nowMs > ctx.deadline) {
    return { ok: false, code: 'deadline-exceeded', message: `deadline ${ctx.deadline} exceeded at ${snapshot.nowMs}` }
  }
  if (expected.activeGrant.expiresAt <= snapshot.nowMs) {
    return { ok: false, code: 'grant-expired', message: `grant expired at ${expected.activeGrant.expiresAt}` }
  }
  if (expected.requireHumanApproval === true && !expected.activeGrant.humanApproved) {
    return {
      ok: false,
      code: 'human-approval-required',
      message: `action '${ctx.action}' requires confirmed human approval on the active grant`,
    }
  }
  if (expected.activeGrant.principalId !== ctx.actorPrincipalId) {
    return {
      ok: false,
      code: 'principal-mismatch',
      message: `active grant principal '${expected.activeGrant.principalId}' does not match actor '${ctx.actorPrincipalId}'`,
    }
  }
  if (expected.activeGrant.orgId !== ctx.orgId || expected.activeGrant.spaceId !== ctx.spaceId) {
    return { ok: false, code: 'scope-mismatch', message: 'active grant org/space does not match execution context' }
  }
  if (!expected.activeGrant.actions.includes(ctx.action)) {
    return { ok: false, code: 'action-denied', message: `action '${ctx.action}' is not permitted by active grant` }
  }
  const allowedScopes = new Set(expected.activeGrant.scopes)
  for (const scope of ctx.scope) {
    if (!allowedScopes.has(scope)) {
      return { ok: false, code: 'scope-denied', message: `scope '${scope}' is not permitted by active grant` }
    }
  }
  if (!budgetWithinLimit(ctx.budget.maxTokens, expected.activeGrant.budget.maxTokens)
    || !budgetWithinLimit(ctx.budget.maxWallMs, expected.activeGrant.budget.maxWallMs)
    || !budgetWithinLimit(ctx.budget.maxActions, expected.activeGrant.budget.maxActions)
    || !budgetWithinLimit(ctx.budget.maxCostUnits, expected.activeGrant.budget.maxCostUnits)) {
    return { ok: false, code: 'budget-exceeded', message: 'requested execution budget exceeds active grant' }
  }
  if (snapshot.targetDigest !== expected.targetDigest) {
    return { ok: false, code: 'target-drift', message: `target digest drifted (${expected.targetDigest} -> ${snapshot.targetDigest})` }
  }
  if (snapshot.policyRevision !== expected.policyRevision
    || snapshot.policyRevision !== ctx.policyRevision
    || snapshot.policyRevision !== expected.activeGrant.policyRevision) {
    return { ok: false, code: 'policy-revision-drift', message: `policy revision drifted to '${snapshot.policyRevision}'` }
  }
  if (snapshot.resourceVersion !== expected.resourceVersion || snapshot.resourceVersion !== ctx.resourceVersion) {
    return {
      ok: false,
      code: 'resource-version-conflict',
      message: `resource version drifted (${expected.resourceVersion} -> ${snapshot.resourceVersion})`,
    }
  }
  const revocation = findMatchingRevocation(
    ctx,
    snapshot.revocations,
    expected.leaseId ?? snapshot.lease?.leaseId,
    expected.activeGrant.principalId,
  )
  if (revocation !== undefined) {
    return { ok: false, code: 'revoked', message: `revoked by '${revocation.revocationId}': ${revocation.reason}` }
  }
  if (expected.leaseId !== undefined || expected.fencingToken !== undefined) {
    if (snapshot.lease === undefined) {
      return { ok: false, code: 'lease-invalid', message: 'required task lease is absent' }
    }
    if (expected.leaseId !== undefined && snapshot.lease.leaseId !== expected.leaseId) {
      return { ok: false, code: 'lease-invalid', message: `leaseId mismatch (${expected.leaseId} !== ${snapshot.lease.leaseId})` }
    }
    if (expected.fencingToken !== undefined && snapshot.lease.fencingToken !== expected.fencingToken) {
      return {
        ok: false,
        code: 'lease-invalid',
        message: `stale fencing token (${expected.fencingToken} !== ${snapshot.lease.fencingToken})`,
      }
    }
    if (snapshot.lease.expiresAt <= snapshot.nowMs) {
      return { ok: false, code: 'lease-invalid', message: `lease '${snapshot.lease.leaseId}' expired at ${snapshot.lease.expiresAt}` }
    }
  }
  return { ok: true }
}

/** Applied receipt committed atomically with domain state and outbox events. */
export interface AppliedCommandReceipt {
  readonly status: 'applied'
  readonly applied: true
  readonly idempotencyKey: IdempotencyKey
  readonly requestDigest: string
  readonly resourceVersion: ResourceVersion
  readonly outboxEventIds: readonly OutboxEventId[]
  readonly result: JsonValue
  readonly replayed: boolean
  readonly completedAt: number
}

/** Rejected receipt confirming no authoritative mutation occurred. */
export interface RejectedCommandReceipt {
  readonly status: 'rejected'
  readonly applied: false
  readonly idempotencyKey: IdempotencyKey
  readonly code: string
  readonly message: string
  readonly replayed: boolean
  readonly completedAt: number
}

/** Ambiguous external outcome requiring explicit reconciliation before any retry. */
export interface UnknownOutcomeCommandReceipt {
  readonly status: 'external_outcome_unknown'
  readonly applied: 'unknown'
  readonly idempotencyKey: IdempotencyKey
  readonly requestDigest: string
  readonly outboxEventIds: readonly OutboxEventId[]
  readonly reason: string
  readonly reconciliationRequired: true
  readonly replayed: boolean
  readonly completedAt: number
}

/** Closed structured command receipt (step 10 of the execution chain). */
export type CommandReceipt =
  | AppliedCommandReceipt
  | RejectedCommandReceipt
  | UnknownOutcomeCommandReceipt

/** Durable zod schema for {@link CommandReceipt}. */
export const commandReceiptSchema: z.ZodType<CommandReceipt> = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('applied'),
    applied: z.literal(true),
    idempotencyKey: idSchema('idempotencyKey', brandString<IdempotencyKey>),
    requestDigest: z.string().min(1),
    resourceVersion: nonNegativeSafeInt.transform(brandNumber<ResourceVersion>),
    outboxEventIds: z.array(idSchema('outboxEventId', brandString<OutboxEventId>)),
    result: z.json(),
    replayed: z.boolean(),
    completedAt: nonNegativeSafeInt,
  }),
  z.object({
    status: z.literal('rejected'),
    applied: z.literal(false),
    idempotencyKey: idSchema('idempotencyKey', brandString<IdempotencyKey>),
    code: z.string().min(1),
    message: z.string().min(1),
    replayed: z.boolean(),
    completedAt: nonNegativeSafeInt,
  }),
  z.object({
    status: z.literal('external_outcome_unknown'),
    applied: z.literal('unknown'),
    idempotencyKey: idSchema('idempotencyKey', brandString<IdempotencyKey>),
    requestDigest: z.string().min(1),
    outboxEventIds: z.array(idSchema('outboxEventId', brandString<OutboxEventId>)),
    reason: z.string().min(1),
    reconciliationRequired: z.literal(true),
    replayed: z.boolean(),
    completedAt: nonNegativeSafeInt,
  }),
])

/**
 * Serialize a lossless JSON value deterministically with sorted object keys so
 * semantically identical payloads always produce identical idempotency digests.
 * @param value - JSON-compatible value to canonicalize.
 * @returns canonical JSON string.
 */
export function canonicalJson(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  const entries = Object.keys(value)
    .sort()
    .map(key => `${JSON.stringify(key)}:${canonicalJson(value[key] ?? null)}`)
  return `{${entries.join(',')}}`
}

/**
 * Compute a SHA-256 hex digest over the canonical representation of an action
 * and its JSON payload for idempotency conflict detection and target pinning.
 * @param action - canonical command action verb.
 * @param payload - JSON-compatible command payload.
 * @returns lowercase 64-character SHA-256 hex digest.
 */
export function computeRequestDigest(action: CommandAction, payload: JsonValue): string {
  const hash = createHash('sha256')
  hash.update(canonicalJson({ action, payload }))
  return hash.digest('hex')
}

export { positiveSafeInt, nonNegativeSafeInt, idSchema }
