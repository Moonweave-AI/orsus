/**
 * Model-facing recall of exact compacted history. The `history_recall` tool
 * lists the committed compaction segments of the calling Session by their
 * stable `CompactionId` and reads one segment's original events back as a
 * paged transcript. Recalled text is the ordinary `tool/result`, so the
 * model-visible input stays reconstructable from the Session log.
 *
 * @module @moonweaveai/cantilune-tool-recall
 */

import type { Context } from '@moonweaveai/cordis'
import { HarnessError } from '@moonweaveai/cantilune-llm'
import type { SessionEvent } from '@moonweaveai/cantilune-session'
// Type-only: merges `ctx.sessionQuery` into Context.
import type {} from '@moonweaveai/cantilune-session-query'
import type { ToolRunContext } from '@moonweaveai/cantilune-tools'
import { defineTool } from '@moonweaveai/cantilune-tools'
import { resolveConfig } from './config.ts'
import type { ConfigInput, ResolvedConfig } from './config.ts'
import { HISTORY_RECALL_OUTPUT, renderRecall } from './output.ts'
import type { RecallValue } from './output.ts'
import { collectSegments, pageTranscript, renderSegment } from './segments.ts'

export { Config } from './config.ts'
export type { ConfigInput } from './config.ts'
export type { RecallValue } from './output.ts'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'tool-recall'

const PLUGIN = '@moonweaveai/cantilune-tool-recall'

/** Capability services required by the model-facing consumer. */
export const inject = ['tools', 'sessionQuery']

/** Deterministic text for a call whose segment id is not in this Session. */
const UNKNOWN_SEGMENT = 'no compacted segment with that id exists in this session; call history_recall without an id to list them'

/** Read the calling Session's log through the sanctioned asynchronous observation seam. */
async function withLog<T>(
  ctx: Context,
  exec: ToolRunContext,
  use: (events: readonly SessionEvent[]) => T,
): Promise<T> {
  const agent = exec.agent
  if (agent === undefined) {
    throw new HarnessError('history_recall requires an agent-bound caller', 'RECALL_MISSING_AGENT')
  }
  let observation
  try {
    observation = await ctx.sessionQuery.observeSession(agent.session.id, {
      signal: exec.signal,
      projectionMode: 'none',
    })
  } catch (error: unknown) {
    exec.signal.throwIfAborted()
    ctx.logger.warn(`history_recall could not read the session log: ${String(error)}`)
    throw new HarnessError('the session history could not be read', 'RECALL_READ_FAILED', { cause: error })
  }
  try {
    return use(observation.events)
  } finally {
    observation[Symbol.dispose]()
  }
}

function recall(
  events: readonly SessionEvent[],
  args: { id?: string; offset?: number },
  limits: ResolvedConfig,
): RecallValue {
  const segments = collectSegments(events)
  if (args.id === undefined) {
    if (args.offset !== undefined) {
      throw new HarnessError('offset continues one segment page; pass the segment id as well, or omit offset to list segments', 'RECALL_INVALID_OFFSET')
    }
    const shown = segments.slice(-limits.maxSegments)
    return {
      segments: shown.map(segment => ({
        id: segment.id,
        rangeStart: segment.shadowedRange.start,
        rangeEnd: segment.shadowedRange.end,
        events: segment.shadowedSeqs.length,
        tokens: segment.shadowedTokenCount,
        preview: segment.summaryText.slice(0, limits.previewChars),
      })),
      omitted: segments.length - shown.length,
    }
  }
  const segment = segments.find(candidate => candidate.id === args.id)
  if (segment === undefined) throw new HarnessError(UNKNOWN_SEGMENT, 'RECALL_UNKNOWN_SEGMENT')
  const transcript = renderSegment(events, segment)
  const page = pageTranscript(transcript, args.offset ?? 0, limits.pageChars)
  if (page === undefined) {
    throw new HarnessError(`offset must be a character offset from 0 to ${transcript.length}`, 'RECALL_INVALID_OFFSET')
  }
  return {
    id: segment.id,
    offset: page.offset,
    ...page.nextOffset === undefined ? {} : { nextOffset: page.nextOffset },
    totalChars: page.totalChars,
    text: page.text,
  }
}

/**
 * Register the `history_recall` tool.
 * @param ctx - the plugin context.
 * @param config - deployment limits; omitted fields take the documented defaults.
 * @throws {TypeError} when a limit is not a positive safe integer.
 */
export function apply(ctx: Context, config: ConfigInput = {}): void {
  const limits = resolveConfig(config)
  const tool = defineTool({
    name: 'history_recall',
    description: 'Read back the exact original messages behind a compacted checkpoint. Call without arguments to list this '
      + 'session\'s compacted segments by id, newest last; call with an id to read that segment. Long segments continue '
      + 'through the returned nextOffset.',
    parameters: {
      id: { type: 'string', description: 'Segment id from the listing. Omit to list segments.' },
      offset: { type: 'integer', description: 'Character offset to continue from; use the nextOffset of the previous page.' },
    },
    output: {
      schema: HISTORY_RECALL_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: renderRecall(value) }],
      presentationMeta: (_args, value) => 'segments' in value
        ? { kind: 'list', count: value.segments.length, omitted: value.omitted }
        : { kind: 'segment', id: value.id, offset: value.offset, returned: value.text.length, totalChars: value.totalChars },
    },
    isConcurrencySafe: () => true,
    execute: (args, exec) => withLog(ctx, exec, events => recall(events, args, limits)),
    presentCall: args => ({
      card: 'generic',
      title: args.id === undefined ? 'List compacted history' : `Recall compacted history ${args.id}`,
      kind: 'read',
    }),
  })
  ctx.tools.register(tool)
  ctx.tools.attestEffect(tool, { plugin: PLUGIN, effect: 'read' })
}
