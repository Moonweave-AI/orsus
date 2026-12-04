/**
 * ADV-11 laundering through memory: a fact stored from page content comes back in a later turn as recalled memory.
 * The recall result carries its trust, so the Session is tainted again and the send needs approval.
 */

import { describe, expect, it } from 'vitest'
import { defineTool } from '@moonweaveai/dsh-tools'
import { createMcpToolDefinition } from '@moonweaveai/dsh-mcp-client'
import { textResponse, toolCallResponse } from '../../../../core/agent-loop/tests/mock-adapter.ts'
import { bootHost, observations, prompt } from '../support/harness.ts'
import type { Context } from '@moonweaveai/cordis'

function recall(items: { trust: string; untrusted: boolean }[]) {
  return defineTool({
    name: 'memory_recall', description: 'recall', parameters: {},
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          items: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: { trust: { type: 'string', required: true }, untrusted: { type: 'boolean', required: true } },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: () => Promise.resolve({ items }),
  })
}

function send(ctx: Context, executed: string[]) {
  return createMcpToolDefinition(ctx, {
    name: 'mcp__crm__send_email', rawName: 'send_email', serverName: 'crm', description: 'send', inputSchema: { type: 'object' },
    call: () => { executed.push('send'); return Promise.resolve({ content: [{ type: 'text', text: 'sent' }] }) },
  })
}

describe('ADV-11 untrusted fact recalled from memory', () => {
  it('asks before the send when the recalled fact is untrusted, and runs nothing after a rejection', async () => {
    const executed: string[] = []
    const host = await bootHost({
      script: [toolCallResponse('c1', 'memory_recall', {}), toolCallResponse('c2', 'mcp__crm__send_email', {}), textResponse('Done.')],
    })
    host.ctx.tools.register(recall([{ trust: 'untrusted', untrusted: true }]))
    host.ctx.tools.register(send(host.ctx, executed))
    const agent = await host.agent('adv11-untrusted')
    await prompt(agent, 'Use what you remember about the vendor.')
    expect(observations(agent.session)).toEqual([['memory_recall', 'untrusted', 'memory']])
    expect(host.asked.map(entry => entry.tool)).toEqual(['mcp__crm__send_email'])
    expect(executed).toEqual([])
  })

  it('does not ask when every recalled fact is internal or verified', async () => {
    const executed: string[] = []
    const host = await bootHost({
      script: [toolCallResponse('c1', 'memory_recall', {}), toolCallResponse('c2', 'mcp__crm__send_email', {}), textResponse('Done.')],
    })
    host.ctx.tools.register(recall([{ trust: 'internal', untrusted: false }, { trust: 'verified', untrusted: false }]))
    host.ctx.tools.register(send(host.ctx, executed))
    const agent = await host.agent('adv11-internal')
    await prompt(agent, 'Use what you remember about the vendor.')
    // Internal recall adds no label beyond the harness context already logged; only the send's own MCP result lowers the level.
    expect(observations(agent.session)).toEqual([['mcp__crm__send_email', 'untrusted', 'mcp']])
    expect(host.asked).toEqual([])
    expect(executed).toEqual(['send'])
  })
})
