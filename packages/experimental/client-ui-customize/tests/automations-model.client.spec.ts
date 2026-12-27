// @vitest-environment jsdom
/** The rule editor's state: stored rules become fields and back, missing values are named, and the list filters. */
import { describe, expect, it } from 'vitest'
import { formOfTemplate, TEMPLATES } from '../src/client/automations/templates.ts'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { AutomationItem } from '../src/client/controller.ts'
import { en } from '../src/client/locales.ts'
import { connectionsOf } from '../src/client/automations/apps.ts'
import {
  actionWords, conditionRowsOf, conditionsOf, draftOf, emptyForm, factsOf, formOf, mergeForm, outsideActions, problemsOf, triggerFormOf,
  triggerSpecOf, triggerWords, visibleRules, type RuleForm,
} from '../src/client/automations/model.ts'
import { formOfReply, proposalPrompt } from '../src/client/automations/proposal.ts'
import { automationsHash, parseAutomationsHash } from '../src/client/automations/route.ts'
import { directory } from './automations-fixtures.client.ts'

const t = makeTranslate(en)
const connections = connectionsOf(directory)
const item = (patch: Partial<AutomationItem> = {}): AutomationItem => ({
  kind: 'automation', id: 'r1', title: 'Rule', owner: 'a1', cadence: 'webhook:ci', on: true, overlap: 'skip', notify: true, history: [], ...patch,
})

describe('addresses', () => {
  it('reads the list, a new rule, and a rule whose id holds a colon', () => {
    expect(parseAutomationsHash('#/automations')).toEqual({ view: 'list' })
    expect(parseAutomationsHash('#/automations/new?connection=c1')).toEqual({ view: 'new' })
    const hash = automationsHash({ view: 'rule', id: 'space:Ab/1' })
    expect(parseAutomationsHash(hash)).toEqual({ view: 'rule', id: 'space:Ab/1' })
    expect(parseAutomationsHash('#/automations/%E0%A4%A')).toEqual({ view: 'rule', id: '%E0%A4%A' })
  })
})

describe('triggers', () => {
  it('reads every stored timing and event and writes it back', () => {
    for (const spec of [
      { kind: 'schedule', everyMinutes: 30 }, { kind: 'schedule', cron: '0 12 * * *' },
      { kind: 'schedule', weekly: { days: [1, 4], minute: 570 } }, { kind: 'integration', connection: 'c1', trigger: 'issue.opened' },
      { kind: 'chat.message', channel: 'general' }, { kind: 'webhook', hook: 'ci' }, { kind: 'mention' },
    ]) expect(triggerSpecOf(triggerFormOf(spec))).toEqual(spec)
    const kept = { kind: 'form.submitted', formPageId: 'p' }
    expect(triggerSpecOf(triggerFormOf(kept))).toBe(kept)
  })

  it('answers nothing while a value is missing', () => {
    const base = emptyForm().trigger
    expect(triggerSpecOf({ ...base, days: [] })).toBeUndefined()
    expect(triggerSpecOf({ ...base, time: '25:00' })).toBeUndefined()
    expect(triggerSpecOf({ ...base, frequency: 'interval', minutes: '0' })).toBeUndefined()
    expect(triggerSpecOf({ ...base, frequency: 'cron', cron: 'nonsense' })).toBeUndefined()
    expect(triggerSpecOf({ ...base, type: 'integration', connection: 'c1' })).toBeUndefined()
    expect(triggerSpecOf({ ...base, type: 'webhook' })).toBeUndefined()
  })
})

describe('conditions', () => {
  it('compares event values for app changes and record properties for workspace events', () => {
    const rows = [{ field: 'title', op: 'contains' as const, value: 'crash' }, { field: 'count', op: 'greater' as const, value: '3' }]
    const events = conditionsOf(rows, 'integration')
    expect(events).toEqual({ kind: 'all', of: [{ kind: 'event', field: 'title', op: 'contains', value: 'crash' }, { kind: 'event', field: 'count', op: 'greater', value: 3 }] })
    expect(conditionRowsOf(events).rows).toEqual(rows)
    expect(conditionsOf(rows.slice(0, 1), 'record')).toEqual({ kind: 'property', propertyId: 'title', op: 'contains', value: 'crash' })
    expect(conditionsOf([], 'integration')).toEqual({ kind: 'all', of: [] })
  })

  it('keeps a condition tree that rows cannot show', () => {
    expect(conditionRowsOf({ kind: 'any', of: [] })).toEqual({ rows: [], kept: true })
    expect(conditionRowsOf({ kind: 'all', of: [{ kind: 'member', field: 'actor', in: ['u1'] }] }).kept).toBe(true)
  })
})

