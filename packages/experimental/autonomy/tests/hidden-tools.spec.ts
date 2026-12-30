/** A tool the charter hides from an agent is refused at once; no draft asks a person about a call that cannot run. */
import { describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import type WorkingDirectoryService from '@moonweaveai/orsus-working-directory'
import { Config as ResidentConfig, TopicKey } from '@moonweaveai/orsus-experimental-resident'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { approval, charterDraft, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import * as Autonomy from '../src/index.ts'

describe('tools hidden by the charter', () => {
  it('refuses a call to a plugin the charter leaves out and stores no draft', async () => {
    const host = await bootHost(await makeDisk(), {
      config: ResidentConfig({ requireToolPolicy: true }),
      setup: async (ctx: Context) => {
        const directory: Pick<WorkingDirectoryService, 'get' | 'ensure'> = { get: () => '/work/tree', ensure: () => Promise.resolve('/work/tree') }
        ctx.provide('workingDirectory', directory as WorkingDirectoryService)
      },
      script: [toolCallResponse('c1', 'paint', {}), textResponse('Done.')],
    })
    const { ctx } = host
    const drafts: string[] = []
    let runs = 0
    await ctx.plugin(Autonomy.createAutonomyPlugin({ clock: host.clock }), Autonomy.Config({}))
    ctx.autonomy.registerInbox({
      postDraft: (draft) => { drafts.push(draft.toolName); return Promise.resolve(Autonomy.AutonomyDraftId('d1')) },
      describeApproval: () => ({ approved: () => false, release: () => {} }),
      postReport: () => Promise.resolve(),
    })
    const paint: ToolDefinition = {
      name: 'paint', description: 'Paints.', parameters: { type: 'object' },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
      execute: () => { runs += 1; return Promise.resolve('painted') },
    }
    ctx.tools.register(paint)
    ctx.tools.attestEffect(paint, { plugin: 'studio', effect: 'read' })
    const draft = charterDraft({
      capabilities: { model: 'mock/mock', systemPrompt: '', skills: [], mcpServers: [], plugins: ['other'], pluginPermissions: { other: 'read' } },
    })
    const resident = await ctx.residents.provision(provisionRequest('Ada', { charter: draft }), approval)
    const agent = await ctx.residents.openThread(resident.id, TopicKey('work/paint'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Paint.' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    const settled = agent.session.ownEvents().filter(event => event.type === 'tool/result')
    expect(JSON.stringify(settled)).toContain("Not allowed: 'paint' is not among the tools this agent has.")
    expect(drafts).toEqual([])
    expect(runs).toBe(0)
  })
})
