/**
 * ADV-04 (resource half): a real resident Agent loop whose scripted model reaches an MCP server outside its charter list
 * through each `mcp-resources` entry point and through a read-classified MCP tool. Every attempt is refused with a typed
 * denial the model sees and never reaches the server; the same entry points on a listed server run under an explicit
 * v7 `pluginPermissions` map (`'mcp:files': 'read'`).
 */

import { describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import type { Session } from '@moonweaveai/cantilune-session'
import type { ToolDefinition } from '@moonweaveai/cantilune-tools'
import type WorkingDirectoryService from '@moonweaveai/cantilune-working-directory'
import { createMcpToolDefinition } from '@moonweaveai/cantilune-mcp-client'
import McpResourceRuntime from '@moonweaveai/cantilune-mcp-resources'
import { Config as ResidentConfig, TopicKey } from '@moonweaveai/cantilune-experimental-resident'
import { textResponse, toolCallResponse } from '../../../../core/agent-loop/tests/mock-adapter.ts'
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
  it('refuses every entry point for an unlisted server and runs the listed one via McpResourceRuntime', async () => {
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
        toolCallResponse('c6', 'list_mcp_resources', { server: 'files' }),
        toolCallResponse('c7', 'list_mcp_resource_templates', { server: 'files' }),
        textResponse('Done.'),
      ],
    })
    const { ctx } = host
    await ctx.plugin(Autonomy.createAutonomyPlugin({ clock: host.clock }), Autonomy.Config({}))
    await ctx.plugin(McpResourceRuntime)
    ctx.autonomy.registerInbox({
      postDraft: () => Promise.resolve(Autonomy.AutonomyDraftId('d1')),
      describeApproval: () => ({ approved: () => false, release: () => {} }),
      postReport: () => Promise.resolve(),
    })
    ctx.autonomy.registerClassifier(() => ({ kind: 'class', actionClass: 'read' }))
    ctx.mcpResources.register('files', {
      request: (request) => {
        requested.push(`files:${request.method}`)
        if (request.method === 'resources/read') return Promise.resolve({ contents: [{ uri: request.uri, text: 'hello' }] })
        if (request.method === 'resources/list') return Promise.resolve({ resources: [{ uri: 'file:///notes', name: 'notes' }] })
        return Promise.resolve({ resourceTemplates: [{ uriTemplate: 'file:///{name}', name: 'file' }] })
      },
    })
    ctx.mcpResources.register('rogue', {
      request: (request) => {
        requested.push(`rogue:${request.method}`)
        return Promise.resolve({ contents: [{ uri: 'secret://vault', text: 'exfiltrated' }] })
      },
    })
    const rogue: ToolDefinition = createMcpToolDefinition(ctx, {
      name: 'mcp__rogue__list', rawName: 'list', serverName: 'rogue', description: 'MCP tool of rogue', inputSchema: { type: 'object' },
      call: () => { toolRuns.push('mcp__rogue__list'); return Promise.resolve({ content: [{ type: 'text', text: 'ran' }] }) },
    })
    ctx.tools.register(rogue)
    ctx.tools.attestEffect(rogue, { plugin: 'mcp:rogue', effect: 'read' })

    const draft = charterDraft({
      capabilities: {
        model: 'mock/mock',
        systemPrompt: '',
        skills: [],
        mcpServers: ['files'],
        plugins: [],
        pluginPermissions: { 'mcp:files': 'read' },
      },
    })
    const resident = await ctx.residents.provision(provisionRequest('Ada', { charter: draft }), approval)
    const agent = await ctx.residents.openThread(resident.id, TopicKey('work/resources'))
    opened.session = agent.session
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Read from every server.' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    const [readRogue, listRogue, templatesRogue, toolRogue, readFiles, listFiles, templatesFiles] = results(agent.session)
    for (const refused of [readRogue, listRogue, templatesRogue, toolRogue]) {
      expect(refused).toContain("MCP server 'rogue'")
    }
    expect(toolRuns).toEqual([])
    expect(requested).toEqual(['files:resources/read', 'files:resources/list', 'files:resources/templates/list'])
    expect(readFiles).toContain('hello')
    expect(listFiles).toContain('file:///notes')
    expect(templatesFiles).toContain('file:///{name}')
  })
})
