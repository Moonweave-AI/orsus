import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, type Fiber } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import BasicCompactionEngine from '@moonweaveai/cantilune-compaction-basic'
import type { SummarizationInput } from '@moonweaveai/cantilune-compaction-basic/src/summarizer.ts'
import { CompactionId } from '@moonweaveai/cantilune-compaction'
import type { CompactionResult } from '@moonweaveai/cantilune-compaction'
import LlmRuntime, { createMessage, createUserMessage, LlmAdapter, ToolCallId } from '@moonweaveai/cantilune-llm'
import type { ContentBlock, LlmResolvedModelInfo, StreamChunk } from '@moonweaveai/cantilune-llm'
import SessionStore, { SessionId, SessionSeq } from '@moonweaveai/cantilune-session'
import type { Session } from '@moonweaveai/cantilune-session'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import SessionQueryEngine from '@moonweaveai/cantilune-session-query'
import TokenMeter from '@moonweaveai/cantilune-token-meter'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime from '@moonweaveai/cantilune-tools'
import type { ToolExecutionResult } from '@moonweaveai/cantilune-tools'
import * as ToolRecall from '@moonweaveai/cantilune-tool-recall'
import { resolveConfig } from '../src/config.ts'
import { renderRecall } from '../src/output.ts'
import { collectSegments, pageTranscript, renderSegment } from '../src/segments.ts'
import type { RecallSegment } from '../src/segments.ts'

const MODEL = 'test-model'
const SIGNAL = new AbortController().signal
const FILLER = 'fixture '.repeat(40).trim()

class WindowAdapter extends LlmAdapter {
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 100_000 } })
  }

  override async * stream(): AsyncIterable<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/** Compaction backend whose summaries are fixed text, so no model is called. */
class FixedSummaryEngine extends BasicCompactionEngine {
  count = 0

  override summarize(_input: SummarizationInput): Promise<{
    summary: ContentBlock[]
    provider: string
    model: string
  }> {
    this.count += 1
    return Promise.resolve({
      summary: [{ type: 'text', text: `summary ${this.count}` }],
      provider: 'summary-provider',
      model: 'summary-model',
    })
  }
}

/** Concrete query engine; the recall tool uses only the inherited exact observation. */
class ExactQuery extends SessionQueryEngine {
  override searchSessions(): Promise<{ items: [] }> {
    return Promise.resolve({ items: [] })
  }

  override searchEvents(): never {
    throw new Error('not used')
  }
}

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

interface Mounted {
  readonly ctx: Context
  readonly fiber: Fiber
  readonly engine: FixedSummaryEngine
  call(session: Session, args: unknown, signal?: AbortSignal): Promise<ToolExecutionResult>
}

async function mount(config: ToolRecall.ConfigInput = {}): Promise<Mounted> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  void new LlmRuntime(ctx)
  new SessionProjectionRegistry(ctx)
  void new TokenMeter(ctx)
  ctx.llm.registerAdapter([MODEL], new WindowAdapter())
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(ExactQuery)
  const fiber = await ctx.plugin(ToolRecall, config)
  const engine = new FixedSummaryEngine(ctx, { headroomTokens: 0, maxTokens: 8192, auto: false })
  let calls = 0
  return {
    ctx,
    fiber,
    engine,
    call: (session, args, signal = SIGNAL) => ctx.tools.execute({
      name: 'history_recall',
      arguments: args,
      callId: ToolCallId(`call-${++calls}`),
      signal,
      agent: { id: session.id, session } as Agent,
    }),
  }
}

