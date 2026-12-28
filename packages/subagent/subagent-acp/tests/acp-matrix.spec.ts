/**
 * ACP stand-in matrix across every catalogued ACP CLI:
 * - tools/stand-in-cli/acp.mjs
 * - warning banner on stdout before JSON-RPC (no -32700 Parse error echoed to child stdin)
 * - old version, new version, not signed in, proxy failure, crash, silence
 * - Windows delayed exit/stderr after pipe close
 */
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Session, SessionId } from '@moonweaveai/orsus-session'
import { HARNESS_CATALOG } from '@moonweaveai/orsus-subagent'
import type { SubprocessHandle, SubprocessOutcome } from '@moonweaveai/orsus-subprocess'
import { spawnSubprocess } from '@moonweaveai/orsus-subprocess-local/src/spawn.ts'
import { startAcpRun } from '../src/run.ts'

const STAND_IN_ACP = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../../claude-probs-20261226/tools/stand-in-cli/acp.mjs',
)

const ACP_MODE_SCRIPT = `
const mode = process.argv[1]
const cliId = process.argv[2] || mode
if (mode === 'old') { process.stderr.write("error: unknown option '--acp'\\n"); process.exit(2) }
if (mode === 'unauth-stdout') { process.stdout.write("Not logged in. Please run login first.\\n"); process.exit(1) }
if (mode === 'proxy') { process.stderr.write("ProxyError: connect ECONNREFUSED 127.0.0.1:7890\\n"); process.exit(1) }
if (mode === 'crash') { process.stderr.write("panic: unexpected nil config\\n"); process.exit(134) }
if (mode === 'silent') { process.stdin.resume(); setInterval(() => {}, 10000) }
if (mode === 'banner-ok') {
  process.stdout.write("Warning: using HTTP_PROXY=http://127.0.0.1:7890\\r\\n")
  process.stdout.write("[info] Checking for updates...\\n")
}
const readline = require('node:readline')
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
if (mode === 'banner-ok' || mode === 'new') {
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    let m
    try { m = JSON.parse(line) } catch { process.stderr.write('CHILD_GOT_NON_JSON_OR_PARSE_ERR: ' + line + '\\n'); process.exit(9); return }
    if (m.error) { process.stderr.write('CHILD_GOT_JSONRPC_ERROR_FROM_HOST: ' + JSON.stringify(m.error) + '\\n'); process.exit(9); return }
    if (m.method === 'initialize') return send({ id: m.id, result: { protocolVersion: m.params.protocolVersion, agentCapabilities: {}, authMethods: [] } })
    if (m.method === 'session/new') return send({ id: m.id, result: { sessionId: 'sess-1', observedCwd: m.params.cwd } })
    if (m.method === 'session/prompt') {
      send({ method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OK:' + cliId } } } })
      return send({ id: m.id, result: { stopReason: 'end_turn' } })
    }
    if (m.id !== undefined) send({ id: m.id, result: {} })
  })
}
`

const makeRequest = (text = 'SLOW 0 summarize') => ({
  prompt: [{ type: 'text' as const, text }],
  label: 'acp-matrix',
  cwd: process.cwd(),
  parent: { id: 'p', session: Session.create(SessionId('acp-matrix-parent')) } as never,
  signal: new AbortController().signal,
})

const ACP_CLIS = HARNESS_CATALOG.filter(entry => entry.protocol === 'acp')

describe('ACP CLI matrix across every catalogued ACP agent', () => {
  it('completes a stand-in run via tools/stand-in-cli/acp.mjs', async () => {
    const run = await startAcpRun(makeRequest('SLOW 0 check rules'), {
      command: process.execPath,
      args: [STAND_IN_ACP],
      cwd: process.cwd(),
      permission: 'reject',
      env: {},
      disposeEofGraceMs: 200,
      disposeGraceMs: 2_000,
      spawn: spawnSubprocess,
    })
    const res = await run.result
    expect(res.stopReason).toBe('completed')
    await run.dispose()
  })

  it.each(ACP_CLIS.map(entry => [entry.id, entry.displayName] as const))(
    '%s (%s): covers old, new, unauth, proxy, crash, silence, and stdout warning banner without category: unknown',
    async (id) => {
      // 1. New version + warning banner on stdout before JSON-RPC
      const okRun = await startAcpRun(makeRequest(), {
        command: process.execPath,
        args: ['-e', ACP_MODE_SCRIPT, 'banner-ok', id],
        cwd: process.cwd(),
        permission: 'reject',
        env: {},
        disposeEofGraceMs: 200,
        disposeGraceMs: 2_000,
        spawn: spawnSubprocess,
      })
      const okRes = await okRun.result
      expect(okRes.stopReason).toBe('completed')
      expect(okRes.output).toEqual([{ type: 'text', text: `OK:${id}` }])
      await okRun.dispose()

      // 2. Old version, unauthenticated on stdout, wrong proxy, crash, silence
      for (const [mode, expectedCategory] of [
        ['old', 'category: too-old; exit code: 2'],
        ['unauth-stdout', 'category: sign-in; exit code: 1'],
        ['proxy', 'category: proxy; exit code: 1'],
        ['crash', 'category: process-exit; exit code: 134'],
        ['silent', 'category: time-limit'],
      ] as const) {
        const error: unknown = await startAcpRun(makeRequest(), {
          command: process.execPath,
          args: ['-e', ACP_MODE_SCRIPT, mode, id],
          cwd: process.cwd(),
          permission: 'reject',
          env: {},
          disposeEofGraceMs: 100,
          disposeGraceMs: 500,
          ...(mode === 'silent' ? { startTimeoutMs: 150 } : {}),
          spawn: spawnSubprocess,
        }).catch((e: unknown) => e)
        const message = (error as Error).message
        expect(message).not.toContain('category: unknown')
        expect(message).toContain(expectedCategory)
      }
    },
  )

  it('waits for delayed Windows exit code and stderr when stdout closes early', async () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const exit = Promise.withResolvers<SubprocessOutcome>()
    const handle: SubprocessHandle = {
      control: undefined,
      stdin,
      stdout,
      stderr,
      collected: {},
      done: exit.promise,
      terminate: () => {},
      waitForExit: async () => { await exit.promise.catch(() => {}); return true },
    }
    setTimeout(() => { stdout.end() }, 5)
    setTimeout(() => {
      stderr.write('Error: Please sign in first\r\n')
      stderr.end()
      exit.resolve({ exitCode: 1, signal: null })
    }, 45)
    const error: unknown = await startAcpRun(makeRequest(), {
      command: '/unused/acp',
      args: [],
      cwd: process.cwd(),
      permission: 'reject',
      env: {},
      disposeEofGraceMs: 200,
      disposeGraceMs: 2_000,
      spawn: () => handle,
    }).catch((e: unknown) => e)
    const message = (error as Error).message
    expect(message).not.toContain('category: unknown')
    expect(message).toContain('category: sign-in; exit code: 1')
    expect(message).toContain('Please sign in first')
  })
})
