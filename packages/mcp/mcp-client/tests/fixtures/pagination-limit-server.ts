/** MCP wire fixture returning a non-terminating discovery pagination. */

import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'

let requests = 0
serveStdio(() => {
  const server = new McpServer(
    { name: 'pagination-limit', version: '1.0.0' },
    { capabilities: { tools: {} } },
  )
  server.server.setRequestHandler('tools/list', () => {
    return { tools: [], nextCursor: String(++requests) }
  })
  return server
})
