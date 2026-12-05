/** Project the recorded ignorable heartbeat tick event and final response through the TypeScript SDK. */

import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { finalResponse, validatedSessionEvent } from '../src/api.ts'

it('retains the ignorable heartbeat tick event and final response', async () => {
  const fixture = new URL('../../../../snapshots/session/heartbeat-tick/session.1.v4.jsonl', import.meta.url)
  const expectedFile = new URL('./expected/heartbeat-tick-projection.json', import.meta.url)
  const expected: unknown = JSON.parse(await readFile(expectedFile, 'utf8'))
  const events = (await readFile(fixture, 'utf8')).trimEnd().split('\n').slice(1)
    .map(line => validatedSessionEvent(JSON.parse(line)))
  const ticks = events.filter(event => event.type === 'heartbeat/tick')
  const [tick] = ticks
  if (ticks.length !== 1 || tick === undefined || tick.ignorable !== true) {
    throw new Error('Missing recorded ignorable heartbeat/tick event')
  }
  expect({
    tick,
    finalResponse: finalResponse(events),
  }).toEqual(expected)
})
