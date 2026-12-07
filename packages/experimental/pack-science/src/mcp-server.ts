/**
 * Stdio entrypoint for the bundled `lib/mcp-server.js` started by `@moonweaveai/cantilune-mcp-client` inside
 * science environments. Configuration arrives via {@link SCIENCE_MCP_CONFIG_ENV}.
 * @module @moonweaveai/cantilune-experimental-pack-science/mcp-server
 */

import { SCIENCE_MCP_CONFIG_ENV, startScienceMcpServer } from './mcp.ts'

/* v8 ignore start -- binds process stdio and exit code; `startScienceMcpServer` carries the tested behavior. */
startScienceMcpServer({ env: process.env, stdin: process.stdin, stdout: process.stdout }).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : `invalid ${SCIENCE_MCP_CONFIG_ENV}`}\n`)
  process.exitCode = 1
})
/* v8 ignore stop */
