/** Opt-in acceptance of the exec-stdio transport against a real helper running in a disposable container or guest. */
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  ExecStdioTransport,
  RemoteHelperClient,
  doneSchema,
  preparedSchema,
  resolveExecStdioTransportConfig,
  type ExecSession,
} from '../src/index.ts'

/**
 * JSON file naming an exec command that starts the installed helper with its stdio attached, for example
 * `{"argv":["docker","exec","-i","<container>","/opt/cantilune/helper"],"socketDirectory":"/abs/host/dir",
 * "helperHash":"<sha256>","workspace":"/workspace"}`; the host directory must be bind-mounted at `/run/cantilune-helper`.
 */
const configPath = process.env.DSH_EXEC_STDIO_TEST_CONFIG
const enabled = configPath !== undefined && process.platform !== 'win32'

const e2eConfigSchema = z.object({
  argv: z.array(z.string().min(1)).min(1),
  socketDirectory: z.string().min(1),
  helperHash: z.string().regex(/^[0-9a-f]{64}$/),
  workspace: z.string().startsWith('/'),
}).strict()

function scrubbedEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(source).filter(([key]) => !/(?:KEY|SECRET|TOKEN|PASSWORD)/iu.test(key)),
  )
}

describe.skipIf(!enabled)('exec-stdio against a real helper', () => {
  it('handshakes, verifies the helper digest, answers a heartbeat, and streams process output over the bind mount', async () => {
    const config = e2eConfigSchema.parse(JSON.parse(readFileSync(configPath as string, 'utf8')))
    const [command, ...args] = config.argv
    const env = scrubbedEnv(process.env)
    const transport = new ExecStdioTransport(resolveExecStdioTransportConfig({
      socketDirectory: config.socketDirectory, requestTimeoutMs: 30_000,
      openExec: async (): Promise<ExecSession> => {
        const child = spawn(command as string, args, { env, stdio: ['pipe', 'pipe', 'ignore'] })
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
      const prepared = await client.request('process.prepare', {
        argv: ['sh', '-c', 'printf "exec-stdio-ok"'],
        cwd: config.workspace,
        graceMs: 5000,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
      }, preparedSchema)
      const stdout = await client.connectStream(prepared.streams.stdout!)
      const stderr = await client.connectStream(prepared.streams.stderr!)
      const chunks: Buffer[] = []
      stdout.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      stderr.resume()
      stdout.resume()
      await client.request('process.start', { id: prepared.id }, z.object({}).strict())
      const done = await client.request('process.done', { id: prepared.id }, doneSchema, undefined, true)
      expect(done.outcome.exitCode).toBe(0)
      expect(Buffer.concat(chunks).toString('utf8')).toBe('exec-stdio-ok')
      stdout.destroy()
      stderr.destroy()
    } finally { await client.dispose() }
  }, 60_000)
})
