/** Organization-owner export and review of portable team templates. */
import { createHash } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { CircleId } from '@moonweaveai/dsh-experimental-org'
import type { ResidentId, ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-experimental-workforce'
import { SpaceStateError } from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import { isActiveHumanSpaceMember, matchesOrganizationSpace, type OrganizationAccessConfig } from '../organization-access.ts'
import { isTemplateLabel, readTemplate } from './markdown.ts'
import {
  templateMarkdown, type PortableTemplate, type PortableTemplateMember, type TemplateDirectory, type TemplateExport,
  type TemplateExportRequest, type TemplateImportEntry, type TemplateImportReceipt, type TemplateImportRequest,
  type TemplatePreview, type TemplatePreviewRequest, type TemplateRefusal,
} from './types.ts'

function refusal(reason: TemplateRefusal, fields?: readonly string[]): RemoteError<'org-team-templates/refused'> {
  return new RemoteError('org-team-templates/refused', 'Portable template action refused', {
    reason, ...fields === undefined ? {} : { fields },
  })
}

function fingerprint(template: PortableTemplate): string {
  return createHash('sha256').update(templateMarkdown(template)).digest('hex')
}

function exportedMember(resident: ResidentView, role: string): PortableTemplateMember {
  if (!isTemplateLabel(resident.name) || !isTemplateLabel(role)) throw refusal('invalid')
  return { name: resident.name, role }
}

function validateMarkdown(input: TemplatePreviewRequest): TemplatePreview {
  const parsed = readTemplate(input.markdown)
  if (parsed.kind === 'invalid') throw refusal('invalid')
  if (parsed.kind === 'unsupported') throw refusal('unsupported', parsed.fields)
  return { template: parsed.template, fingerprint: fingerprint(parsed.template) }
}

/** Host controller for owner-only metadata exports and explicit, repeatable Workforce drafts. */
export class OrgTeamTemplatesController extends TypertRemoteService {
  static readonly inject = ['org', 'residents', 'spaceRegistry', 'verifiedSpaceMember', 'workforce']

  private pending: Promise<void> = Promise.resolve()

  /**
   * Register the portable team template Remote namespace.
   * @param ctx - Host with the organization, Space, and Workforce services.
   * @param config - trusted organization Space association.
   */
  constructor(ctx: Context, private readonly config: OrganizationAccessConfig) {
    super(ctx, 'orgTeamTemplates')
  }

  /**
   * List templates' selectable circles, residents, and local role names.
   * @param signal - cancels the read.
   * @returns directory entries in the bound organization.
   */
  @Remote
  directory(signal: AbortSignal): TemplateDirectory | null {
    signal.throwIfAborted()
    const owner = this.owner()
    if (owner === undefined) return null
    return {
      circles: this.ctx.org.circles().map(({ id, name }) => ({ id, name })),
      residents: this.ctx.residents.list().filter(row => this.canExport(row, owner)).map(({ id, name }) => ({ id, name })),
      roles: this.ctx.get('roleTemplates')?.list().map(({ name }) => name) ?? [],
    }
  }

  /**
   * Export a circle's current resident roster or one resident's identity and role.
   * @param request - exact source entry selected by the owner.
   * @param signal - cancels the read.
   * @returns portable Markdown containing only names and role titles.
   */
  @Remote
  exportTemplate(request: TemplateExportRequest, signal: AbortSignal): TemplateExport {
    const owner = this.requireOwner(signal)
    if (request.kind === 'bot') {
      if (typeof request.residentId !== 'string') throw refusal('invalid')
      const resident = this.ctx.residents.get(request.residentId)
      if (!this.canExport(resident, owner)) throw refusal('target')
      const member = exportedMember(resident, resident.charter.role?.title ?? '')
      return this.exportDocument({ kind: 'bot', name: member.name, members: [member] })
    }
    if (request.kind !== 'team' || typeof request.circleId !== 'string') throw refusal('invalid')
    const circle = this.ctx.org.circle(request.circleId)
    if (circle === undefined) throw refusal('target')
    const members: PortableTemplateMember[] = []
    const seen = new Set<ResidentId>()
    for (const role of this.ctx.org.roles(circle.id)) {
      for (const assignment of this.ctx.org.assignments(role.id)) {
        if (assignment.until !== undefined || assignment.member.kind !== 'agent' || seen.has(assignment.member.resident)) continue
        const resident = this.ctx.residents.get(assignment.member.resident)
        if (!this.canExport(resident, owner)) continue
        seen.add(resident.id)
        members.push(exportedMember(resident, role.name))
      }
    }
    if (members.length === 0) throw refusal('empty')
    return this.exportDocument({ kind: 'team', name: circle.name, members })
  }

  /**
   * Parse and normalize Markdown for review without drafting a requisition.
   * @param request - the source Markdown or catalog entry.
   * @param signal - cancels the read.
   * @returns fields the owner will review and the corresponding fingerprint.
   */
  @Remote
  previewTemplate(request: TemplatePreviewRequest, signal: AbortSignal): TemplatePreview {
    this.requireOwner(signal)
    return validateMarkdown(request)
  }

  /**
   * Confirm the reviewed roster as ordinary Workforce requisitions. Repeated requests return the same rows.
   * @param request - reviewed file, target circle, and selected local roles.
   * @param signal - prevents drafting another row after cancellation.
   * @returns committed entries and whether any row still needs to be retried.
   */
  @Remote
  async importTemplate(request: TemplateImportRequest, signal: AbortSignal): Promise<TemplateImportReceipt> {
    const owner = this.requireOwner(signal)
    const { template, fingerprint: reviewed } = validateMarkdown(request)
    if (reviewed !== request.fingerprint) throw refusal('stale')
    if (!Array.isArray(request.roles) || request.roles.length !== template.members.length
      || request.roles.some(role => !isTemplateLabel(role))) throw refusal('role')
    if (typeof request.circleId !== 'string') throw refusal('target')
    const run = this.pending.then(() => this.draft(owner, request, template, reviewed, signal))
    this.pending = run.then(() => undefined, () => undefined)
    return run
  }

  private exportDocument(template: PortableTemplate): TemplateExport {
    const markdown = templateMarkdown(template)
    if (readTemplate(markdown).kind !== 'valid') throw refusal('invalid')
    return { markdown, filename: template.kind === 'team' ? 'team.md' : 'bot.md' }
  }

  private owner(): VerifiedSpaceMember | undefined {
    const invocation = this.ctx.invocation
    if (invocation === undefined) return undefined
    const member = this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined || !this.ctx.org.isOwner(member.principalId)
      || !isActiveHumanSpaceMember(this.ctx.spaceRegistry, member)
      || !matchesOrganizationSpace(this.ctx, this.config, member)) return undefined
    return member
  }

  private requireOwner(signal: AbortSignal): VerifiedSpaceMember {
    signal.throwIfAborted()
    const member = this.owner()
    if (member === undefined) throw refusal('forbidden')
    return member
  }

  private canExport(resident: ResidentView | undefined, owner: VerifiedSpaceMember): resident is ResidentView {
    if (resident === undefined || resident.state === 'archived' || resident.charter.personaPage.spaceId !== owner.spaceId) return false
    try {
      this.ctx.spaceRegistry.assertPageAction(resident.charter.personaPage.pageId, owner.principalId, 'read')
      return true
    } catch (error: unknown) {
      if (error instanceof SpaceStateError) return false
      throw error
    }
  }

  private targetRoles(circleId: CircleId, roles: readonly string[]): readonly string[] {
    if (this.ctx.org.circle(circleId) === undefined) throw refusal('target')
    const store = this.ctx.get('roleTemplates')
    return roles.map((name) => {
      const role = store?.forRole(name)
      if (role === undefined) throw refusal('role')
      return role.name
    })
  }

  private async draft(
    owner: VerifiedSpaceMember, request: TemplateImportRequest, template: PortableTemplate,
    reviewed: string, signal: AbortSignal,
  ): Promise<TemplateImportReceipt> {
    this.assertSameOwner(owner, signal)
    const roles = this.targetRoles(request.circleId, request.roles)
    const saved = new Map(this.ctx.workforce.requisitions({ circleId: request.circleId }).flatMap(row =>
      row.portableImport !== undefined
        ? [[row.portableImport.entryKey, row] as const] : []))
    const entries: TemplateImportEntry[] = []
    for (const [index, member] of template.members.entries()) {
      const role = roles[index]
      this.assertSameOwner(owner, signal)
      if (role === undefined) throw refusal('role')
      const entryKey = `${reviewed}:${index}`
      const existing = saved.get(entryKey)
      if (existing !== undefined) {
        entries.push({ id: existing.id, name: member.name, status: 'existing' })
        continue
      }
      this.targetRoles(request.circleId, [role])
      try {
        const requisition = await this.ctx.workforce.draftRequisition({ kind: 'human', principal: owner.principalId }, {
          circleId: request.circleId,
          role,
          purpose: member.purpose ?? member.role,
          accountabilities: [],
          skills: [],
          tools: [],
          scopes: [],
          kpis: [],
          budget: {},
          justification: `BotMRR v2 roster import for ${member.name}. Default duties will stay inactive.`,
          kind: 'standing',
          portableImport: { entryKey, residentName: member.name },
        })
        entries.push({ id: requisition.id, name: member.name, status: 'created' })
      } catch (error: unknown) {
        this.ctx.logger('org-team-templates').warn('Could not finish drafting portable template roster', error)
        return { status: 'partial', entries }
      }
    }
    return { status: 'complete', entries }
  }

  private assertSameOwner(owner: VerifiedSpaceMember, signal: AbortSignal): void {
    const current = this.requireOwner(signal)
    if (current.principalId !== owner.principalId || current.spaceId !== owner.spaceId) throw refusal('forbidden')
  }
}
