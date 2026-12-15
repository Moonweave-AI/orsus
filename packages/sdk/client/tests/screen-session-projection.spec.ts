/** Project recorded `screen/opened` and `screen/closed` events through the TypeScript SDK. */

import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import type {} from '@moonweaveai/orsus-experimental-screen-session/types'
import type {} from '@moonweaveai/orsus-experimental-screen-session'
import { finalResponse, validatedSessionEvent } from '../src/api.ts'

it('retains screen/opened, screen/closed, and final response across SDK event validation', async () => {
  const fixture = new URL('../../../../snapshots/session/screen-session-do/session.v4.jsonl', import.meta.url)
  const expectedFile = new URL('./expected/screen-session-projection.json', import.meta.url)
  const expected: unknown = JSON.parse(await readFile(expectedFile, 'utf8'))
  const events = (await readFile(fixture, 'utf8')).trimEnd().split('\n').slice(1)
    .map(line => validatedSessionEvent(JSON.parse(line)))
  const opened = events.find(event => event.type === 'screen/opened')
  const closed = events.find(event => event.type === 'screen/closed')
  if (opened === undefined || closed === undefined) {
    throw new Error('Missing recorded screen/opened and screen/closed events')
  }
  expect({
    opened,
    closed,
    finalResponse: finalResponse(events),
  }).toEqual(expected)
})
