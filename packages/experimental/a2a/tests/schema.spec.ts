import { describe, expect, it } from 'vitest'
import { a2aTaskSchema, a2aTaskDomainSpec, A2aTaskId, parseListTasks, textOfParts } from '../src/index.ts'

const row = {
  id: 'a2a-task-1',
  resident: 'ada',
  callerId: 'alice',
  threadId: 'thread-1',
  clientMessageId: 'm1',
  state: 'TASK_STATE_WORKING',
  createdAt: 1,
  updatedAt: 2,
  messages: [{ messageId: 'm1', role: 'ROLE_USER', text: 'hi', at: 1, envelopeId: 'env-1' }],
  artifacts: [{ artifactId: 'a1', text: 'out', at: 2 }],
}

describe('a2a_task schema', () => {
  it('reads a stored row and brands its ids', () => {
    const parsed = a2aTaskSchema.parse(row)
    expect(parsed).toEqual(row)
    expect(A2aTaskId('x')).toBe('x')
    expect(a2aTaskDomainSpec.name).toBe('a2a_task')
  })

  it('rejects rows a reader must not interpret', () => {
    expect(() => a2aTaskSchema.parse({ ...row, state: 'TASK_STATE_UNKNOWN' })).toThrow()
    expect(() => a2aTaskSchema.parse({ ...row, createdAt: -1 })).toThrow()
    expect(() => a2aTaskSchema.parse({ ...row, messages: [{ ...row.messages[0], role: 'ROLE_SYSTEM' }] })).toThrow()
    expect(() => a2aTaskSchema.parse({ ...row, callerId: '' })).toThrow()
  })
})

describe('params', () => {
  it('treats absent ListTasks params as an empty filter and joins text parts', () => {
    expect(parseListTasks(undefined)).toEqual({})
    expect(textOfParts([{ text: 'a' }, { text: 'b', mediaType: 'text/plain' }])).toBe('a\n\nb')
  })
})
