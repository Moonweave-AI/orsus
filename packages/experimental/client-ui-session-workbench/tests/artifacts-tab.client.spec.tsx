// @vitest-environment jsdom
/** Artifacts tab: listing, preview, opening and the states without a list. */
import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { SessionArtifactsValue } from '@moonweaveai/orsus-api-session-controller/types'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ArtifactsGlyph, ArtifactsTab, ArtifactsTitle, type ArtifactsTabProps } from '../src/client/ArtifactsTab.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const SESSION = 's-1' as SessionId
const VALUE: SessionArtifactsValue = {
  artifacts: [
    { kind: 'changed', seq: 1, turn: 1, path: 'src/a.ts', added: 1, deleted: 0 },
    { kind: 'presented', seq: 2, turn: 1, path: 'out/report.md', description: 'Weekly report' },
    { kind: 'changed', seq: 3, turn: 2, path: 'src/a.ts', added: 4, deleted: 2 },
  ],
  expiredTurns: [],
}

function mount(listArtifacts: () => Promise<SessionArtifactsValue>, readArtifact = async () => 'file text') {
  const openArtifact = vi.fn()
  const props = {
    sessionId: SESSION,
    useTabInfo: () => ({ tab: { visible: true } }),
    listArtifacts,
    readArtifact,
    openArtifact,
    t: (key: string) => (en as Record<string, string>)[key] ?? key,
  } as ArtifactsTabProps
  const view = render(<ArtifactsTab {...props} />)
  const rows = (): HTMLButtonElement[] => [...view.container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')]
  return { view, rows, openArtifact }
}

describe('ArtifactsTab', () => {
  it('lists the latest artifact of each file, newest first, and opens one to its text', async () => {
    const { view, rows, openArtifact } = mount(async () => VALUE)
    await waitFor(() => { expect(rows()).toHaveLength(2) })
    expect(rows().map(row => row.title)).toEqual(['out/report.md', 'src/a.ts'])
    expect(rows()[1]!.textContent).toContain('+4 −2')
    fireEvent.click(rows()[1]!)
    await waitFor(() => { expect(view.container.querySelector('pre')?.textContent).toBe('file text') })
    fireEvent.click([...view.container.querySelectorAll('button')].find(button => button.textContent === en['artifacts.openFile'])!)
    expect(openArtifact).toHaveBeenCalledWith(SESSION, 'src/a.ts')
  })

  it('says that a file has no readable text', async () => {
    const { view, rows } = mount(async () => VALUE, async () => { throw new Error('binary') })
    await waitFor(() => { expect(rows()).toHaveLength(2) })
    fireEvent.click(rows()[0]!)
    await waitFor(() => { expect(view.container.textContent).toContain(en['artifacts.unreadable']) })
  })

  it('reads again after a failure and states an empty Session', async () => {
    const list = vi.fn<() => Promise<SessionArtifactsValue>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ artifacts: [], expiredTurns: [] })
    const { view } = mount(list)
    await waitFor(() => { expect(view.container.querySelector('[role="alert"]')).not.toBeNull() })
    fireEvent.click(view.container.querySelector('button')!)
    await waitFor(() => { expect(view.container.textContent).toContain(en['artifacts.empty']) })
  })
})

describe('ArtifactsTab rows', () => {
  const described: SessionArtifactsValue = {
    artifacts: [
      { kind: 'changed', seq: 1, turn: 1, path: 'src/bare.ts' },
      { kind: 'presented', seq: 2, turn: 1, path: 'out/fix.patch' },
      { kind: 'presented', seq: 3, turn: 2, path: 'out/sheet.csv', display: 'Sales table' },
    ],
    expiredTurns: [1],
  } as never

  it('names each file, states what is known about it, closes it again and says when turns expired', async () => {
    const { view, rows } = mount(async () => described)
    await waitFor(() => { expect(rows()).toHaveLength(3) })
    expect(rows().map(row => row.textContent)).toEqual(
      [`Sales table${en['artifacts.presented']}`, `fix.patch${en['artifacts.presented']}`, 'bare.ts+0 −0'])
    expect(view.container.textContent).toContain(en['artifacts.expired'])
    fireEvent.click(rows()[0]!)
    expect(rows()[0]!.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(rows()[0]!)
    expect(rows()[0]!.getAttribute('aria-expanded')).toBe('false')
    expect(view.container.querySelector('pre')).toBeNull()
  })

  it('drops list and file answers that arrive after the tab closed', async () => {
    const list = Promise.withResolvers<SessionArtifactsValue>()
    const failing = Promise.withResolvers<SessionArtifactsValue>()
    mount(() => list.promise).view.unmount()
    mount(() => failing.promise).view.unmount()
    const text = Promise.withResolvers<string>()
    const lost = Promise.withResolvers<string>()
    for (const read of [text, lost]) {
      const open = mount(async () => VALUE, () => read.promise)
      await waitFor(() => { expect(open.rows()).toHaveLength(2) })
      fireEvent.click(open.rows()[0]!)
      open.view.unmount()
    }
    await act(async () => {
      list.resolve(described)
      failing.reject(new Error('late'))
      text.resolve('late')
      lost.reject(new Error('late'))
    })
    expect(document.body.textContent).toBe('')
  })

  it('waits for the tab to be shown before reading, and draws its title and glyph', () => {
    const list = vi.fn(async () => VALUE)
    const props = {
      sessionId: SESSION, useTabInfo: () => ({ tab: { visible: false } }), listArtifacts: list,
      t: (key: string) => (en as Record<string, string>)[key] ?? key,
    } as never as ArtifactsTabProps
    const view = render(<><ArtifactsTab {...props} /><ArtifactsTitle {...props as never as ComponentProps<typeof ArtifactsTitle>} />
      <ArtifactsGlyph /><ArtifactsGlyph size={20} className="large" /></>)
    expect(list).not.toHaveBeenCalled()
    expect(view.getByRole('status', { name: en['artifacts.loading'] })).toBeTruthy()
    expect(view.container.textContent).toContain(en['tab.artifacts'])
    expect([...view.container.querySelectorAll('svg')].map(icon => icon.getAttribute('width'))).toEqual(['16', '16', '20'])
  })
})
