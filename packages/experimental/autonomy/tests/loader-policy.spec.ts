import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { TopicKey } from '@moonweaveai/cantilune-experimental-resident'
import type { ToolDefinition } from '@moonweaveai/cantilune-tools'
import type WorkingDirectoryService from '@moonweaveai/cantilune-working-directory'
import { approval, charterDraft, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import * as Autonomy from '../src/index.ts'
import { WORKTREE, turnToken } from './harness.ts'

async function loadAutonomy(requireToolPolicy: boolean, prepare?: (ctx: Context) => void) {
  const disk = await makeDisk()
  const { ctx } = await bootHost(disk, { config: { requireToolPolicy } })
  const directory: Pick<WorkingDirectoryService, 'get'> = { get: () => WORKTREE }
  ctx.provide('workingDirectory', directory as WorkingDirectoryService)
  prepare?.(ctx)
  ctx.loader.builtins.autonomy = Autonomy
  const path = join(dirname(disk.sessions), 'cordis.yml')
  await writeFile(path, '- id: autonomy\n  name: cordis:autonomy\n')
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(path).href } })
  await ctx.loader.await()
  const plugin = [...ctx.loader.entries()].find(entry => entry.options.id === 'autonomy')?.fiber
  if (plugin === undefined) throw new Error('Loader did not create the Autonomy fiber')
  return { ctx, plugin }
}

describe('Autonomy with the Resident tool policy in Loader composition', () => {
  it('fails startup when Resident disables its policy', async () => {
    const { ctx, plugin } = await loadAutonomy(false)
    await expect(plugin.await()).rejects.toBeInstanceOf(Autonomy.AutonomyPolicySeatMissing)
    expect(ctx.get('autonomy')).toBeUndefined()
    expect(ctx.get('autonomyCaps')).toBeUndefined()
  })

  it('does not publish services when the policy seat withdraws during storage open', async () => {
    const entered = Promise.withResolvers<{ ctx: Context; withdraw: () => void | Promise<void> }>()
    const release = Promise.withResolvers<undefined>()
    const register = vi.fn(() => () => {})
    const close = vi.fn()
    const loading = loadAutonomy(false, (ctx) => {
      const withdraw = ctx.provide('residentToolPolicy', { register })
      const open = ctx.storageDomain.open.bind(ctx.storageDomain)
      vi.spyOn(ctx.storageDomain, 'open').mockImplementation(async (spec, migration) => {
        const domain = await open(spec, migration)
        const closeDomain = domain.close.bind(domain)
        vi.spyOn(domain, 'close').mockImplementation(async () => {
          close()
          await closeDomain()
        })
        entered.resolve({ ctx, withdraw })
        await release.promise
        return domain
      })
    })
    const { ctx, withdraw } = await Promise.race([
      entered.promise,
      loading.then(() => { throw new Error('Autonomy finished without opening cap storage') }),
    ])
    const withdrawal = withdraw()
    try {
      expect(ctx.get('autonomy')).toBeUndefined()
      expect(ctx.get('autonomyCaps')).toBeUndefined()
    } finally {
      release.resolve(undefined)
    }
    await withdrawal
    const { plugin } = await loading
    await expect(plugin.await()).rejects.toBeInstanceOf(Autonomy.AutonomyPolicySeatMissing)
    expect(ctx.get('autonomy')).toBeUndefined()
    expect(ctx.get('autonomyCaps')).toBeUndefined()
    expect(register).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledOnce()
  })

  it('withdraws both services when the policy seat is removed after readiness', async () => {
    const unregister = vi.fn()
    const register = vi.fn(() => unregister)
    let withdraw: (() => void | Promise<void>) | undefined
    const { ctx, plugin } = await loadAutonomy(false, (ctx) => {
      withdraw = ctx.provide('residentToolPolicy', { register })
    })
    await plugin.await()
    expect(register).toHaveBeenCalledOnce()
    expect(ctx.get('autonomy')).toBeDefined()
    expect(ctx.get('autonomyCaps')).toBeDefined()
    if (withdraw === undefined) throw new Error('Policy seat was not registered')
    await withdraw()
    expect(ctx.get('autonomy')).toBeUndefined()
    expect(ctx.get('autonomyCaps')).toBeUndefined()
    expect(unregister).toHaveBeenCalledOnce()
  })

  it('authorizes a registered read at the tool body and withdraws authorization on unload', async () => {
    const { ctx, plugin } = await loadAutonomy(true)
    await plugin.await()
    const draft = charterDraft()
    const resident = await ctx.residents.provision(provisionRequest('Ada', {
      charter: { ...draft, autonomy: { ...draft.autonomy, read: 4 } },
    }), approval)
    const agent = await ctx.residents.openThread(resident.id, TopicKey('main'))
    agent.session.append('turn/start', { turn: 1 })
    expect(ctx.autonomy.noteInput(agent.session, turnToken(ctx.autonomy, agent.session), 'verified')).toBe(true)
    const execute = vi.fn(() => Promise.resolve('resident local read'))
    const read: ToolDefinition = {
      name: 'read_local', description: 'Read local test state', parameters: {}, execute,
      output: { schema: { type: 'string' }, render: () => [] },
    }
    ctx.tools.register(read)
    const revoke = ctx.tools.attestEffect(read, { plugin: '@test/read', effect: 'read' })
    const run = (id: string) => ctx.tools.execute({
      agent, name: read.name, arguments: {}, callId: ToolCallId(id), signal: new AbortController().signal,
    })
    expect((await run('initial')).value).toBe('resident local read')
    const unwrap = ctx.on('tools/execute', (_exec, next) => {
      revoke()
      return next()
    })
    expect((await run('revoked')).error?.message).toContain('no verified execution capability')
    unwrap()
    ctx.tools.attestEffect(read, { plugin: '@test/read', effect: 'read' })
    await plugin.dispose()
    expect(ctx.get('autonomy')).toBeUndefined()
    expect((await run('unloaded')).error?.message).toContain('Resident tool policy is unavailable')
    expect(execute).toHaveBeenCalledOnce()
  })
})
