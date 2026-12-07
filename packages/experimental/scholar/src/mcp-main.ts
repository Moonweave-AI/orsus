/**
 * Entry of the bundled `lib/mcp-server.js`: serves MCP over the process's stdio when an MCP client or placement provider starts it.
 * It is not a user-facing launcher and has no bin; configuration comes from {@link MCP_CONFIG_ENV}.
 * @module @moonweaveai/cantilune-experimental-scholar/mcp-main
 */

import { MCP_CONFIG_ENV, startScholarMcpServer } from './mcp-server.ts'

/* v8 ignore start -- binds process streams and the exit code; `startScholarMcpServer` carries the tested behavior. */
startScholarMcpServer({ env: process.env, stdin: process.stdin, stdout: process.stdout }).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : `invalid ${MCP_CONFIG_ENV}`}\n`)
  process.exitCode = 1
})
/* v8 ignore stop */
