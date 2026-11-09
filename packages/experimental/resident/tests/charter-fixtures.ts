/** Charter resolvers for tests: one that accepts everything and one backed by explicit sets. */

import type { ApprovalVerdict, CharterResolver } from '../src/index.ts'

/** Resolves every reference and accepts every approval, for tests of other behavior. */
export const acceptAllResolver: CharterResolver = {
  hasPreset: () => true,
  hasSkill: () => true,
  hasScope: () => true,
  hasHuman: () => true,
  verifyApproval: () => 'accepted',
}

/** What a {@link directoryResolver} knows. */
export interface Directory {
  readonly presets?: readonly string[]
  readonly skills?: readonly string[]
  readonly pages?: readonly string[]
  readonly objects?: readonly string[]
  readonly humans?: readonly string[]
  /** Principals that may approve, by verdict; unlisted principals are not members. */
  readonly approvers?: Readonly<Record<string, ApprovalVerdict>>
}

/**
 * A resolver that knows exactly the listed objects and principals.
 * @param directory - the objects and principals that exist.
 * @returns the resolver.
 */
export function directoryResolver(directory: Directory): CharterResolver {
  return {
    hasPreset: presetId => (directory.presets ?? []).includes(presetId),
    hasSkill: name => (directory.skills ?? []).includes(name),
    hasScope: scope => (scope.kind === 'space-page' ? directory.pages ?? [] : directory.objects ?? []).includes(scope.id),
    hasHuman: principal => (directory.humans ?? []).includes(principal),
    verifyApproval: approval => directory.approvers?.[approval.principal] ?? 'not-a-member',
  }
}