const appRule: RuleForm = {
  ...emptyForm('a1'), title: 'Bugs',
  trigger: { ...emptyForm().trigger, type: 'integration', connection: 'c1', trigger: 'issue.opened' },
  actions: [{ kind: 'app-call', connection: 'c1', operation: 'comment.add', input: { body: 'seen {{event.title}}' } }],
}

describe('saving', () => {
  it('names what is missing before a rule can be saved', () => {
    expect(problemsOf(emptyForm('a1'), connections).map(problem => problem.key)).toEqual(['au.miss.name', 'au.miss.instruction'])
    const incomplete: RuleForm = { ...appRule, actions: [{ kind: 'app-call', connection: 'c1', operation: 'comment.add', input: {} }] }
    expect(problemsOf(incomplete, connections)).toEqual([{ key: 'au.miss.input', params: { field: 'body' } }])
    expect(problemsOf(appRule, [])).toEqual([{ key: 'au.miss.connection' }])
    expect(problemsOf(appRule, connections)).toEqual([])
  })

  it('writes an app rule as an event automation and asks for approval of steps that change something', () => {
    expect(draftOf(appRule, undefined, connections)).toEqual({
      kind: 'automation', title: 'Bugs', cadence: 'integration:issue.opened', overlap: 'skip', notify: true,
      actions: [{ kind: 'app-call', connection: 'c1', operation: 'comment.add', input: { body: 'seen {{event.title}}' } }],
      triggerSpec: { kind: 'integration', connection: 'c1', trigger: 'issue.opened' },
      approveExternal: true,
    })
    expect(outsideActions([{ kind: 'app-call', connection: 'c1', operation: 'issue.list', input: {} }], connections)).toEqual([])
    expect(outsideActions([{ kind: 'notify', text: 'hi' }, { kind: 'http', method: 'POST', url: 'https://x.test', body: '' }], connections)).toHaveLength(1)
  })

  it('leaves unchanged sections of a stored rule out of an edit', () => {
    const stored = item({
      triggerSpec: { kind: 'webhook', hook: 'ci' }, conditions: { kind: 'any', of: [] },
      actions: [{ kind: 'ask-resident', resident: 'a1', instruction: 'look', autonomyCap: 1, budgetCap: 5 }],
    })
    const form = formOf(stored)
    expect(draftOf({ ...form, title: 'Renamed' }, stored, connections)).toEqual({
      kind: 'automation', title: 'Renamed', cadence: 'webhook:ci', overlap: 'skip', notify: true, approveExternal: false,
    })
    const changed = draftOf({ ...form, actions: [{ ...form.actions[0]!, instruction: 'fix' } as never] }, stored, connections)
    expect(changed.actions).toEqual([{ kind: 'ask-resident', resident: 'a1', instruction: 'fix', autonomyCap: 1, budgetCap: 5 }])
    expect(changed).toMatchObject({ owner: 'a1', instruction: 'fix' })
    expect(changed).not.toHaveProperty('conditions')
  })

  it('says the rule in words', () => {
    const names = { t, connections, agents: [{ id: 'a1', name: 'Atlas' }] }
    expect(triggerWords(appRule.trigger, names)).toBe('Issue opened in Work repo')
    expect(actionWords(appRule.actions[0]!, names)).toBe('“Comment” in Work repo')
    expect(triggerWords(emptyForm().trigger, names)).toBe('Every Mon at 09:00')
  })
})

