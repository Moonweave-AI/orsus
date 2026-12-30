/** Opt in on a desktop with the user's signed-in QQ and WeChat. Local, read-only, no external deliveries. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { AgentLoop } from '@moonweaveai/orsus-agent-loop'
import { MemoryStorageMedia, mountAgentLoopTestDependencies, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { LocalCredentialProvider } from '@moonweaveai/orsus-credentials-local'
import * as Integrations from '@moonweaveai/orsus-experimental-integrations'
import { expect, it } from 'vitest'
import { z } from 'zod'
import type { IntegrationsServiceImpl } from '../../../integrations/src/service.ts'
import * as IntegrationApps from '../../src/index.ts'

const enabled = process.platform === 'win32' && process.env['ORSUS_TEST_DESKTOP_CHATS'] === '1'
const rows = z.array(z.object({
  id: z.string().min(1), name: z.string(), at: z.string(), preview: z.string(), previewOnly: z.boolean().optional(),
}))
const messages = z.array(z.object({
  id: z.string().min(1), text: z.string(), at: z.string(), messageType: z.string(), author: z.string(),
  previewOnly: z.boolean().optional(), attachments: z.array(z.object({
    kind: z.string(), mediaId: z.string().optional(), name: z.string().nullable(), state: z.string(),
  })).optional(),
}))
function isToday(value: string, now: Date): boolean {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) && timestamp <= now.getTime() && new Date(timestamp).toDateString() === now.toDateString()
}
it.runIf(enabled).each(['wechat', 'qq'])('connects to local %s, reads a conversation and checks for messages from today', async (app) => {
  const ctx = new Context()
  const temp = mkdtempSync(join(tmpdir(), 'orsus-desktop-chats-'))
  try {
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(LocalCredentialProvider, { path: join(temp, 'credentials.yaml'), watch: false })
    ctx.provide('spaceRegistry', {
      listMembers: () => [{ principalId: 'owner', role: 'owner', status: 'active' }],
      getPrincipal: () => ({ kind: 'local-user' }),
      getSessionWorkSet: () => undefined,
    } as never)
    await ctx.plugin(Integrations, { startDelayMs: 5 })
    await ctx.plugin(IntegrationApps)
    const owner = { kind: 'human' as const, id: 'owner', spaceId: 'test-space' }
    const signal = AbortSignal.timeout(30_000)
    const connection = await ctx.integrations.connect(owner, {
      app,
      method: app === 'qq' ? 'local-qq' : 'wechatauto',
      baseUrl: `https://local.${app}.orsus`,
      values: app === 'qq' ? { localQqAccount: '', desktopPreview: 'enabled' } : { account: '' },
      access: 'member',
    }, signal)
    expect(connection.watching).toBe(true)
    const service = ctx.integrations as IntegrationsServiceImpl
    const read = async (operation: string, input = {}) => (await service.read(owner, connection.id, operation, input, signal)).data
    const account = await read('account.get')
    const list = rows.parse(await read('chats.list'))
    const now = new Date()
    const today = list.filter(row => isToday(row.at, now))
    const samples = []
    for (const chat of today) {
      const history = messages.parse(await read('messages.list', { chat: chat.id }))
      const recent = history.filter(row => isToday(row.at, now))
      samples.push({ chat: chat.name, messages: recent, previewOnly: chat.previewOnly === true })
    }
    const full = samples.flatMap(sample => sample.previewOnly ? [] : sample.messages.filter(row => !row.previewOnly))
    const previews = samples.filter(sample => sample.previewOnly).reduce((n, sample) => n + sample.messages.length, 0)
    console.log({ app, asOf: now.toString(), conversations: list.length, previews, messagesToday: full.length })
    if (process.env['ORSUS_TEST_DESKTOP_PRINT'] === '1') console.log(JSON.stringify({ account, samples }))
    await ctx.integrations.disconnect(owner, connection.id)
    expect(ctx.integrations.connections(owner)).toHaveLength(0)
    expect(full.length, 'at least one real message today, excluding notification previews').toBeGreaterThan(0)
  } finally {
    await ctx.fiber.dispose()
    rmSync(temp, { recursive: true, force: true })
  }
}, 45_000)
