/**
 * Resolver registry that answers whether the objects a charter names exist
 * and whether an approval comes from a human editor. Packages that own the
 * objects (presets, skills, Space pages, project-graph objects, Space
 * members) register the resolvers; the resident registry consumes them.
 * @module @moonweaveai/orsus-experimental-resident/src/charter-resolvers
 */

import { CharterVerificationFailed } from './charter-errors.ts'
import type { ApprovalVerdict } from './charter-types.ts'
import type { ApprovalRef, PageRef, PresetId, PrincipalId, ScopeRef } from './types.ts'

/**
 * One provider's answers about charter references. Implement only the checks
 * the provider owns; a check left out means "not mine", not "absent".
 *
 * An existence check resolves when any registered resolver that implements it
 * answers `true`. Approval verdicts must agree: the first non-`accepted`
 * verdict from any resolver rejects. A check that throws is a verification
 * failure, never a "does not exist".
 */
export interface CharterResolver {
  /**
   * Whether an agent preset is registered.
   * @param presetId - id from the charter.
   * @returns `true` when the preset exists.
   */
  hasPreset?(presetId: PresetId): boolean | Promise<boolean>

  /**
   * Whether a skill resolves for resident agents.
   * @param name - skill name from a duty's procedure.
   * @returns `true` when the skill exists.
   */
  hasSkill?(name: string): boolean | Promise<boolean>

  /**
   * Whether a Space page or project-graph object exists. A provider answers
   * for the scope kinds it owns and returns `false` for others.
   * @param scope - scope named by a domain or a scope grant.
   * @returns `true` when the object exists.
   */
  hasScope?(scope: ScopeRef): boolean | Promise<boolean>

  /**
   * Whether a human member exists.
   * @param principal - principal named by an escalation target.
   * @returns `true` when the principal is a human member.
   */
  hasHuman?(principal: PrincipalId): boolean | Promise<boolean>

  /**
   * Judge an approval: the principal must be a human member with editor rights
   * on the persona page, and the approval request must have been granted by
   * that principal. Agent and automation principals never qualify.
   * @param approval - the approval supplied with the operation.
   * @param personaPage - persona page of the resident the operation changes.
   * @param amendment - exact amendment payload for charter update approvals.
   * @returns the verdict; anything but `accepted` refuses the operation.
   */
  verifyApproval?(
    approval: ApprovalRef,
    personaPage: PageRef,
    amendment?: unknown,
  ): ApprovalVerdict | undefined | Promise<ApprovalVerdict | undefined>
}

/**
 * Run one resolver call and convert its failure to a typed verification failure.
 * @param check - what is being checked, for the failure message.
 * @param run - the resolver call.
 * @returns the resolver's answer.
 * @throws CharterVerificationFailed when the call throws or rejects.
 */
async function guarded<T>(check: string, run: () => T | Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (cause) {
    throw new CharterVerificationFailed(check, `the resolver failed (${String(cause)})`, { cause })
  }
}

/** The registered {@link CharterResolver}s and the combined answers over them. */
export class CharterResolvers {
  private readonly resolvers = new Set<CharterResolver>()

  /**
   * Add a resolver.
   * @param resolver - checks to contribute.
   * @returns a function that removes the resolver; calling it again has no effect.
   */
  register(resolver: CharterResolver): () => void {
    this.resolvers.add(resolver)
    return () => { this.resolvers.delete(resolver) }
  }

  /**
   * Whether any resolver confirms an object.
   * @param check - name of the check, for failures.
   * @param ask - picks a resolver's answer, or `undefined` when it does not implement the check.
   * @returns `true` when a resolver confirms it, `false` when resolvers answered and none did.
   * @throws CharterVerificationFailed when no resolver implements the check or one fails.
   */
  async exists(
    check: string,
    ask: (resolver: CharterResolver) => boolean | Promise<boolean> | undefined,
  ): Promise<boolean> {
    let answered = false
    for (const resolver of [...this.resolvers]) {
      const answer = await guarded(check, () => ask(resolver))
      if (answer === undefined) continue
      answered = true
      if (answer) return true
    }
    if (!answered) throw new CharterVerificationFailed(check, 'no resolver is registered for it')
    return false
  }

  /**
   * Judge an approval across all resolvers that implement the check.
   * @param approval - the approval supplied with the operation.
   * @param personaPage - persona page of the resident the operation changes.
   * @param amendment - exact amendment payload for charter update approvals.
   * @returns `accepted` when every answering resolver accepts, otherwise the first rejecting verdict.
   * @throws CharterVerificationFailed when no resolver implements the check or one fails.
   */
  async verifyApproval(approval: ApprovalRef, personaPage: PageRef, amendment?: unknown): Promise<ApprovalVerdict> {
    let answered = false
    for (const resolver of [...this.resolvers]) {
      const verdict = await guarded('approval', () => (
        amendment === undefined
          ? resolver.verifyApproval?.(approval, personaPage)
          : resolver.verifyApproval?.(approval, personaPage, amendment)
      ))
      if (verdict === undefined) continue
      answered = true
      if (verdict !== 'accepted') return verdict
    }
    if (!answered) throw new CharterVerificationFailed('approval', 'no resolver is registered for it')
    return 'accepted'
  }

  /** Remove every resolver; called when the plugin unloads. */
  clear(): void {
    this.resolvers.clear()
  }
}
