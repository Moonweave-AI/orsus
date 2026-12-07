/** A reader without the new required provider names refuses before recovering or mutating a stored generation. */
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/cantilune-session'
import { SessionFormatUnsupportedError } from '@moonweaveai/cantilune-session-persistence'
import * as JsonlSessionPersistence from '../src/index.ts'
import { generationLogPath } from '../src/format.ts'
import { expect, it, vi } from 'vitest'

// Keep the actual storage admission path but supply the event vocabulary predating the provider event rename.
vi.mock('@moonweaveai/cantilune-session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonweaveai/cantilune-session')>()
  return { ...actual, KNOWN_SESSION_EVENT_TYPES: new Set([...actual.KNOWN_SESSION_EVENT_TYPES].filter(type =>
    type !== 'session-log-cantilune/delivery-accepted' && type !== 'web/cantilune-search-llm-request')) }
})

for (const type of ['session-log-cantilune/delivery-accepted', 'web/cantilune-search-llm-request']) {
  for (const access of ['read', 'write'] as const) {
    it(`refuses ${type} through ${access} without trimming its incomplete tail`, async () => {
      const root = await mkdtemp(join(tmpdir(), 'session-provider-event-refusal-'))
      const ctx = new Context()
      try {
        await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
        const id = SessionId('required-provider-event')
        const path = generationLogPath(root, undefined, id, 4, 'none')
        await mkdir(dirname(path), { recursive: true })
        const rows = [
          { type: 'session', version: 4, id, createdAt: 1, isSeeded: false, delegationDepth: 0 },
          { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
          { type, seq: 1, time: 2, data: type === 'session-log-cantilune/delivery-accepted'
            ? { sessionId: id, throughSeq: 0, sessionFormatVersion: 4 }
            : { endpoint: 'https://example.test/messages', apiVersion: '2023-06-01', body: {
              model: 'fixture', max_tokens: 100, messages: [{ role: 'user', content: [{ type: 'text', text: 'search' }] }],
              tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 1 }],
            } } },
        ]
        const before = Buffer.from(rows.map(row => JSON.stringify(row) + '\n').join('') + '{"type":')
        await writeFile(path, before)
        await expect(ctx.sessionPersistence.open(id, access)).rejects.toBeInstanceOf(SessionFormatUnsupportedError)
        expect(await readFile(path)).toEqual(before)
        expect((await readdir(dirname(path))).sort()).toEqual(access === 'write'
          ? ['session.lock', 'session.v4.jsonl'] : ['session.v4.jsonl'])
      } finally {
        await ctx.fiber.dispose()
        await rm(root, { recursive: true, force: true })
      }
    })
  }
}
