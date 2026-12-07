/**
 * Versioned skill and charter publisher: publishes human-approved prompt changes as new immutable versions with
 * SHA-256 content digests, refuses silent overwrites of existing versions, and optionally updates the runtime
 * `ctx.skills` view while retaining full version history.
 * @module @moonweaveai/cantilune-experimental-harness-learning/publisher
 */

import { createHash } from 'node:crypto'
import type { SkillRegistry } from '@moonweaveai/cantilune-skill'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import { HarnessLearningError } from './errors.ts'
import { assertProposalEditAllowed } from './guard.ts'
import { PublishedVersionId } from './ids.ts'
import type {
  ProposalTargetKind,
  PublishEditRequest,
  PublishedVersion,
  SkillPublisherPort,
} from './types.ts'

/** Options for {@link VersionedSkillPublisher}. */
export interface VersionedSkillPublisherOptions {
  /** Allowed relative POSIX target prefixes enforced as defense in depth before publishing. */
  readonly allowedTargetPrefixes: readonly string[]
  /** Optional `ctx.skills` registry; when present, newly published skills are registered at runtime. */
  readonly skills?: () => Pick<SkillRegistry, 'register'> | undefined
  /** Clock stamping publication times; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
  /** Initial immutable versions already published before this service started. */
  readonly initialVersions?: readonly PublishedVersion[] | undefined
}

function targetKey(targetKind: ProposalTargetKind, targetName: string): string {
  return `${targetKind}:${targetName}`
}

function contentDigest(content: string): string {
  return `sha256:${createHash('sha256').update(content).digest('hex')}`
}

/**
 * Append-only versioned publisher for approved skill and charter prompt edits.
 * Prior versions remain readable through {@link listVersions} and {@link getVersion} and are never overwritten.
 */
export class VersionedSkillPublisher implements SkillPublisherPort {
  private readonly versions = new Map<string, PublishedVersion[]>()
  private readonly activeSkillDisposers = new Map<string, () => void>()
  private readonly clock: Clock

  /**
   * @param options - allowed prefixes, optional skill registry lookup, clock, and seed versions.
   */
  constructor(private readonly options: VersionedSkillPublisherOptions) {
    this.clock = options.clock ?? systemClock
    for (const seed of options.initialVersions ?? []) {
      const key = targetKey(seed.targetKind, seed.targetName)
      const list = this.versions.get(key) ?? []
      list.push(seed)
      this.versions.set(key, list)
    }
  }

  publish(request: PublishEditRequest): Promise<PublishedVersion> {
    if (request.signal.aborted) {
      return Promise.reject(new HarnessLearningError('harness-learning publication was aborted', 'HARNESS_LEARNING_ABORTED'))
    }
    if (request.approval.verdict !== 'approved') {
      return Promise.reject(new HarnessLearningError(
        `harness-learning refused to publish unapproved proposal "${request.proposalId}" (verdict: ${request.approval.verdict})`,
        'HARNESS_LEARNING_GATE_REJECTED',
      ))
    }

    const { edit } = request
    assertProposalEditAllowed(edit, this.options.allowedTargetPrefixes)

    const key = targetKey(edit.targetKind, edit.targetName)
    const history = this.versions.get(key) ?? []
    if (history.some(entry => entry.version === edit.proposedVersion)) {
      return Promise.reject(new HarnessLearningError(
        `harness-learning refused to overwrite existing ${edit.targetKind} "${edit.targetName}" version "${edit.proposedVersion}"`,
        'HARNESS_LEARNING_VERSION_CONFLICT',
      ))
    }

    const digest = contentDigest(edit.content)
    const previousVersion = edit.baseVersion ?? history[history.length - 1]?.version
    const record: PublishedVersion = {
      id: PublishedVersionId(`${edit.targetKind}:${edit.targetName}@${edit.proposedVersion}`),
      targetKind: edit.targetKind,
      targetName: edit.targetName,
      targetPath: edit.targetPath,
      version: edit.proposedVersion,
      ...(previousVersion === undefined ? {} : { previousVersion }),
      description: edit.description,
      content: edit.content,
      digest,
      proposalId: request.proposalId,
      approvalId: request.approval.id,
      approvedBy: request.approval.reviewer,
      publishedAt: this.clock.now().getTime(),
    }

    const nextHistory = [...history, record]
    this.versions.set(key, nextHistory)

    if (edit.targetKind === 'skill') {
      const skills = this.options.skills?.()
      if (skills !== undefined) {
        const previousDisposer = this.activeSkillDisposers.get(edit.targetName)
        if (previousDisposer !== undefined) {
          previousDisposer()
          this.activeSkillDisposers.delete(edit.targetName)
        }
        const dispose = skills.register({
          name: edit.targetName,
          description: edit.description,
          source: 'runtime',
          content: edit.content,
          metadata: {
            version: edit.proposedVersion,
            digest,
            targetPath: edit.targetPath,
            proposalId: request.proposalId,
            approvalId: request.approval.id,
          },
          publication: {
            publisher: 'harness-learning',
            version: edit.proposedVersion,
            digest,
          },
        })
        this.activeSkillDisposers.set(edit.targetName, dispose)
      }
    }

    return Promise.resolve(record)
  }

  listVersions(targetKind: ProposalTargetKind, targetName: string): readonly PublishedVersion[] {
    return [...(this.versions.get(targetKey(targetKind, targetName)) ?? [])]
  }

  getVersion(targetKind: ProposalTargetKind, targetName: string, version: string): PublishedVersion | undefined {
    return this.versions.get(targetKey(targetKind, targetName))?.find(entry => entry.version === version)
  }

  /**
   * Release any runtime skill registrations owned by this publisher.
   */
  dispose(): void {
    for (const dispose of this.activeSkillDisposers.values()) {
      dispose()
    }
    this.activeSkillDisposers.clear()
  }
}
