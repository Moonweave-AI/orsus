/** Opt-in acceptance of the exec-stdio transport against a real helper running in a disposable container or guest. */
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { RemoteHelperClient, ExecStdioTransport, resolveExecStdioTransportConfig, type ExecSession } from '../src/index.ts'

/**
 * JSON file naming an exec command that starts the installed helper with its stdio attached, for example
 * `{"argv":["docker","exec","-i","<container>","/opt/cantilune/helper"],"socketDirectory":"/abs/host/dir",
 * "helperHash":"<sha256>","workspace":"/workspace"}`; the host directory must be bind-mounted at `/run/cantilune-helper`.
 */
const configPath = process.env.DSH_EXEC_STDIO_TEST_CONFIG
const enabled = configPath !== undefined && process.platform !== 'win32'

interface E2eConfig { argv: string[]; socketDirectory: string; helperHash: string; workspace: string }

describe.skipIf(!enabled)('exec-stdio against a real helper', () => {
  it('handshakes, verifies the helper digest, and answers a heartbeat', async () => {
    const config = JSON.parse(readFileSync(configPath as string, 'utf8')) as E2eConfig
    const [command, ...args] = config.argv
    const transport = new ExecStdioTransport(resolveExecStdioTransportConfig({
      socketDirectory: config.socketDirectory, requestTimeoutMs: 30_000,
      openExec: async (): Promise<ExecSession> => {
        const child = spawn(command as string, args, { stdio: ['pipe', 'pipe', 'ignore'] })
        const exited = once(child, 'close').then(() => {})
        return {
          input: child.stdout, output: child.stdin, exited,
          terminate: async () => { child.kill('SIGTERM'); await exited },
        }
      },
    }))
    const client = new RemoteHelperClient(transport, {
      launch: { kind: 'executable' }, helperHash: config.helperHash, workspace: config.workspace,
      requestTimeoutMs: 30_000, maxFrameBytes: 4 * 1024 * 1024, maxPending: 32, leaseMs: 60_000,
    })
    try {
      const hello = await client.ready
      expect(hello.hash).toBe(config.helperHash)
      expect(await client.request('heartbeat', {}, z.null())).toBeNull()
    } finally { await client.dispose() }
  }, 60_000)
})
