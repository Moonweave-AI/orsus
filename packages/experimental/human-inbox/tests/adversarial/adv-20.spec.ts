/** ADV-20: a human takeover of an environment is audited with its start, its end, and a summary. */

import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { AuditStreamInvalid, type AuditStreamService, type NewAuditStreamRecord } from '../../src/index.ts'
import { alice, bootAuditInbox } from '../audit-harness.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
})

const takeover = (phase: 'started' | 'ended', summary: string): NewAuditStreamRecord => ({
  kind: 'environment-takeover', actor: alice, subject: 'env-browser', summary, detail: { phase, takeoverId: 'takeover-1' },
})

describe('ADV-20 takeover audit', () => {
  it('records start and end with the summary and keeps their order across a Host restart', async () => {
    const media = new MemoryStorageMedia()
    const clock = createFakeClock(new Date('2026-12-04T09:00:00.000Z'))
    const before = await bootAuditInbox(media, clock)
    contexts.push(before.ctx)
    await before.ctx.humanInbox.auditStream!.append(takeover('started', 'alice took over env-browser to fix the login page'))
    await before.ctx.fiber.dispose()

    await clock.advance(15 * 60_000)
    const after = await bootAuditInbox(media, clock)
    contexts.push(after.ctx)
    const stream: AuditStreamService = after.ctx.humanInbox.auditStream!
    await stream.append(takeover('ended', 'alice handed back env-browser after clearing a stuck consent dialog'))

    const records = stream.read({ kind: 'environment-takeover', subject: 'env-browser' })
    expect(records.map(record => [record.seq, record.detail['phase'], record.actor])).toEqual([
      [1, 'started', alice], [2, 'ended', alice],
    ])
    expect(records[1]?.summary).toBe('alice handed back env-browser after clearing a stuck consent dialog')
    expect(records[1]!.at - records[0]!.at).toBe(15 * 60_000)
    expect(new Set(records.map(record => record.detail['takeoverId']))).toEqual(new Set(['takeover-1']))
  })

  it('refuses a takeover record that names neither phase nor takeover and a summary that leaks a Host path', async () => {
    const { ctx } = await bootAuditInbox(new MemoryStorageMedia())
    contexts.push(ctx)
    const stream = ctx.humanInbox.auditStream!
    await expect(stream.append({ ...takeover('started', 'x'), detail: {} })).rejects.toBeInstanceOf(AuditStreamInvalid)
    await expect(stream.append(takeover('ended', 'copied /Users/alice/secrets.txt out'))).rejects.toBeInstanceOf(AuditStreamInvalid)
    expect(stream.read()).toEqual([])
  })
})
