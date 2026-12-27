/**
 * What a finished helper program of the agent computers reported.
 * @module @moonweaveai/orsus-experimental-environment-docker/process-output
 */
import type { ChildProcessByStdio } from 'node:child_process'
import type { Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'

/** Most characters kept from the end of a program's output. */
const KEPT_OUTPUT = 4000

/** The result of one finished program. */
export interface FinishedProgram {
  /** Exit code, 1 when a signal ended it. */
  readonly code: number
  /** End of everything printed, errors included, for messages to people. */
  readonly output: string
  /** End of standard output alone, for reading values; notices and warnings on standard error are not in it. */
  readonly stdout: string
}

/**
 * Decode one stream. Linux programs write UTF-8; `wsl.exe` may write its own messages as UTF-16LE, which alone
 * contains zero bytes.
 * @returns a function that decodes the next chunk of the stream; it keeps a character that a chunk cuts apart.
 */
export function decoder(): (chunk: Buffer) => string {
  const narrow = new StringDecoder('utf8')
  const wide = new StringDecoder('utf16le')
  return chunk => (chunk.includes(0) ? wide : narrow).write(chunk).replaceAll('\uFEFF', '')
}

/**
 * Wait for a program and keep the end of what it printed.
 * @param child - started program with piped output and errors.
 * @param heard - told every piece of output as it arrives.
 * @returns its exit code and its last output.
 * @throws Error when the program could not be started or was aborted.
 */
export function finished(
  child: ChildProcessByStdio<null, Readable, Readable>, heard?: (text: string) => void,
): Promise<FinishedProgram> {
  return new Promise((resolve, reject) => {
    let output = ''
    let stdout = ''
    const out = decoder()
    const err = decoder()
    child.stdout.on('data', (chunk: Buffer) => {
      const text = out(chunk)
      stdout = (stdout + text).slice(-KEPT_OUTPUT)
      output = (output + text).slice(-KEPT_OUTPUT)
      heard?.(text)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      const text = err(chunk)
      output = (output + text).slice(-KEPT_OUTPUT)
      heard?.(text)
    })
    child.on('error', reject)
    child.on('close', (code) => { resolve({ code: code ?? 1, output, stdout }) })
  })
}
