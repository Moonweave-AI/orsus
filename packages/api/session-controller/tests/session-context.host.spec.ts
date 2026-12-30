/**
 * The Session context unaries: the offered compaction thresholds, the recorded
 * choice, and the folder a person adds after a sandbox refusal.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SessionStore from '@moonweaveai/orsus-session'
import type { SessionId } from '@moonweaveai/orsus-session'
import SessionProjectionRegistry from '@moonweaveai/orsus-session-projection'
import AgentRegistry from '@moonweaveai/orsus-agent'
import type { Agent } from '@moonweaveai/orsus-agent'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import SandboxPolicyService from '@moonweaveai/orsus-sandbox-policy'
import { createSessionTestRemote } from './test-remote.ts'

const id = 'session-context' as SessionId
let home: string

beforeEach(() => {
  // Outside the temp areas, which are writable already.
  home = realpathSync.native(mkdtempSync(join(process.cwd(), '.tmp-context-')))
  for (const name of ['ws', 'backup']) mkdirSync(join(home, name))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

interface Composition { readonly compaction?: boolean; readonly sandbox?: boolean; readonly prompt?: boolean }

async function composed({ compaction = true, sandbox = true, prompt = true }: Composition = {}) {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  if (prompt) {
    await ctx.plugin(SystemPrompt)
    ctx.systemPrompt.section({ name: 'mcp:docs', order: 1, text: () => 'x'.repeat(40) })
  }
  if (sandbox) await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write' })
  if (compaction) {
    ctx.provide('compaction', { budget: () => Promise.resolve({ auto: 320_000, choices: [300_000, 200_000] }) })
  }
  const session = ctx.sessions.create(id, { meta: { cwd: join(home, 'ws') } })
  await ctx.agents.register({ id, session, status: 'idle', ctx } as Agent)
  const remote = createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
  return { ctx, session, remote }
}

describe('sessions.contextBudget and setCompactionThreshold', () => {
  it('reports the thresholds and server instructions, and records an offered choice', async () => {
    const { session, remote } = await composed()
    expect(await remote.contextBudget({ sessionId: id })).toEqual({
      ok: true, value: { auto: 320_000, choices: [300_000, 200_000], serverInstructionTokens: 10 },
    })
    expect((await remote.setCompactionThreshold({ sessionId: id, tokens: 200_000 })).ok).toBe(true)
    expect((await remote.setCompactionThreshold({ sessionId: id, tokens: null })).ok).toBe(true)
    expect(session.snapshotEvents().filter(event => event.type === 'compaction/threshold').map(event => event.data))
      .toEqual([{ tokens: 200_000 }, { tokens: null }])
  })

  it('refuses a threshold that is not offered', async () => {
    const { remote } = await composed()
    expect(await remote.setCompactionThreshold({ sessionId: id, tokens: 5 }))
      .toMatchObject({ ok: false, error: { code: 'session/compaction-threshold-invalid' } })
  })

  it('offers nothing without compaction or a system prompt', async () => {
    const { remote } = await composed({ compaction: false, prompt: false })
    expect(await remote.contextBudget({ sessionId: id }))
      .toEqual({ ok: true, value: { auto: null, choices: [], serverInstructionTokens: 0 } })
    expect((await remote.setCompactionThreshold({ sessionId: id, tokens: 200_000 })).ok).toBe(false)
  })
})

describe('sessions.allowFolder', () => {
  it('records the folder and names why another is refused', async () => {
    const { remote } = await composed()
    expect(await remote.allowFolder({ sessionId: id, path: '~/backup' }))
      .toEqual({ ok: true, value: { path: join(home, 'backup') } })
    expect(await remote.allowFolder({ sessionId: id, path: '~' }))
      .toMatchObject({ ok: false, error: { code: 'session/writable-folder-refused', details: { reason: 'too-broad' } } })
  })

  it('is unavailable without a sandbox policy', async () => {
    const { remote } = await composed({ sandbox: false })
    expect(await remote.allowFolder({ sessionId: id, path: '~/backup' }))
      .toMatchObject({ ok: false, error: { details: { reason: 'unavailable' } } })
  })

  it('passes another failure through', async () => {
    const { ctx, remote } = await composed()
    vi.spyOn(ctx.sandboxPolicy, 'allowWritableFolder').mockRejectedValue(new Error('disk'))
    const response = await remote.allowFolder({ sessionId: id, path: '~/backup' })
    expect(response).toMatchObject({ ok: false })
    expect(response.ok ? '' : response.error.code).not.toBe('session/writable-folder-refused')
  })
})

describe('sessions.repair with a chosen folder', () => {
  it('grants exactly the chosen folder, and nothing for a folder the policy refuses', async () => {
    const { ctx, session, remote } = await composed()
    ctx.provide('workingDirectory', { location: () => ({ kind: 'host' }), set: (_agent: unknown, path: string) => Promise.resolve(path) } as never)
    const granted = () => session.snapshotEvents().filter(event => event.type === 'sandbox/writable-folder').map(event => event.data)
    expect((await remote.repair({ sessionId: id, folder: home })).ok).toBe(true)
    expect(granted()).toEqual([])
    expect((await remote.repair({ sessionId: id, folder: join(home, 'backup') })).ok).toBe(true)
    expect(granted()).toEqual([{ path: join(home, 'backup') }])
  })
})
