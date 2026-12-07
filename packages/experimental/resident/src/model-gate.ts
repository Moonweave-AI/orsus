/**
 * Attribution of a model request to the residents it spends for, for gates on `llm/stream`.
 * @module @moonweaveai/cantilune-experimental-resident/src/model-gate
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-agent'
import type { GenerateOptions, StreamChunk } from '@moonweaveai/cantilune-llm'
import type { Session } from '@moonweaveai/cantilune-session'
import type {} from '@moonweaveai/cantilune-session-persistence'
import { residentBindingForSession, storedResidentOf, type ResidentBindingService } from './binding.ts'
import type { ResidentId } from './types.ts'

/**
 * Admit a model request for every resident named by its initiating Agent or its stamped Session, including Sessions
 * descended from a resident thread. A stamped Session that is neither live nor bound is resolved from stored headers
 * before the request is dispatched.
 * @param ctx - gate context; `agents`, `sessions`, and `sessionPersistence` are read when present.
 * @param bindings - durable exact binding reader.
 * @param options - the model request.
 * @param assert - throws to refuse the resident.
 * @param next - dispatches the request.
 * @returns the dispatched stream. A refusal decided from stored headers is thrown when the stream is first read.
 * @throws whatever `assert` throws, or Error when a live parent chain cannot be read.
 */
export function admitResidentModelCall(
  ctx: Context,
  bindings: ResidentBindingService,
  options: GenerateOptions,
  assert: (residentId: ResidentId) => void,
  next: () => AsyncIterable<StreamChunk>,
): AsyncIterable<StreamChunk> {
  const admit = (residentId: ResidentId | undefined): void => {
    if (residentId !== undefined) assert(residentId)
  }
  const ofLive = (session: Session): ResidentId | undefined =>
    residentBindingForSession(bindings, session, id => ctx.get('sessions')?.get(id))?.residentId
  const initiator = ctx.get('agents')?.currentInitiator()?.session
  if (initiator !== undefined) admit(ofLive(initiator))
  const { sessionId } = options
  if (sessionId === undefined) return next()
  const bound = bindings.boundResidentId(sessionId)
  if (bound !== undefined) {
    assert(bound)
    return next()
  }
  const live = ctx.get('sessions')?.get(sessionId)
  if (live !== undefined) {
    admit(ofLive(live))
    return next()
  }
  const persistence = ctx.get('sessionPersistence')
  if (persistence === undefined) return next()
  return (async function* () {
    admit(await storedResidentOf(bindings, sessionId, async id => ctx.get('sessions')?.get(id)?.header
      ?? (await persistence.stat(id, options.signal === undefined ? {} : { signal: options.signal }))?.header))
    yield* next()
  })()
}
