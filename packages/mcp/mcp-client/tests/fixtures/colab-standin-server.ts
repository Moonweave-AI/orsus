/**
 * Stand-in Google Colab MCP stdio server mimicking `googlecolab/colab-mcp`:
 * starts with `open_colab_browser_connection`, then dynamically registers `run_python_cell` and emits
 * `notifications/tools/list_changed` once a browser notebook connection is opened.
 */

import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'

function createColabStandIn(): McpServer {
  const server = new McpServer(
    { name: 'colab-standin', version: '0.1.0' },
    { capabilities: { tools: { listChanged: true } } },
  )
  let notebookConnected = false

  server.registerTool('open_colab_browser_connection', {
    title: 'Open Colab browser connection',
    description: 'Connects to a stand-in Colab notebook and unlocks runtime execution tools.',
    inputSchema: z.object({}),
  }, async () => {
    if (!notebookConnected) {
      notebookConnected = true
      server.registerTool('run_python_cell', {
        title: 'Run Python cell',
        description: 'Executes a Python snippet in the connected Colab runtime.',
        inputSchema: z.object({ code: z.string() }),
      }, async args => ({
        content: [{ type: 'text', text: `ran:${args.code}` }],
      }))
      server.sendToolListChanged()
    }
    return { content: [{ type: 'text', text: 'connected:standin-notebook' }] }
  })

  return server
}

serveStdio(createColabStandIn)
