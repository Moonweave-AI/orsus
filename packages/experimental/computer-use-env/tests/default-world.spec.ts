/** The plugin's default world opener leases real environments; mounting it needs no scripted worlds. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import ComputerUseRegistry from '@moonweaveai/cantilune-computer-use'
import type { ToolDefinition } from '@moonweaveai/cantilune-tools'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import { Config, createComputerEnvironmentPlugin } from '../src/index.ts'

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

describe('computer-use-env default world opener', () => {
  let ctx: Context
  const tools: ToolDefinition[] = []

  beforeEach(() => {
    ctx = new Context()
    ctx.provide('agents', fakeOf<Context['agents']>({ get: (_id: SessionId) => undefined as Agent | undefined }))
    ctx.provide('environments', fakeOf<Context['environments']>({}))
    ctx.provide('remoteHelper', fakeOf<Context['remoteHelper']>({}))
    ctx.provide('environmentBindings', fakeOf<Context['environmentBindings']>({}))
    ctx.provide('tools', fakeOf<Context['tools']>({
      register: (definition: ToolDefinition) => { tools.push(definition); return () => {} },
      attestEffect: () => () => {},
    }))
    ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({ getSectionOrder: () => 1, section: () => () => {} }))
  })
  afterEach(async () => { await ctx.fiber.dispose() })

  it('mounts the provider and its tool without a scripted opener and releases them on disposal', async () => {
    await ctx.plugin(ComputerUseRegistry)
    await ctx.plugin(createComputerEnvironmentPlugin(), Config({}))
    expect(tools.map(tool => tool.name)).toEqual(['cua'])
  })
})
