/** Per-tab recovery of unpublished automation fields. Approval, runtime and model reply state are never resumed. */
import type { AutomationPanelState } from '../Automations.tsx'
import type { ComposerDraft } from './Create.tsx'
import type { EditorDraft } from './RulePage.tsx'
import { CONDITION_OPS, RECORD_EVENTS, type RuleForm } from './model.ts'
import { CATEGORIES, TEMPLATES } from './templates.ts'

const PREFIX = 'orsus.automations.panel.v1.'
const MAX_CHARS = 128 * 1024
const MAX_SCOPES = 8

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(part => typeof part === 'string')
}

function action(value: unknown): boolean {
  if (!record(value) || (value['raw'] !== undefined && !record(value['raw']))) return false
  switch (value['kind']) {
    case 'notify': return typeof value['text'] === 'string'
    case 'ask-resident': return strings([value['agent'], value['instruction']])
    case 'http': return strings([value['method'], value['url'], value['body']])
    case 'mcp-call': return strings([value['server'], value['tool'], value['args']])
    case 'app-call': return strings([value['connection'], value['operation']]) && record(value['input'])
    case 'keep': return record(value['raw']) && typeof value['raw']['kind'] === 'string'
    default: return false
  }
}

function form(value: unknown): value is RuleForm {
  if (!record(value) || !strings([value['title'], value['project']]) || typeof value['notify'] !== 'boolean'
    || !['skip', 'queue', 'allow'].some(mode => mode === value['overlap']) || typeof value['conditionsKept'] !== 'boolean') return false
  const when = value['trigger']
  return record(when)
    && ['schedule', 'integration', 'chat', 'webhook', 'record', 'other'].some(type => type === when['type'])
    && ['weekly', 'daily', 'cron', 'interval'].some(freq => freq === when['frequency'])
    && RECORD_EVENTS.some(event => event === when['event'])
    && (when['raw'] === undefined || record(when['raw']))
    && ['minutes', 'time', 'cron', 'connection', 'trigger', 'channel', 'hook'].every(key => typeof when[key] === 'string')
    && Array.isArray(when['days']) && when['days'].every(day => Number.isInteger(day) && day >= 0 && day <= 6)
    && Array.isArray(value['actions']) && value['actions'].every(action)
    && Array.isArray(value['conditions']) && value['conditions'].every(row => record(row)
      && strings([row['field'], row['value']]) && CONDITION_OPS.some(op => op === row['op']))
}

function composer(value: unknown): ComposerDraft | undefined {
  if (!record(value)) return undefined
  const { sentence, agent, left, way } = value
  const category = CATEGORIES.find(id => id === value['category'])
  const previewedId = TEMPLATES.find(item => item.id === value['previewedId'])?.id
  if (typeof sentence !== 'string' || (agent !== null && typeof agent !== 'string') || !strings(left)
    || (way !== 'ask' && way !== 'template') || category === undefined || previewedId === undefined) return undefined
  return { sentence, agent, left, way, category, previewedId, state: { kind: 'idle' } }
}

/**
 * Read only the editor data of the active member.
 * @param scope - Encoded Space and member ids.
 * @returns Restored state, or a blank panel if storage is unavailable or malformed.
 */
export function readPanel(scope: string): AutomationPanelState {
  const panel: AutomationPanelState = { edits: new Map() }
  try {
    const raw = window.sessionStorage.getItem(PREFIX + scope)
    if (!raw || raw.length > MAX_CHARS) return panel
    const data: unknown = JSON.parse(raw)
    if (!record(data) || data['scope'] !== scope || !Array.isArray(data['edits'])) return panel
    panel.composer = composer(data['composer'])
    for (const entry of data['edits']) {
      if (!record(entry)) continue
      const { id, base, form: draft, opened, filling } = entry
      if (typeof id !== 'string' || !form(base) || !form(draft) || !strings(opened)) continue
      if (id === '') {
        const { mode, allowed } = data
        if (mode !== 'own' && mode !== 'ask' && mode !== 'template') continue
        if (allowed !== undefined && !strings(allowed)) continue
        panel.draft = { mode, allowed, form: base }
      }
      panel.edits.set(id, {
        base, form: draft, filled: new Map(), opened: new Set(opened),
        filling: filling === 'failed' ? 'failed' : 'idle',
      })
    }
    const current = data['current']
    if (typeof current === 'string' && (current === '' || panel.edits.has(current))) {
      panel.route = current === '' ? { view: 'new' } : { view: 'rule', id: current }
    }
  } catch (_error) {
    // A blocked store or an incomplete record cannot authorize a rule or resume work.
    return { edits: new Map() }
  }
  return panel
}

/**
 * Keep the new rule plus the seven most recent edited rules. Omit unchanged stored rules.
 * @param panel - Panel state owned by the client.
 * @param id - Stored id, or empty for the unpublished rule.
 * @param edit - Current editor snapshot.
 */
export function rememberEdit(panel: AutomationPanelState, id: string, edit: EditorDraft): void {
  panel.edits.delete(id)
  if (id === '' || JSON.stringify(edit.base) !== JSON.stringify(edit.form)) panel.edits.set(id, edit)
  if (panel.edits.size > 8) {
    for (const key of panel.edits.keys()) {
      if (key !== '') { panel.edits.delete(key); break }
    }
  }
}

/**
 * Store fields synchronously so navigation or reload cannot interrupt a pending timer.
 * @param scope - Encoded Space and member ids.
 * @param panel - The unpublished fields.
 * @returns False if the draft could only be kept in memory.
 */
export function writePanel(scope: string, panel: AutomationPanelState): boolean {
  try {
    const key = PREFIX + scope
    const storage = window.sessionStorage
    const composer = panel.composer?.sentence ? { ...panel.composer, state: undefined } : undefined
    if (panel.edits.size === 0 && composer === undefined) {
      storage.removeItem(key)
      return true
    }
    const current = panel.route?.view === 'rule' ? panel.route.id : panel.route?.view === 'new' ? '' : undefined
    const text = JSON.stringify({
      scope, current, composer, mode: panel.draft?.mode, allowed: panel.draft?.allowed,
      edits: [...panel.edits].map(([id, { base, form, opened, filling }]) => ({ id, base, form, opened: [...opened], filling })),
    })
    if (text.length > MAX_CHARS) {
      storage.removeItem(key)
      return false
    }
    const keys = Object.keys(storage).filter(other => other.startsWith(PREFIX) && other !== key)
    for (const stale of keys.slice(0, Math.max(0, keys.length + 1 - MAX_SCOPES))) storage.removeItem(stale)
    storage.setItem(key, text)
    return true
  } catch (_error) {
    // The panel retains its live copy and displays a warning until a write succeeds.
    return false
  }
}
