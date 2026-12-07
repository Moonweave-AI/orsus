/** Disposal: unloading the plugin withdraws every contribution and clears the egress marks it set. */

import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountAgentLoopTestDependencies, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { EgressService } from '@moonweaveai/cantilune-experimental-environment-egress'
import { EnvironmentId, EnvironmentLeaseId, type EnvironmentService } from '@moonweaveai/cantilune-experimental-environment'
import { createMcpToolDefinition } from '@moonweaveai/cantilune-mcp-client'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as Taint from '../src/index.ts'
import { taintFileDomainSpec } from '../src/files.ts'
import { bootHost, prompt, recordingTool, taintFiber } from './support/harness.ts'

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

  it('releases the file label domain when the plugin unloads while the domain open is suspended', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: false })
    await mountMemoryStorageDomain(ctx)
    const started = Promise.withResolvers<undefined>()
    const gate = Promise.withResolvers<undefined>()
    const rawOpen = ctx.storageDomain.open.bind(ctx.storageDomain)
    ctx.storageDomain.open = async (spec) => {
      const opened = await rawOpen(spec)
      started.resolve(undefined)
      await gate.promise
      return opened
    }
    const loading = ctx.plugin(Taint, {})
    // Wait until `storageDomain.open` has reserved the domain and suspended, then start unloading before it resumes.
    await started.promise
    const disposing = loading.dispose()
    gate.resolve(undefined)
    await disposing
    await Promise.resolve(loading).catch(() => undefined)
    expect(ctx.get('taint')).toBeUndefined()
    ctx.storageDomain.open = rawOpen
    const reopened = await ctx.storageDomain.open(taintFileDomainSpec)
    await reopened.close()
  })

  it('loads again after an unload during open', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: false })
    await mountMemoryStorageDomain(ctx)
    const first = ctx.plugin(Taint, {})
    await first.dispose()
    await Promise.resolve(first).catch(() => undefined)
    await ctx.plugin(Taint, {})
    expect(ctx.get('taint')).toBeDefined()
  })

  it('removes sink classifiers and result labelers automatically when the calling consumer unloads, and makes disposers idempotent', async () => {
    const host = await bootHost({
      script: [
        toolCallResponse('c1', 'custom_read', {}),
        toolCallResponse('c2', 'custom_act', {}),
        textResponse('First.'),
        toolCallResponse('c3', 'custom_read', {}),
        toolCallResponse('c4', 'custom_act', {}),
        textResponse('Second.'),
      ],
    })
    const executed: string[] = []
    host.ctx.tools.register(recordingTool('custom_read', 'ok', executed))
    host.ctx.tools.register(recordingTool('custom_act', 'ok', executed))
    // Consumer registers both without wrapping them in ctx.effect(): Cordis Service binds them to the consumer's fiber.
    const consumer = host.ctx.inject(['taint'], (scope) => {
      const stopLabel = scope.taint.registerResultLabeler(call => call.toolName === 'custom_read' ? 'untrusted' : undefined)
      const stopSink = scope.taint.registerSinkClassifier(call => call.toolName === 'custom_act' ? 'external-send' : undefined)
      // Register a temporary pair and dispose twice to verify idempotency.
      const tempLabel = scope.taint.registerResultLabeler(() => undefined)
      const tempSink = scope.taint.registerSinkClassifier(() => undefined)
      tempLabel()
      tempLabel()
      tempSink()
      tempSink()
      void stopLabel
      void stopSink
    })
    await consumer
    const agent = await host.agent('consumer-unload')
    await prompt(agent, 'First turn.')
    expect(host.asked).toEqual([expect.objectContaining({ tool: 'custom_act', reason: expect.stringContaining('(external-send)') as string })])
    await consumer.dispose()
    await prompt(agent, 'Second turn.')
    expect(host.ctx.taint.isTainted(agent.session)).toBe(false)
    expect(host.asked).toHaveLength(1)
  })
})
