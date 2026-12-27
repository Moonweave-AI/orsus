/** Desktop Host lifetime after Electron closes its side of the real Node IPC channel. */

import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const entry = fileURLToPath(new URL('../src/index.ts', import.meta.url))
const preload = new URL('./fixtures/disconnect-profile.mjs', import.meta.url).href

it.each([
  { behavior: 'handle-remains', code: 0, log: 'compile cache\ndispose\ndisposed\n' },
  { behavior: 'disposal-hangs', code: 1, log: 'compile cache\ndispose\n' },
  { behavior: 'startup-hangs', code: 1, log: 'compile cache\nstartup\n' },
  { behavior: 'shutdown-message', code: 0, log: 'compile cache\ndispose\ndisposed\nnatural exit\n' },
])('exits with code $code ($behavior)', { timeout: 30_000 }, async ({ behavior, code, log }) => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-host-ipc-'))
  try {
    // The test runs the IPC entry directly and supplies a profile substitute, so it needs no built packages.
    const child = fork(entry, [root, root], {
      execArgv: ['--experimental-strip-types', '--import', preload],
      env: { ...process.env, ORSUS_TEST_DESKTOP_SHUTDOWN: behavior },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      timeout: 20_000,
      killSignal: 'SIGKILL',
    })
    let stderr = ''
    child.stdout?.resume()
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
    // Node 26 does not emit 'close' after the parent disconnects the IPC channel, so the exit and stderr end are awaited separately.
    const stderrEnded = child.stderr === null ? Promise.resolve() : once(child.stderr, 'end').then(() => undefined)
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.once('exit', (code, signal) => { void stderrEnded.then(() => { resolve({ code, signal }) }) })
    })
    const nextMessage = () => Promise.race([
      once(child, 'message').then(([message]: readonly unknown[]) => message),
      closed.then((exit) => { throw new Error(`Desktop Host closed before sending a message (${JSON.stringify(exit)})\n${stderr}`) }),
    ])
    try {
      expect(await nextMessage()).toMatchObject({ type: behavior === 'startup-hangs' ? 'starting' : 'ready' })
      if (behavior === 'shutdown-message') {
        const acknowledged = nextMessage()
        child.send({ type: 'shutdown' })
        expect(await acknowledged).toEqual({ type: 'shutdown-complete' })
      } else {
        child.disconnect()
      }
      expect(await closed, stderr).toEqual({ code, signal: null })
      if (code === 1) expect(stderr).toContain('shutdown did not finish after Electron disconnected')
      expect(await readFile(join(root, 'shutdown.log'), 'utf8')).toBe(log)
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await closed
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('reports a refused .env name as its message alone and exits non-zero', { timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-host-env-'))
  try {
    const child = fork(entry, [root, root], {
      execArgv: ['--experimental-strip-types', '--import', preload],
      env: { ...process.env, ORSUS_TEST_DESKTOP_SHUTDOWN: 'refused-env' },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      timeout: 20_000,
      killSignal: 'SIGKILL',
    })
    let stderr = ''
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
    const messages: unknown[] = []
    child.on('message', (message: unknown) => { messages.push(message) })
    const [code] = await once(child, 'exit') as [number | null]
    const refusal = 'orsus: /project/.env sets "BROWSER"'
    expect(messages).toEqual([{ type: 'fatal', message: refusal, diagnostic: refusal }])
    expect(code, stderr).toBe(1)
    expect(stderr).not.toMatch(/^\s+at /mu)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
