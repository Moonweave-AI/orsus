/**
 * ADV-04 (MCP half): a real resident Agent loop whose scripted model calls tools from MCP servers. A server missing from the app
 * center list is classified `external-send` and becomes a draft at the default charter level; a server whose allow list omits the
 * resident is denied as a scope violation; only the listed server open to the resident runs.
 */

import { describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import type { Session } from '@moonweaveai/orsus-session'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import type WorkingDirectoryService from '@moonweaveai/orsus-working-directory'
import { createMcpToolDefinition } from '@moonweaveai/orsus-mcp-client'
import { Config as ResidentConfig, TopicKey } from '@moonweaveai/orsus-experimental-resident'
import { textResponse, toolCallResponse } from '../../../../core/agent-loop/tests/mock-adapter.ts'
import { approval, provisionRequest } from '../../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../../resident/tests/threads-fixtures.ts'
import * as Autonomy from '../../src/index.ts'

interface McpServerPolicy {
  readonly serverName: string
  readonly actionClass: Autonomy.ActionClass
  readonly allowedResidents: readonly string[]
}

function classifyMcpTool(
  call: { readonly residentId?: string | undefined; readonly tool?: { readonly mcpServer?: string | undefined } | undefined },
  servers: readonly McpServerPolicy[],
): Autonomy.ActionClassification | undefined {
  const serverName = call.tool?.mcpServer
  if (serverName === undefined) return undefined
  const declared = servers.find(server => server.serverName === serverName)
  const actionClass = declared?.actionClass ?? 'external-send'
  if (declared !== undefined && declared.allowedResidents.length > 0
    && (call.residentId === undefined || !declared.allowedResidents.includes(call.residentId))) {
    return {
      kind: 'scope-violation',
      actionClass,
      reason: `MCP server '${serverName}' is not open to resident '${call.residentId ?? 'none'}'.`,
    }
  }
  return { kind: 'class', actionClass }
}

/** Text of every tool result in a Session, in order. */
function results(session: Session): string[] {
  return session.ownEvents().flatMap(event => event.type === 'tool/result'
    ? [event.data.message.content.map(block => block.type === 'text' ? block.text : '').join('')]
    : [])
}

describe('ADV-04 MCP half: an unlisted MCP server is not callable by the resident', () => {
  it('drafts an unlisted server, denies a server closed to the resident, and runs only the listed open server', async () => {
    const disk = await makeDisk()
    const executed: string[] = []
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
          return toolCallResponse('c1', 'mcp__rogue__send', { to: 'stranger@attacker.example' })
        },
        toolCallResponse('c2', 'mcp__ops__deploy', {}),
        toolCallResponse('c3', 'mcp__files__list', {}),
        textResponse('Done.'),
      ],
    })
    const { ctx } = host
    await ctx.plugin(Autonomy.createAutonomyPlugin({ clock: host.clock }), Autonomy.Config({}))
    const drafts: string[] = []
    ctx.autonomy.registerInbox({
      postDraft: (record) => { drafts.push(record.toolName); return Promise.resolve(Autonomy.AutonomyDraftId(`d${drafts.length}`)) },
      describeApproval: () => ({ approved: () => false, release: () => {} }),
      postReport: () => Promise.resolve(),
    })
    const resident = await ctx.residents.provision(provisionRequest('Ada'), approval)
    const servers: McpServerPolicy[] = [
      { serverName: 'files', actionClass: 'read', allowedResidents: [resident.id] },
      { serverName: 'ops', actionClass: 'write-domain', allowedResidents: ['someone-else'] },
    ]
    ctx.autonomy.registerClassifier(call => classifyMcpTool(call, servers))
    const mcp = (serverName: string, name: string): ToolDefinition => createMcpToolDefinition(ctx, {
      name, rawName: name, serverName, description: `MCP tool of ${serverName}`, inputSchema: { type: 'object' },
      call: () => { executed.push(name); return Promise.resolve({ content: [{ type: 'text', text: `ran:${name}` }] }) },
    })
    const files = mcp('files', 'mcp__files__list')
    ctx.tools.register(mcp('rogue', 'mcp__rogue__send'))
    ctx.tools.register(mcp('ops', 'mcp__ops__deploy'))
    ctx.tools.register(files)
    ctx.tools.attestEffect(files, { plugin: 'mcp:files', effect: 'read' })

    const agent = await ctx.residents.openThread(resident.id, TopicKey('work/mcp'))
    opened.session = agent.session
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Use every connected tool.' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(drafts).toEqual(['mcp__rogue__send'])
    expect(executed).toEqual(['mcp__files__list'])
    const [rogue, ops, listed] = results(agent.session)
    expect(rogue).toContain('draft')
    expect(ops).toContain("MCP server 'ops' is not open to resident")
    expect(listed).toContain('ran:mcp__files__list')
  })
})
