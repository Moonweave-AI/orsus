/**
 * Charter validation at save: approvals, protected fields, caps, and
 * references. The resident registry runs it before every provision,
 * amendment, and archive transaction.
 * @module @moonweaveai/orsus-experimental-resident/src/charter-validation
 */

import { CharterApprovalRejected, CharterApprovalRequired, CharterInvalid } from './charter-errors.ts'
import { autonomyIssues, changedFields, protectedAmong } from './charter-policy.ts'
import type { CharterResolvers } from './charter-resolvers.ts'
import { CHARTER_FIELDS } from './charter-types.ts'
import type { CharterField, CharterIssue } from './charter-types.ts'
import type { ApprovalRef, Charter, CharterDraft, PageRef, ResidentId, ScopeRef } from './types.ts'

/** One reference to resolve and the issue to report when it does not. */
interface ReferenceCheck {
  /** Identical references share one lookup per validation. */
  readonly key: string
  readonly resolve: () => Promise<boolean>
  readonly issue: CharterIssue
}

/** Validates charters against the registered resolvers and the autonomy policy. */
export class CharterValidator {
  /**
   * @param resolvers - answers about presets, skills, scopes, humans, and approvals.
   * @param isLiveResident - whether a non-archived resident has that id.
   */
  constructor(
    private readonly resolvers: CharterResolvers,
    private readonly isLiveResident: (id: ResidentId) => boolean,
  ) {}

  /**
   * Check a new resident's charter and the approval that creates it.
   * @param draft - the parsed charter revision 1.
   * @param approval - the creating approval, judged against the draft's persona page.
   * @throws CharterApprovalRejected when the approval's principal may not approve.
   * @throws CharterInvalid listing every unresolved reference and policy violation.
   * @throws CharterVerificationFailed when a check cannot run.
   */
  async checkProvision(draft: CharterDraft, approval: ApprovalRef): Promise<void> {
    await this.requireQualified(approval, draft.personaPage)
    await this.checkContent(draft, CHARTER_FIELDS)
  }

  /**
   * Check an amendment. Protected fields need an approval; references are
   * resolved only for the fields the amendment changes, so an unrelated edit
   * is not blocked by a reference that disappeared later.
   * @param base - the current charter.
   * @param next - the parsed charter the amendment would produce.
   * @param approval - the supplied approval, judged against the current persona page.
   * @param amendment - exact amendment payload submitted for the update approval digest check.
   * @throws CharterApprovalRequired when a protected field changes and no approval is supplied.
   * @throws CharterApprovalRejected when the approval's principal may not approve.
   * @throws CharterInvalid listing every unresolved reference and policy violation.
   * @throws CharterVerificationFailed when a check cannot run.
   */
  async checkAmendment(
    base: Charter,
    next: CharterDraft,
    approval: ApprovalRef | undefined,
    amendment: unknown,
  ): Promise<void> {
    const changed = changedFields(base, next)
    const protectedChanges = protectedAmong(changed)
    if (protectedChanges.length > 0 && approval === undefined) throw new CharterApprovalRequired(protectedChanges)
    if (approval !== undefined) await this.requireQualified(approval, base.personaPage, amendment)
    await this.checkContent(next, changed)
  }

  /**
   * Check the content of a charter proposal without granting approval.
   * @param base - the current applied charter.
   * @param next - the candidate charter.
   * @throws CharterInvalid or CharterVerificationFailed if the candidate cannot be saved.
   */
  async checkProposal(base: Charter, next: CharterDraft): Promise<void> {
    await this.checkContent(next, changedFields(base, next))
  }

  /**
   * Check the approval that archives a resident.
   * @param charter - the resident's current charter.
   * @param approval - the archiving approval, judged against the persona page.
   * @throws CharterApprovalRejected when the approval's principal may not approve.
   * @throws CharterVerificationFailed when the check cannot run.
   */
  async checkArchive(charter: Charter, approval: ApprovalRef): Promise<void> {
    await this.requireQualified(approval, charter.personaPage)
  }