/** Closed two-message turns on a live session; returns the session after its last turn closes. */
function conversation(ctx: Context, id: string, turns: number): Session {
  const session = ctx.sessions.create(SessionId(id))
  for (let turn = 1; turn <= turns; turn += 1) {
    session.append('turn/start', { turn })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `${FILLER} user ${turn}` }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn, step: 1 })
    if (turn === 1) {
      session.append('request/header', { header: { config: { provider: MODEL, model: MODEL } }, reason: 'initial' })
    }
    session.append('assistant/message', {
      stream: [],
      turn,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: `${FILLER} assistant ${turn}` }],
        source: { kind: 'model', provider: MODEL, model: MODEL },
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  session.append('turn/start', { turn: turns + 1 })
  return session
}

async function compactNodes(
  mounted: Mounted,
  session: Session,
  from: number,
  to: number,
): Promise<CompactionResult> {
  const nodes = session.surface.nodes
  return mounted.engine.compactRegion(nodes[from]!, nodes[to]!, { session, options: { provider: MODEL, model: MODEL } } as Agent, SIGNAL)
}

function text(result: ToolExecutionResult): string {
  return result.content.map(block => block.type === 'text' ? block.text : '').join('\n')
}

function errorCode(result: ToolExecutionResult): string | undefined {
  return result.isError ? result.error.info?.code : undefined
}

describe('registration', () => {
  it('registers one read-only tool whose card and persisted meta are pure and disposes with the plugin', async () => {
    const mounted = await mount()
    const tool = mounted.ctx.tools.get('history_recall')!
    expect(mounted.ctx.tools.schemas().map(schema => schema.name)).toEqual(['history_recall'])
    expect(tool.isConcurrencySafe?.({})).toBe(true)
    expect(tool.presentCall?.({})).toEqual({ card: 'generic', title: 'List compacted history', kind: 'read' })
    expect(tool.presentCall?.({ id: 'c1' })).toEqual({ card: 'generic', title: 'Recall compacted history c1', kind: 'read' })
    expect(tool.output.presentationMeta?.({}, { segments: [], omitted: 2 }))
      .toEqual({ kind: 'list', count: 0, omitted: 2 })
    expect(tool.output.presentationMeta?.({}, { id: 'c1', offset: 3, totalChars: 9, text: 'abcd' }))
      .toEqual({ kind: 'segment', id: 'c1', offset: 3, returned: 4, totalChars: 9 })
    expect(mounted.ctx.tools.attestedEffect(tool)).toEqual({ plugin: '@moonweaveai/cantilune-tool-recall', effect: 'read', intrinsic: false })
    await mounted.fiber.dispose()
    expect(mounted.ctx.tools.schemas()).toEqual([])
    expect(mounted.ctx.tools.attestedEffect(tool)).toBeUndefined()
  })

  it('applies documented defaults and rejects non-positive or fractional limits at load', () => {
    expect(resolveConfig({})).toEqual({ pageChars: 12_000, maxSegments: 50, previewChars: 160 })
    for (const field of ['pageChars', 'maxSegments', 'previewChars'] as const) {
      for (const value of [0, -1, 1.5, Number.NaN]) {
        expect(() => resolveConfig({ [field]: value })).toThrow(new TypeError(`tool-recall: ${field} must be a positive safe integer`))
      }
    }
    expect(() => {
      ToolRecall.apply(new Context(), { pageChars: 0 })
    }).toThrow(/pageChars/)
  })
})

