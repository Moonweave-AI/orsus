/** Shared test harness for the evidence ledger: a real Cordis context over an in-memory storage domain. */

import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { SessionId } from '@moonweaveai/cantilune-session'
import {
  Config,
  ContentHash,
  EvidenceActorId,
  RunId,
  createEvidencePlugin,
  hashContent,
  type ClaimInput,
  type ConfigInput,
  type EvidenceActor,
  type EvidenceError,
  type EvidenceErrorCode,
  type EvidenceService,
  type RunInput,
  type SourceInput,
} from '../../src/index.ts'

/** Principal that makes the status changes and links of tests that do not care who acted. */
export const ACTOR: EvidenceActor = { kind: 'system', id: EvidenceActorId('test-actor') }

/** Fixed session used by every test claim. */
export const SESSION = SessionId('session-evidence-1')

/** Booted evidence ledger and the handles tests need to observe it. */
export interface BootedEvidence {
  readonly ctx: Context
  readonly clock: FakeClock
  readonly media: MemoryStorageMedia
  readonly evidence: EvidenceService
  dispose(): Promise<void>
}

/** Options of {@link bootEvidence}. */
export interface BootEvidenceOptions {
  /** Shared simulated disk; reuse it across boots to simulate a restart. */
  readonly media?: MemoryStorageMedia
  /** Plugin configuration overrides. */
  readonly config?: ConfigInput
}

/**
 * Boot the plugin over an in-memory storage domain.
 * @param options - optional shared media and configuration.
 * @returns the mounted service with its clock and disk.
 */
export async function bootEvidence(options: BootEvidenceOptions = {}): Promise<BootedEvidence> {
  const ctx = new Context()
  const clock = createFakeClock(new Date(1_700_000_000_000))
  const media = options.media ?? new MemoryStorageMedia()
  await mountMemoryStorageDomain(ctx, { media })
  let runs = 0
  await ctx.plugin(createEvidencePlugin({ clock, newRunId: () => RunId(`run-${++runs}`) }), Config(options.config ?? {}))
  return {
    ctx,
    clock,
    media,
    evidence: ctx.evidence,
    dispose: () => ctx.fiber.dispose(),
  }
}

/** Run tuple with every required field and the optional patch hash. */
export function completeRun(overrides: RunInput = {}): RunInput {
  return {
    commit: 'a'.repeat(40),
    patchHash: hashContent('patch'),
    imageDigest: `sha256:${'b'.repeat(64)}`,
    lockfileHash: hashContent('lockfile'),
    seed: '1234',
    command: 'python train.py --seed 1234',
    datasetHash: hashContent('dataset'),
    metricsHash: hashContent('metrics'),
    startedAt: 1_700_000_000_000,
    endedAt: 1_700_000_060_000,
    ...overrides,
  }
}

/** URL source over the given content. */
export function urlSource(content: string, overrides: Partial<SourceInput> = {}): SourceInput {
  return { kind: 'url', locator: 'https://example.org/paper', contentHash: hashContent(content), retrievedAt: 1_700_000_000_000, ...overrides }
}

/** Claim input of the given kind with a fixed creator and producing event. */
export function claimInput(text: string, overrides: Partial<ClaimInput> = {}): ClaimInput {
  return {
    text,
    kind: 'fact',
    confidence: 0.8,
    createdBy: { kind: 'resident', id: EvidenceActorId('researcher-1') },
    session: SESSION,
    seq: 7,
    ...overrides,
  }
}

/**
 * Assert that a promise rejects with an {@link EvidenceError} of one code.
 * @param promise - operation expected to fail.
 * @param code - expected failure code.
 * @returns the thrown error for field assertions.
 */
export async function rejectedWith(promise: Promise<unknown>, code: EvidenceErrorCode): Promise<EvidenceError> {
  const error: unknown = await promise.then(() => undefined, (caught: unknown) => caught)
  if (!(error instanceof Error) || (error as EvidenceError).code !== code) {
    throw new Error(`expected ${code}, received ${String(error)}`)
  }
  return error as EvidenceError
}

export { ContentHash }

/**
 * Build a ledger view that answers selected methods differently, for failures a real ledger cannot produce.
 * @param evidence - the real ledger; unlisted members are read through it.
 * @param overrides - replacement members.
 * @returns the overriding view.
 */
export function overriding(evidence: EvidenceService, overrides: Partial<EvidenceService>): EvidenceService {
  return Object.assign(Object.create(evidence) as EvidenceService, overrides)
}
