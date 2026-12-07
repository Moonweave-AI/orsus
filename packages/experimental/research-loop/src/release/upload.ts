/**
 * Gated release upload engine for `arxiv`, `github`, `huggingface`, `openreview`, and `zenodo`.
 * Enforces two hard security invariants before any upload transport runs:
 * 1. Explicit human `publish`-class approval bound to the exact campaign, target, and package digest (`RESEARCH_LOOP_PUBLISH_UNAPPROVED`).
 * 2. Owner-granted credential resolved strictly via `ctx.credentials` or an injected credential port,
 *    refusing ambient environment secrets (`RESEARCH_LOOP_CREDENTIAL_DENIED`).
 * @module @moonweaveai/cantilune-experimental-research-loop/release/upload
 */

import {
  credentialRef,
  isCredentialRefName,
  parseCredentialKey,
  type CredentialProvider,
} from '@moonweaveai/cantilune-credentials'
import type { MemberRef } from '@moonweaveai/cantilune-experimental-resident/types'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { ResearchLoopError } from '../errors.ts'
import { isValidRegistryId, type CampaignId, type CampaignNodeId, type ReleaseUploadTarget } from '../ids.ts'

/** Credential source layer names representing ambient environment variables that release uploads MUST refuse. */
const AMBIENT_CREDENTIAL_SOURCES = new Set(['env', 'project-env', 'user-env', 'ambient', 'process-env'])

/** Explicit human approval record required before uploading any release package. */
export interface PublishApprovalRecord {
  /** Unique approval identifier (for example a settled human-inbox item or autonomy approval id). */
  readonly approvalId: string
  /** Action class approved; release uploads accept ONLY `'publish'`. */
  readonly actionClass: 'publish'
  /** Human principal who granted the publish approval; non-human principals are strictly refused. */
  readonly approvedBy: MemberRef
  /** Campaign id this approval covers. */
  readonly campaignId: CampaignId
  /** Exact upload target this approval authorizes. */
  readonly target: ReleaseUploadTarget
  /** Exact SHA-256 package digest this approval authorizes (prevents post-approval tampering). */
  readonly packageDigest: string
  /** Epoch milliseconds when the human approved publication. */
  readonly approvedAt: number
  /** Optional expiry epoch milliseconds; expired approvals are refused. */
  readonly expiresAt?: number | undefined
  /** Non-empty verification token issued when the human approved the publish action. */
  readonly token: string
}

/** Owner-issued grant naming the credential authorized for one or more release upload targets. */
export interface ReleaseCredentialGrant {
  /** Credential reference (`CredentialRef`) or plugin record key (`CredentialKey`, `<scope>/<id>`). */
  readonly credentialId: string
  /** Human owner who explicitly granted this credential for release uploads. */
  readonly grantedBy: MemberRef
  /** Upload targets this credential grant authorizes. */
  readonly allowedTargets: readonly ReleaseUploadTarget[]
  /** Optional expiry epoch milliseconds; expired grants are refused. */
  readonly expiresAt?: number | undefined
}

/** Resolved credential material passed to {@link ReleaseUploaderPort.upload} (never persisted or logged). */
export interface ResolvedUploadCredential {
  /** Credential reference or key identifier. */
  readonly credentialId: string
  /** Non-empty secret token resolved from the owner-granted credential store. */
  readonly secret: string
  /** Credential store source layer (ambient environment layers are strictly refused). */
  readonly source: string
}

/** Optional port verifying {@link PublishApprovalRecord} authenticity beyond structural checks. */
export interface PublishApprovalVerifierPort {
  /**
   * Verify that a human `publish` approval record is authentic and active for the requested upload.
   * @param request - approval record, campaign, target, package digest, and current epoch ms.
   * @returns `true` when valid, or `false` to refuse with `RESEARCH_LOOP_PUBLISH_UNAPPROVED`.
   */
  verifyApproval(request: {
    readonly approval: PublishApprovalRecord
    readonly campaignId: CampaignId
    readonly target: ReleaseUploadTarget
    readonly packageDigest: string
    readonly nowMs: number
  }): Promise<boolean>
}

