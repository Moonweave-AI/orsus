/** Sink classification, labelers, file labels, fail-closed marks, and egress signalling of the taint service. */

import { describe, expect, it } from 'vitest'
import { appendPluginRecord } from '@moonweaveai/orsus-session'
import type { Context } from '@moonweaveai/cordis'
import type { EgressService } from '@moonweaveai/orsus-experimental-environment-egress'
import { EnvironmentId, EnvironmentLeaseId, type EnvironmentService } from '@moonweaveai/orsus-experimental-environment'
import type { ResidentBindingService } from '@moonweaveai/orsus-experimental-resident'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { defineContentToolFixture } from '@moonweaveai/orsus-tools'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import type { TaintObservedRecord } from '../src/index.ts'
import { bootHost, observations, pathTool, prompt, recordingTool, resultTexts, type Host } from './support/harness.ts'

/** Register a page-fetch tool that taints the Session through the default `web_fetch` result rule. */
function fetchTool(host: Host, executed: string[] = []): void {
  host.ctx.tools.register(recordingTool('web_fetch', 'page', executed))
}

/** A tool that takes an `action` argument. */
function actionTool(name: string, executed: string[]) {
  return defineContentToolFixture({
    name, description: name, parameters: { action: { type: 'string', required: true } },
    execute: ({ action }) => { executed.push(`${name}:${action}`); return Promise.resolve([{ type: 'text', text: 'ok' }]) },
  })
}

describe('sink rules', () => {
  it('asks about a configured argument value under taint and passes another value of the same tool', async () => {
    const executed: string[] = []
    const host = await bootHost({
      script: [
        toolCallResponse('c1', 'web_fetch', {}),
        toolCallResponse('c2', 'environment', { action: 'request_change' }),
        toolCallResponse('c3', 'environment', { action: 'status' }),
        textResponse('Done.'),
      ],
    })
    fetchTool(host, executed)
    host.ctx.tools.register(actionTool('environment', executed))
    const agent = await host.agent('sink-rule')
    await prompt(agent, 'Look at the page.')
    expect(executed).toEqual(['web_fetch', 'environment:status'])
    expect(host.asked).toEqual([expect.objectContaining({ tool: 'environment', reason: expect.stringContaining('(environment-widen)') as string })])
  })

  it('lets a registered classifier decide before configured rules until it is disposed', async () => {
    const executed: string[] = []
    const host = await bootHost({
      script: [toolCallResponse('c1', 'web_fetch', {}), toolCallResponse('c2', 'vault_read', {}), textResponse('a'), toolCallResponse('c3', 'vault_read', {}), textResponse('b')],
    })
    fetchTool(host, executed)
    host.ctx.tools.register(recordingTool('vault_read', 'secret', executed))
    const dispose = host.ctx.taint.registerSinkClassifier(call => call.toolName === 'vault_read' ? 'credential-use' : undefined)
    const agent = await host.agent('classifier')
    await prompt(agent, 'Look at the page.')
    expect(host.asked.map(entry => entry.tool)).toEqual(['vault_read'])
    dispose()
    dispose()
    await prompt(agent, 'Again.')
    expect(host.asked).toHaveLength(1)
    expect(executed).toEqual(['web_fetch', 'vault_read'])
  })

  it('words the approval with a registered description and gives classifiers and labelers the calling Agent', async () => {
    const executed: string[] = []
    const host = await bootHost({
      script: [toolCallResponse('c1', 'web_fetch', {}), toolCallResponse('c2', 'vault_read', {}), textResponse('Done.')],
    })
    fetchTool(host, executed)
    host.ctx.tools.register(recordingTool('vault_read', 'secret', executed))
    const seen: string[] = []
    host.ctx.taint.registerSinkClassifier((call) => {
      if (call.toolName !== 'vault_read') return undefined
      seen.push(`${call.agent.session.id}:${call.callId}`)
      return 'credential-use'
    })
    host.ctx.taint.registerSinkDescriber((call, sink) => call.toolName === 'vault_read'
      ? { en: `Opening the vault (${sink})`, zh: '打开保险库' }
      : undefined)
    const agent = await host.agent('describer')
    await prompt(agent, 'Look at the page.')
    expect(host.asked[0]?.reason).toContain('Opening the vault (credential-use) was requested while this turn carries untrusted input')
    expect(seen).toContain('describer:c2')
  })

  it('does not gate an attested read-only tool or a routine tool, and asks before a tool no rule names', async () => {
    const executed: string[] = []
    const host = await bootHost({
      script: [toolCallResponse('c1', 'web_fetch', {}), toolCallResponse('c2', 'attested', {}), toolCallResponse('c3', 'plain', {}), textResponse('Done.')],
    })
    fetchTool(host, executed)
    const attested = recordingTool('attested', 'x', executed)
    host.ctx.tools.register(attested)
    host.ctx.tools.attestEffect(attested, { plugin: 'test', effect: 'read' })
    host.ctx.tools.register(recordingTool('plain', 'x', executed))
    const agent = await host.agent('plain')
    await prompt(agent, 'Look at the page.')
    expect(executed).toEqual(['web_fetch', 'attested'])
    expect(host.asked.map(entry => entry.tool)).toEqual(['plain'])
  })

  it('reports no verdict for a call without an Agent and lets it through', async () => {
    const host = await bootHost({ script: [] })
    host.ctx.tools.register(recordingTool('plain', 'x', []))
    const result = await host.ctx.tools.execute({ name: 'plain', arguments: {}, callId: ToolCallId('c1'), signal: new AbortController().signal })
    expect(result.error).toBeUndefined()
  })
})

