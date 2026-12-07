// @vitest-environment jsdom
/** Backlinks display source identities once and preserve pinned evidence navigation. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpaceBacklinks } from '../src/client/SpaceBacklinks.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { api } from './space-api.ts'
import { parseContentReferenceLink } from '@moonweaveai/cantilune-space/references'
import { relationTargetLink } from '../src/client/relation-navigation.ts'

afterEach(cleanup)

it('groups two versions under one source and opens the selected exact version', async () => {
  const host = await api()
  try {
    const space = await host.space.createSpace('Reference display')
    const source = await host.space.createPage({ spaceId: space.id, title: 'Research notes', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    const target = await host.space.createPage({ spaceId: space.id, title: 'Report', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Initial report' })
    const next = await host.space.appendRevision(target.page.id, target.revision.id, { text: 'Revised report' })
    await host.space.writeReferences({ fromPageId: source.page.id, fromSpaceId: space.id, actorId: 'owner', kind: 'cite', mode: 'retain',
      references: [target.revision.id, next.id].map(pin => ({ toPageId: target.page.id, toSpaceId: space.id, pin, anchor: null })) })
    const openContentReference = vi.fn(async (_url: string) => {})
    const t = (key: SpaceKey, values?: Record<string, string | number>) => Object.entries(values ?? {})
      .reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])
    render(<SpaceBacklinks groups={host.space.referenceSources(target.page.id, 'owner')} t={t}
      openContentReference={openContentReference} pageId={target.page.id} spaceId={space.id} actorId="owner"
      onRetry={() => {}} useResource={() => { throw new Error('Current backlinks must not request historical rows') }} />)
    expect(screen.getAllByRole('button', { name: 'Research notes' })).toHaveLength(1)
    expect(screen.getByRole('heading', { name: 'Backlinks 1' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '2 relations' }))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(target.revision.id.slice(0, 8)) }))
    await waitFor(() => { expect(openContentReference).toHaveBeenCalledTimes(1) })
    expect(openContentReference.mock.calls[0]?.[0]).toContain(target.revision.id)
    const relation = host.space.referenceSources(target.page.id, 'owner')[0]?.relations[0]
    if (relation === undefined) throw new Error('A canonical relation is required')
    const block = { ...relation, anchorKind: 'block' as const, anchor: 'retained-block' }
    expect(parseContentReferenceLink(relationTargetLink(block))).toMatchObject({ revisionId: relation.pin,
      anchor: { unit: 'block', blockId: 'retained-block' } })
    expect(parseContentReferenceLink(relationTargetLink({ ...block, pin: 'head' }))).not.toHaveProperty('anchor')
    expect(parseContentReferenceLink(relationTargetLink({ ...block, anchorKind: 'legacy' }))).not.toHaveProperty('anchor')
    expect(parseContentReferenceLink(relationTargetLink({ ...block, anchorKind: 'content',
      anchor: JSON.stringify({ unit: 'line', start: 2, end: 5 }) }))).toMatchObject({ anchor: { unit: 'line', start: 2, end: 5 } })
    expect(() => relationTargetLink({ ...block, anchorKind: 'content', anchor: 'invalid JSON' })).toThrow()
  } finally { await host.dispose() }
})

it('uses the singular wording for a source with one relation and one registration', async () => {
  const host = await api()
  try {
    const space = await host.space.createSpace('Single reference')
    const source = await host.space.createPage({ spaceId: space.id, title: 'Lone source', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
    const target = await host.space.createPage({ spaceId: space.id, title: 'Lone target', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Body' })
    await host.space.writeReferences({ fromPageId: source.page.id, fromSpaceId: space.id, actorId: 'owner', kind: 'cite', mode: 'retain',
      references: [{ toPageId: target.page.id, toSpaceId: space.id, pin: target.revision.id, anchor: null }] })
    const t = (key: SpaceKey, values?: Record<string, string | number>) => Object.entries(values ?? {})
      .reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])
    const groups = host.space.referenceSources(target.page.id, 'owner')
    const view = (shown: typeof groups) => <SpaceBacklinks groups={shown} t={t}
      openContentReference={async () => {}} pageId={target.page.id} spaceId={space.id} actorId="owner"
      onRetry={() => {}} useResource={() => { throw new Error('Current backlinks must not request historical rows') }} />
    const { rerender } = render(view(groups))
    fireEvent.click(screen.getByRole('button', { name: t('page.referenceCount.one', { count: 1 }) }))
    const relation = screen.getByRole('button', { name: new RegExp(target.revision.id.slice(0, 8)) })
    expect(relation.textContent).toContain(t('page.registrationCount.one', { count: 1 }))
    rerender(view(groups.map(group => ({ ...group,
      relations: group.relations.map(item => ({ ...item, claims: [...item.claims, ...item.claims] })) }))))
    expect(screen.getByRole('button', { name: new RegExp(target.revision.id.slice(0, 8)) }).textContent)
      .toContain(t('page.registrationCount', { count: 2 }))
  } finally { await host.dispose() }
})