/** Injectable port resolving owner-granted release upload credentials without reading ambient env secrets. */
export interface ReleaseCredentialPort {
  /**
   * Resolve an owner-granted credential for `target`. Must NEVER read ambient process environment variables.
   * @param request - target and owner-issued credential grant.
   * @returns resolved credential with non-ambient source, or `undefined` when absent or denied.
   */
  resolveCredential(request: {
    readonly target: ReleaseUploadTarget
    readonly grant: ReleaseCredentialGrant
  }): Promise<ResolvedUploadCredential | undefined>
}

/** Request dispatched to {@link ReleaseUploaderPort.upload} after approval and credential checks succeed. */
export interface ReleaseUploadTransportRequest {
  /** Target platform (`arxiv`, `github`, `huggingface`, `openreview`, or `zenodo`). */
  readonly target: ReleaseUploadTarget
  /** Owning campaign id. */
  readonly campaignId: CampaignId
  /** Durable `release-package` node id being published. */
  readonly packageNodeId: CampaignNodeId
  /** SHA-256 digest of the approved release package. */
  readonly packageDigest: string
  /** Release package manifest fields. */
  readonly manifest: Readonly<Record<string, JsonValue>>
  /** Verified human publish approval record. */
  readonly approval: PublishApprovalRecord
  /** Resolved owner-granted upload credential. */
  readonly credential: ResolvedUploadCredential
  /** Cooperative abort signal. */
  readonly signal: AbortSignal
}

/** Durable upload receipt returned by {@link ReleaseUploaderPort.upload} (must never contain secret values). */
export interface ReleaseUploadReceipt {
  /** Upload target that accepted the artifact. */
  readonly target: ReleaseUploadTarget
  /** Remote submission, release, repository, or DOI identifier assigned by the target. */
  readonly remoteId: string
  /** Public or submission URL returned by the target, when available. */
  readonly url?: string | undefined
  /** Epoch milliseconds when the upload completed. */
  readonly uploadedAt: number
  /** Approval id recorded for auditability. */
  readonly approvalId: string
  /** Credential identifier (reference or key only — never the secret) recorded for auditability. */
  readonly credentialId: string
  /** SHA-256 digest of the uploaded package. */
  readonly packageDigest: string
}

/** Injectable transport port uploading an approved release package to a publication target. */
export interface ReleaseUploaderPort {
  /**
   * Upload an already-approved, credential-authorized release package to `request.target`.
   * @param request - target, manifest, verified approval, resolved credential, and abort signal.
   * @returns durable upload receipt containing no secret material.
   */
  upload(request: ReleaseUploadTransportRequest): Promise<ReleaseUploadReceipt>
}

/** Input to {@link executeReleaseUpload} and {@link ResearchLoopService.uploadReleasePackage}. */
export interface UploadReleasePackageInput {
  /** Owning campaign id. */
  readonly campaignId: CampaignId
  /** `release-package` node id produced by `packageCampaign`. */
  readonly packageNodeId: CampaignNodeId
  /** Publication upload target (`arxiv`, `github`, `huggingface`, `openreview`, or `zenodo`). */
  readonly target: ReleaseUploadTarget
  /** Explicit human `publish` approval record; omitting or mismatching throws `RESEARCH_LOOP_PUBLISH_UNAPPROVED`. */
  readonly approval?: PublishApprovalRecord | undefined
  /** Owner-granted credential reference/key; omitting, ungranted, or ambient env throws `RESEARCH_LOOP_CREDENTIAL_DENIED`. */
  readonly credentialGrant?: ReleaseCredentialGrant | undefined
  /** Cooperative abort signal. */
  readonly signal?: AbortSignal | undefined
}