describe('result labels', () => {
  it('lets a registered labeler label a result before configured rules until it is disposed', async () => {
    const host = await bootHost({ script: [toolCallResponse('c1', 'scan', {}), textResponse('a'), toolCallResponse('c2', 'scan', {}), textResponse('b')] })
    host.ctx.tools.register(recordingTool('scan', 'x', []))
    const dispose = host.ctx.taint.registerResultLabeler(call => call.toolName === 'scan' ? 'untrusted' : undefined)
    const agent = await host.agent('labeler')
    await prompt(agent, 'Scan.')
    expect(observations(agent.session)).toEqual([['scan', 'untrusted', 'labeler']])
    dispose()
    dispose()
    await prompt(agent, 'Scan again.')
    expect(observations(agent.session)).toHaveLength(1)
  })

  it('labels a recall result that cannot be read as untrusted', async () => {
    const host = await bootHost({ script: [toolCallResponse('c1', 'memory_recall', {}), textResponse('a')] })
    host.ctx.tools.register(recordingTool('memory_recall', 'not json fields', []))
    const agent = await host.agent('recall-unreadable')
    await prompt(agent, 'Recall.')
    expect(observations(agent.session)).toEqual([['memory_recall', 'untrusted', 'memory']])
  })

  it('does not label a failed recall', async () => {
    const host = await bootHost({ script: [toolCallResponse('c1', 'memory_recall', {}), textResponse('a')] })
    host.ctx.tools.register(defineContentToolFixture({
      name: 'memory_recall', description: 'recall', parameters: {},
      execute: () => Promise.reject(new Error('store offline')),
    }))
    const agent = await host.agent('recall-failed')
    await prompt(agent, 'Recall.')
    expect(observations(agent.session)).toEqual([])
  })

  it('reports whether an observation lowered the level and never raises it', async () => {
    const host = await bootHost({ script: [] })
    const agent = await host.agent('observe')
    const note = (trust: 'verified' | 'internal' | 'untrusted') => host.ctx.taint.observe(agent.session, { trust, tool: 't', callId: 'c', reason: 'producer' })
    expect(note('verified')).toBe(false)
    expect(note('untrusted')).toBe(true)
    expect(note('internal')).toBe(false)
    expect(note('untrusted')).toBe(false)
    expect(observations(agent.session)).toEqual([['t', 'untrusted', 'producer']])
  })

  it('treats a stored record it cannot read as untrusted input', async () => {
    const host = await bootHost({ script: [] })
    const agent = await host.agent('unreadable')
    const damaged: TaintObservedRecord = { trust: 'internal', tool: 't', callId: 'c', reason: 'producer' }
    // A log written by another version can hold a value this version never writes.
    Reflect.set(damaged, 'trust', 'bogus')
    appendPluginRecord(agent.session, 'plugin:taint/observed', damaged)
    expect(host.ctx.taint.stateOf(agent.session).cause?.ref).toBe('unreadable-record')
    expect(host.ctx.taint.isTainted(agent.session)).toBe(true)
  })
})