describe('list', () => {
  const now = Date.UTC(2026, 11, 24)
  const rules = [
    item({ id: 'a', title: 'Zeta', createdAt: 1, history: [{ id: 'x', at: now - 1000, status: 'failed', outcome: 'failed', by: 'system' }] }),
    item({ id: 'b', title: 'Alpha', createdAt: 2, on: false, owner: 'u1', lastRun: { at: now, outcome: 'succeeded' }, runs30d: 12 }),
  ]
  const show = (patch: Partial<Parameters<typeof visibleRules>[1]>) =>
    visibleRules(rules, { filters: {}, order: 'created', showOff: true, query: '', ...patch }, now).map(rule => rule.id)

  it('prefers the Host counters over the kept history', () => {
    expect(factsOf(rules[0]!, now)).toMatchObject({ runs30d: 1, last: { outcome: 'failed' } })
    expect(factsOf(rules[1]!, now)).toMatchObject({ runs30d: 12 })
  })

  it('applies several filters together, orders, searches, and hides switched-off rules', () => {
    expect(show({})).toEqual(['b', 'a'])
    expect(show({ order: 'name' })).toEqual(['b', 'a'])
    expect(show({ order: 'runs' })).toEqual(['b', 'a'])
    expect(show({ filters: { last: 'failed', runs: '1-9' } })).toEqual(['a'])
    expect(show({ filters: { owner: 'u1', last: 'failed' } })).toEqual([])
    expect(show({ showOff: false })).toEqual(['a'])
    expect(show({ query: 'alp' })).toEqual(['b'])
  })
})

describe('drafted rules', () => {
  it('reads schedule JSON while refusing to discard unsupported conditions or actions', () => {
    const rule = { triggerKind: 'schedule', triggerFields: { everyMinutes: 1 }, actions: [{ kind: 'ask-resident', fields: { resident: 'a1', instruction: 'Read news' } }] }
    const read = (patch: object) => formOfReply('```json\n' + JSON.stringify({ ...rule, ...patch }) + '\n```', 'request', 'a2')
    expect(read({})).toMatchObject({ trigger: { minutes: '1' }, actions: [{ agent: 'a1', instruction: 'Read news' }] })
    expect(read({ conditions: [{ op: 'unknown' }] })).toBeUndefined()
    expect(read({ actions: [...rule.actions, { kind: 'unknown' }] })).toBeUndefined()
  })

  it('reviews concrete instructions without requesting a new rule', () => {
    const rule = { ...emptyForm('a1'), actions: [{ kind: 'ask-resident' as const, agent: 'a1', instruction: 'Read news' }] }
    const prompt = proposalPrompt('Check this', { agents: [], connections: [], mode: 'check', rule })
    expect(prompt).toContain('Read news')
    expect(prompt).not.toContain('automation-rule')
  })

  it('tells the agent which ids it may use', () => {
    const prompt = proposalPrompt(' Watch bugs ', { agents: [{ id: 'a1', name: 'Atlas' }], connections })
    expect(prompt).toContain('Watch bugs')
    expect(prompt).toContain('- a1: Atlas')
    expect(prompt).toContain('issue.opened')
  })

  it('fills the editor from the last rule block of a reply', () => {
    const reply = [
      'Here is the rule.',
      '```automation-rule',
      JSON.stringify({
        name: 'Bugs', triggerKind: 'integration', triggerFields: { connection: 'c1', trigger: 'issue.opened' }, combiner: 'all',
        conditions: [{ kind: 'event', fields: { field: 'title', op: 'contains', value: 'crash' } }],
        actions: [{ kind: 'app-call', connection: 'c1', operation: 'comment.add', input: '{"body":"on it"}' }],
      }),
      '```',
    ].join('\n')
    expect(formOfReply(reply, 'sentence', 'a1')).toMatchObject({
      title: 'Bugs', trigger: { type: 'integration', connection: 'c1', trigger: 'issue.opened' },
      conditions: [{ field: 'title', op: 'contains', value: 'crash' }],
      actions: [{ kind: 'app-call', input: { body: 'on it' } }],
    })
  })

  it('reads a weekly schedule and fills a missing instruction with the sentence', () => {
    const reply = '```automation-rule\n{"triggerKind":"schedule","triggerFields":{"days":"Friday","time":"16:00"},"actions":[{"kind":"ask-resident"}]}\n```'
    expect(formOfReply(reply, 'Sum up the week', 'a1')).toMatchObject({
      title: 'Sum up the week', trigger: { frequency: 'weekly', days: [5], time: '16:00' },
      actions: [{ kind: 'ask-resident', agent: 'a1', instruction: 'Sum up the week' }],
    })
  })

  it('reads nothing from a reply without a usable block', () => {
    expect(formOfReply('Which channel?', 's', '')).toBeUndefined()
    expect(formOfReply('```automation-rule\nnot json\n```', 's', '')).toBeUndefined()
    expect(formOfReply('```automation-rule\n{"triggerKind":"unknown"}\n```', 's', '')).toBeUndefined()
  })
})

