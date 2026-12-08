/** Verification of askpass Electron compatibility and remote helper sandbox, collect-mode snapshot, and persistent PTY RPCs. */
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect as tlsConnect } from 'node:tls'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createAskpassSession } from '../src/askpass.ts'
import { REMOTE_NODE_HELPER_SOURCE } from '../src/bootstrap.ts'

function encodeFrame(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  const head = Buffer.alloc(4)
  head.writeUInt32BE(body.length, 0)
  return Buffer.concat([head, body])
}

async function connectPskSocket(path: string, capabilityHex: string) {
  const key = Buffer.from(capabilityHex, 'hex')
  return await new Promise<ReturnType<typeof tlsConnect>>((resolve, reject) => {
    const sock = tlsConnect({
      path,
      ciphers: 'PSK-AES256-GCM-SHA384',
      minVersion: 'TLSv1.2',
      maxVersion: 'TLSv1.2',
      checkServerIdentity: () => undefined,
      pskCallback: () => ({ psk: key, identity: 'dsh-stream' }),
    }, () => { resolve(sock) })
    sock.once('error', reject)
  })
}

async function startLocalHelper(workspace: string) {
  const dir = await mkdtemp(join(tmpdir(), 'ssh-helper-pty-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const script = join(dir, 'helper.mjs')
  await writeFile(script, REMOTE_NODE_HELPER_SOURCE, 'utf8')
  const child = spawn(process.execPath, [script], { cwd: workspace, stdio: ['pipe', 'pipe', 'pipe'] })
  onTestFinished(() => { child.kill('SIGKILL') })

  let buf = Buffer.alloc(0)
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  let seq = 0

  child.stdout.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk])
    while (buf.length >= 4) {
      const len = buf.readUInt32BE(0)
      if (buf.length < 4 + len) break
      const msg = JSON.parse(buf.subarray(4, 4 + len).toString('utf8')) as {
        type: 'result' | 'error'
        id: number
        value?: unknown
        error?: { message?: string }
      }
      buf = buf.subarray(4 + len)
      const entry = pending.get(msg.id)
      if (entry !== undefined) {
        pending.delete(msg.id)
        if (msg.type === 'error') entry.reject(new Error(msg.error?.message ?? 'RPC error'))
        else entry.resolve(msg.value)
      }
    }
  })

  const call = (method: string, params: Record<string, unknown> = {}) => new Promise<unknown>((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    child.stdin.write(encodeFrame({ type: 'request', id, method, params }))
  })

  return { call, close: () => child.kill('SIGTERM') }
}

