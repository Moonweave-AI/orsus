/** Parse the descriptive BotMRR v2 subset without resolving YAML aliases or executable configuration. */

import { parseDocument } from 'yaml'
import { MAX_TEMPLATE_LENGTH, type PortableTemplate, type PortableTemplateMember } from './types.ts'

const MAX_ROWS = 50
const MAX_LABEL_LENGTH = 200
const MAX_PURPOSE_LENGTH = 2000
const OMITTED_METADATA = new Set(['chats', 'memory', 'credentials', 'apiKeys', 'privateBindings'])
const OPTION_FIELDS = ['backupModels', 'skills', 'mcpServers', 'plugins'] as const
const KNOWN_FIELDS = new Set([
  'botmrr', 'kind', 'name', 'role', 'purpose', 'members', 'routines', 'stripped',
  'model', 'runtime', 'approvalMode', 'chiefOfStaff', ...OPTION_FIELDS,
])

type ParsedTemplate =
  | { readonly kind: 'valid'; readonly template: PortableTemplate }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'unsupported'; readonly fields: readonly string[] }

const invalid: ParsedTemplate = { kind: 'invalid' }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Recognize bounded labels for Markdown display and a requisition review.
 * @param value - external or exported label.
 * @returns whether the label is a single, nonblank line of text.
 */
export function isTemplateLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_LABEL_LENGTH && value.trim() !== ''
    && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value)
}

function member(value: unknown): PortableTemplateMember | undefined {
  if (!record(value) || !isTemplateLabel(value.name) || !isTemplateLabel(value.role)) return undefined
  const { purpose } = value
  if (purpose !== undefined && (typeof purpose !== 'string' || purpose.trim() === '' || purpose.length > MAX_PURPOSE_LENGTH)) return undefined
  return {
    name: value.name.trim(),
    role: value.role.trim(),
    ...purpose === undefined ? {} : { purpose: purpose.trim() },
  }
}

function unsupportedFields(data: Record<string, unknown>, body: string): readonly string[] {
  const fields: string[] = []
  if (data.model !== undefined && data.model !== '') fields.push('model')
  if (data.runtime !== undefined && data.runtime !== '') fields.push('runtime')
  if (data.approvalMode !== undefined && data.approvalMode !== 'ask') fields.push('approvalMode')
  if (data.chiefOfStaff !== undefined && data.chiefOfStaff !== false) fields.push('chiefOfStaff')
  for (const key of Object.keys(data).filter(key => !KNOWN_FIELDS.has(key)).slice(0, 12)) {
    fields.push(/^[\p{L}][\p{L}\d_-]{0,39}$/u.test(key) ? key : 'front matter')
  }
  if (data.stripped !== undefined && (!Array.isArray(data.stripped)
    || !data.stripped.every((item: unknown) => typeof item === 'string' && OMITTED_METADATA.has(item)))) fields.push('stripped')
  for (const key of OPTION_FIELDS) {
    const value = data[key]
    if (value !== undefined && (!Array.isArray(value) || value.length !== 0)) fields.push(key)
  }
  if (/^#{1,6}\s.*(?:SOUL|System Instructions)\b/im.test(body)) fields.push('system instructions')
  return fields
}

function routineTitles(value: unknown): readonly string[] | undefined {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > MAX_ROWS) return undefined
  const titles: string[] = []
  for (const row of value) {
    if (!record(row) || !isTemplateLabel(row.title) || row.enabledAfterInstall !== false
      || Object.keys(row).some(key => key !== 'title' && key !== 'enabledAfterInstall')) return undefined
    titles.push(row.title.trim())
  }
  return titles
}

/**
 * Read a bounded BotMRR v2 document. Only roster metadata can enter a requisition.
 * @param markdown - the pasted or uploaded Markdown file.
 * @returns current format, structured refusal, or structural validation failure.
 */
export function readTemplate(markdown: unknown): ParsedTemplate {
  if (typeof markdown !== 'string' || markdown.length > MAX_TEMPLATE_LENGTH) return invalid
  const lines = markdown.replace(/^\uFEFF/u, '').split(/\r?\n/u)
  if (lines[0] !== '---') return invalid
  const end = lines.indexOf('---', 1)
  if (end < 0) return invalid
  let value: unknown
  try {
    const document = parseDocument(lines.slice(1, end).join('\n'), { schema: 'core', uniqueKeys: true })
    if (document.errors.length !== 0 || document.warnings.length !== 0) return invalid
    value = document.toJS({ maxAliasCount: 0 })
  } catch (error: unknown) {
    if (error instanceof Error) return invalid
    throw error
  }
  if (!record(value) || value.botmrr !== 2 || !isTemplateLabel(value.name)) return invalid
  const kind = value.kind ?? 'bot'
  if (kind !== 'team' && kind !== 'bot') return invalid

  const fields = [...unsupportedFields(value, lines.slice(end + 1).join('\n'))]
  const routines = routineTitles(value.routines)
  if (routines === undefined) fields.push('routines')
  const members: PortableTemplateMember[] = []
  if (kind === 'team') {
    if (value.role !== undefined || value.purpose !== undefined) fields.push('team roster')
    if (!Array.isArray(value.members) || value.members.length === 0 || value.members.length > MAX_ROWS) return invalid
    for (const row of value.members) {
      if (record(row) && Object.keys(row).some(key => key !== 'name' && key !== 'role' && key !== 'purpose')) fields.push('member fields')
      const entry = member(row)
      if (entry === undefined) return invalid
      members.push(entry)
    }
  } else {
    if (value.members !== undefined) fields.push('members')
    // Legacy Lab exports have no role field, so choose a local assembly role during review.
    const entry = member({ name: value.name, role: value.role ?? value.name, purpose: value.purpose })
    if (entry === undefined) return invalid
    members.push(entry)
  }
  if (fields.length !== 0) return { kind: 'unsupported', fields: [...new Set(fields)] }
  return { kind: 'valid', template: { kind, name: value.name.trim(), members, pausedRoutines: routines ?? [] } }
}
