/**
 * Stdio entrypoint for the bundled `lib/mcp-server.js` started by `@moonweaveai/cantilune-mcp-client` inside
 * finance environments. Configuration arrives via {@link FINANCE_MCP_CONFIG_ENV}.
 * @module @moonweaveai/cantilune-experimental-pack-finance/mcp-server
 */

import { FINANCE_MCP_CONFIG_ENV, startFinanceMcpServer } from './mcp.ts'

/* v8 ignore start -- binds process stdio and exit code; `startFinanceMcpServer` carries the tested behavior. */
startFinanceMcpServer({ env: process.env, stdin: process.stdin, stdout: process.stdout }).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : `invalid ${FINANCE_MCP_CONFIG_ENV}`}\n`)
  process.exitCode = 1
})
/* v8 ignore stop */
