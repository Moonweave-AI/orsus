/** Private OpenSSH process entry; the helper module owns request and cleanup behavior. */
import { fileURLToPath } from 'node:url'
import { isSea } from 'node:sea'
import { STREAM_MUX_COMMAND, parseBridgeArguments, runStreamBridge, serveStreamMux } from '@moonweaveai/orsus-remote-helper'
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
    const args = process.argv.slice(2)
    const mux = args.length === 1 && args[0] === STREAM_MUX_COMMAND
      ? serveStreamMux(process.stdin, process.stdout) : undefined
    const bridge = mux === undefined ? parseBridgeArguments(args) : undefined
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
      input: mux?.control ?? process.stdin, output: mux?.control ?? process.stdout,
      entryPath: packaged ? process.execPath : fileURLToPath(import.meta.url),
      kind: packaged ? 'executable' : 'node-script', signal: controller.signal,
    })
  } catch (error) {
    process.stderr.write(`orsus-ssh-sandbox: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 127
  } finally {
    for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT'] as const) process.off(signal, stop)
  }
}

void main()
