// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { AgentChangeBar, changeSegments } from '../src/client/AgentChanges.tsx'
import { DocsController, type DocsModel } from '../src/client/controller.ts'
import { Docs } from '../src/client/Docs.tsx'
import { en } from '../src/client/locales.ts'
import { parseBlocks, serializeBlocks } from '../src/client/markdown.ts'
import { allTemplates } from '../src/client/templates.ts'
import type { Person } from '../src/client/types.ts'
import { ViewOnlyBar } from '../src/client/ViewOnlyBar.tsx'
import { doc, fakeStore } from './store.support.client.ts'

const t = makeTranslate(en)
const people: Person[] = [
  { id: 'ana', name: 'Ana Chen', kind: 'human', self: true },
  { id: 'agent-scout', name: 'Scout', kind: 'agent', self: false },
]
const peopleSource = { getSnapshot: () => people, subscribe: () => () => undefined }
const NOW = Date.UTC(2026, 11, 2, 12, 0, 0)

function mount(controller: DocsController, openId: string | null = 'plan'): void {
  if (openId !== null) controller.select(openId)
  const useModel = <T,>(select: (model: DocsModel) => T): T =>
    select(useSyncExternalStore(l => controller.source.subscribe(l), () => controller.source.getSnapshot()))
  render(<Docs t={t} useModel={useModel} commands={controller} lang={() => 'en'} now={() => NOW} />)
}

afterEach(cleanup)

describe('empty-page starters', () => {
  it('asks Scout to draft and writes the answer into the open page', async () => {
    const fake = fakeStore([doc('plan', { body: '' })])
    const ask = vi.fn(async () => ({ ok: true as const, text: '## This week\n\nShipped.' }))
    const controller = new DocsController(fake.store as never, peopleSource, ask)
    const edit = vi.spyOn(controller, 'edit')
    mount(controller)
    fireEvent.click(await screen.findByText(en['empty.chip.draft'].replace('{name}', 'Scout')))
    await waitFor(() => { expect(edit).toHaveBeenCalled() })
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ docId: 'plan', agentId: 'agent-scout' }))
    expect(edit.mock.calls[0]?.[0]).toBe('plan')
  })

  it('says why when no model is configured and writes nothing', async () => {
    const fake = fakeStore([doc('plan', { body: '' })])
    const controller = new DocsController(fake.store as never, peopleSource, async () => ({ ok: false, reason: 'unconfigured' }))
    const edit = vi.spyOn(controller, 'edit')
    mount(controller)
    fireEvent.click(await screen.findByText(en['empty.chip.draft'].replace('{name}', 'Scout')))
    expect((await screen.findByRole('alert')).textContent).toContain(en['block.ai.unconfigured'])
    expect(edit).not.toHaveBeenCalled()
  })
})

describe('callout agent marker', () => {
  it('keeps the agent through a parse and serialize round trip', () => {
    const blocks = parseBlocks('> [!note@scout] Check the rollback')
    expect(blocks[0]).toMatchObject({ type: 'callout', agent: 'scout' })
    expect(serializeBlocks(blocks)).toContain('[!note@scout]')
  })
})

describe('view-only bar', () => {
  it('asks for edit access once and then waits for the owner', async () => {
    const request = vi.fn(async () => true)
    const controller = new DocsController(fakeStore([]).store as never, peopleSource, undefined, request)
    render(<ViewOnlyBar t={t} commands={controller} doc={doc('plan', { owner: 'ana' })} people={people} />)
    fireEvent.click(screen.getByRole('button', { name: en['bar.requestEdit'] }))
    const waiting = await screen.findByRole('button', { name: en['bar.waiting'].replace('{name}', 'Ana Chen') })
    expect((waiting as HTMLButtonElement).disabled).toBe(true)
    expect(request).toHaveBeenCalledWith('plan')
  })

  it('still offers the request when the Host cannot say whether one is waiting, and names nobody without an owner', async () => {
    const waiting = vi.fn(async (): Promise<boolean> => { throw new Error('offline') })
    const controller = new DocsController(fakeStore([]).store as never, peopleSource, undefined, async () => true,
      undefined, undefined, waiting)
    render(<ViewOnlyBar t={t} commands={controller} doc={doc('plan')} people={people} />)
    await waitFor(() => { expect(waiting).toHaveBeenCalledWith('plan') })
    fireEvent.click(screen.getByRole('button', { name: en['bar.requestEdit'] }))
    expect(await screen.findByRole('button', { name: en['bar.requested'] })).toBeTruthy()
  })

  it('ignores a waiting answer that arrives after the bar is gone', async () => {
    let answer: (pending: boolean) => void = () => {}
    const controller = new DocsController(fakeStore([]).store as never, peopleSource, undefined, async () => true,
      undefined, undefined, () => new Promise<boolean>((resolve) => { answer = resolve }))
    const view = render(<ViewOnlyBar t={t} commands={controller} doc={doc('plan', { owner: 'ana' })} people={people} />)
    view.unmount()
    answer(true)
    await Promise.resolve()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('offers no request without the Space Remote', () => {
    const controller = new DocsController(fakeStore([]).store as never, peopleSource)
    render(<ViewOnlyBar t={t} commands={controller} doc={doc('plan', { owner: 'ana' })} people={people} />)
    expect(screen.queryByRole('button', { name: en['bar.requestEdit'] })).toBeNull()
  })
})

describe('agent changes', () => {
  const before = 'Goals\n\nReach 90%'
  const after = 'Goals\n\nReach 90% per user'

  it('splits the page into kept and replaced blocks', () => {
    const changed = changeSegments(before, after).filter(segment => segment.changed)
    expect(changed).toHaveLength(1)
    expect(serializeBlocks([...changed[0]!.before])).toContain('Reach 90%')
  })

  it('writes the replaced text back when everything is undone', async () => {
    const onWrite = vi.fn(async (_text: string) => true)
    render(<AgentChangeBar t={t} lang="en" now={NOW} docId="plan" agent={people[1]!} text={after}
      change={{ by: 'agent-scout', revisionId: 'r2', at: NOW, before }} onWrite={onWrite} />)
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: en['bar.undoAll'] }))
    await waitFor(() => { expect(onWrite).toHaveBeenCalled() })
    expect(onWrite.mock.calls[0]?.[0]).not.toContain('per user')
    await waitFor(() => { expect(screen.queryByRole('status')).toBeNull() })
  })
})

describe('templates', () => {
  it('lists Space templates before browser ones and keeps browser space templates local', () => {
    const list = allTemplates(
      [{ id: 's1' as never, rev: 1, title: 'Weekly', body: 'x', isDefault: true, used: 2, createdBy: 'ana', updated: NOW }],
      [{ id: 'l1', title: 'Old', scope: 'space', body: 'y', isDefault: false, used: 0 }],
    )
    expect(list.map(item => [item.id, item.shared === true])).toEqual([['s1', true], ['l1', false]])
  })
})
