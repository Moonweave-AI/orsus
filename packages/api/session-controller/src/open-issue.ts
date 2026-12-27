/** What a stored Session lacks to continue, read from its log and the current deployment without resuming it. */

import { stat } from 'node:fs/promises'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-agent-preset-registry'
import type { SessionId } from '@moonweaveai/orsus-session'
import { SessionQueryError, type SessionObservation } from '@moonweaveai/orsus-session-query'
import type {} from '@moonweaveai/orsus-session-projection-cache'
import type {} from '@moonweaveai/orsus-working-directory'
import { remoteErrorOf } from '@moonweaveai/orsus-typert-protocol'
import { modelAvailable } from './catalog.ts'
import type { SessionOpenIssue } from './types.ts'

/**
 * Report the first missing thing of one stored Session: its agent, its folder, its model, then the end of its log.
 * A log that cannot be read reports nothing; opening it explains that failure.
 * @param ctx - Host context carrying Session query, presets, and the model registry.
 * @param sessionId - ordinary Session identity.
 * @returns the missing thing, or null when the Session can continue.
 */
export async function sessionOpenIssue(ctx: Context, sessionId: SessionId): Promise<SessionOpenIssue | null> {
  let observation: SessionObservation
  try {
    observation = await ctx.sessionQuery.observeSession(sessionId, { projectionMode: 'all' })
  } catch (error: unknown) {
    if (!(error instanceof SessionQueryError)) throw error
    return null
  }
  using source = observation
  const values = source.projections?.values
  // A running Agent keeps the preset it mounted, so it still takes messages after that preset is removed.
  if (ctx.get('agents')?.get(sessionId) === undefined
    && await agentPresetMissing(ctx, values?.agentPreset ?? source.header.agentPreset)) return { kind: 'agent' }
  // A Session bound to another machine or container names a directory of that machine.
  const elsewhere = source.events.some(event => event.type.startsWith('environment/'))
  const original = source.header.cwd
  if (!elsewhere && original !== undefined) {
    const current = values?.workingDirectory ?? original
    // A vanished current directory falls back to the original one by itself.
    if (!await isDirectory(current) && !await isDirectory(original)) return { kind: 'folder', name: folderName(current) }
  }
  const shortened = lostItsEnd(ctx, source) ? { kind: 'shortened' } as const : null
  const selection = values?.modelSelection?.next
  if (selection === null || selection === undefined) return shortened
  try {
    return await modelAvailable(ctx, selection) ? shortened : { kind: 'model', name: selection.model }
  } catch (error: unknown) {
    // A provider that cannot list its models right now does not show that the model is gone.
    if (remoteErrorOf(error)?.code !== 'session/model-unavailable') throw error
    return shortened
  }
}

/** Whether events were stored after the last one the log still holds, or held when its Session resumed. */
function lostItsEnd(ctx: Context, source: SessionObservation): boolean {
  const cache = ctx.get('sessionProjectionCache')
  if (cache === undefined) return false
  if (source.source === 'live') return cache.resumedShort(source.header.id)
  return cache.recordedThrough(source.header, source.inheritedEventCount) > source.cursor
}

/**
 * Test whether a recorded agent preset can no longer be mounted.
 * @param ctx - Host context that may carry the preset roster.
 * @param agentPreset - the preset the Session recorded.
 * @returns true when the roster is composed and the preset is unknown or broken.
 */
export async function agentPresetMissing(ctx: Context, agentPreset: string | null | undefined): Promise<boolean> {
  const presets = ctx.get('agentPresets')
  if (presets === undefined || agentPreset === null || agentPreset === undefined) return false
  try {
    return (await presets.resolve(agentPreset)).broken !== undefined
  } catch (error: unknown) {
    if (remoteErrorOf(error)?.code !== 'agent-preset/not-found') throw error
    return true
  }
}

/** Only an absent entry counts as missing; an unreadable one is left to the operation that needs it. */
async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code
    return code !== 'ENOENT' && code !== 'ENOTDIR'
  }
}

/** Last segment of a path written with either separator, such as one recorded on Windows. */
function folderName(path: string): string {
  return path.split(/[\\/]/).filter(part => part !== '').at(-1) ?? path
}
