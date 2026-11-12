/** Project the admitted duty turn and a historical source through the TypeScript SDK. */

import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { finalResponse, validatedSessionEvent } from '../src/api.ts'

it('retains the duty frame and source metadata and accepts historical records without trust', async () => {
  const fixture = new URL('../../../../snapshots/session/duty-trigger-framing/session.1.v4.jsonl', import.meta.url)
  const expectedFile = new URL('./expected/duty-trigger-projection.json', import.meta.url)
  const expected: unknown = JSON.parse(await readFile(expectedFile, 'utf8'))
  const events = (await readFile(fixture, 'utf8')).trimEnd().split('\n').slice(1)
    .map(line => validatedSessionEvent(JSON.parse(line)))
  const prompt = events.find(event => event.type === 'user/message' && event.data.source.kind === 'duty-trigger')
  if (prompt?.type !== 'user/message') throw new Error('Missing recorded duty trigger')
  const legacySource = { kind: 'duty-trigger', source: 'telemetry-feed' }
  const legacy = validatedSessionEvent({ ...prompt, data: { ...prompt.data, source: legacySource } })
  expect({
    source: prompt.data.source,
    content: prompt.data.content,
    finalResponse: finalResponse(events),
    legacySource: legacy.type === 'user/message' ? legacy.data.source : undefined,
  }).toEqual(expected)
})
