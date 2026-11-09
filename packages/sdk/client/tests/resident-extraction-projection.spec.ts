/** Project a real resident maintenance recording through the TypeScript SDK. */

import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { finalResponse, validatedSessionEvent } from '../src/api.ts'

it('retains the resident extraction source and returns the assistant reply', async () => {
  const fixture = new URL('../../../../snapshots/session/resident-episode-extraction/session.2.v4.jsonl', import.meta.url)
  const expectedFile = new URL('./expected/resident-extraction-projection.json', import.meta.url)
  const expected: unknown = JSON.parse(await readFile(expectedFile, 'utf8'))
  const events = (await readFile(fixture, 'utf8')).trimEnd().split('\n').slice(1)
    .map(line => validatedSessionEvent(JSON.parse(line)))
  const prompt = events.find(event => event.type === 'user/message')
  expect(prompt?.type).toBe('user/message')
  expect({
    source: prompt?.type === 'user/message' ? prompt.data.source : undefined,
    content: prompt?.type === 'user/message' ? prompt.data.content : undefined,
    finalResponse: finalResponse(events),
  }).toEqual(expected)
})
