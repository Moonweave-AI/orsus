/** Preserve the recorded triage request and decision through the TypeScript SDK. */

import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { finalResponse, validatedSessionEvent } from '../src/api.ts'

it('projects the daily triage source, logged candidates, and structured model reply', async () => {
  const fixture = new URL('../../../../snapshots/session/duty-triage/session.1.v4.jsonl', import.meta.url)
  const expectedFile = new URL('./expected/duty-triage-projection.json', import.meta.url)
  const expected: unknown = JSON.parse(await readFile(expectedFile, 'utf8'))
  const events = (await readFile(fixture, 'utf8')).trimEnd().split('\n').slice(1)
    .map(line => validatedSessionEvent(JSON.parse(line)))
  const prompt = events.find(event => event.type === 'user/message' && event.data.source.kind === 'duty-triage')
  if (prompt?.type !== 'user/message') throw new Error('Missing recorded duty triage request')
  expect({ source: prompt.data.source, content: prompt.data.content, finalResponse: finalResponse(events) }).toEqual(expected)
})
