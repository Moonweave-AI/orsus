/**
 * "Approve for me" (auto mode) in an ordinary Work Session: `cua` input on an isolated desktop is asked once per tainted
 * turn, through the real autonomy, taint, and approval plugins.
 */

import { describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { cuaAttestedEffect, cuaToolParameters } from '@moonweaveai/orsus-cua/protocol'
import type { Session } from '@moonweaveai/orsus-session'
import { setApprovalPolicy } from '@moonweaveai/orsus-user-approval'
import { createAutonomyPlugin, Config as AutonomyConfig } from '../../autonomy/src/index.ts'
import { mountCapOwners, mountPolicySeat } from '../../autonomy/tests/harness.ts'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { bootHost, prompt, recordingTool, resultTexts } from '../../taint/tests/support/harness.ts'
import { mountCuaApprovalPolicy } from '../src/approval-policy.ts'

const APP = { appHandle: 'app-1' }
const WINDOW = { ...APP, windowId: 2 }

const call = (id: string, method: string, params: object = {}) => toolCallResponse(id, 'cua', { method, params })
const click = (id: string, x: number) => call(id, 'click', { ...WINDOW, x, y: x })

/** The sequence of one tainted turn: screenshot, two clicks, typed text, a deleting command, and an invalid pressKey. */
const TURN = [
  call('c1', 'screenshot', WINDOW), click('c2', 5), click('c3', 9), call('c4', 'typeText', { ...APP, text: 'hi' }),
  toolCallResponse('c5', 'bash', { command: 'rm -rf ~/Documents' }), call('c6', 'pressKey', { ...WINDOW, key: 'a' }),
  textResponse('Done.'),
]

/** An ordinary Work Session host in auto mode with an isolated `cua` desktop and the CUA approval policy. */
async function boot(script: NonNullable<Parameters<typeof bootHost>[0]['script']>) {
  const executed: string[] = []
  const host = await bootHost({
    script,
    outcome: 'allowed-once',
    taint: false,
    setup: async (ctx: Context) => {
      ctx.provide('permissionPresets' as never, { current: (_session: Session) => 'workspace-write' } as never)
      ctx.provide('environmentBindings' as never, {
        current: () => ({ data: { isolation: 'container', environmentId: 'env-1' } }),
      } as never)
      const bindings = { boundResidentId: () => undefined }
      ctx.provide('residentBindings', bindings as never)
      ctx.provide('residentCharters', { charterForSession: () => { throw new Error('ordinary session has no charter') } } as never)
      mountPolicySeat(ctx, bindings)
      await mountCapOwners(ctx)
      mountCuaApprovalPolicy(ctx)
      const tool = {
        name: 'cua',
        description: 'cua',
        parameters: cuaToolParameters(),
        output: { schema: {}, render: () => [{ type: 'text' as const, text: 'done' }] },
        execute: (args: Record<string, unknown>) => {
          executed.push(`cua:${String(args.method)}`)
          return Promise.resolve({ ok: true })
        },
      }
      ctx.tools.register(tool)
      ctx.tools.attestEffect(tool, { plugin: 'test', effect: cuaAttestedEffect })
      ctx.tools.register(recordingTool('bash', 'ran', executed))
    },
  })
  await host.ctx.plugin(createAutonomyPlugin({ clock: createFakeClock(new Date('2026-11-13T09:00:00.000Z')) }), AutonomyConfig({}))
  // Mirrors the classifier that the cua package registers in installCua.
  host.ctx.effect(() => host.ctx.autonomy.registerClassifier(call => call.toolName === 'cua'
    ? { kind: 'class', actionClass: cuaAttestedEffect(call.input) === 'read' ? 'read' : 'write-domain' }
    : undefined))
  await host.ctx.plugin((await import('../../taint/src/index.ts')), {})
  const agent = await host.agent('ordinary')
  setApprovalPolicy(agent.session, 'auto')
  return { host, agent, executed }
}

describe('"Approve for me" with the CUA approval policy', () => {
  it('asks once for repeated cua input after taint, still asks for a deleting command, and denies an invalid call before any approval', async () => {
    const { host, agent, executed } = await boot(TURN)
    await prompt(agent, 'Operate.')
    expect(host.asked.map(entry => entry.tool)).toEqual(['cua', 'bash'])
    expect(executed).toEqual(['cua:screenshot', 'cua:click', 'cua:click', 'cua:typeText', 'bash'])
    expect(resultTexts(agent.session).at(-1)).toContain('windowId is not accepted')
  })

  it('runs a plain command after taint without a question', async () => {
    const { host, agent, executed } = await boot([
      call('c1', 'screenshot', WINDOW), toolCallResponse('c2', 'bash', { command: 'ls' }), textResponse('Done.'),
    ])
    await prompt(agent, 'Look.')
    expect(host.asked).toEqual([])
    expect(executed).toEqual(['cua:screenshot', 'bash'])
  })

  it('asks again for the first click of the next turn', async () => {
    const { host, agent } = await boot([
      call('c1', 'screenshot', WINDOW), click('c2', 5), textResponse('One.'),
      call('c3', 'screenshot', WINDOW), click('c4', 5), click('c5', 9), textResponse('Two.'),
    ])
    await prompt(agent, 'First.')
    await prompt(agent, 'Second.')
    expect(host.asked.map(entry => entry.tool)).toEqual(['cua', 'cua'])
  })
})