/** Dependencies of {@link executeReleaseUpload}. */
export interface ExecuteReleaseUploadDeps {
  /** Allowed targets from validated `Config.allowedUploadTargets`. */
  readonly allowedTargets: readonly ReleaseUploadTarget[]
  /** Verified SHA-256 digest stored on the `release-package` node. */
  readonly packageDigest: string
  /** Stored manifest of the `release-package` node. */
  readonly manifest: Readonly<Record<string, JsonValue>>
  /** Current epoch milliseconds from service clock. */
  readonly nowMs: number
  /** Optional external approval verifier port. */
  readonly approvalVerifier?: PublishApprovalVerifierPort | undefined
  /** Owner-granted credential resolver port (defaults to `ctx.credentials` adapter). */
  readonly credentialPort: ReleaseCredentialPort
  /** Target uploader transport port. */
  readonly uploader?: ReleaseUploaderPort | undefined
}

/** Result of {@link ResearchLoopService.uploadReleasePackage}. */
export interface UploadReleasePackageResult {
  /** Durable upload receipt (contains approval id, credential reference id, remote id, and digest; never secrets). */
  readonly receipt: ReleaseUploadReceipt
  /** Updated `release-package` campaign node carrying the recorded upload receipt in metadata. */
  readonly packageNodeId: CampaignNodeId
}

/**
 * Determine whether a credential store source layer represents an ambient environment secret that must be refused.
 * @param source - source layer label returned by `ctx.credentials` or a custom credential port.
 * @returns `true` when `source` is an ambient environment source.
 */
export function isAmbientCredentialSource(source: string): boolean {
  const lower = source.trim().toLowerCase()
  return lower.length === 0
    || AMBIENT_CREDENTIAL_SOURCES.has(lower)
    || lower.startsWith('ambient')
    || lower.endsWith('-env')
}

function extractSecretFromRecord(record: { readonly kind: string; readonly key?: string; readonly payload?: unknown }): string | undefined {
  if (record.kind === 'api-key') {
    const key = record.key?.trim()
    return key !== undefined && key.length > 0 ? key : undefined
  }
  if (record.kind === 'grant' && typeof record.payload === 'object' && record.payload !== null) {
    const payload = record.payload as { readonly accessToken?: unknown; readonly token?: unknown; readonly apiKey?: unknown }
    for (const candidate of [payload.accessToken, payload.token, payload.apiKey]) {
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim()
      }
    }
  }
  return undefined
}

/**
 * Create a {@link ReleaseCredentialPort} backed by `ctx.credentials` (`CredentialProvider`).
 * Explicitly refuses ambient environment sources (`env`, `project-env`, `user-env`, `ambient*`) so
 * release uploads can NEVER silently consume ambient shell or `.env` secrets.
 * @param getCredentials - lazy lookup for mounted `ctx.credentials`.
 * @returns release credential port enforcing owner-granted non-ambient credentials.
 */
export function createCredentialsUploadPort(
  getCredentials: () => CredentialProvider | undefined,
): ReleaseCredentialPort {
  return {
    async resolveCredential({ grant }) {
      const credentials = getCredentials()
      if (credentials === undefined) return undefined
      const id = grant.credentialId.trim()
      if (id.length === 0) return undefined

      // Plugin-owned CredentialKey (`<scope>/<id>`): stored explicitly, never layered from ambient env.
      if (id.includes('/')) {
        let key
        try {
          key = parseCredentialKey(id)
        } catch {
          // Malformed key syntax is refused cleanly as denied.
          return undefined
        }
        const record = await credentials.readRecord(key)
        if (record === undefined) return undefined
        const secret = extractSecretFromRecord(record)
        if (secret === undefined) return undefined
        return {
          credentialId: id,
          secret,
          source: 'credential-record',
        }
      }

      // Named CredentialRef: resolve through ctx.credentials and strictly reject ambient env layers.
      if (!isCredentialRefName(id)) return undefined
      const resolved = await credentials.resolve(credentialRef(id))
      if (resolved === undefined || resolved.value.trim().length === 0) return undefined
      if (isAmbientCredentialSource(resolved.source)) {
        throw new ResearchLoopError(
          `release upload refused ambient environment credential "${id}" (source="${resolved.source}"); grant an explicit owner-managed credential instead`,
          'RESEARCH_LOOP_CREDENTIAL_DENIED',
          { credentialId: id },
        )
      }
      return {
        credentialId: id,
        secret: resolved.value,
        source: resolved.source,
      }
    },
  }
}

