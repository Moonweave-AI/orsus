// @vitest-environment jsdom
/** Empty and failed Memory views: what they say and which command each button calls. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { brandString } from '@moonweaveai/orsus-brand'
import { RemoteError } from '@moonweaveai/orsus-typert-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MemoryExplorerSnapshot } from '../src/types.ts'
import { en, type KnowledgeKey } from '../src/client/locales.ts'
import { MemoryExplorer } from '../src/client/MemoryExplorer.tsx'
import { MemorySettingsSection } from '../src/client/memory/components/MemorySettingsSection.tsx'
import type { KnowledgePort } from '../src/client/port.ts'
import type { KnowledgeTranslate } from '../src/client/QuestionMode.tsx'
import { makeStubKnowledgePort } from './support/make-knowledge-port.client.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.location.hash = ''
})

const t: KnowledgeTranslate = (key, params) => Object.entries(params ?? {}).reduce(
  (text, [name, value]) => text.replace(`{${name}}`, String(value)),
  en[key as KnowledgeKey] ?? key,
)

const empty: MemoryExplorerSnapshot = {
  spaceId: brandString<MemoryExplorerSnapshot['spaceId']>('s1'),
  facts: [], episodes: [], procedures: [], edges: [], contradictions: [], consolidationRuns: [],
}

async function openList(port: KnowledgePort = makeStubKnowledgePort({}, { snapshot: empty })) {
  render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} initialTab="all" />)
  await screen.findByRole('heading', { name: en['memory.fact.emptyTitle'] })
  return port
}
const nav = (id: string) => { fireEvent.click(document.querySelector(`[data-memory-nav="${id}"]`)!) }
const press = (name: string) => { fireEvent.click(screen.getAllByRole('button', { name }).at(-1)!) }

describe('empty Memory views', () => {
  it('offers to sync the workspace from the empty list and from empty sources', async () => {
    const port = await openList()
    expect(screen.getByRole('button', { name: en['memory.header.add'] })).toBeTruthy()
    press(en['memory.toolbar.syncNow'])
    await waitFor(() => { expect(port.triggerBackfill).toHaveBeenCalledWith({ force: false }, expect.any(AbortSignal)) })
    nav('sources')
    await screen.findByText(en['memory.sources.empty'])
    press(en['memory.toolbar.syncNow'])
    await waitFor(() => { expect(port.triggerBackfill).toHaveBeenCalledTimes(2) })
  })

  it('opens the new memory dialog from the empty names list', async () => {
    await openList()
    nav('entities')
    await screen.findByText(en['memory.entities.empty'])
    fireEvent.click(screen.getByRole('button', { name: en['memory.header.add'] }))
    expect(await screen.findByLabelText(en['memory.create.statement'])).toBeTruthy()
  })

  it('opens the new memory dialog from the empty map', async () => {
    await openList()
    fireEvent.click(screen.getByRole('tab', { name: en['memory.tab.map'] }))
    const title = await screen.findByRole('heading', { name: en['memory.map.emptyTitle'] })
    expect(title.parentElement?.textContent).toBe(en['memory.map.emptyTitle'])
    expect(screen.getByText(/Memory map with 0 names, 0 memories and 0 links/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['memory.header.add'] }))
    expect(await screen.findByLabelText(en['memory.create.statement'])).toBeTruthy()
  })

  it('says what asking does before a question is asked', async () => {
    await openList()
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    fireEvent.click(await screen.findByRole('tab', { name: en['memory.palette.tabAsk'] }))
    expect(screen.getByRole('heading', { name: en['memory.ask.introTitle'] })).toBeTruthy()
  })
})

describe('failed Memory settings', () => {
  it('replaces the page with an error view that reads the engine again', async () => {
    const getEngineStatus = vi.fn<KnowledgePort['getEngineStatus']>(async () => ({
      ok: false, error: new RemoteError('knowledge/unavailable', 'down', { stage: 'publication' }),
    }))
    render(<MemorySettingsSection port={makeStubKnowledgePort({ getEngineStatus })} lease={new AbortController().signal} t={t} />)
    expect(await screen.findByRole('heading', { name: en['memory.settings.loadErrorTitle'] })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(getEngineStatus).toHaveBeenCalledTimes(2) })
  })
})
