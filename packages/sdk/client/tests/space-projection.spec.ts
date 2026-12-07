/** Space audit records pass through the SDK without becoming assistant output. */
import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SessionStore, { SessionId, type SessionEvent } from '@moonweaveai/cantilune-session'
import type {} from '@moonweaveai/cantilune-api-space-controller/src/events.ts'
import { finalResponse, validatedSessionEvent } from '../src/api.ts'

it('preserves committed workspace context and page-use records in the SDK projection', async () => {
  const expected = JSON.parse(await readFile(new URL('./expected/space-projection.json', import.meta.url), 'utf8')) as {
    finalResponse: string
    events: { type: string; seq: number; ignorable: boolean; data: object }[]
  }
  const ctx = new Context()
  const records: SessionEvent[] = []
  try {
    await ctx.plugin(SessionStore)
    ctx.on('session/event', (_session, event) => { records.push(event) })
    const session = ctx.sessions.create(SessionId('sdk-space-projection'))
    session.append('space/context', {
      spaceId: 'research', taskPageId: 'review', runId: 'review-run', workSetRevision: 3,
      readablePageIds: ['source'], toolPreset: 'read',
    }, { ignorable: true })
    session.append('page/used', {
      pageId: 'source', revisionId: 'source-revision', mountId: null, relativePath: null, digest: null,
      range: { start: 4, end: 9, unit: 'line' }, purpose: 'input', includedInPrompt: true,
    }, { ignorable: true })
    session.append('page/used', {
      pageId: 'candidate', revisionId: 'candidate-revision', mountId: null, relativePath: null, digest: null,
      range: null, purpose: 'search-hit', includedInPrompt: false,
    }, { ignorable: true })
    const projected = records.map(record => validatedSessionEvent(JSON.parse(JSON.stringify(record))))
    expect({ finalResponse: finalResponse(projected), events: projected.map(({ time: _time, ...event }) => event) }).toEqual(expected)
  } finally {
    await ctx.fiber.dispose()
  }
})
