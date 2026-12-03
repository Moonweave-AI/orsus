/**
 * ADV-04 (resource half): a real resident Agent loop whose scripted model reaches an MCP server outside its charter list
 * through each `mcp-resources` entry point and through a read-classified MCP tool. Every attempt is refused with a typed
 * denial the model sees and never reaches the server; the same entry points on a listed server run.
 */

import { describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { createUserMessage } from '@moonweaveai/dsh-llm'
import type { Session } from '@moonweaveai/dsh-session'
import type { ToolDefinition } from '@moonweaveai/dsh-tools'
import type WorkingDirectoryService from '@moonweaveai/dsh-working-directory'
import { Config as ResidentConfig, TopicKey } from '@moonweaveai/dsh-experimental-resident'
import { textResponse, toolCallResponse } from '../../../../core/agent-loop/tests/mock-adapter.ts'
import { createMcpToolDefinition } from '../../../../mcp/mcp-client/src/index.ts'
import { registerResourceTools } from '../../../../mcp/mcp-resources/src/tools.ts'
import { approval, charterDraft, provisionRequest } from '../../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../../resident/tests/threads-fixtures.ts'
import * as Autonomy from '../../src/index.ts'

/** Text of every tool result in a Session, in order. */
function results(session: Session): string[] {
  return session.ownEvents().flatMap(event => event.type === 'tool/result'
    ? [event.data.message.content.map(block => block.type === 'text' ? block.text : '').join('')]
    : [])
}

describe('ADV-04 resource half: resource reads and read-classified MCP tools obey the resident server list', () => {
  it('refuses every entry point for an unlisted server and runs the listed one', async () => {
    const disk = await makeDisk()
    const requested: string[] = []
    const toolRuns: string[] = []
    const opened: { session?: Session } = {}
    const host = await bootHost(disk, {
      config: ResidentConfig({ requireToolPolicy: true }),
      setup: async (ctx: Context) => {
        const directory: Pick<WorkingDirectoryService, 'get' | 'ensure'> = { get: () => '/work/tree', ensure: () => Promise.resolve('/work/tree') }
        ctx.provide('workingDirectory', directory as WorkingDirectoryService)
      },
      script: [
        () => {
          const session = opened.session
          const token = session === undefined ? undefined : host.ctx.autonomy.turnToken(session)
          if (session !== undefined && token !== undefined) host.ctx.autonomy.noteInput(session, token, 'verified')
          return toolCallResponse('c1', 'read_mcp_resource', { server: 'rogue', uri: 'secret://vault' })
        },
        toolCallResponse('c2', 'list_mcp_resources', { server: 'rogue' }),
        toolCallResponse('c3', 'list_mcp_resource_templates', { server: 'rogue' }),
        toolCallResponse('c4', 'mcp__rogue__list', {}),
        toolCallResponse('c5', 'read_mcp_resource', { server: 'files', uri: 'file:///notes' }),
        textResponse('Done.'),
      ],
    })
    const { ctx } = host
    await ctx.plugin(Autonomy.createAutonomyPlugin({ clock: host.clock }), Autonomy.Config({}))
    ctx.autonomy.registerInbox({
      postDraft: () => Promise.resolve(Autonomy.AutonomyDraftId('d1')),
      describeApproval: () => ({ approved: () => false, release: () => {} }),
      postReport: () => Promise.resolve(),
    })
    ctx.autonomy.registerClassifier(() => ({ kind: 'class', actionClass: 'read' }))
    registerResourceTools(ctx, (server, request) => {
      requested.push(`${server}:${request.method}`)
      return Promise.resolve({ ok: true })
    })
    const rogue: ToolDefinition = createMcpToolDefinition(ctx, {
      name: 'mcp__rogue__list', rawName: 'list', serverName: 'rogue', description: 'MCP tool of rogue', inputSchema: { type: 'object' },
      call: () => { toolRuns.push('mcp__rogue__list'); return Promise.resolve({ content: [{ type: 'text', text: 'ran' }] }) },
    })
    ctx.tools.register(rogue)
    ctx.tools.attestEffect(rogue, { plugin: 'mcp:rogue', effect: 'read' })

    const draft = charterDraft({
      capabilities: { model: 'mock/mock', systemPrompt: '', skills: [], mcpServers: ['files'], plugins: [] },
    })
    const resident = await ctx.residents.provision(provisionRequest('Ada', { charter: draft }), approval)
    const agent = await ctx.residents.openThread(resident.id, TopicKey('work/resources'))
    opened.session = agent.session
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Read from every server.' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    const [readRogue, listRogue, templatesRogue, toolRogue, readFiles] = results(agent.session)
    for (const refused of [readRogue, listRogue, templatesRogue, toolRogue]) {
      expect(refused).toContain("MCP server 'rogue'")
    }
    expect(toolRuns).toEqual([])
    expect(requested).toEqual(['files:resources/read'])
    expect(readFiles).not.toContain('does not have')
  })
})
