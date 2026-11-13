import { describe, expect, it } from 'vitest'
import { bidPayloadSchema, taskCallSchema } from '../src/schema.ts'

const stored = {
  id: 'call-1',
  taskRef: 'task-1',
  circleId: 'circle-1',
  skills: ['typescript'],
  deadline: 10,
  criteria: 'tests pass',
  state: 'awarded',
  bids: [{ resident: 'r1', estimateMicros: 5, load: 0.5, acceptanceRate: 1, skills: [], history: '', at: 1 }],
  awardee: 'r1',
  threadId: 'thread-1',
  spaceId: 'space-1',
  projectId: 'project-1',
  taskRevision: 2,
  coordinator: { kind: 'agent', resident: 'coord-1' },
  actorId: 'coord-1',
}

describe('task-call schema', () => {
  it('parses a stored call and brands its ids', () => {
    const parsed = taskCallSchema.parse(stored)
    expect(parsed.id).toBe('call-1')
    expect(parsed.circleId).toBe('circle-1')
    expect(parsed.awardee).toBe('r1')
    expect(taskCallSchema.parse({ ...stored, coordinator: { kind: 'human', principal: 'ada' } }).coordinator)
      .toEqual({ kind: 'human', principal: 'ada' })
  })

  it('rejects out-of-range rates, zero revisions, and unknown states', () => {
    expect(() => taskCallSchema.parse({ ...stored, taskRevision: 0 })).toThrow()
    expect(() => taskCallSchema.parse({ ...stored, state: 'closed' })).toThrow()
    expect(() => taskCallSchema.parse({ ...stored, bids: [{ ...stored.bids[0], load: 2 }] })).toThrow()
  })

  it('requires a failure reason exactly for failed calls', () => {
    const failure = { code: 'revision-conflict', detail: 'Inspect owner before retrying.' }
    expect(taskCallSchema.parse({ ...stored, state: 'failed', failure }).failure).toEqual(failure)
    expect(() => taskCallSchema.parse({ ...stored, state: 'failed' })).toThrow(/failure/)
    expect(() => taskCallSchema.parse({ ...stored, failure })).toThrow(/failure/)
  })

  it('accepts a bid payload with optional fields omitted', () => {
    expect(bidPayloadSchema.parse({ estimateMicros: 1, load: 0, acceptanceRate: 1 }).skills).toBeUndefined()
    expect(() => bidPayloadSchema.parse({ estimateMicros: -1, load: 0, acceptanceRate: 1 })).toThrow()
    expect(() => bidPayloadSchema.parse({ estimateMicros: 0, load: 0, acceptanceRate: 1 })).toThrow()
    expect(() => taskCallSchema.parse({ ...stored, bids: [{ ...stored.bids[0], estimateMicros: 0 }] })).toThrow()
  })
})