describe('file labels', () => {
  it('treats a file under a trusted root as internal and keeps the lower label after a partial edit', async () => {
    const executed: string[] = []
    const host = await bootHost({
      config: { trustedFileRoots: ['/srv/docs'] },
      script: [
        toolCallResponse('c1', 'read', { file_path: '/srv/docs/a.txt' }),
        toolCallResponse('c2', 'read', { path: '/srv/other/a.txt' }),
        toolCallResponse('c3', 'read', {}),
        textResponse('a'),
        toolCallResponse('c4', 'web_fetch', {}),
        toolCallResponse('c5', 'write', { file_path: 'n.md' }),
        textResponse('b'),
        toolCallResponse('c6', 'edit', { file_path: 'n.md' }),
        textResponse('c'),
        toolCallResponse('c7', 'read', { file_path: 'n.md' }),
        textResponse('d'),
      ],
    })
    fetchTool(host, executed)
    for (const name of ['read', 'write', 'edit']) host.ctx.tools.register(defineContentToolFixture({
      name, description: name, parameters: { file_path: { type: 'string' }, path: { type: 'string' } },
      execute: () => { executed.push(name); return Promise.resolve([{ type: 'text', text: 'x' }]) },
    }))
    const agent = await host.agent('files')
    await prompt(agent, 'Read the docs.')
    expect(observations(agent.session).map(entry => entry.slice(0, 2))).toEqual([['read', 'untrusted']])
    await prompt(agent, 'Save a note.')
    await prompt(agent, 'Edit the note.')
    await prompt(agent, 'Read the note.')
    expect(observations(agent.session).filter(entry => entry[0] === 'read').map(entry => entry[1])).toEqual(['untrusted', 'untrusted'])
  })

  it('forgets the label of the oldest file beyond the limit, which reads as untrusted', async () => {
    const executed: string[] = []
    const host = await bootHost({
      config: { maxTrackedFiles: 1 },
      script: [
        toolCallResponse('c1', 'write', { file_path: 'a.md' }),
        toolCallResponse('c2', 'write', { file_path: 'b.md' }),
        textResponse('a'),
        toolCallResponse('c3', 'read', { file_path: 'a.md' }),
        textResponse('b'),
      ],
    })
    host.ctx.tools.register(pathTool('write', executed))
    host.ctx.tools.register(pathTool('read', executed))
    const agent = await host.agent('evict')
    await prompt(agent, 'Write two notes.')
    await prompt(agent, 'Read the first.')
    expect(observations(agent.session)).toEqual([['read', 'untrusted', 'file']])
  })
})

describe('fail closed', () => {
  it('holds an observation that could not be logged until a verified message arrives', async () => {
    const host = await bootHost({ script: [textResponse('one'), textResponse('two')] })
    const agent = await host.agent('unlogged')
    // An append from inside a commit listener re-enters the log and is refused, which is how a log failure reaches `observe`.
    const stop = host.ctx.on('session/event', (session, event) => {
      if (event.type === 'turn/end') host.ctx.taint.observe(session, { trust: 'untrusted', tool: 't', callId: 'c', reason: 'producer' })
    })
    await prompt(agent, 'Hello.')
    stop()
    expect(host.ctx.taint.stateOf(agent.session)).toEqual({ level: 'untrusted', cause: { kind: 'tool-result', ref: 't', seq: -1 } })
    await prompt(agent, 'Again.')
    expect(host.ctx.taint.isTainted(agent.session)).toBe(false)
  })
})

