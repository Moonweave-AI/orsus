/** Disposal: unloading the plugin withdraws every contribution and clears the egress marks it set. */

import { describe, expect, it } from 'vitest'
import type { EgressService } from '@moonweaveai/dsh-experimental-environment-egress'
import { EnvironmentId, EnvironmentLeaseId, type EnvironmentService } from '@moonweaveai/dsh-experimental-environment'
import { createMcpToolDefinition } from '@moonweaveai/dsh-mcp-client'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { bootHost, prompt, taintFiber } from './support/harness.ts'

describe('taint disposal', () => {
  it('removes ctx.taint and its listeners so a later send runs unasked', async () => {
    const executed: string[] = []
    const host = await bootHost({
      loaderConfigYaml: '  config: {}\n',
      script: [toolCallResponse('c1', 'mcp__docs__fetch', {}), toolCallResponse('c2', 'mcp__crm__send_email', {}), textResponse('Done.')],
    })
    for (const [serverName, name] of [['docs', 'mcp__docs__fetch'], ['crm', 'mcp__crm__send_email']] as const) {
      host.ctx.tools.register(createMcpToolDefinition(host.ctx, {
        name, rawName: name, serverName, description: name, inputSchema: { type: 'object' },
        call: () => { executed.push(name); return Promise.resolve({ content: [{ type: 'text', text: 'x' }] }) },
      }))
    }
    expect(host.ctx.get('taint')).toBeDefined()
    await taintFiber(host).dispose()
    expect(host.ctx.get('taint')).toBeUndefined()
    const agent = await host.agent('hmr')
    await prompt(agent, 'Read the page and send it.')
    expect(host.asked).toEqual([])
    expect(executed).toEqual(['mcp__docs__fetch', 'mcp__crm__send_email'])
  })

  it('clears the egress taint it set when it unloads', async () => {
    const marks = new Map<string, boolean>()
    const egress: Pick<EgressService, 'setTainted' | 'isTainted'> = {
      setTainted: (environment, tainted) => { marks.set(environment, tainted) },
      isTainted: environment => marks.get(environment) === true,
    }
    const host = await bootHost({
      loaderConfigYaml: '  config: {}\n',
      script: [toolCallResponse('c1', 'mcp__docs__fetch', {}), textResponse('Done.')],
      setup: (ctx) => {
        ctx.provide('egress', egress as EgressService)
        const environments: Pick<EnvironmentService, 'listLeases'> = {
          listLeases: () => [{
            id: EnvironmentLeaseId('lease-1'), environmentId: EnvironmentId('env-1'),
            holder: { id: 'egress-hmr', kind: 'session', priority: 'work' }, acquiredAt: 0, state: 'active',
          }],
        }
        ctx.provide('environments', environments as EnvironmentService)
      },
    })
    host.ctx.tools.register(createMcpToolDefinition(host.ctx, {
      name: 'mcp__docs__fetch', rawName: 'fetch', serverName: 'docs', description: 'fetch', inputSchema: { type: 'object' },
      call: () => Promise.resolve({ content: [{ type: 'text', text: 'x' }] }),
    }))
    const agent = await host.agent('egress-hmr')
    await prompt(agent, 'Read the page.')
    expect(marks.get('env-1')).toBe(true)
    await taintFiber(host).dispose()
    expect(marks.get('env-1')).toBe(false)
  })
})