async function assertPublishApproval(
  input: UploadReleasePackageInput,
  deps: ExecuteReleaseUploadDeps,
): Promise<PublishApprovalRecord> {
  const { approval } = input
  if (approval === undefined) {
    throw new ResearchLoopError(
      `release upload to "${input.target}" requires explicit human publish approval`,
      'RESEARCH_LOOP_PUBLISH_UNAPPROVED',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target },
    )
  }
  const actionClass: string = approval.actionClass
  if (actionClass !== 'publish') {
    throw new ResearchLoopError(
      `release upload approval "${approval.approvalId}" must carry actionClass="publish"`,
      'RESEARCH_LOOP_PUBLISH_UNAPPROVED',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target },
    )
  }
  if (approval.approvedBy.kind !== 'human' || approval.approvedBy.principal.trim().length === 0) {
    throw new ResearchLoopError(
      'release upload requires approval by a human principal; agent or synthetic approvals are refused',
      'RESEARCH_LOOP_PUBLISH_UNAPPROVED',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target },
    )
  }
  if (approval.approvalId.trim().length === 0 || approval.token.trim().length === 0) {
    throw new ResearchLoopError(
      'release upload approval must include a non-empty approvalId and verification token',
      'RESEARCH_LOOP_PUBLISH_UNAPPROVED',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target },
    )
  }
  if (approval.campaignId !== input.campaignId) {
    throw new ResearchLoopError(
      `publish approval "${approval.approvalId}" was granted for campaign "${approval.campaignId}", not "${input.campaignId}"`,
      'RESEARCH_LOOP_PUBLISH_UNAPPROVED',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target },
    )
  }
  if (approval.target !== input.target) {
    throw new ResearchLoopError(
      `publish approval "${approval.approvalId}" authorizes target "${approval.target}", not "${input.target}"`,
      'RESEARCH_LOOP_PUBLISH_UNAPPROVED',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target },
    )
  }
  if (approval.packageDigest !== deps.packageDigest) {
    throw new ResearchLoopError(
      `publish approval "${approval.approvalId}" digest does not match release package digest "${deps.packageDigest}"`,
      'RESEARCH_LOOP_PUBLISH_UNAPPROVED',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target },
    )
  }
  if (approval.expiresAt !== undefined && deps.nowMs > approval.expiresAt) {
    throw new ResearchLoopError(
      `publish approval "${approval.approvalId}" has expired`,
      'RESEARCH_LOOP_PUBLISH_UNAPPROVED',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target },
    )
  }
  if (deps.approvalVerifier !== undefined) {
    const verified = await deps.approvalVerifier.verifyApproval({
      approval,
      campaignId: input.campaignId,
      target: input.target,
      packageDigest: deps.packageDigest,
      nowMs: deps.nowMs,
    })
    if (!verified) {
      throw new ResearchLoopError(
        `publish approval "${approval.approvalId}" failed verification`,
        'RESEARCH_LOOP_PUBLISH_UNAPPROVED',
        { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target },
      )
    }
  }
  return approval
}

