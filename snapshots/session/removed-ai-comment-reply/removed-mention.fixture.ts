/** Check removed-member comment admission in the shipped headless Host. */

import type { Context } from '@moonweaveai/cordis'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const { default: SpaceRegistry, SpaceStateError } = await loadFixtureModule('packages/workspace/space/src/index.ts') as typeof import('@moonweaveai/orsus-space')
/**
 * Run the Space check before the scripted headless turn settles.
 * @param ctx - scenario Host.
 */
export function apply(ctx: Context): void {
  ctx.on('agent/turn-stopping', async () => {
    await ctx.plugin(SpaceRegistry)
    const registry = ctx.get('spaceRegistry')
    if (registry === undefined) throw new Error('The Space Registry did not start.')
    const space = await registry.createSpace('Comment review')
    const member = await registry.upsertAgent({ spaceId: space.id, name: 'Reviewer', duty: '', instructions: '',
      modelId: 'fixture/model', toolPreset: 'read-only', mayOwnTasks: false, avatar: { kind: 'monogram' } })
    const page = await registry.createPage({ spaceId: space.id, title: 'Source measurement',
      kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    await registry.removeMember(space.id, 'owner', member.id)
    const body = '@Reviewer Check the retained measurement.'
    const fields = { pageId: page.page.id, revisionId: page.revision.id, anchor: 'page', authorId: 'owner', body }
    let mentions = 0
    const stop = ctx.on('space/comment-mentioned', () => { mentions++ })
    try {
      let refused = false
      try {
        await registry.addComment({ ...fields, mentionedPrincipalIds: [member.id] })
      } catch (error) {
        if (!(error instanceof SpaceStateError) || error.code !== 'page/forbidden') throw error
        refused = true
      }
      const textual = await registry.addComment(fields)
      const comments = registry.listComments(page.page.id)
      if (!refused || textual.mentioned || textual.comment.replyState !== 'none' || mentions !== 0
        || comments.length !== 1 || comments[0]?.body !== body) {
        throw new Error('The removed mention must leave one ordinary comment and no automatic reply.')
      }
    } finally {
      stop()
    }
  })
}
