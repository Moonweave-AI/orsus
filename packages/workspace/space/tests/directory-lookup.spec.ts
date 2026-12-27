/** A directory read by id gives every permission check the same answer as the same directory read as a list. */
import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import SpaceRegistry, { SpaceStateError, type SpaceAgentDirectory, type SpaceDirectoryAgent } from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

async function boot(): Promise<SpaceRegistry> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const domain = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', domain)
  ctx.provide('storageDomain', domain)
  await ctx.plugin(SpaceRegistry)
  return ctx.spaceRegistry
}

async function setup() {
  const registry = await boot()
  const home = await registry.createSpace('Home')
  const away = await registry.createSpace('Away')
  const owner = await registry.inviteMember(home.id, null, 'Ada', 'owner', 'password-ada')
  const member = await registry.inviteMember(home.id, owner.id, 'Grace', 'member', 'password-grace')
  const removed = await registry.inviteMember(home.id, owner.id, 'Linus', 'member', 'password-linus')
  await registry.removeMember(home.id, owner.id, removed.id)
  const awayOwner = await registry.inviteMember(away.id, null, 'Alan', 'owner', 'password-alan')
  const page = async (spaceId: string, actorId: string, title: string) => (await registry.createPage({ spaceId, title,
    kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: '', actorId })).page.id
  const document = await page(home.id, owner.id, 'Plan')
  const closed = await page(home.id, owner.id, 'Closed')
  await registry.setAudience(closed, 'private', owner.id)
  const abroad = await page(away.id, awayOwner.id, 'Abroad')
  const anchor = await page(home.id, owner.id, 'Scout')
  const agent = (id: string, status: SpaceDirectoryAgent['status'], pageId = anchor): SpaceDirectoryAgent =>
    ({ id, name: id, pageId, status })
  const rows = new Map<string, SpaceDirectoryAgent[]>([
    [home.id, [agent('active', 'active'), agent('paused', 'paused'), agent('archived', 'archived'),
      agent('anchored-away', 'active', abroad), agent('anchored-nowhere', 'active', 'missing-page'),
      agent(member.principalId, 'active'), agent(removed.principalId, 'active')]],
    [away.id, [agent('abroad', 'active', abroad)]],
  ])
  const actors = ['active', 'paused', 'archived', 'anchored-away', 'anchored-nowhere', 'abroad', 'unknown', 'owner',
    owner.principalId, member.principalId, removed.principalId]
  const pages = [document, closed, anchor, abroad]
  /** Every answer the registry gives about these actors: page permissions, a role-gated write, and the run host. */
  const answers = async () => {
    const outcome = (run: () => unknown): string => {
      try {
        run()
        return 'allowed'
      } catch (error) {
        if (error instanceof SpaceStateError) return error.code
        throw error
      }
    }
    const table: string[] = []
    for (const actor of actors) {
      for (const [index, pageId] of pages.entries()) {
        for (const action of ['read', 'comment', 'write', 'share'] as const) {
          table.push(`${actor} ${action} ${index}: ${outcome(() => { registry.assertPageAction(pageId, actor, action) })}`)
        }
      }
      for (const space of [home.id, away.id]) {
        table.push(`${actor} project ${space}: ${outcome(() => { registry.assertMayAuthorProjects(space, actor) })}`)
        table.push(`${actor} runs ${space}: ${String(registry.directoryRunHost(space, actor) !== undefined)}`)
      }
    }
    return table
  }
  return { registry, rows, answers }
}

const runs: NonNullable<SpaceAgentDirectory['runs']> = {
  openSession: () => Promise.resolve('session'),
  canWork: () => true,
  grantTools: () => ({ withdraw: () => {}, refusal: () => undefined }),
}

it('gives the same answer for every actor, page, action and Space, without reading the list', async () => {
  const { registry, rows, answers } = await setup()
  const list = (spaceId: string) => rows.get(spaceId) ?? []
  const dispose = registry.registerAgentDirectory({ list, runs })
  const listed = await answers()
  dispose()

  let lists = 0
  registry.registerAgentDirectory({
    list: (spaceId) => { lists += 1; return list(spaceId) },
    get: (spaceId, agentId) => list(spaceId).find(agent => agent.id === agentId),
    runs,
  })
  lists = 0
  const read = await answers()

  expect(read).toEqual(listed)
  expect(lists).toBe(0)
  // The combinations reach both outcomes, so equality is not vacuous.
  expect(listed.filter(line => line.startsWith('active ') && line.endsWith('allowed')).length).toBeGreaterThan(0)
  expect(listed.filter(line => line.startsWith('paused ') && line.endsWith('allowed'))).toEqual([])
})