async function resolveOwnerGrantedCredential(
  input: UploadReleasePackageInput,
  deps: ExecuteReleaseUploadDeps,
): Promise<ResolvedUploadCredential> {
  const { credentialGrant } = input
  if (credentialGrant === undefined) {
    throw new ResearchLoopError(
      `release upload to "${input.target}" requires an explicit owner-granted credential`,
      'RESEARCH_LOOP_CREDENTIAL_DENIED',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target },
    )
  }
  if (credentialGrant.grantedBy.kind !== 'human' || credentialGrant.grantedBy.principal.trim().length === 0) {
    throw new ResearchLoopError(
      'release upload credential grant must be issued by a human owner',
      'RESEARCH_LOOP_CREDENTIAL_DENIED',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target, credentialId: credentialGrant.credentialId },
    )
  }
  if (credentialGrant.credentialId.trim().length === 0) {
    throw new ResearchLoopError(
      'release upload credential grant requires a non-empty credentialId',
      'RESEARCH_LOOP_CREDENTIAL_DENIED',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target },
    )
  }
  if (!credentialGrant.allowedTargets.includes(input.target)) {
    throw new ResearchLoopError(
      `credential "${credentialGrant.credentialId}" is not granted for upload target "${input.target}"`,
      'RESEARCH_LOOP_CREDENTIAL_DENIED',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target, credentialId: credentialGrant.credentialId },
    )
  }
  if (credentialGrant.expiresAt !== undefined && deps.nowMs > credentialGrant.expiresAt) {
    throw new ResearchLoopError(
      `credential grant for "${credentialGrant.credentialId}" has expired`,
      'RESEARCH_LOOP_CREDENTIAL_DENIED',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target, credentialId: credentialGrant.credentialId },
    )
  }

  const resolved = await deps.credentialPort.resolveCredential({
    target: input.target,
    grant: credentialGrant,
  })
  if (resolved === undefined || resolved.secret.trim().length === 0) {
    throw new ResearchLoopError(
      `owner-granted credential "${credentialGrant.credentialId}" could not be resolved for target "${input.target}"`,
      'RESEARCH_LOOP_CREDENTIAL_DENIED',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target, credentialId: credentialGrant.credentialId },
    )
  }
  if (isAmbientCredentialSource(resolved.source)) {
    throw new ResearchLoopError(
      `release upload refused ambient environment credential "${resolved.credentialId}" (source="${resolved.source}")`,
      'RESEARCH_LOOP_CREDENTIAL_DENIED',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target, credentialId: resolved.credentialId },
    )
  }
  return resolved
}

/**
 * Enforce target allowlist, explicit human `publish` approval, and owner-granted non-ambient credentials,
 * then execute the configured {@link ReleaseUploaderPort}.
 * @param input - target, package node id, approval record, credential grant, and optional signal.
 * @param deps - validated allowlist, package digest/manifest, clock time, approval verifier, credential port, and uploader.
 * @returns durable upload receipt containing no secret material.
 * @throws ResearchLoopError `RESEARCH_LOOP_UPLOAD_TARGET_DISALLOWED`, `RESEARCH_LOOP_PUBLISH_UNAPPROVED`,
 * or `RESEARCH_LOOP_CREDENTIAL_DENIED`.
 */
export async function executeReleaseUpload(
  input: UploadReleasePackageInput,
  deps: ExecuteReleaseUploadDeps,
): Promise<ReleaseUploadReceipt> {
  if (!isValidRegistryId(input.target) || !deps.allowedTargets.includes(input.target)) {
    throw new ResearchLoopError(
      `release upload target "${input.target}" is not enabled in allowedUploadTargets`,
      'RESEARCH_LOOP_UPLOAD_TARGET_DISALLOWED',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target },
    )
  }

  // Hard invariant 1: explicit human publish approval bound to exact campaign, target, and digest.
  const approval = await assertPublishApproval(input, deps)

  // Hard invariant 2: explicit owner-granted non-ambient credential.
  const credential = await resolveOwnerGrantedCredential(input, deps)

  if (deps.uploader === undefined) {
    throw new ResearchLoopError(
      `no release uploader transport is configured for target "${input.target}"`,
      'RESEARCH_LOOP_INVALID_TRANSITION',
      { campaignId: input.campaignId, nodeId: input.packageNodeId, target: input.target },
    )
  }

  const signal = input.signal ?? new AbortController().signal
  return await deps.uploader.upload({
    target: input.target,
    campaignId: input.campaignId,
    packageNodeId: input.packageNodeId,
    packageDigest: deps.packageDigest,
    manifest: deps.manifest,
    approval,
    credential,
    signal,
  })
}
