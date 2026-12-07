/**
 * Entry of the bundled `lib/mcp-server.js`: serves the hardware waveform MCP tools over stdio when an
 * environment MCP client launches it. Configuration comes from {@link MCP_CONFIG_ENV}.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/waveform/mcp-main
 */

import { MCP_CONFIG_ENV, startWaveformMcpServer } from './mcp-server.ts'

/* v8 ignore start -- binds process streams and exit code; startWaveformMcpServer carries the tested behavior. */
startWaveformMcpServer({ env: process.env, stdin: process.stdin, stdout: process.stdout }).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : `invalid ${MCP_CONFIG_ENV}`}\n`)
  process.exitCode = 1
})
/* v8 ignore stop */
