import { describe, expect, it, vi } from 'vitest'
import { AgentWrites, type AgentWriteStore } from '../src/agent-writes.ts'

const at = { spaceId: 's1', path: 'notes/a.md' }

describe('agent write ledger', () => {
  it('keeps the text before the turn and offers it while the file holds what the agent left', () => {
    const writes = new AgentWrites()
    const session = {}
    const cancel = vi.fn()
    let text = 'one'
    const of = () => writes.of('s1', 'notes/a.md', () => text)

    expect(writes.begin(at, 'scout', 'one', { session, sessionIds: [], cancel })).toBe(true)
    writes.wrote(at, session, 'two')
    expect(writes.begin(at, 'scout', 'two', { session, sessionIds: [], cancel })).toBe(false)
    text = 'two'
    expect(of()).toEqual({ by: 'scout', writing: true, before: 'one' })
    expect(writes.cancel('s1', 'notes/a.md')).toBe(true)
    expect(cancel).toHaveBeenCalledTimes(1)

    expect(writes.end(session)).toEqual([at])
    expect(of()).toEqual({ by: 'scout', writing: false, before: 'one' })
    expect(writes.cancel('s1', 'notes/a.md')).toBe(false)
    text = 'edited by a member'
    expect(of()).toBeUndefined()
    text = 'two'
    expect(of()).toBeUndefined()
  })

  it('drops a write that never landed, and one below a moved folder', () => {
    const writes = new AgentWrites()
    const session = {}
    writes.begin(at, 'scout', undefined, { session, sessionIds: [], cancel: () => {} })
    expect(writes.of('s1', 'notes/a.md', () => undefined)).toEqual({ by: 'scout', writing: true })
    expect(writes.of('s2', 'notes/a.md', () => undefined)).toBeUndefined()
    writes.end(session)
    expect(writes.of('s1', 'notes/a.md', () => undefined)).toBeUndefined()

    writes.begin(at, 'scout', 'one', { session, sessionIds: [], cancel: () => {} })
    writes.forget('s1', 'notes')
    expect(writes.of('s1', 'notes/a.md', () => 'one')).toBeUndefined()
  })
})

describe('stored agent writes', () => {
  it('stores a landed write, starts a later ledger from it, and removes it when it no longer holds', () => {
    const rows = new Map<string, Parameters<AgentWriteStore['put']>[1]>()
    const store: AgentWriteStore = { put: (id, row) => { rows.set(id, row) }, delete: (id) => { rows.delete(id) } }
    const first = new AgentWrites([], store)
    const session = {}
    first.begin(at, 'scout', 'one', { session, sessionIds: [], cancel: () => {} })
    expect(rows.size).toBe(0)
    first.wrote(at, session, 'two')
    first.begin({ spaceId: 's1', path: 'new.md' }, 'scout', undefined, { session, sessionIds: [], cancel: () => {} })
    first.wrote({ spaceId: 's1', path: 'new.md' }, session, 'fresh')

    const second = new AgentWrites(rows.values(), store)
    expect(second.of('s1', 'notes/a.md', () => 'two')).toEqual({ by: 'scout', writing: false, before: 'one' })
    expect(second.of('s1', 'new.md', () => 'fresh')).toEqual({ by: 'scout', writing: false })
    expect(second.of('s1', 'notes/a.md', () => 'edited by a member')).toBeUndefined()
    second.forget('s1', 'new.md')
    expect(rows.size).toBe(0)
  })

  it('removes the stored row when a new turn starts writing the file', () => {
    const remove = vi.fn()
    const writes = new AgentWrites([{ spaceId: 's1', path: 'notes/a.md', by: 'scout', after: 'two' }], { put: () => {}, delete: remove })
    writes.begin(at, 'scribe', 'two', { session: {}, sessionIds: [], cancel: () => {} })
    expect(remove).toHaveBeenCalledExactlyOnceWith('s1\0notes/a.md')
  })
})

describe('agent writes of other turns and files', () => {
  it('ignores text reported for another Session or for a file too large to read back', () => {
    const writes = new AgentWrites()
    const session = {}
    writes.begin(at, 'scout', 'one', { session, sessionIds: [], cancel: () => {} })
    writes.wrote(at, {}, 'from another turn')
    writes.wrote(at, session, undefined)
    expect(writes.end(session)).toEqual([at])
    expect(writes.of('s1', 'notes/a.md', () => 'one')).toBeUndefined()
  })

  it('leaves other files and other turns alone when one is dropped or ends', () => {
    const writes = new AgentWrites()
    const first = {}
    const second = {}
    const other = { spaceId: 's1', path: 'b.md' }
    writes.begin(at, 'scout', 'one', { session: first, sessionIds: [], cancel: () => {} })
    writes.begin(other, 'scribe', 'two', { session: second, sessionIds: [], cancel: () => {} })
    writes.forget('s1', 'note')
    writes.forget('s2', 'notes')
    expect(writes.end(first)).toEqual([at])
    expect(writes.of('s1', 'b.md', () => undefined)).toEqual({ by: 'scribe', writing: true, before: 'two' })
  })
})