  /**
   * Check that an approval comes from a human editor of a resident's persona page.
   * @param charter - the resident's current charter.
   * @param approval - the approval, judged against the persona page.
   * @throws CharterApprovalRejected when the approval's principal may not approve.
   * @throws CharterVerificationFailed when the check cannot run.
   */
  async checkEditor(charter: Charter, approval: ApprovalRef): Promise<void> {
    await this.requireQualified(approval, charter.personaPage)
  }

  private async requireQualified(approval: ApprovalRef, personaPage: PageRef, amendment?: unknown): Promise<void> {
    const verdict = await this.resolvers.verifyApproval(approval, personaPage, amendment)
    if (verdict !== 'accepted') throw new CharterApprovalRejected(approval.principal, verdict)
  }

  /**
   * Validate content without an approval or allocated persona page.
   * @param charter - content to validate.
   * @param changed - fields whose references need checking.
   */
  async checkContent(charter: Omit<CharterDraft, 'role' | 'personaPage'>, changed: readonly CharterField[]): Promise<void> {
    const issues = autonomyIssues(charter)
    const answers = new Map<string, boolean>()
    for (const check of this.referenceChecks(charter, changed)) {
      let answer = answers.get(check.key)
      if (answer === undefined) {
        answer = await check.resolve()
        answers.set(check.key, answer)
      }
      if (!answer) issues.push(check.issue)
    }
    if (issues.length > 0) throw new CharterInvalid(issues)
  }

  private referenceChecks(charter: Omit<CharterDraft, 'role' | 'personaPage'>, changed: readonly CharterField[]): ReferenceCheck[] {
    const checks: ReferenceCheck[] = []
    const scopeCheck = (scope: ScopeRef, path: string): ReferenceCheck => ({
      key: `scope:${scope.kind}:${scope.id}`,
      resolve: () => this.resolvers.exists('scope', resolver => resolver.hasScope?.(scope)),
      issue: { kind: 'unknown-scope', path, message: `${scope.kind} '${scope.id}' does not exist` },
    })
    if (changed.includes('presetId')) {
      const presetId = charter.presetId
      checks.push({
        key: `preset:${presetId}`,
        resolve: () => this.resolvers.exists('preset', resolver => resolver.hasPreset?.(presetId)),
        issue: { kind: 'unknown-preset', path: 'presetId', message: `preset '${presetId}' is not registered; choose a registered agent preset` },
      })
    }
    if (changed.includes('duties')) {
      for (const [index, duty] of charter.duties.entries()) {
        if (typeof duty.procedure === 'string') continue
        const skill = duty.procedure.skill
        checks.push({
          key: `skill:${skill}`,
          resolve: () => this.resolvers.exists('skill', resolver => resolver.hasSkill?.(skill)),
          issue: { kind: 'unknown-skill', path: `duties.${index}.procedure.skill`, message: `skill '${skill}' does not resolve; install it or name another skill` },
        })
      }
    }
    if (changed.includes('domains')) {
      charter.domains.forEach((scope, index) => checks.push(scopeCheck(scope, `domains.${index}.id`)))
    }
    if (changed.includes('scopes')) {
      charter.scopes.forEach((grant, index) => checks.push(scopeCheck(grant.scope, `scopes.${index}.scope.id`)))
    }
    if (changed.includes('escalation')) {
      charter.escalation.forEach((member, index) => {
        const path = `escalation.${index}`
        if (member.kind === 'agent') {
          checks.push({
            key: `resident:${member.resident}`,
            resolve: () => Promise.resolve(this.isLiveResident(member.resident)),
            issue: { kind: 'unknown-member', path, message: `resident '${member.resident}' does not exist or is archived` },
          })
          return
        }
        const principal = member.principal
        checks.push({
          key: `human:${principal}`,
          resolve: () => this.resolvers.exists('member', resolver => resolver.hasHuman?.(principal)),
          issue: { kind: 'unknown-member', path, message: `human member '${principal}' does not exist` },
        })
      })
    }
    return checks
  }
}
