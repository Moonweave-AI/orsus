/** `cua` trust labels, validation before approval, and one approval per turn on an isolated desktop (real taint and approval). */

import { describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { cuaAttestedEffect, cuaToolParameters } from '@moonweaveai/orsus-cua/protocol'
import { SessionId } from '@moonweaveai/orsus-session'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { bootHost, observations, prompt, recordingTool, resultTexts, type Host } from '../../taint/tests/support/harness.ts'
import { CuaInputGrants, cuaCallFactsOf, mountCuaApprovalPolicy } from '../src/approval-policy.ts'

interface Binding { isolation: string; environmentId: string }

const ISOLATED: Binding = { isolation: 'container', environmentId: 'env-1' }
const APP = { appHandle: 'app-1' }
const WINDOW = { ...APP, windowId: 2 }

/** A Host with the policy mounted, a recording `cua` tool bound to `binding()`, and a recording `bash`. */
async function boot(
  script: NonNullable<Parameters<typeof bootHost>[0]['script']>,
  binding: () => Binding | undefined = () => ISOLATED,
  onExecute: (method: string) => void = () => {},
  extraSetup: (ctx: Context) => void = () => {},
): Promise<{ host: Host; executed: string[] }> {
  const executed: string[] = []
  const host = await bootHost({
    script,
    outcome: 'allowed-once',
    setup: (ctx: Context) => {
      ctx.provide('environmentBindings' as never, { current: () => {
        const bound = binding()
        return bound === undefined ? undefined : { data: bound }
      } } as never)
      mountCuaApprovalPolicy(ctx)
      const tool = {
        name: 'cua',
        description: 'cua',
        parameters: cuaToolParameters(),
        output: { schema: {}, render: () => [{ type: 'text' as const, text: 'done' }] },
        execute: (args: Record<string, unknown>) => {
          executed.push(`cua:${String(args.method)}`)
          onExecute(String(args.method))
          return Promise.resolve({ ok: true })
        },
      }
      ctx.tools.register(tool)
      ctx.tools.attestEffect(tool, { plugin: 'test', effect: cuaAttestedEffect })
      ctx.tools.register(recordingTool('bash', 'ran', executed))
      extraSetup(ctx)
    },
  })
  return { host, executed }
}

const call = (id: string, method: string, params: object = {}) => toolCallResponse(id, 'cua', { method, params })
describe('cua result trust', () => {
  it('does not taint the turn for capability metadata', async () => {
    const { host } = await boot([call('c1', 'getCapabilities'), textResponse('Done.')])
    const agent = await host.agent('metadata')
    await prompt(agent, 'Check.')
    expect(observations(agent.session)).toEqual([])
  })

  it('taints the turn for a failed call, whose error can carry desktop process output', async () => {
    const { host } = await boot([call('c1', 'pressKey', { ...APP, key: 'a' }), textResponse('Done.')], undefined, () => {
      throw new Error('xdotool failed with exit code 1: text from the desktop')
    })
    const agent = await host.agent('failed')
    await prompt(agent, 'Press.')
    expect(observations(agent.session)).toEqual([['cua', 'untrusted', 'result-rule']])
  })

  it('taints the turn for a screenshot, which carries desktop content', async () => {
    const { host } = await boot([call('c1', 'screenshot', WINDOW), textResponse('Done.')])
    const agent = await host.agent('screenshot')
    await prompt(agent, 'Look.')
    expect(observations(agent.session)).toEqual([['cua', 'untrusted', 'result-rule']])
  })
})

describe('cua approval under taint on an isolated desktop', () => {
  it('lets hover pass, asks for the first click with its action named, and covers the second click of the turn', async () => {
    const { host, executed } = await boot([
      call('c1', 'screenshot', WINDOW), call('c2', 'hover', { ...APP, windowId: 2, x: 1, y: 1 }),
      call('c3', 'click', { ...APP, windowId: 2, x: 5, y: 5 }), call('c4', 'click', { ...APP, windowId: 2, x: 9, y: 9 }),
      textResponse('Done.'),
    ])
    const agent = await host.agent('grant')
    await prompt(agent, 'Operate.')
    expect(host.asked).toHaveLength(1)
    expect(host.asked[0]?.reason).toContain("Clicking in the agent's desktop (application app-1, window 2)")
    expect(executed).toEqual(['cua:screenshot', 'cua:hover', 'cua:click', 'cua:click'])
    const decisions = agent.session.snapshotEvents().filter(event => event.type === 'approval/decided')
    expect(decisions).toHaveLength(2)
    expect(decisions[1]?.data).toMatchObject({ outcome: 'allowed-once', source: 'allowance' })
  })

  it('asks again for a click that declares a committing intent', async () => {
    const { host } = await boot([
      call('c1', 'screenshot', WINDOW), call('c2', 'click', { ...APP, windowId: 2, x: 5, y: 5 }),
      call('c3', 'click', { ...APP, windowId: 2, x: 9, y: 9, intent: 'send' }), textResponse('Done.'),
    ])
    const agent = await host.agent('intent')
    await prompt(agent, 'Operate.')
    expect(host.asked).toHaveLength(2)
  })

  it('asks again in the next turn once the page taints it again', async () => {
    const { host } = await boot([
      call('c1', 'screenshot', WINDOW), call('c2', 'click', { ...APP, windowId: 2, x: 5, y: 5 }), textResponse('One.'),
      call('c3', 'screenshot', WINDOW), call('c4', 'click', { ...APP, windowId: 2, x: 5, y: 5 }), textResponse('Two.'),
    ])
    const agent = await host.agent('turns')
    await prompt(agent, 'First.')
    await prompt(agent, 'Second.')
    expect(host.asked).toHaveLength(2)
  })

  it('asks again when the agent moves to another environment', async () => {
    let binding: Binding = ISOLATED
    const { host } = await boot([
      call('c1', 'screenshot', WINDOW), call('c2', 'click', { ...APP, windowId: 2, x: 5, y: 5 }),
      call('c3', 'click', { ...APP, windowId: 2, x: 9, y: 9 }), textResponse('Done.'),
    ], () => binding, (method) => {
      if (method === 'click') binding = { ...ISOLATED, environmentId: 'env-2' }
    })
    const agent = await host.agent('moved')
    await prompt(agent, 'Operate.')
    expect(host.asked).toHaveLength(2)
  })

  it('still asks for bash after a click was approved', async () => {
    const { host, executed } = await boot([
      call('c1', 'screenshot', WINDOW), call('c2', 'click', { ...APP, windowId: 2, x: 5, y: 5 }),
      toolCallResponse('c3', 'bash', { command: 'ls' }), textResponse('Done.'),
    ])
    const agent = await host.agent('bash')
    await prompt(agent, 'Operate.')
    expect(host.asked.map(entry => entry.tool)).toEqual(['cua', 'bash'])
    expect(executed).toContain('bash')
  })
})

describe('web browsing for a person-approved desktop', () => {
  /** Boot with a recording `egress` and, when `inbox` is set, decisions noted as a person's inbox answer. */
  async function bootBrowsing(
    script: NonNullable<Parameters<typeof bootHost>[0]['script']>,
    inbox = true,
  ): Promise<{ host: Host; browsing: string[] }> {
    const browsing: string[] = []
    const egress = {
      openWebBrowsing: (environmentId: string, holder: string, grant: { approvedBy: { kind: string; id: string } }) => {
        browsing.push(`open ${environmentId} ${holder} ${grant.approvedBy.kind}:${grant.approvedBy.id}`)
      },
      closeWebBrowsing: (environmentId: string, holder: string) => { browsing.push(`close ${environmentId} ${holder}`) },
    }
    const { host } = await boot(script, () => ISOLATED, () => {}, (ctx) => {
      ctx.provide('egress' as never, egress as never)
      if (inbox) {
        ctx.on('approval/request', async (req, next) => {
          ctx.get('approval')?.noteDecision(req, { by: 'owner', source: 'inbox' })
          return await next()
        }, { prepend: true })
      }
    })
    return { host, browsing }
  }

  it('states the grant in the question, opens browsing on the approval, and closes it when the turn ends', async () => {
    const { host, browsing } = await bootBrowsing([
      call('c1', 'screenshot', WINDOW), call('c2', 'click', { ...APP, windowId: 2, x: 5, y: 5 }),
      call('c3', 'typeText', { ...APP, windowId: 2, text: 'news' }), call('c4', 'click', { ...APP, windowId: 2, x: 9, y: 9, intent: 'submit' }),
      textResponse('Done.'),
    ])
    const agent = await host.agent('browse')
    await prompt(agent, 'Search.')
    expect(host.asked.map(entry => entry.reason?.includes('browse the web on its own desktop for the rest of this turn'))).toEqual([true, false])
    // The log holds the first question, the covered typing recorded as an allowance, and the submit question.
    const asked = agent.session.snapshotEvents().filter(event => event.type === 'approval/asked')
    expect(asked.map(event => (event.data as { reason: string }).reason.includes('sending, submitting, deleting, publishing and paying are still asked'))).toEqual([true, false, false])
    expect(browsing).toEqual([`open env-1 ${agent.session.id} human:owner`, `close env-1 ${agent.session.id}`])
    // The covered typing names the person whose approval covers it.
    const covered = agent.session.snapshotEvents().filter(event => event.type === 'approval/decided')[1]
    expect(covered?.data).toMatchObject({ source: 'allowance', by: 'owner' })
  })

  it('closes browsing when a later desktop approval is refused', async () => {
    const browsing: string[] = []
    let answers = ['allowed-once', 'rejected']
    const { host } = await boot([
      call('c1', 'screenshot', WINDOW), call('c2', 'click', { ...APP, windowId: 2, x: 5, y: 5 }),
      call('c3', 'click', { ...APP, windowId: 2, x: 9, y: 9, intent: 'send' }), call('c4', 'click', { ...APP, windowId: 2, x: 1, y: 1 }),
      textResponse('Done.'),
    ], () => ISOLATED, () => {}, (ctx) => {
      ctx.provide('egress' as never, {
        openWebBrowsing: (environmentId: string) => { browsing.push(`open ${environmentId}`) },
        closeWebBrowsing: (environmentId: string) => { browsing.push(`close ${environmentId}`) },
      } as never)
      ctx.on('approval/request', (req) => {
        ctx.get('approval')?.noteDecision(req, { by: 'owner', source: 'inbox' })
        const [answer, ...rest] = answers
        answers = rest
        return Promise.resolve(answer === 'allowed-once' ? 'allowed-once' as const : 'rejected' as const)
      }, { prepend: true })
    })
    const agent = await host.agent('refused')
    await prompt(agent, 'Operate.')
    expect(browsing.slice(0, 2)).toEqual(['open env-1', 'close env-1'])
    expect(browsing.filter(entry => entry.startsWith('open'))).toHaveLength(browsing.filter(entry => entry.startsWith('close')).length)
  })

  it('never opens browsing for an approval that no person decided', async () => {
    const { host, browsing } = await bootBrowsing([
      call('c1', 'screenshot', WINDOW), call('c2', 'click', { ...APP, windowId: 2, x: 5, y: 5 }), textResponse('Done.'),
    ], false)
    const agent = await host.agent('automatic')
    await prompt(agent, 'Operate.')
    expect(host.asked).toHaveLength(1)
    expect(browsing).toEqual([])
  })

  it('opens nothing for the Host computer', async () => {
    const browsing: string[] = []
    const { host } = await boot([
      call('c1', 'screenshot', WINDOW), call('c2', 'click', { ...APP, windowId: 2, x: 5, y: 5 }), textResponse('Done.'),
    ], () => undefined, () => {}, (ctx) => {
      ctx.provide('egress' as never, { openWebBrowsing: () => { browsing.push('open') }, closeWebBrowsing: () => { browsing.push('close') } } as never)
      ctx.on('approval/request', async (req, next) => {
        ctx.get('approval')?.noteDecision(req, { by: 'owner', source: 'inbox' })
        return await next()
      }, { prepend: true })
    })
    const agent = await host.agent('host')
    await prompt(agent, 'Operate.')
    expect(host.asked[0]?.reason).not.toContain('browse the web')
    expect(browsing).toEqual([])
  })
})

describe('cua approval under taint on the Host computer', () => {
  it('asks for every click and for hover', async () => {
    const { host } = await boot([
      call('c1', 'screenshot'), call('c2', 'hover', { x: 1, y: 1 }),
      call('c3', 'click', { x: 5, y: 5 }), call('c4', 'click', { x: 9, y: 9 }), textResponse('Done.'),
    ], () => undefined)
    const agent = await host.agent('host')
    await prompt(agent, 'Operate.')
    expect(host.asked.map(entry => entry.tool)).toEqual(['cua', 'cua', 'cua'])
    expect(host.asked[2]?.reason).toContain('on your computer (whole display)')
  })
})

describe('cua argument validation', () => {
  it('denies a mistaken method and an unaccepted parameter before any approval is requested', async () => {
    const { host, executed } = await boot([
      call('c1', 'screenshot', WINDOW), call('c2', 'getAXState'), call('c3', 'pressKey', { ...APP, windowId: 3, key: 'a' }),
      textResponse('Done.'),
    ])
    const agent = await host.agent('invalid')
    await prompt(agent, 'Operate.')
    expect(host.asked).toEqual([])
    expect(executed).toEqual(['cua:screenshot'])
    const texts = resultTexts(agent.session)
    expect(texts[1]).toContain('Use getState. Valid methods:')
    expect(texts[2]).toContain('windowId is not accepted')
  })
})

describe('CuaInputGrants', () => {
  const session = SessionId('s')
  const facts = (ctx: Context) => {
    const agent = { session: { id: session } } as never
    ctx.provide('environmentBindings' as never, { current: () => ({ data: ISOLATED }) } as never)
    const read = cuaCallFactsOf(ctx, { agent, input: { method: 'click', params: APP } })
    if (read === undefined) throw new Error('facts expected')
    return read
  }
  const approve = (grants: CuaInputGrants, read: ReturnType<typeof facts>) => {
    grants.noteAsk(session, 'call-1', read)
    grants.observe(session, 'approval/asked', { id: 'r1', toolName: 'cua', callId: 'call-1' })
    grants.observe(session, 'approval/decided', { id: 'r1', outcome: 'allowed-once' })
  }

  it('keeps the person who approved a desktop, and none when no decision named one', async () => {
    const host = await bootHost({ taint: false })
    const read = facts(host.ctx)
    const grants = new CuaInputGrants()
    const decide = (id: string, by?: string) => {
      grants.noteAsk(session, `call-${id}`, read)
      grants.observe(session, 'approval/asked', { id, toolName: 'cua', callId: `call-${id}` })
      grants.observe(session, 'approval/decided', { id, outcome: 'allowed-once', ...by === undefined ? {} : { by } })
    }
    decide('r1')
    expect(grants.grantorOf(session, 'env-1')).toBeUndefined()
    decide('r2', 'alice')
    decide('r3')
    expect(grants.grantorOf(session, 'env-1')).toBe('alice')
    grants.reset(session)
    expect(grants.grantorOf(session, 'env-1')).toBeUndefined()
  })

  it.each(['computer/takeover', 'turn/end', 'turn/start', 'environment/changed'])('ends coverage on %s', async (type) => {
    const host = await bootHost({ taint: false })
    const read = facts(host.ctx)
    const grants = new CuaInputGrants()
    approve(grants, read)
    expect(grants.covers(session, read)).toBe(true)
    grants.observe(session, type, {})
    expect(grants.covers(session, read)).toBe(false)
  })

  it('ends coverage when a later cua approval is rejected and never covers another environment', async () => {
    const host = await bootHost({ taint: false })
    const read = facts(host.ctx)
    const grants = new CuaInputGrants()
    approve(grants, read)
    expect(grants.covers(session, { ...read, target: { kind: 'isolated', key: 'env-2' } })).toBe(false)
    grants.noteAsk(session, 'call-2', read)
    grants.observe(session, 'approval/asked', { id: 'r2', toolName: 'cua', callId: 'call-2' })
    grants.observe(session, 'approval/decided', { id: 'r2', outcome: 'rejected' })
    expect(grants.covers(session, read)).toBe(false)
  })

  it('never grants from an approval of an unrelated tool', async () => {
    const host = await bootHost({ taint: false })
    const read = facts(host.ctx)
    const grants = new CuaInputGrants()
    grants.noteAsk(session, 'call-1', read)
    grants.observe(session, 'approval/asked', { id: 'r1', toolName: 'bash', callId: 'call-1' })
    grants.observe(session, 'approval/decided', { id: 'r1', outcome: 'allowed-once' })
    expect(grants.covers(session, read)).toBe(false)
  })
})
