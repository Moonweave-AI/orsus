/** A Space change sends open pages the docs, comments, and file access that differ, not every entity of the Space. */
import { afterEach, expect, it } from 'vitest'
import type { EntityPatch } from '@moonweaveai/orsus-experimental-workspace-domain'
import { ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  for (const host of hosts.splice(0).reverse()) await host.cleanup()
})

it('announces only what moved, and everything again when who may read changes', async () => {
  const host = await setup()
  hosts.push(host)
  const { ctx, domain, registry, space, owner, guest, human } = host
  const create = async (title: string) => ok<{ id: string }>(await domain.act('createDoc', { title }, human(owner))).value.id
  const first = await create('First')
  const second = await create('Second')
  const note = async (pageId: string, body: string) => (await registry.addComment({ pageId,
    revisionId: registry.getPage(pageId)!.headRevisionId, anchor: '', anchorUnit: 'none', body, authorId: owner })).comment.id
  const kept = await note(first, 'Kept')
  let patches: EntityPatch[] = []
  const stop = ctx.workspaceDomain.watch((change) => { patches.push(...change.patches) })
  const announced = async (run: () => unknown): Promise<string[]> => {
    patches = []
    await run()
    return [...new Set(patches.filter(patch => ['doc', 'comment', 'file_access'].includes(patch.kind))
      .map(patch => `${patch.kind} ${patch.id}`))].toSorted()
  }
  const emit = (): void => { ctx.emit('space/changed', { spaceId: space.id, reason: 'page-changed' } as never) }
  await announced(emit)

  expect(await announced(emit)).toEqual([])
  const third = await announced(() => create('Third'))
  expect(third).toHaveLength(1)
  expect(third[0]).toMatch(/^doc /u)
  let added = ''
  expect(await announced(async () => { added = await note(second, 'New') })).toContain(`comment ${added}`)
  expect(patches.map(patch => patch.id)).not.toContain(kept)
  expect(patches.map(patch => patch.id)).not.toContain(first)

  const widened = await announced(() => registry.setAudience(second, 'private', owner))
  expect(widened).toEqual(expect.arrayContaining([`doc ${first}`, `doc ${second}`, `comment ${kept}`,
    `file_access ${guest}`, `file_access ${owner}`]))
  stop()
})
