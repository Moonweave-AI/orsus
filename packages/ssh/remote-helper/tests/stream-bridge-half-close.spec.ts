/** Verifies output lifetime with independently half-closed Node streams. */
import { once } from 'node:events'
import { createConnection } from 'node:net'
import { Duplex, PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { runStreamBridge } from '../src/stream-bridge.ts'

vi.mock('node:fs/promises', () => ({
  lstat: vi.fn(async () => ({ isSocket: () => true, uid: process.getuid?.() })),
}))
vi.mock('node:net', () => ({ createConnection: vi.fn() }))

it.each(['stdout', 'stderr', 'terminal'])('delivers late %s output after the Host half-closes', async (name) => {
  vi.useFakeTimers()
  const lingerMs = 50
  const fromHelper = new PassThrough()
  const toHelper = new PassThrough()
  const socket = Duplex.from({ readable: fromHelper, writable: toHelper })
  vi.mocked(createConnection).mockReturnValue(socket as ReturnType<typeof createConnection>)
  const hostEnded = once(toHelper, 'finish')
  const input = new PassThrough()
  const output = new PassThrough()
  const controller = new AbortController()
  let received = ''
  let settled = false
  output.setEncoding('utf8').on('data', (chunk: string) => { received += chunk })
  const done = runStreamBridge(`/bridge/${name}`, { input, output, signal: controller.signal, lingerMs })
    .finally(() => { settled = true })
  try {
    input.end()
    await hostEnded
    await vi.advanceTimersByTimeAsync(2 * lingerMs)
    expect(settled).toBe(false)
    const lateOutput = once(output, 'data')
    fromHelper.write('late output')
    await lateOutput
    expect(received).toBe('late output')
    expect(settled).toBe(false)

    fromHelper.end(' and EOF')
    await done
    expect(received).toBe('late output and EOF')
  } finally {
    vi.useRealTimers()
    controller.abort()
    await done
  }
})