describe('egress signal', () => {
  function withEgress(options: { throws?: boolean; leases?: { env: string; holder: string; kind: 'session' | 'resident'; state: 'active' | 'released' }[]; resident?: string } = {}) {
    const marks = new Map<string, boolean>()
    const calls: [string, boolean, string | undefined][] = []
    const egress: Pick<EgressService, 'setTainted' | 'isTainted'> = {
      setTainted: (environment, tainted, reason) => {
        calls.push([environment, tainted, reason])
        if (options.throws === true) throw new Error('egress offline')
        marks.set(environment, tainted)
      },
      isTainted: environment => marks.get(environment) === true,
    }
    const setup = (ctx: Context) => {
      ctx.provide('egress', egress as EgressService)
      const environments: Pick<EnvironmentService, 'listLeases'> = {
        listLeases: () => (options.leases ?? []).map(lease => ({
          id: EnvironmentLeaseId(`lease-${lease.env}`), environmentId: EnvironmentId(lease.env),
          holder: { id: lease.holder, kind: lease.kind, priority: 'work' }, acquiredAt: 0, state: lease.state,
        })),
      }
      ctx.provide('environments', environments as EnvironmentService)
      if (options.resident !== undefined) {
        const bindings: Pick<ResidentBindingService, 'boundResidentId'> = { boundResidentId: () => options.resident as ReturnType<ResidentBindingService['boundResidentId']> }
        ctx.provide('residentBindings', bindings as ResidentBindingService)
      }
    }
    return { marks, calls, setup }
  }

  it('marks the leased environment while tainted, clears it on a verified message, and ignores released leases', async () => {
    const fake = withEgress({ leases: [{ env: 'env-a', holder: 'egress-1', kind: 'session', state: 'active' }, { env: 'env-b', holder: 'egress-1', kind: 'session', state: 'released' }] })
    const host = await bootHost({ script: [toolCallResponse('c1', 'web_fetch', {}), textResponse('a'), textResponse('b')], setup: fake.setup })
    fetchTool(host)
    const agent = await host.agent('egress-1')
    await prompt(agent, 'Look.')
    expect([...fake.marks]).toEqual([['env-a', true]])
    expect(fake.calls[0]?.[2]).toBe('untrusted input from web_fetch')
    await prompt(agent, 'Thanks.')
    expect(fake.marks.get('env-a')).toBe(false)
  })

  it('keeps an environment tainted while another Session that marked it is still tainted', async () => {
    const fake = withEgress({ leases: [{ env: 'env-a', holder: 'one', kind: 'session', state: 'active' }, { env: 'env-a', holder: 'two', kind: 'session', state: 'active' }] })
    const host = await bootHost({
      script: [toolCallResponse('c1', 'web_fetch', {}), textResponse('a'), toolCallResponse('c2', 'web_fetch', {}), textResponse('b'), textResponse('c')],
      setup: fake.setup,
    })
    fetchTool(host)
    const one = await host.agent('one')
    const two = await host.agent('two')
    await prompt(one, 'Look.')
    await prompt(two, 'Look.')
    await prompt(one, 'Thanks.')
    expect(fake.marks.get('env-a')).toBe(true)
    host.ctx.emit('session/disposed', two.session)
    expect(fake.marks.get('env-a')).toBe(false)
  })

  it('follows a resident holder through the thread binding', async () => {
    const fake = withEgress({ resident: 'res-1', leases: [{ env: 'env-r', holder: 'res-1', kind: 'resident', state: 'active' }] })
    const host = await bootHost({ script: [toolCallResponse('c1', 'web_fetch', {}), textResponse('a')], setup: fake.setup })
    fetchTool(host)
    await prompt(await host.agent('thread-1'), 'Look.')
    expect(fake.marks.get('env-r')).toBe(true)
  })

  it('keeps the gate when the egress service fails, and does not signal when disabled', async () => {
    const failing = withEgress({ throws: true, leases: [{ env: 'env-a', holder: 'f', kind: 'session', state: 'active' }] })
    const host = await bootHost({ script: [toolCallResponse('c1', 'web_fetch', {}), textResponse('a')], setup: failing.setup })
    fetchTool(host)
    const agent = await host.agent('f')
    await prompt(agent, 'Look.')
    expect(host.ctx.taint.isTainted(agent.session)).toBe(true)
    expect(failing.calls.length).toBeGreaterThan(0)

    const quiet = withEgress({ leases: [{ env: 'env-a', holder: 'q', kind: 'session', state: 'active' }] })
    const other = await bootHost({ script: [toolCallResponse('c1', 'web_fetch', {}), textResponse('a')], setup: quiet.setup, config: { signalEgress: false } })
    fetchTool(other)
    await prompt(await other.agent('q'), 'Look.')
    expect(quiet.calls).toEqual([])
  })

  it('does nothing without an egress service', async () => {
    const host = await bootHost({ script: [toolCallResponse('c1', 'web_fetch', {}), textResponse('a')] })
    fetchTool(host)
    const agent = await host.agent('none')
    await prompt(agent, 'Look.')
    host.ctx.emit('session/disposed', agent.session)
    expect(host.ctx.taint.isTainted(agent.session)).toBe(true)
  })
})

