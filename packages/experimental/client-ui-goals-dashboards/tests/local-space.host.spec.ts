/** Host startup and durable first-use Space selection for organization pages. */

import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { mountLocalOrganizationSpace, resolveLocalOwner, type VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import Space from '@moonweaveai/dsh-space'
import * as Pages from '../src/index.ts'
import { DASHBOARD_MEDIA_TYPE } from '../src/dashboards/document.ts'

const roots: Context[] = []
const automatic = { spaceId: '$local' }
const signal = () => new AbortController().signal
function goals(ctx: Context): Pages.GoalsController {
  const controller = ctx.get('goalsPage')
  if (!(controller instanceof Pages.GoalsController)) throw new Error('Goals page is unavailable.')
  return controller
}
function dashboard(ctx: Context): Pages.DashboardsController {
  const controller = ctx.get('dashboardPage')
  if (!(controller instanceof Pages.DashboardsController)) throw new Error('Dashboard page is unavailable.')
  return controller
}
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

async function fixture(media = new MemoryStorageMedia(), settings: { allowOwner?: boolean; remote?: boolean; host?: string } = {}) {
  const ctx = new Context()
  roots.push(ctx)
  await mountMemoryStorageDomain(ctx, { media })
  await ctx.plugin(Space).await()
  let remote = settings.remote === true
  ctx.provide('connection', { get allowsRemoteAuthorities() { return remote } } as never)
  if (settings.host !== undefined) ctx.provide('webServer', { host: settings.host } as never)
  let defaultOwnerSpace: string | undefined
  const owner = (spaceId = defaultOwnerSpace): VerifiedSpaceMember | undefined => settings.allowOwner === false ? undefined
    : resolveLocalOwner(ctx.spaceRegistry, { enabled: true, bootstrap: false, ...(spaceId === undefined ? {} : { spaceId }) })
  ctx.provide('resolveLocalSpaceOwner', owner)
  let member: VerifiedSpaceMember | undefined
  ctx.root.accessor('invocation', { get: () => ({ peer: {} }) })
  ctx.provide('verifiedSpaceMember', () => member)
  ctx.provide('objectives', { northStar: () => ({ title: 'Pinned goal', statement: 'Keep the first Space' }), tree: () => [], registerResolver: () => () => {} } as never)
  ctx.provide('workforce', { records: () => [] } as never)
  ctx.provide('residents', { get: () => undefined } as never)
  ctx.provide('automations', { list: () => [], get: () => undefined, runs: () => [] } as never)
  const create = async (title: string): Promise<string> => {
    const space = await ctx.spaceRegistry.createSpace(title)
    await ctx.spaceRegistry.provisionLocalOwner(space.id, title)
    return space.id
  }
  return {
    ctx, create, as: (id: string) => { member = owner(id) },
    allowRemote: () => { remote = true },
    pinOwner: (id: string) => { defaultOwnerSpace = id },
    mount: async () => {
      await ctx.inject(['connection', 'spaceRegistry', 'storageDomain'], mountLocalOrganizationSpace).await()
      const pages = ctx.plugin(Pages, automatic)
      await pages.await()
      return pages
    },
    close: async () => { await ctx.fiber.dispose(); roots.splice(roots.indexOf(ctx), 1) },
  }
}

describe('stored dashboard revisions with a signal-radar card', () => {
  it('reads the head, the revision history, and a restored revision without the card and refuses to add one', async () => {
    const stored = readFileSync(new URL('./fixtures/dashboard-signal-radar.json', import.meta.url), 'utf8').trimEnd()
    const host = await fixture()
    await host.mount()
    const home = await host.create('Upgraded')
    await vi.waitFor(() => { expect(host.ctx.get('dashboardPage')).toBeDefined() })
    host.as(home)
    const ledger = host.ctx.spaceRegistry
    const { page, revision } = await ledger.createPage({
      spaceId: home, title: 'Board', kind: 'content', bodyKind: 'prose', mediaType: DASHBOARD_MEDIA_TYPE, text: stored,
    })
    const pages = dashboard(host.ctx)
    await expect(pages.list(signal())).resolves.toMatchObject([{ id: page.id, cardKinds: ['task-list'] }])
    const first = await pages.get({ pageId: page.id }, signal())
    expect(first.cards.map(card => card.id)).toEqual(['tasks'])

    const emptied = await pages.save({ pageId: page.id, expectedHeadId: first.page.headRevisionId, document: { cards: [] } }, signal())
    // History keeps the stored bytes; only reads leave the card out.
    expect(ledger.listRevisions(page.id).find(row => row.id === revision.id)?.text).toBe(stored)
    const restored = await ledger.restoreRevision(page.id, revision.id, { expectedHeadId: emptied.page.headRevisionId })
    expect(restored.text).toBe(stored)
    const after = await pages.get({ pageId: page.id }, signal())
    expect(after.cards.map(card => card.id)).toEqual(['tasks'])

    const radar = JSON.parse(stored) as { cards: unknown[] }
    await expect(pages.edit({ pageId: page.id, expectedHeadId: after.page.headRevisionId,
      edit: { kind: 'add', card: radar.cards[0] as never } }, signal())).rejects
      .toMatchObject({ code: 'dashboard/invalid-document', details: { reason: 'schema' } })
    await expect(pages.save({ pageId: page.id, expectedHeadId: after.page.headRevisionId, document: radar as never }, signal()))
      .rejects.toMatchObject({ code: 'dashboard/invalid-document', details: { reason: 'schema' } })
  })
})

describe('local organization pages', () => {
  it('waits for the first Space and owner, then opens the scopes through that real Space id', async () => {
    const host = await fixture()
    const ready = vi.fn<(spaceId: string, mountedSpaceId: string | undefined) => void>()
    host.ctx.on('space/changed', ({ reason, spaceId }) => {
      if (reason === 'org-pages-bound') ready(spaceId, host.ctx.get('organizationPagesSpace'))
    })
    const pages = await host.mount()
    expect(host.ctx.get('goalsPage')).toBeUndefined()
    expect(host.ctx.get('organizationPagesSpace')).toBeUndefined()
    expect(host.ctx.get('appCenterPage')).toBeInstanceOf(Pages.AppCenterController)
    const home = await host.create('First use')
    host.as(home)
    await vi.waitFor(() => { expect(ready).toHaveBeenCalledExactlyOnceWith(home, home) })

    await expect(goals(host.ctx).getTree(signal())).resolves.toMatchObject({ northStar: { title: 'Pinned goal' } })
    expect(host.ctx.get('dashboardPage')).toBeInstanceOf(Pages.DashboardsController)
    expect(host.ctx.get('automationsPage')).toBeInstanceOf(Pages.AutomationsController)
    await pages.dispose()
    expect(host.ctx.get('organizationPagesSpace')).toBeUndefined()
  })

  it('reopens the saved id across hosts and does not migrate on archive, new Space, or restart', async () => {
    const media = new MemoryStorageMedia()
    const first = await fixture(media)
    const home = await first.create('Original')
    await first.mount()
    const foreign = await first.create('Unrelated')
    first.as(home)
    await first.ctx.spaceRegistry.setArchived(home, true)
    await expect(goals(first.ctx).getTree(signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    await first.close()

    const second = await fixture(media)
    await second.mount()
    expect(second.ctx.get('goalsPage')).toBeUndefined()
    await second.ctx.spaceRegistry.setArchived(home, false)
    await vi.waitFor(() => { expect(second.ctx.get('goalsPage')).toBeInstanceOf(Pages.GoalsController) })

    second.as(foreign)
    await expect(goals(second.ctx).getTree(signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    await expect(dashboard(second.ctx).pulse(signal())).rejects.toMatchObject({ code: 'dashboard/forbidden' })
    second.as(home)
    await expect(goals(second.ctx).getTree(signal())).resolves.toMatchObject({ northStar: { title: 'Pinned goal' } })
  })

  it('does not choose a Space from multiple active Spaces even when each has an owner', async () => {
    const host = await fixture()
    const first = await host.create('First')
    await host.create('Second')
    host.pinOwner(first)
    await host.mount()
    expect(host.ctx.get('goalsPage')).toBeUndefined()
    expect(host.ctx.get('automationsPage')).toBeUndefined()
    expect(host.ctx.get('dashboardPage')).toBeUndefined()
  })

  it('withdraws all locally bound pages when the Host begins accepting remote authorities', async () => {
    const host = await fixture()
    const home = await host.create('Only Space')
    host.as(home)
    await host.mount()
    const automations = host.ctx.get('automationsPage')
    if (!(automations instanceof Pages.AutomationsController)) {
      throw new Error('The local page services did not mount.')
    }
    await expect(goals(host.ctx).getTree(signal())).resolves.toMatchObject({ northStar: { title: 'Pinned goal' } })

    host.allowRemote()
    await expect(goals(host.ctx).getTree(signal())).rejects.toMatchObject({ code: 'goals/forbidden' })
    await expect(dashboard(host.ctx).pulse(signal())).rejects.toMatchObject({ code: 'dashboard/forbidden' })
    await expect(automations.list(signal())).rejects.toMatchObject({ code: 'automationsPage/forbidden' })
  })

  it('does not bind when the local owner policy declines', async () => {
    const host = await fixture(undefined, { allowOwner: false })
    await host.create('Not authorized')
    await host.mount()
    expect(host.ctx.get('goalsPage')).toBeUndefined()
  })

  it.each([{ remote: true }, { host: '0.0.0.0' }])('refuses automatic binding on a remote-capable deployment (%j)', async (settings) => {
    const host = await fixture(undefined, settings)
    await host.create('Not local')
    await expect(host.mount()).rejects.toThrow(/loopback-only Host/)
    expect(host.ctx.get('goalsPage')).toBeUndefined()
    expect(host.ctx.storageDomain.get('org_pages_space_binding')).toBeUndefined()
  })

  it.each([
    { spaceId: '$local', automations: { spaceId: 'explicit' } },
    { spaceId: 'explicit', automations: { spaceId: '$local' } },
  ])('rejects ambiguous mixed binding modes (%j)', async (config) => {
    await expect(Pages.apply(new Context(), Pages.Config(config))).rejects.toThrow(/require \$local/)
  })
})
