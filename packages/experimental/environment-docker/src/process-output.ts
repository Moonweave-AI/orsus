/**
 * What a finished helper program of the agent computers reported.
 * @module @moonweaveai/orsus-experimental-environment-docker/process-output
 */
import type { ChildProcessByStdio } from 'node:child_process'
import type { Readable } from 'node:stream'

/** Most characters kept from the end of a program's output. */
const KEPT_OUTPUT = 4000

/**
 * Wait for a program and keep the end of what it printed.
 * @param child - started program with piped output and errors.
 * @returns its exit code, 1 when a signal ended it, and its last output.
 * @throws Error when the program could not be started or was aborted.
 */
export function finished(child: ChildProcessByStdio<null, Readable, Readable>): Promise<{ code: number; output: string }> {
  return new Promise((resolve, reject) => {
    let output = ''
    const collect = (chunk: Buffer): void => { output = (output + chunk.toString('utf8')).slice(-KEPT_OUTPUT) }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    child.on('error', reject)
    child.on('close', (code) => { resolve({ code: code ?? 1, output }) })
  })
}
