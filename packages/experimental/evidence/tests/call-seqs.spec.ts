import { describe, expect, it } from 'vitest'
import { ToolCallId, createToolResultMessage } from '@moonweaveai/cantilune-llm'
import { SESSION_FORMAT_VERSION, Session, SessionId, type SessionSeq } from '@moonweaveai/cantilune-session'
import type { ToolRunContext } from '@moonweaveai/cantilune-tools'
import { CallSeqs } from '../src/index.ts'

function session(id: string): Session {
  return Session.create(SessionId(id), [], { version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt: 0, isSeeded: false })
}

function call(target: Session, callId: string) {
  return target.append('tool/call', { turn: 0, step: 0, callId: ToolCallId(callId), name: 'evidence_add', arguments: '{}' })
}

function result(target: Session, callId: string, callSeq: SessionSeq) {
  const message = createToolResultMessage({ callId: ToolCallId(callId), content: [{ type: 'text', text: 'ok' }], isError: false })
  return target.append('tool/result', { turn: 0, step: 0, message }, { surfaceOp: 'append', sourceEventSeqs: [callSeq] })
}

const exec = (callId: string): ToolRunContext => ({ rootCallId: ToolCallId(callId) }) as ToolRunContext

describe('CallSeqs', () => {
  it('tracks each open call of a Session until its result commits', () => {
    const calls = new CallSeqs()
    const one = session('one')
    const first = call(one, 'a')
    const second = call(one, 'b')
    calls.observe(one, first)
    calls.observe(one, second)

    expect(calls.seqOf(one, exec('a'))).toBe(first.seq)
    expect(calls.seqOf(one, exec('b'))).toBe(second.seq)

    calls.observe(one, result(one, 'a', first.seq))
    expect(() => calls.seqOf(one, exec('a'))).toThrow(expect.objectContaining({ code: 'EVIDENCE_TOOL_NO_SOURCE_EVENT' }))
    expect(calls.seqOf(one, exec('b'))).toBe(second.seq)
  })

  it('ignores other events and other Sessions', () => {
    const calls = new CallSeqs()
    const one = session('one')
    const two = session('two')
    calls.observe(one, one.append('permission/preset', { preset: 'danger-full-access' }))
    const orphan = call(two, 'z')
    calls.observe(two, result(two, 'z', orphan.seq))
    calls.observe(one, call(one, 'a'))
    expect(() => calls.seqOf(two, exec('a'))).toThrow(expect.objectContaining({ code: 'EVIDENCE_TOOL_NO_SOURCE_EVENT' }))
  })
})