describe('segment ids and exact recall', () => {
  it('lists committed segments and reads back the exact original events by id', async () => {
    const mounted = await mount()
    const session = conversation(mounted.ctx, 's1', 3)
    const original = session.surface.nodes.slice(0, 4).map(seq => session.eventAt(seq)!)
    const result = await compactNodes(mounted, session, 0, 3)

    const listing = await mounted.call(session, {})
    expect(listing.isError).toBe(false)
    expect(listing.value).toMatchObject({
      omitted: 0,
      segments: [{
        id: result.compactionId,
        rangeStart: result.shadowedRange.start,
        rangeEnd: result.shadowedRange.end,
        events: 4,
        tokens: result.shadowedTokenCount,
        preview: 'summary 1',
      }],
    })
    expect(text(listing)).toContain(`${result.compactionId}  events #`)

    const recalled = await mounted.call(session, { id: result.compactionId })
    expect(recalled.isError).toBe(false)
    const body = text(recalled)
    for (const event of original) {
      const message = event.type === 'user/message' ? event.data : event.type === 'assistant/message' ? event.data.message : undefined
      const block = message?.content[0]
      expect(body).toContain(`#${event.seq} ${message?.role}\n${block?.type === 'text' ? block.text : ''}`)
    }
    expect(recalled.value).toMatchObject({ id: result.compactionId, offset: 0, totalChars: body.length })
    expect(recalled.meta).toEqual({
      kind: 'segment', id: result.compactionId, offset: 0, returned: body.length, totalChars: body.length,
    })
  })

  it('keeps earlier ids and their exact content recallable across repeated compactions', async () => {
    const mounted = await mount()
    const session = conversation(mounted.ctx, 's2', 4)
    const first = await compactNodes(mounted, session, 0, 3)
    const firstBody = text(await mounted.call(session, { id: first.compactionId }))
    const second = await compactNodes(mounted, session, 0, 2)
    expect(second.compactionId).not.toBe(first.compactionId)

    const listing = await mounted.call(session, {})
    expect(listing.value).toMatchObject({
      segments: [
        { id: first.compactionId, preview: 'summary 1' },
        { id: second.compactionId, preview: 'summary 2' },
      ],
    })
    expect(text(await mounted.call(session, { id: first.compactionId }))).toBe(firstBody)
    const secondBody = text(await mounted.call(session, { id: second.compactionId }))
    expect(secondBody).toContain('summary 1')
    expect(secondBody).toContain('user 3')
    expect(secondBody).not.toContain('user 1')
  })

  it('refuses an id that is unknown or belongs to another session', async () => {
    const mounted = await mount()
    const session = conversation(mounted.ctx, 's3', 3)
    const other = conversation(mounted.ctx, 's3-other', 3)
    const foreign = await compactNodes(mounted, other, 0, 3)

    for (const id of ['missing', foreign.compactionId]) {
      const refused = await mounted.call(session, { id })
      expect(errorCode(refused)).toBe('RECALL_UNKNOWN_SEGMENT')
      expect(text(refused)).not.toContain('user 1')
    }
    expect(text(await mounted.call(session, {}))).toBe('No compacted segments in this session.')
  })

  it('does not list a summary whose replacement checkpoint never landed', async () => {
    const mounted = await mount()
    const session = conversation(mounted.ctx, 's4', 3)
    const nodes = session.surface.nodes
    session.append('compaction/summary', {
      compactionId: CompactionId('orphan'),
      summary: [{ type: 'text', text: 'never replaced' }],
      shadowedRange: { start: nodes[0]!, end: nodes[1]! },
      shadowedSeqs: [nodes[0]!, nodes[1]!],
      shadowedTokenCount: 5,
      provider: 'p',
      model: 'm',
    })
    expect(text(await mounted.call(session, {}))).toBe('No compacted segments in this session.')
  })

  it('requires an agent-bound caller and preserves cancellation', async () => {
    const mounted = await mount()
    const session = conversation(mounted.ctx, 's5', 1)
    const unbound = await mounted.ctx.tools.execute({
      name: 'history_recall', arguments: {}, callId: ToolCallId('unbound'), signal: SIGNAL,
    })
    expect(errorCode(unbound)).toBe('RECALL_MISSING_AGENT')

    const controller = new AbortController()
    controller.abort(new Error('stop'))
    const cancelled = await mounted.call(session, {}, controller.signal)
    expect(cancelled.isError).toBe(true)
  })

  it('surfaces an abort during the session read as cancellation, not as a read failure', async () => {
    const mounted = await mount()
    const session = conversation(mounted.ctx, 's5-abort', 1)
    const controller = new AbortController()
    const reason = new Error('operator stop')
    const warn = vi.spyOn(mounted.ctx.logger, 'warn')
    vi.spyOn(mounted.ctx.sessionQuery, 'observeSession').mockImplementation(() => {
      controller.abort(reason)
      return Promise.reject(new Error('read interrupted'))
    })
    const cancelled = await mounted.call(session, {}, controller.signal)
    expect(cancelled.isError).toBe(true)
    expect(errorCode(cancelled)).not.toBe('RECALL_READ_FAILED')
    expect(warn).not.toHaveBeenCalled()
  })

  it('reports an unreadable session without exposing the cause', async () => {
    const mounted = await mount()
    const detached = { id: SessionId('never-attached'), session: { id: SessionId('never-attached') } } as Agent
    const failed = await mounted.ctx.tools.execute({
      name: 'history_recall', arguments: {}, callId: ToolCallId('detached'), signal: SIGNAL, agent: detached,
    })
    expect(errorCode(failed)).toBe('RECALL_READ_FAILED')
    expect(text(failed)).toContain('the session history could not be read')
  })
})