describe('SSH askpass Electron compatibility and remote helper sandbox/PTY RPCs', () => {
  it('exports ELECTRON_RUN_AS_NODE=1 in both POSIX and Windows askpass wrappers', async () => {
    const posixSession = await createAskpassSession(async () => 'secret-pass', { platform: 'darwin' })
    onTestFinished(() => posixSession.close())
    const posixScript = await readFile(posixSession.scriptPath, 'utf8')
    expect(posixScript).toContain('export ELECTRON_RUN_AS_NODE=1')

    const winSession = await createAskpassSession(async () => 'secret-pass', { platform: 'win32' })
    onTestFinished(() => winSession.close())
    const winScript = await readFile(winSession.scriptPath, 'utf8')
    expect(winScript).toContain('set ELECTRON_RUN_AS_NODE=1')
  })

  it('supports sandbox RPC, collect-mode snapshot + collected output, and persistent terminal PTY RPCs', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'ssh-ws-'))
    onTestFinished(() => rm(workspace, { recursive: true, force: true }))
    const helper = await startLocalHelper(workspace)

    const hello = await helper.call('hello', { protocol: 2, workspace, leaseMs: 15_000 }) as { protocol: number; workspace: string }
    expect(hello.protocol).toBe(2)

    // 1. Sandbox RPC resolves cleanly without "Unknown SSH helper operation: sandbox"
    const sandboxed = await helper.call('sandbox', {
      argv: ['/bin/sh', '-c', 'echo hi'],
      policy: { mode: 'workspace-write', workspaceRoot: workspace },
    }) as { argv: string[]; enforcement: string }
    expect(sandboxed.argv.length).toBeGreaterThan(0)
    expect(['full', 'partial']).toContain(sandboxed.enforcement)

    // 2. Collect-mode process.prepare/start/done sends framed snapshot RPCs and returns result.collected
    const prep = await helper.call('process.prepare', {
      argv: [process.execPath, '-e', 'process.stdout.write("hello-collect"); process.stderr.write("err-collect")'],
      cwd: workspace,
      stdio: { stdout: { mode: 'collect', maxBytes: 4096 }, stderr: { mode: 'collect', maxBytes: 4096 } },
    }) as { id: string; streams: Record<string, { path: string; capability: string }> }
    const outSock = await connectPskSocket(prep.streams.stdout!.path, prep.streams.stdout!.capability)
    const errSock = await connectPskSocket(prep.streams.stderr!.path, prep.streams.stderr!.capability)
    onTestFinished(() => { outSock.destroy(); errSock.destroy() })

    const snapshots: Record<string, string> = {}
    for (const [name, sock] of [['stdout', outSock], ['stderr', errSock]] as const) {
      let rx = Buffer.alloc(0)
      sock.on('data', (chunk: Buffer) => {
        rx = Buffer.concat([rx, chunk])
        while (rx.length >= 4) {
          const len = rx.readUInt32BE(0)
          if (rx.length < 4 + len) break
          const frame = JSON.parse(rx.subarray(4, 4 + len).toString('utf8')) as { id: number; method: string; params: { tail?: string } }
          rx = rx.subarray(4 + len)
          if (frame.method === 'snapshot') {
            snapshots[name] = Buffer.from(frame.params.tail ?? '', 'base64').toString('utf8')
            sock.write(encodeFrame({ id: frame.id, ok: true }))
          }
        }
      })
    }

    await helper.call('process.start', { id: prep.id })
    const done = await helper.call('process.done', { id: prep.id }) as {
      outcome: { exitCode: number }
      collected: { stdout: { totalBytes: number }; stderr: { totalBytes: number } }
    }
    expect(done.outcome.exitCode).toBe(0)
    expect(done.collected.stdout.totalBytes).toBe('hello-collect'.length)
    expect(done.collected.stderr.totalBytes).toBe('err-collect'.length)
    expect(snapshots.stdout).toBe('hello-collect')
    expect(snapshots.stderr).toBe('err-collect')

    // 3. Persistent PTY terminal.* RPCs (prepare, start, resize, write, inspect, activity, signal)
    const termPrep = await helper.call('process.prepare', {
      argv: ['/bin/sh'],
      cwd: workspace,
      terminal: { cols: 80, rows: 24, terminalType: 'xterm-256color' },
    }) as { id: string; streams: { terminal: { path: string; capability: string } } }
    const termSock = await connectPskSocket(termPrep.streams.terminal.path, termPrep.streams.terminal.capability)
    onTestFinished(() => { termSock.destroy() })
    let termOut = ''
    termSock.on('data', (chunk: Buffer) => { termOut += chunk.toString('utf8') })

    const started = await helper.call('process.start', { id: termPrep.id }) as { pid: number }
    expect(started.pid).toBeGreaterThan(0)

    await helper.call('terminal.resize', { id: termPrep.id, cols: 100, rows: 30 })
    await helper.call('terminal.write', { id: termPrep.id, value: 'echo PTY_OK\n' })
    const inspected = await helper.call('terminal.inspect', { id: termPrep.id }) as { processGroupId: number }
    expect(inspected.processGroupId).toBe(started.pid)

    const activity = await helper.call('terminal.activity', { id: termPrep.id }) as { revision: number }
    expect(activity.revision).toBeGreaterThanOrEqual(1)

    await helper.call('terminal.write', { id: termPrep.id, value: 'exit 0\n' })
    const termDone = await helper.call('process.done', { id: termPrep.id }) as { outcome: { exitCode: number } }
    expect(termDone.outcome.exitCode).toBe(0)
    expect(termOut).toContain('PTY_OK')

    await helper.call('close', {})
  })
})
