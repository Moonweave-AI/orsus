/** The built-in bridge script, run under real Node against a Unix socket server. */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bridgeCommandOf, STREAM_BRIDGE_SCRIPT } from '../src/bridge-script.ts'

interface Outcome { readonly code: number | null; readonly stdout: string; readonly stderr: string }

async function runBridge(path: string, input: string): Promise<Outcome> {
  const [program, ...args] = bridgeCommandOf(process.execPath, path)
  const child = spawn(program as string, args, { stdio: ['pipe', 'pipe', 'pipe'] })
  const out: Buffer[] = []
  const err: Buffer[] = []
  child.stdout.on('data', (chunk: Buffer) => { out.push(chunk) })
  child.stderr.on('data', (chunk: Buffer) => { err.push(chunk) })
  child.stdin.end(input)
  const [code] = await once(child, 'close') as [number | null]
  return { code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }
}

describe.skipIf(process.platform === 'win32')('stream bridge script', () => {
  it('names the script and path as one command line run without a shell', () => {
    expect(bridgeCommandOf('node', '/run/x/s')).toEqual(['node', '-e', STREAM_BRIDGE_SCRIPT, '/run/x/s'])
  })

  it('copies bytes both ways and exits 0 once the socket closes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bridge-script-'))
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      socket.setEncoding('utf8')
      let received = ''
      socket.on('data', (chunk: string) => { received += chunk })
      socket.on('end', () => { socket.end(`echo:${received}`) })
    })
    try {
      const path = join(directory, 's')
      await new Promise<void>((resolve) => { server.listen(path, resolve) })
      expect(await runBridge(path, 'ping')).toEqual({ code: 0, stdout: 'echo:ping', stderr: '' })
    } finally {
      server.close()
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('exits 127 with the reason when the path is missing, or is not a socket', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bridge-script-'))
    try {
      const missing = await runBridge(join(directory, 'none'), '')
      expect(missing.code).toBe(127)
      expect(missing.stderr).toContain('is not a socket owned by the current user')
      await writeFile(join(directory, 'file'), '')
      expect((await runBridge(join(directory, 'file'), '')).code).toBe(127)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 60_000)
})