describe('a newer rule taken into an edited form', () => {
  const base = emptyForm('a1')
  const step = { kind: 'notify', text: 'Done' } as const

  it('keeps the trigger source with its conditions when either was changed', () => {
    const current: RuleForm = { ...base, conditions: [{ field: 'title', op: 'contains', value: 'bug' }] }
    const next: RuleForm = { ...base, trigger: { ...base.trigger, type: 'chat', channel: 'c' } }
    const merged = mergeForm(base, current, next)
    expect(merged.trigger).toEqual({ ...base.trigger, channel: 'c' })
    expect(merged.conditions).toEqual(current.conditions)
  })

  it('keeps the steps the member changed, added, or removed', () => {
    const two: RuleForm = { ...base, actions: [...base.actions, step] }
    expect(mergeForm(base, two, { ...base, actions: [step] }).actions).toEqual(two.actions)
    const edited: RuleForm = { ...two, actions: [two.actions[0]!, { kind: 'notify', text: 'Mine' }] }
    const next: RuleForm = { ...two, actions: [step] }
    expect(mergeForm(two, edited, next).actions).toEqual([step, { kind: 'notify', text: 'Mine' }])
  })
})

describe('drafting a reply in one group', () => {
  it('requires the member to select a visible group containing the agent and keeps that id on reopen', () => {
    const template = TEMPLATES.find(candidate => candidate.id === 'answers')
    if (template === undefined) throw new Error('missing template')
    const base = formOfTemplate(template, t, 'a1', [])
    expect(problemsOf(base, [])).toContainEqual({ key: 'au.miss.replyGroup' })
    const form = { ...base, trigger: { ...base.trigger, channel: 'orsus:reply-draft:g1' } }
    const group = { id: 'g1', name: 'Launch', members: ['a1'] }
    expect(problemsOf(form, [], [{ ...group, id: 'g2' }])).toContainEqual({ key: 'au.miss.replyGroup' })
    expect(problemsOf(form, [], [{ ...group, members: [] }])).toContainEqual({ key: 'au.miss.replyAgent' })
    expect(problemsOf(form, [], [group])).toEqual([])
    const draft = draftOf(form, undefined, [])
    expect(draft.triggerSpec).toEqual({ kind: 'chat.message', channel: 'orsus:reply-draft:g1' })
    expect(draft.actions).toMatchObject([{ kind: 'ask-resident', autonomyCap: 1, resident: 'a1' }])
    expect(formOf(item({ triggerSpec: draft.triggerSpec })).trigger.channel).toBe(form.trigger.channel)
    const ordinary = { ...form, trigger: { ...form.trigger, channel: '' } }
    expect(problemsOf(ordinary, [])).toEqual([])
    expect(draftOf(ordinary, undefined, []).triggerSpec).toEqual({ kind: 'chat.message' })
  })

  it('does not let a model choose a recipient or attach a sender to a reply draft', () => {
    const proposal = { triggerKind: 'chat.message', triggerFields: { channel: 'guessed' }, actions: [{ kind: 'ask-resident' }] }
    const reply = (data: object) => formOfReply('```automation-rule\n' + JSON.stringify(data) + '\n```', 'Draft a reply', 'a1')
    expect(reply(proposal)?.trigger.channel).toBe('orsus:reply-draft:')
    expect(reply({ ...proposal, actions: [...proposal.actions, { kind: 'notify', fields: { text: 'post' } }] })).toBeUndefined()
  })
})
