/** Additive audit, attribution and accounting fields preserve messages without loading their feature producers. */
import { expect, it } from 'vitest'
import { KNOWN_SESSION_EVENT_TYPES, Session, SessionId, SessionLogOffset } from '@moonweaveai/cantilune-session'
import type { SessionEvent, SessionHeader } from '@moonweaveai/cantilune-session'
import type { SessionFormatArtifact, SessionFormatEvent } from '@moonweaveai/cantilune-session-format'
import { restoreReleasedV4Artifact } from '@moonweaveai/cantilune-session-format-v3-to-v4'
import { validateInstalledCurrentSessionArtifact } from '../src/current.ts'

const id = SessionId('additive-persistence-fields')
const header = { version: 4, id, createdAt: 1, isSeeded: false, delegationDepth: 0 } satisfies SessionHeader

function restored(events: readonly SessionFormatEvent[]) {
  const before = structuredClone(events)
  const artifact: SessionFormatArtifact = { header, events, inheritedEventCount: 0 }
  validateInstalledCurrentSessionArtifact(artifact)
  const session = Session.fromRestore(id, events as SessionEvent[], header, SessionLogOffset(0), 'detached')
  expect(events).toEqual(before)
  return session
}

it.each(['native-context', 'native-attempt'])('preserves %s attribution and message text without its producer', (kind) => {
  const source = kind === 'native-context'
    ? { kind, form: 'snapshot', sections: [{ name: 'selection', text: 'Recorded selection' }], spaceId: 'space', projectId: null }
    : { kind, form: 'notice', summary: 'Recorded attempt failed', stage: 'changed', attemptId: 'attempt', taskId: 'task',
      spaceId: 'space', sessionId: 'initiator', requestId: 'request', revision: 1, phase: 'failed' }
  const events: SessionFormatEvent[] = [{ type: 'user/message', seq: 0, time: 1, surfaceOp: 'append',
    data: { id: 'attributed-message', role: 'user', source, content: [{ type: 'text', text: 'Recorded message' }] } }]
  const session = restored(events)
  expect(session.deriveMessages()).toMatchObject([{ source, content: [{ type: 'text', text: 'Recorded message' }] }])
})

it('retains ignorable page and space audit rows under a reader vocabulary without either feature', () => {
  const events: SessionFormatEvent[] = [
    { type: 'space/context', seq: 0, time: 1, ignorable: true, data: { spaceId: 'space', taskPageId: null,
      runId: null, workSetRevision: 1, readablePageIds: [], toolPreset: null } },
    { type: 'page/used', seq: 1, time: 2, ignorable: true, data: { pageId: 'page', revisionId: 'revision', mountId: null,
      relativePath: null, digest: null, range: null, purpose: 'read', includedInPrompt: true } },
  ]
  const previousVocabulary = new Set([...KNOWN_SESSION_EVENT_TYPES].filter(type => type !== 'space/context' && type !== 'page/used'))
  const artifact: SessionFormatArtifact = { header, events, inheritedEventCount: 0 }
  expect(restoreReleasedV4Artifact(artifact, previousVocabulary).events).toEqual(events)
  expect(restored(events).deriveMessages()).toEqual([])
})

it('preserves optional fractional provider cost in settled streams while retaining the same message history', () => {
  const usage = { inputTokens: 3, outputTokens: 2, costUsd: 0.025 }
  const events: SessionFormatEvent[] = [
    { type: 'assistant/attempt', seq: 0, time: 1, data: { turn: 1, step: 1,
      stream: [{ type: 'chunk', time: 1, chunk: { type: 'usage', usage } }] } },
    { type: 'assistant/message', seq: 1, time: 2, surfaceOp: 'append', data: { turn: 1, step: 1, usage,
      stream: [{ type: 'text-chunks', time0: 1, index: 0, dt: [], texts: ['Answer'] },
        { type: 'chunk', time: 2, chunk: { type: 'usage', usage } }],
      message: { id: 'settled-answer', role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'fixture' },
        content: [{ type: 'text', text: 'Answer' }] } } },
  ]
  const session = restored(events)
  expect(session.deriveMessages()).toMatchObject([{ content: [{ type: 'text', text: 'Answer' }] }])
  expect(session.deriveMessages()).toHaveLength(1)
})

it('retains optional summary cost without changing the compacted message', () => {
  const usage: { inputTokens: number; outputTokens: number; costUsd?: number } = {
    inputTokens: 3, outputTokens: 1, costUsd: 0.025,
  }
  const events: SessionFormatEvent[] = [
    { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 1, time: 2, surfaceOp: 'append', data: { id: 'input', role: 'user',
      source: { kind: 'user' }, content: [{ type: 'text', text: 'Original input' }] } },
    { type: 'compaction/start', seq: 2, time: 3, data: { compactionId: 'compact', turn: 1 } },
    { type: 'compaction/summary', seq: 3, time: 4, data: { compactionId: 'compact',
      summary: [{ type: 'text', text: 'Summary' }], shadowedRange: { start: 1, end: 1 }, shadowedSeqs: [1],
      shadowedTokenCount: 3, provider: 'fixture', model: 'fixture',
      usage } },
    { type: 'user/message', seq: 4, time: 5, surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 },
      sourceEventSeqs: [2, 3, 1], data: { id: 'checkpoint', role: 'user',
        source: { kind: 'compact-checkpoint', compactionId: 'compact' }, content: [{ type: 'text', text: 'Summary' }] } },
    { type: 'compaction/end', seq: 5, time: 6, data: { compactionId: 'compact', turn: 1 } },
    { type: 'turn/end', seq: 6, time: 7, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const withCost = structuredClone(events)
  delete usage.costUsd
  expect(restored(withCost).deriveMessages()).toMatchObject([{ content: [{ type: 'text', text: 'Summary' }] }])
  expect(restored(events).deriveMessages()).toEqual(restored(withCost).deriveMessages())
})
