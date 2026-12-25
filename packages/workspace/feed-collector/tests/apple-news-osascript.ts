/** Starts the macOS script runner once: its first start on a busy Mac can take longer than a decoder's time limit. */
import { execFile } from 'node:child_process'
import { beforeAll, vi } from 'vitest'

const FIRST_START_MS = 180_000

/** Decoder time limit for tests about what is decoded; macOS may check the script runner again at any later start. */
export const DECODER_LIMIT_MS = 60_000

/** Register a start of `osascript` before the tests of a file; does nothing on other systems. */
export function startOsascriptOnce(): void {
  vi.setConfig({ testTimeout: 2 * DECODER_LIMIT_MS })
  beforeAll(async () => {
    if (process.platform !== 'darwin') return
    await new Promise<void>((resolve, reject) => {
      const child = execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', '1'], (error) => {
        if (error === null) resolve()
        else reject(new Error('osascript did not start', { cause: error }))
      })
      child.stdin?.end()
    })
  }, FIRST_START_MS)
}
