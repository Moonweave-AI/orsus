import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { ToolCallId } from '@moonweaveai/dsh-llm'
import { TopicKey } from '@moonweaveai/dsh-experimental-resident'
import type WorkingDirectoryService from '@moonweaveai/dsh-working-directory'
import { approval, charterDraft, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import * as Autonomy from '../src/index.ts'
import { WORKTREE, turnToken } from './harness.ts'

async function loadAutonomy(requireToolPolicy: boolean) {
  const disk = await makeDisk()
  const { ctx } = await bootHost(disk, { config: { requireToolPolicy } })
  const directory: Pick<WorkingDirectoryService, 'get'> = { get: () => WORKTREE }
  ctx.provide('workingDirectory', directory as WorkingDirectoryService)
  ctx.loader.builtins.autonomy = Autonomy
  const path = join(disk.sessions, '..', 'cordis.yml')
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
    const read = {
      name: 'read_local', description: 'Read local test state', parameters: {}, execute,
      output: { schema: { type: 'string' }, render: () => [] },
    }
    ctx.tools.register(read)
    const revoke = ctx.autonomy.registerReadTool(read)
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
    ctx.autonomy.registerReadTool(read)
    await plugin.dispose()
    expect(ctx.get('autonomy')).toBeUndefined()
    expect((await run('unloaded')).error?.message).toContain('Resident tool policy is unavailable')
    expect(execute).toHaveBeenCalledOnce()
  })
})
