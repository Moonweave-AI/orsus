/** Workspace requests of agents read as sentences in both languages. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { en, zh } from '../src/inbox/locales.ts'
import { localizedItem, type InboxTranslate } from '../src/inbox/model.ts'
import { requestValues, requestWords } from '../src/inbox/request.ts'
import type { InboxEntity } from '../src/inbox/kinds.ts'

const translate = (dictionary: Record<string, string>): InboxTranslate => (key, params) =>
  Object.entries(params ?? {}).reduce((out, [name, value]) => out.replaceAll(`{${name}}`, String(value)), dictionary[key] ?? key)
const english = translate(en)

/** Keys an agent can raise whose action has no `ask` of its own, so the request carries the `text` key. */
const TEXT_KEYS = [
  'checkpoint.reopened', 'persona.edit', 'people.agent-renamed', 'people.agent-updated', 'people.autonomy-set', 'people.handoff',
  'people.member-updated', 'people.plugin-enabled', 'people.credential-created', 'people.credential-rotated',
  'people.extension-inspected', 'people.connector-tested', 'people.connector-expired', 'people.space-renamed',
  'people.space-restored', 'people.team-created', 'people.team-renamed', 'people.team-deleted', 'people.team-restored',
  'people.team-owner-set', 'people.role-created', 'people.role-updated', 'people.role-deleted', 'people.role-restored',
  'people.role-assigned',
  'schedule.created', 'schedule.updated', 'schedule.resumed', 'schedule.paused', 'schedule.deleted',
  'automation.created', 'automation.updated', 'automation.enabled', 'automation.disabled', 'automation.deleted', 'run.manual',
]

/** Every `ask` and `consequence` key the experimental Host packages write. */
function sourceKeys(): string[] {
  const root = join(import.meta.dirname, '../..')
  const keys = new Set(['doc.restrict-ask', 'doc.unrestrict-ask'])
  for (const name of readdirSync(root)) {
    let files: string[]
    try {
      files = readdirSync(join(root, name, 'src'), { recursive: true, encoding: 'utf8' })
    } catch { continue /* ENOENT: a directory without sources. */ }
    for (const file of files.filter(path => path.endsWith('.ts'))) {
      const source = readFileSync(join(root, name, 'src', file), 'utf8')
      for (const match of source.matchAll(/\b(?:ask|consequence): (?:\{\s*key: |this\.text\()'([\w.-]+)'/gu)) keys.add(match[1] as string)
    }
  }
  return [...keys]
}

const entity = (over: Partial<InboxEntity>): InboxEntity => ({
  id: 'i1', title: 'Approval requested: task.delete-ask', body: 'task.delete-ask\nid: CAN-12', kind: 'approval', agent: 'a1',
  ...over,
} as InboxEntity)

describe('workspace request words', () => {
  it('has a sentence in both languages for every key an agent can raise', () => {
    const keys = [...sourceKeys(), ...TEXT_KEYS]
    expect(keys.length).toBeGreaterThan(40)
    expect(keys.filter(key => !Object.hasOwn(zh, `request.${key}`) || !Object.hasOwn(en, `request.${key}`))).toEqual([])
  })

  it('words a request with its readable id and consequence', () => {
    const item = entity({ request: { action: 'purgeTask', text: { key: 'task.purge-ask', params: { id: 'CAN-12' } }, consequence: { key: 'task.purge-consequence' } } })
    expect(localizedItem(item, english)).toMatchObject({
      title: 'Permanently delete task CAN-12', body: 'This cannot be undone', consequence: 'This cannot be undone',
    })
  })

  it('shows a person by name and leaves out an id it cannot resolve', () => {
    const request = { action: 'shareDoc', text: { key: 'doc.share-ask', params: { title: 'Plan', who: 'p-91', role: 'edit' } } }
    expect(requestWords(request, english, () => 'Ada')).toEqual({ title: 'Share the document "Plan"', detail: 'For Ada, access: can edit' })
    expect(requestWords(request, english)).toEqual({ title: 'Share the document "Plan"' })
    expect(requestWords({ action: 'handoff', text: { key: 'people.handoff', params: { from: 'p-1', to: 'p-2' } } }, english))
      .toEqual({ title: 'Hand over the duties of a member' })
  })

  it('says when an automation starts and all it does, without hiding a value', () => {
    const params = {
      title: 'Weekly digest', trigger: '{"type":"schedule","cron":"0 9 * * 1"}', conditions: '[{"field":"project","is":"p-a"}]',
      actions: '[{"type":"prompt","text":"Collect\\nand send"},{"type":"post","to":"#team"}]',
    }
    expect(requestWords({ action: 'saveAutomation', text: { key: 'automation.created', params } }, english)).toEqual({
      title: 'Create the automation "Weekly digest"',
      detail: ['Starts with: type: schedule, cron: 0 9 * * 1', 'field: project, is: p-a',
        'Steps: 1. type: prompt, text: "Collect\\nand send"', '2. type: post, to: #team'].join('\n'),
    })
  })

  it('falls back to one sentence for a key without words', () => {
    expect(requestWords({ action: 'later', text: { key: 'later.new-ask', params: { id: 'x' } } }, english))
      .toEqual({ title: 'Asks to run an action that needs your approval' })
  })

  it('reads an item stored without a request as the same sentence', () => {
    const item = localizedItem(entity({ consequence: 'task.purge-consequence' }), english)
    expect(item).toMatchObject({ title: 'Asks to run an action that needs your approval', body: '' })
    expect(item).not.toHaveProperty('consequence')
  })
})

describe('requestValues', () => {
  it('lists the values of a request, one per line', () => {
    expect(requestValues('{"id":"atlas","prompt":"Reply in French.\\nBe brief.","tags":["a","b"],"on":false}'))
      .toBe('id: atlas\nprompt: Reply in French.\nBe brief.\ntags: ["a","b"]\non: false')
  })

  it('shows other stored input as it is, and nothing for an empty input', () => {
    expect(requestValues('not json')).toBe('not json')
    expect(requestValues('["a"]')).toBe('["a"]')
    expect(requestValues('{}')).toBeUndefined()
    expect(requestValues(undefined)).toBeUndefined()
  })
})