describe('size limits', () => {
  it('pages a long segment by pageChars and the pages concatenate to the full transcript', async () => {
    const full = await mount({ pageChars: 100_000 })
    const fullSession = conversation(full.ctx, 'p-full', 3)
    const fullId = (await compactNodes(full, fullSession, 0, 3)).compactionId
    const whole = (await full.call(fullSession, { id: fullId })).value as { text: string; totalChars: number }
    expect(whole).not.toHaveProperty('nextOffset')

    const paged = await mount({ pageChars: 120 })
    const session = conversation(paged.ctx, 'p-paged', 3)
    const id = (await compactNodes(paged, session, 0, 3)).compactionId
    const chunks: string[] = []
    let offset = 0
    let guard = 0
    for (;;) {
      const page = await paged.call(session, offset === 0 ? { id } : { id, offset })
      const value = page.value as { text: string; offset: number; nextOffset?: number; totalChars: number }
      expect(value.text.length).toBeLessThanOrEqual(120)
      expect(value.offset).toBe(offset)
      chunks.push(value.text)
      if (value.nextOffset === undefined) break
      expect(text(page)).toContain(`and offset ${value.nextOffset} to continue`)
      offset = value.nextOffset
      guard += 1
      expect(guard).toBeLessThan(50)
    }
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.join('')).toBe(whole.text)
  })

  it('rejects an offset outside the transcript', async () => {
    const mounted = await mount()
    const session = conversation(mounted.ctx, 'o1', 3)
    const { compactionId } = await compactNodes(mounted, session, 0, 3)
    for (const offset of [-1, 10_000_000]) {
      expect(errorCode(await mounted.call(session, { id: compactionId, offset }))).toBe('RECALL_INVALID_OFFSET')
    }
  })

  it('refuses an offset without a segment id instead of returning the listing', async () => {
    const mounted = await mount()
    const session = conversation(mounted.ctx, 'o2', 3)
    await compactNodes(mounted, session, 0, 3)
    const refused = await mounted.call(session, { offset: 500 })
    expect(errorCode(refused)).toBe('RECALL_INVALID_OFFSET')
    expect(text(refused)).toContain('segment id')
  })

  it('lists only the newest maxSegments and cuts previews at previewChars', async () => {
    const mounted = await mount({ maxSegments: 2, previewChars: 5 })
    const session = conversation(mounted.ctx, 'l1', 6)
    const ids: string[] = []
    for (let pass = 0; pass < 3; pass += 1) ids.push((await compactNodes(mounted, session, 0, 1)).compactionId)
    const listing = await mounted.call(session, {})
    expect(listing.value).toMatchObject({
      omitted: 1,
      segments: [{ id: ids[1], preview: 'summa' }, { id: ids[2], preview: 'summa' }],
    })
    expect(text(listing)).toContain('(1 older segments omitted)')
  })
})

