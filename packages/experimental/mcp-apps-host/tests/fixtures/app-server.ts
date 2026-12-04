/** Deterministic MCP server whose tool result embeds an MCP Apps document for headless Session snapshots. */

import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'

serveStdio(() => {
  const server = new McpServer({ name: 'snapshot-apps', version: '1.0.0' })
  server.registerTool('render', { description: 'Render the demo app.' }, async () => ({
    content: [
      { type: 'text', text: 'The demo app is ready.' },
      {
        type: 'resource',
        resource: { uri: 'ui://demo/app', mimeType: 'text/html;profile=mcp-app', text: '<!doctype html><p>Demo app</p>' },
      },
    ],
  }))
  return server
})
