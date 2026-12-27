import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId, type WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import { ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.cleanup()
})

async function database() {
  const host = await setup()
  hosts.push(host)
  const person = host.human(host.owner)
  const tool: WorkspaceActor = { ...person, agentAuthored: true }
  const { id } = ok<{ id: string }>(await host.domain.act('createDoc', { title: 'Releases', kind: 'db' }, person)).value
  const read = () => {
    const found = host.domain.get('doc', EntityId(id), person) as {
      db?: {
        schema: { id: string; name: string; type: string; show: boolean }[]
        rows: { id: string; title: string; status: string; values?: Record<string, unknown> }[]
      }
    } | undefined
    if (found?.db === undefined) throw new Error('The database has no stored content.')
    return found.db
  }
  const act = async (action: string, input: Record<string, unknown>, actor: WorkspaceActor) =>
    ok<{ id: string }>(await host.domain.act(action, { docId: id, ...input }, actor))
  return { host, person, tool, read, act }
}

describe('columns for the rows an agent writes', () => {
  it('adds a column for each field and value an agent sends, and shows them', async () => {
    const { tool, read, act } = await database()
    await act('createDbRow', {
      title: 'Installer', status: 'progress', date: '2026-12-30', values: { Score: 4, Ready: true, Tags: ['mac'], Link: 'a' },
    }, tool)

    const { schema, rows } = read()
    expect(schema.map(({ name, type, show }) => [name, type, show])).toEqual([
      ['Name', 'text', true], ['Status', 'select', true], ['Target', 'date', true],
      ['Score', 'number', true], ['Ready', 'checkbox', true], ['Tags', 'multi', true], ['Link', 'text', true],
    ])
    const idOf = (name: string) => schema.find(column => column.name === name)!.id
    expect(rows[0]!.values).toEqual({ [idOf('Score')]: 4, [idOf('Ready')]: true, [idOf('Tags')]: ['mac'], [idOf('Link')]: 'a' })
  })

  it('finds a column by name in later rows, updates and imports instead of adding a second one', async () => {
    const { tool, read, act } = await database()
    const { value: { id: rowId } } = await act('createDbRow', { title: 'One', values: { Score: 1 } }, tool)
    const { id: score } = read().schema.at(-1)!

    const changed = await act('updateDbRow', { rowId, patch: { risk: 'high', values: { ' score ': 2 } } }, tool)
    await act('importDbCsv', { rows: [{ title: 'Two', values: { SCORE: 3, Size: 'L' } }] }, tool)

    expect(read().schema.map(column => column.name)).toEqual(['Name', 'Score', 'Risk', 'Size'])
    expect(read().rows.map(row => row.values?.[score])).toEqual([2, 3])
    expect(changed.undo).toBeDefined()
  })

  it('undoes an update that named its column', async () => {
    const { host, person, tool, read, act } = await database()
    const { value: { id: rowId } } = await act('createDbRow', { title: 'One', values: { Score: 1 } }, tool)
    const { id: score } = read().schema.at(-1)!
    const changed = await act('updateDbRow', { rowId, patch: { values: { Score: 2 } } }, tool)

    ok(await host.domain.undo(changed.undo!.id, person))
    expect(read().rows[0]!.values).toEqual({ [score]: 1 })
  })

  it('clears a value without adding a column, and never reuses the id of a deleted column', async () => {
    const { person, tool, read, act } = await database()
    const { value: { id: rowId } } = await act('createDbRow', { title: 'One', values: { Score: 1 } }, tool)
    const [name] = read().schema
    const { id: score } = read().schema.at(-1)!
    await act('updateDbRow', { rowId, patch: { values: { Unknown: null } } }, tool)
    expect(read().schema).toHaveLength(2)

    await act('saveDbViews', { schema: [name] }, person)
    await act('updateDbRow', { rowId, patch: { values: { Size: 'L' } } }, tool)
    expect(read().schema.at(-1)!.name).toBe('Size')
    expect(read().schema.at(-1)!.id).not.toBe(score)
  })

  it('leaves the columns alone when a person adds a row', async () => {
    const { person, read, act } = await database()
    await act('createDbRow', { title: 'One', status: 'done', values: { extra: 1 } }, person)
    expect(read().schema.map(column => column.name)).toEqual(['Name'])
    expect(read().rows[0]!.values).toEqual({ extra: 1 })
  })
})
