/** Private OpenSSH process entry; the helper module owns request and cleanup behavior. */
/* v8 ignore file -- launched through plain Node in SSH acceptance; helper behavior is exercised through its explicit streams. */
import { fileURLToPath } from 'node:url'
import { isSea } from 'node:sea'
import { parseBridgeArguments, runStreamBridge } from '@moonweaveai/cantilune-remote-helper'
import { runSshHelper } from './helper.ts'

/**
 * Serve one helper request, or bridge stdio to a stream socket for `stream-bridge <path>`.
 * Every failure is reported on stderr with exit code 127.
 */
async function main(): Promise<void> {
  const controller = new AbortController()
  const stop = (): void => { controller.abort(new Error('SSH helper process terminated')) }
  for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT'] as const) process.once(signal, stop)
  try {
    const bridge = parseBridgeArguments(process.argv.slice(2))
    if (bridge !== undefined) {
      await runStreamBridge(bridge.path, {
        input: process.stdin,
        output: process.stdout,
        signal: controller.signal,
        ...(bridge.lingerMs === undefined ? {} : { lingerMs: bridge.lingerMs }),
      })
      process.stdin.destroy()
      return
    }
    const packaged = isSea()
    await runSshHelper({
      input: process.stdin, output: process.stdout,
      entryPath: packaged ? process.execPath : fileURLToPath(import.meta.url),
      kind: packaged ? 'executable' : 'node-script', signal: controller.signal,
    })
  } catch (error) {
    process.stderr.write(`dsh-ssh-sandbox: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 127
  } finally {
    for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT'] as const) process.off(signal, stop)
  }
}

void main()
