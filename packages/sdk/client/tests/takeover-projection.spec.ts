/** Project the recorded computer takeover start and return with summary through the TypeScript SDK. */

import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { finalResponse, validatedSessionEvent } from '../src/api.ts'

it('retains computer takeover start, return with summary, and final response', async () => {
  const fixture = new URL('../../../../snapshots/session/environment-takeover-summary/session.v4.jsonl', import.meta.url)
  const expectedFile = new URL('./expected/takeover-projection.json', import.meta.url)
  const expected: unknown = JSON.parse(await readFile(expectedFile, 'utf8'))
  const events = (await readFile(fixture, 'utf8')).trimEnd().split('\n').slice(1)
    .map(line => validatedSessionEvent(JSON.parse(line)))
  const takeovers = events.filter(event => event.type === 'computer/takeover')
  const [started, returned] = takeovers
  if (takeovers.length !== 2 || started?.data.phase !== 'started' || returned?.data.phase !== 'returned') {
    throw new Error('Missing recorded computer takeover start and return events')
  }
  expect({
    started,
    returned,
    finalResponse: finalResponse(events),
  }).toEqual(expected)

  const legacyStarted = validatedSessionEvent({
    type: 'environment/takeover',
    seq: 99,
    time: 1796730018578,
    data: { phase: 'started', takeoverId: 't-legacy', surface: 'browser', environmentId: 'env-1' },
  })
  const legacyReturned = validatedSessionEvent({
    type: 'environment/takeover',
    seq: 100,
    time: 1796730020578,
    data: { phase: 'returned', takeoverId: 't-legacy', surface: 'browser', environmentId: 'env-1', reason: 'timeout', durationMs: 2000 },
  })
  expect(legacyStarted.type).toBe('environment/takeover')
  expect(legacyReturned.type).toBe('environment/takeover')
})