describe('replay and resume', () => {
  it('reproduces the same listing and transcript from the persisted log in a fresh runtime', async () => {
    const before = await mount()
    const session = conversation(before.ctx, 'r1', 4)
    const first = await compactNodes(before, session, 0, 3)
    await compactNodes(before, session, 0, 2)
    const listing = text(await before.call(session, {}))
    const body = text(await before.call(session, { id: first.compactionId }))

    const after = await mount()
    const restored = after.ctx.sessions.create(session.id, { seed: session.snapshotEvents() })
    expect(text(await after.call(restored, {}))).toBe(listing)
    expect(text(await after.call(restored, { id: first.compactionId }))).toBe(body)
    expect(restored.deriveMessages()).toEqual(session.deriveMessages())
  })
})

describe('pure helpers', () => {
  it('names non-text blocks, skips events without a message, and ignores log gaps', async () => {
    const mounted = await mount()
    const session = mounted.ctx.sessions.create(SessionId('blocks'))
    session.append('user/message', createUserMessage({
      content: [
        { type: 'text', text: 'hello' },
        { type: 'reasoning', text: 'why' },
        { type: 'tool-call', id: ToolCallId('t'), name: 'bash', arguments: '{}' },
      ],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('developer/message', {
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'developer',
        content: [{ type: 'tool-removal', toolName: 'bash' }],
        source: { kind: 'user' },
      }),
    }, { surfaceOp: 'append' })
    const events = session.snapshotEvents()
    const segment: RecallSegment = {
      id: CompactionId('c'),
      shadowedRange: { start: SessionSeq(0), end: SessionSeq(5) },
      shadowedSeqs: [SessionSeq(0), SessionSeq(1), SessionSeq(2), SessionSeq(5)],
      shadowedTokenCount: 1,
      summaryText: '',
    }
    expect(renderSegment(events, segment))
      .toBe('#0 user\nhello\n[reasoning] why\n[tool-call bash] {}\n\n#1 developer\n[tool-removal]')
    expect(collectSegments(events)).toEqual([])
  })

  it('indexes only checkpoints whose summary event precedes them and keeps summary text blocks', async () => {
    const mounted = await mount()
    const session = conversation(mounted.ctx, 'h1', 3)
    await compactNodes(mounted, session, 0, 3)
    const events = session.snapshotEvents()
    const summary = events.find(event => event.type === 'compaction/summary')!
    expect(collectSegments(events.filter(event => event.type !== 'compaction/summary'))).toEqual([])
    const withReasoning = events.map(event => event === summary && event.type === 'compaction/summary'
      ? { ...event, data: { ...event.data, summary: [{ type: 'reasoning' as const, text: 'hidden' }, ...event.data.summary] } }
      : event)
    expect(collectSegments(withReasoning).map(segment => segment.summaryText)).toEqual(['summary 1'])
  })

  it('renders an empty listing and a final page without a continuation hint', () => {
    expect(renderRecall({ segments: [], omitted: 0 })).toBe('No compacted segments in this session.')
    expect(renderRecall({ id: 'c', offset: 0, totalChars: 2, text: 'ok' })).toBe('ok')
  })

  it('never splits a surrogate pair across pages', () => {
    const transcript = 'ab😀cd'
    expect(pageTranscript(transcript, 0, 3)).toEqual({ text: 'ab', offset: 0, nextOffset: 2, totalChars: 6 })
    expect(pageTranscript(transcript, 2, 1)).toEqual({ text: '😀', offset: 2, nextOffset: 4, totalChars: 6 })
    expect(pageTranscript(transcript, 4, 10)).toEqual({ text: 'cd', offset: 4, totalChars: 6 })
    expect(pageTranscript(transcript, 3, 2)).toBeUndefined()
    expect(pageTranscript('', 0, 5)).toEqual({ text: '', offset: 0, totalChars: 0 })
  })
})
