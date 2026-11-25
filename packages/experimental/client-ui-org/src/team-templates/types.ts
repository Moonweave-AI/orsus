/** Portable organization template documents and authenticated review requests. */

import type { CircleId } from '@moonweaveai/dsh-experimental-org'
import type { ResidentId } from '@moonweaveai/dsh-experimental-resident'
import type { RequisitionId } from '@moonweaveai/dsh-experimental-workforce'

/** Maximum Markdown template document length in UTF-16 code units. */
export const MAX_TEMPLATE_LENGTH = 32_768

/** Descriptive fields that can be carried into a hiring requisition. */
export interface PortableTemplateMember {
  readonly name: string
  readonly role: string
  readonly purpose?: string
}

/** Reviewed contents of a BotMRR v2 file. Routine titles are informational. */
export interface PortableTemplate {
  readonly kind: 'team' | 'bot'
  readonly name: string
  readonly members: readonly PortableTemplateMember[]
  readonly pausedRoutines?: readonly string[]
}

/** Circles, residents, and local assembly roles selectable by the owner. */
export interface TemplateDirectory {
  readonly circles: readonly { readonly id: CircleId; readonly name: string }[]
  readonly residents: readonly { readonly id: ResidentId; readonly name: string }[]
  readonly roles: readonly string[]
}

/** Select exactly one organization directory entry to export. */
export type TemplateExportRequest =
  | { readonly kind: 'team'; readonly circleId: CircleId }
  | { readonly kind: 'bot'; readonly residentId: ResidentId }

/** A portable Markdown file ready to inspect or copy. */
export interface TemplateExport {
  readonly markdown: string
  readonly filename: 'team.md' | 'bot.md'
}

/** Content the owner pasted or selected from the catalog. */
export interface TemplatePreviewRequest {
  readonly markdown: string
}

/** Parsed content and its server-derived review fingerprint. */
export interface TemplatePreview {
  readonly template: PortableTemplate
  readonly fingerprint: string
}

/** Confirm previously reviewed content and its local role selections in document order. */
export interface TemplateImportRequest extends TemplatePreviewRequest {
  readonly fingerprint: string
  readonly circleId: CircleId
  readonly roles: readonly string[]
}

/** Ordinary Workforce requisition reached by one imported roster row. */
export interface TemplateImportEntry {
  readonly id: RequisitionId
  readonly name: string
  readonly status: 'created' | 'existing'
}

/** Drafts that reached Workforce. Repeat the confirmed import to retry missing entries. */
export interface TemplateImportReceipt {
  readonly entries: readonly TemplateImportEntry[]
  readonly status: 'complete' | 'partial'
}

/** Stable refusal reasons localized by the browser. */
export type TemplateRefusal = 'forbidden' | 'invalid' | 'unsupported' | 'empty' | 'stale' | 'role' | 'target'

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** An unauthorized action, unsupported file, or out-of-date review. */
    'org-team-templates/refused': {
      readonly reason: TemplateRefusal
      readonly fields?: readonly string[]
    }
  }
}

/**
 * Render the supported descriptive subset as YAML front matter in a Markdown document.
 * @param template - the allowlisted portable team or member fields.
 * @returns the Markdown file.
 */
export function templateMarkdown(template: PortableTemplate): string {
  const frontMatter = template.kind === 'team'
    ? [`members: ${JSON.stringify(template.members)}`]
    : [
      `role: ${JSON.stringify(template.members[0]?.role)}`,
      ...template.members[0]?.purpose === undefined ? [] : [`purpose: ${JSON.stringify(template.members[0].purpose)}`],
    ]
  return [
    '---',
    'botmrr: 2',
    `kind: ${template.kind}`,
    `name: ${JSON.stringify(template.name)}`,
    ...frontMatter,
    ...template.pausedRoutines === undefined ? [] : [
      `routines: ${JSON.stringify(template.pausedRoutines.map(title => ({ title, enabledAfterInstall: false })))}`,
    ],
    '---',
    '',
  ].join('\n')
}
