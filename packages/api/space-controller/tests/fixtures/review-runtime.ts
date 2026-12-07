/** Review decision tests supply a local transport without starting a model. */
import type { Context } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/cantilune-session'
import NativeReviewController, { type NativeReviewOptions } from '../../src/native-review.ts'

/** Exercises review preparation through a deterministic fixture transport. */
export default class FixtureReviewController extends NativeReviewController {
  constructor(ctx: Context, options: Omit<NativeReviewOptions, 'launch' | 'continue'>) {
    super(ctx, { ...options, continue: async (id, message) => {
      const agent = ctx.get('agents')?.get(SessionId(id))
      if (agent === undefined) throw new Error('The fixture continuation Session is unavailable.')
      agent.followup(message)
    }, launch: async (request) => {
      const sessionId = await options.runtime.openSession({ mountWorkspaceId: null, existingSessionId: null,
        unmountedCwd: request.cwd })
      const agent = ctx.get('agents')?.get(SessionId(sessionId))
      if (agent === undefined) throw new Error('The fixture must create its reviewer before preparing it.')
      const content = await request.prepare(agent)
      await options.runtime.prompt(sessionId, content.filter(part => part.type === 'text').map(part => part.text).join('\n'))
      return sessionId
    } })
  }
}