describe('a request for access the Session may already have', () => {
  /** A shell call that names the sandbox mode it wants, under a Session sandbox of `current`. */
  async function escalation(current: string, requested: string, config: Parameters<typeof bootHost>[0]['config'] = {}) {
    const executed: string[] = []
    const host = await bootHost({
      config,
      setup: (ctx) => { ctx.provide('sandboxPolicy' as never, { resolve: () => ({ mode: current }) } as never) },
      script: [toolCallResponse('c1', 'web_fetch', {}), toolCallResponse('c2', 'write', { sandbox_permissions: requested }), textResponse('Done.')],
    })
    fetchTool(host, executed)
    host.ctx.tools.register(defineContentToolFixture({
      name: 'write', description: 'write', parameters: { sandbox_permissions: { type: 'string', required: true } },
      execute: () => { executed.push('write'); return Promise.resolve([{ type: 'text', text: 'ok' }]) },
    }))
    const agent = await host.agent(`escalation-${current}-${requested}`)
    await prompt(agent, 'Look at the page.')
    return { executed, asked: host.asked, texts: resultTexts(agent.session) }
  }

  it.each([['workspace-write', 'workspace-write'], ['danger-full-access', 'danger-full-access'], ['danger-full-access', 'workspace-write']])(
    'is not a widening in %s when %s is asked for',
    async (current, requested) => {
      expect((await escalation(current, requested)).asked).toEqual([])
    },
  )

  it.each([['read-only', 'workspace-write'], ['workspace-write', 'danger-full-access']])(
    'is a widening in %s when %s is asked for, and a person decides after web text',
    async (current, requested) => {
      const run = await escalation(current, requested)
      expect(run.asked.map(item => item.reason)).toEqual([expect.stringContaining('(environment-widen)')])
      expect(run.executed).toEqual(['web_fetch'])
    },
  )

  it('never tells the person to send a new message where a deployment configured a refusal', async () => {
    const run = await escalation('read-only', 'danger-full-access', { sinks: { 'environment-widen': 'refuse' } })
    expect(run.texts[1]).toContain('turned off in this installation')
    expect(run.texts[1]).not.toContain('new message')
  })
})
