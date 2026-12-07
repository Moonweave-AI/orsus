/** Native and legacy evidence must identify an actual successful call, page, and exact revision. */
import { expect, it } from 'vitest'
import { Session, SessionId } from '@moonweaveai/cantilune-session'
import { ToolCallId, createToolResultMessage } from '@moonweaveai/cantilune-llm'
import { readEvidence, wroteCandidate } from './fixtures/native-language-verification.ts'

function events(name: string, args: Record<string, unknown>, value: object,
  options: { error?: boolean; resultId?: string; omitResult?: boolean } = {}) {
  const session = Session.create(SessionId('native-language-evidence'))
  const callId = ToolCallId('actual-write')
  session.append('tool/call', { turn: 1, step: 1, callId, name, arguments: JSON.stringify(args) })
  if (!options.omitResult) session.append('tool/result', { turn: 1, step: 1,
    message: createToolResultMessage({ callId: options.resultId === undefined ? callId : ToolCallId(options.resultId),
      content: [{ type: 'text', text: JSON.stringify(value) }], isError: options.error ?? false }) }, { surfaceOp: 'append' })
  return session.snapshotEvents()
}

it.each(['canti_content_edit', 'space_write'])('retains a successful exact %s destination write', (name) => {
  const args = name === 'space_write' ? { page_id: 'output' } : { nodeId: 'output' }
  const value = name === 'space_write' ? { revisionId: 'accepted' } : { nodeId: 'output', revisionId: 'accepted' }
  expect(wroteCandidate(events(name, args, value), 'output', 'accepted')).toBe(true)
})
it.each([
  ['another page', 'space_write', { page_id: 'other' }, { revisionId: 'accepted' }, {}],
  ['another revision', 'space_write', { page_id: 'output' }, { revisionId: 'older' }, {}],
  ['failed write', 'space_write', { page_id: 'output' }, { revisionId: 'accepted' }, { error: true }],
  ['unmatched result', 'space_write', { page_id: 'output' }, { revisionId: 'accepted' }, { resultId: 'other' }],
  ['no result', 'space_write', { page_id: 'output' }, { revisionId: 'accepted' }, { omitResult: true }],
  ['contradicting native page', 'canti_content_edit', { nodeId: 'output' }, { nodeId: 'other', revisionId: 'accepted' }, {}],
  ['unrelated tool', 'bash', { page_id: 'output' }, { revisionId: 'accepted' }, {}],
] as const)('rejects %s as candidate write evidence', (_label, name, args, value, options) => {
  expect(wroteCandidate(events(name, args, value, options), 'output', 'accepted')).toBe(false)
})
it('retains native content and legacy content reads at the exact original revision', () => {
  expect(readEvidence(events('canti_content_read', { view: 'content', refs: [{ nodeId: 'source' }] },
    { items: [{ nodeId: 'source', revisionId: 'original', blocks: [{ id: 'one', type: 'paragraph', text: '8 ms, 12 ms, 16 ms' }] }] }),
  'source', 'original')).toBe(true)
  expect(readEvidence(events('space_read', { page_id: 'source' },
    { pageId: 'source', revisionId: 'original', body: { kind: 'text', text: '8 ms, 12 ms, 16 ms' } }), 'source', 'original')).toBe(true)
})
it.each([
  ['wrong returned page', { pageId: 'other', revisionId: 'original', body: { kind: 'text', text: 'source' } }, {}],
  ['wrong revision', { pageId: 'source', revisionId: 'later', body: { kind: 'text', text: 'source' } }, {}],
  ['metadata only', { pageId: 'source', revisionId: 'original', body: { kind: 'unavailable', reason: 'empty' } }, {}],
  ['failed read', { pageId: 'source', revisionId: 'original', body: { kind: 'text', text: 'source' } }, { error: true }],
] as const)('rejects %s as source read evidence', (_label, value, options) => {
  expect(readEvidence(events('space_read', { page_id: 'source' }, value, options), 'source', 'original')).toBe(false)
})
