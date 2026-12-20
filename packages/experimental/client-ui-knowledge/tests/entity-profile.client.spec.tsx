// @vitest-environment jsdom
/** Studio retains unsaved entity edits across failed writes and reloads accepted changes. */

import { brandString } from '@moonweaveai/orsus-brand'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryExplorer } from '../src/client/MemoryExplorer.tsx'
import { MemoryGraphView } from '../src/client/MemoryGraphView.tsx'
import { en, type KnowledgeKey } from '../src/client/locales.ts'
import type { KnowledgeTranslate } from '../src/client/QuestionMode.tsx'
import type { MemoryExplorerSnapshot } from '../src/types.ts'
import { makeStubKnowledgePort } from './support/make-knowledge-port.client.ts'

afterEach(cleanup)

const t = ((key: KnowledgeKey) => en[key]) as KnowledgeTranslate
const updatedAt = '2026-11-01T00:00:00.000Z'
const profile = { entityName: 'Mercury', entityType: 'project', summary: 'Initial draft', mentionCount: 1, updatedAt }
const snapshot: MemoryExplorerSnapshot = {
  spaceId: brandString<MemoryExplorerSnapshot['spaceId']>('research'),
  facts: [], edges: [], episodes: [], procedures: [], contradictions: [], consolidationRuns: [],
  entitySummaries: [profile],
}
const edge = {
  id: 'inc_123', scopeId: 'research', scopeLayer: 'space', sourceEntity: 'Mercury', relation: 'supports',
  targetEntity: 'Earth', weight: 1, validFrom: updatedAt, recordedAt: updatedAt,
} as const

it('shows distinct instructions for an empty entity directory and source list', async () => {
  const port = makeStubKnowledgePort({}, { snapshot: { ...snapshot, entitySummaries: [] } })
  render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
  for (const section of ['entities', 'sources'] as const) {
    const control = await waitFor(() => {
      const found = document.querySelector(`[data-memory-nav="${section}"]`)
      if (found === null) throw new Error(`Missing nav control for ${section}`)
      return found
    })
    await act(async () => { fireEvent.click(control) })
    expect(await screen.findByText(en[`memory.${section}.empty`])).toBeTruthy()
    expect(screen.queryByText(en['memory.graph.empty'])).toBeNull()
  }
})

it('keeps rejected profile and merge drafts, refreshes accepted edits, and resets a cancelled edit', async () => {
  const port = makeStubKnowledgePort({}, { snapshot })
  vi.mocked(port.updateEntityProfile).mockRejectedValueOnce(new Error('profile write failed'))
  vi.mocked(port.mergeEntities).mockRejectedValueOnce(new Error('merge failed'))
  render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
  const entities = await screen.findByRole('button', { name: new RegExp(en['memory.nav.entities']) })
  await act(async () => { fireEvent.click(entities) })
  fireEvent.click(await screen.findByText('Mercury'))
  const edit = async () => {
    fireEvent.click(await screen.findByRole('button', { name: en['memory.fact.edit'] }))
    return screen.getByPlaceholderText(en['memory.inspector.entitySummaryPlaceholder'])
  }
  const summary = await edit()
  fireEvent.change(summary, { target: { value: 'Field report' } })
  const save = screen.getByRole('button', { name: en['memory.inspector.entitySaveSummary'] })
  await act(async () => { fireEvent.click(save) })
  expect(screen.getByDisplayValue('Field report')).toBe(summary)
  const alias = screen.getByLabelText(en['memory.inspector.entityMergeHeading'])
  fireEvent.change(alias, { target: { value: 'Pilot' } })
  const merge = screen.getByRole('button', { name: en['memory.inspector.entityMergeBtn'] })
  await act(async () => { fireEvent.click(merge) })
  expect(screen.getByDisplayValue('Pilot')).toBe(alias)
  const saved = { ...profile, summary: 'Field report' }
  vi.mocked(port.listMemories).mockResolvedValue({ ok: true, value: {
    ...snapshot, entitySummaries: [saved], entityAliases: [{ alias: 'Pilot', canonicalName: 'Mercury', createdAt: updatedAt }],
  } })
  await act(async () => { fireEvent.click(save) })
  expect(screen.queryByPlaceholderText(en['memory.inspector.entitySummaryPlaceholder'])).toBeNull()
  expect(screen.getByDisplayValue('Pilot')).toBe(alias)
  await act(async () => { fireEvent.click(merge) })
  await waitFor(() => { expect(screen.queryByDisplayValue('Pilot')).toBeNull() })
  expect(screen.getByText('Pilot')).toBeTruthy()
  fireEvent.change(await edit(), { target: { value: 'Discarded' } })
  fireEvent.click(screen.getByRole('button', { name: en['memory.fact.cancel'] }))
  const reopened = await edit()
  expect(screen.getByDisplayValue('Field report')).toBe(reopened)
})

it('keeps rejected edge input and offers no separate invalidation for links inferred from facts', async () => {
  const port = makeStubKnowledgePort({}, { snapshot: { ...snapshot, edges: [edge] } })
  vi.mocked(port.createEdge).mockRejectedValueOnce(new Error('edge write failed'))
  render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
  const entities = await screen.findByRole('button', { name: new RegExp(en['memory.nav.entities']) })
  await act(async () => { fireEvent.click(entities) })
  fireEvent.click(await screen.findByText('Mercury'))
  const relation = await screen.findByLabelText(en['memory.inspector.addEdgeRelation'])
  const target = screen.getByLabelText(en['memory.inspector.addEdgeTarget'])
  fireEvent.change(relation, { target: { value: 'reports to' } })
  fireEvent.change(target, { target: { value: 'Mars' } })
  const submit = screen.getByRole('button', { name: en['memory.inspector.addEdgeSubmit'] })
  await act(async () => { fireEvent.click(submit) })
  expect(screen.getByDisplayValue('reports to')).toBe(relation)
  expect(screen.getByDisplayValue('Mars')).toBe(target)
  await act(async () => { fireEvent.click(submit) })
  expect(screen.queryByDisplayValue('reports to')).toBeNull()
  expect(screen.queryByDisplayValue('Mars')).toBeNull()
  fireEvent.click(screen.getByText('supports'))
  expect(await screen.findByText(en['memory.inspector.prop.status'])).toBeTruthy()
  expect(screen.queryByRole('button', { name: en['memory.inspector.invalidateEdge'] })).toBeNull()
})

it('only shows inspection controls in a standalone read-only graph', () => {
  render(<MemoryGraphView edges={[{ ...edge, id: 'edge-1' }]} initialSelectedEntity="Mercury" t={t} />)
  expect(screen.getByText('Mercury')).toBeTruthy()
  expect(screen.queryByRole('button', { name: en['memory.fact.edit'] })).toBeNull()
  expect(screen.queryByLabelText(en['memory.inspector.entityMergeHeading'])).toBeNull()
  expect(screen.queryByLabelText(en['memory.inspector.addEdgeRelation'])).toBeNull()
  fireEvent.click(screen.getByText('supports'))
  expect(screen.queryByRole('button', { name: en['memory.inspector.invalidateEdge'] })).toBeNull()
})
