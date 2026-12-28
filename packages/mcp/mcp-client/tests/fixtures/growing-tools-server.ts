/**
 * Stdio MCP server that starts with one tool, then adds a second one and emits `notifications/tools/list_changed`
 * when the first is called.
 */

import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'

function createGrowingServer(): McpServer {
  const server = new McpServer(
    { name: 'growing-tools', version: '0.1.0' },
    { capabilities: { tools: { listChanged: true } } },
  )
  let unlocked = false

  server.registerTool('unlock', {
    title: 'Unlock',
    description: 'Adds the run_snippet tool.',
    inputSchema: z.object({}),
  }, async () => {
    if (!unlocked) {
      unlocked = true
      server.registerTool('run_snippet', {
        title: 'Run snippet',
        description: 'Echoes a snippet.',
        inputSchema: z.object({ code: z.string() }),
      }, async args => ({
        content: [{ type: 'text', text: `ran:${args.code}` }],
      }))
      server.sendToolListChanged()
    }
    return { content: [{ type: 'text', text: 'unlocked' }] }
  })

  return server
}

serveStdio(createGrowingServer)
