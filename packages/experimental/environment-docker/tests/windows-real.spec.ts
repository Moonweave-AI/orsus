/**
 * The real `wsl.exe` of a Windows, asked only what needs no distribution: its text is decoded as the product decodes
 * it and the setup names the state it found. Every command that could install or change anything is withheld.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { finished } from '../src/process-output.ts'
import { WslEngine, wslProcesses, type WslProcesses } from '../src/wsl-engine.ts'

const windows = process.platform === 'win32'
const TIMEOUT = { timeout: 90_000 }
const QUESTIONS = [['--status'], ['--version'], ['--list', '--verbose'], ['--list', '--quiet']]
const signal = (): AbortSignal => AbortSignal.timeout(40_000)

/** What each stream carried, before any decoding by the product. `undefined` when there is no `wsl.exe`. */
function raw(args: readonly string[]): Promise<{ code: number | null; stdout: Buffer; stderr: Buffer } | undefined> {
  return new Promise((resolve, reject) => {
    const child = spawn('wsl.exe', args, {
      env: { ...process.env, WSL_UTF8: '1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal: signal(),
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => { stdout.push(chunk) })
    child.stderr.on('data', (chunk: Buffer) => { stderr.push(chunk) })
    child.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') resolve(undefined)
      else reject(error)
    })
    child.once('close', (code) => { resolve({ code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) }) })
  })
}

const readable = (text: string): void => {
  expect(text).not.toContain('\0')
  expect(text).not.toContain('\uFFFD')
  expect(text).not.toContain('\uFEFF')
}

/** `wsl.exe` of Windows without the variable that asks it for UTF-8, so it writes UTF-16. */
function withoutUtf8(args: readonly string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'WSL_UTF8'))
  return finished(spawn('wsl.exe', args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal: signal() }))
}

describe.skipIf(!windows)('wsl.exe of a real Windows (skipped: needs wsl.exe)', () => {
  it('has its text decoded, with and without WSL_UTF8', TIMEOUT, async () => {
    for (const args of QUESTIONS) {
      const bytes = await raw(args)
      if (bytes === undefined) {
        console.log('[windows-real] this Windows has no wsl.exe')
        return
      }
      const encoding = (stream: Buffer): string => stream.includes(0) ? 'utf16le' : 'utf8'
      console.log(`[windows-real] wsl ${args.join(' ')}`, JSON.stringify({
        code: bytes.code,
        stdout: { encoding: encoding(bytes.stdout), text: bytes.stdout.toString(encoding(bytes.stdout) as BufferEncoding) },
        stderr: { encoding: encoding(bytes.stderr), text: bytes.stderr.toString(encoding(bytes.stderr) as BufferEncoding) },
      }))
      const decoded = await wslProcesses.run('wsl.exe', args, signal())
      expect(decoded.code).toBe(bytes.code)
      readable(decoded.output)
      readable(decoded.stdout)
      const wide = await withoutUtf8(args)
      readable(wide.output)
      expect(wide.code).toBe(bytes.code)
      expect(wide.stdout.trim()).toBe(decoded.stdout.trim())
    }
  })

  it('names the state of this Windows without installing or changing anything', TIMEOUT, async () => {
    const asked: string[] = []
    const withheld: string[] = []
    let status: number | undefined
    const processes: WslProcesses = {
      run: async (file, args, stop) => {
        const line = args.join(' ')
        if (file !== 'wsl.exe' || !QUESTIONS.some(question => question.join(' ') === line)) {
          withheld.push(line)
          return { code: 1, output: '', stdout: '' }
        }
        const result = await wslProcesses.run(file, args, stop)
        if (line === '--status') status = result.code
        asked.push(line)
        return result
      },
      start: (_file, args) => { throw new Error(`the test starts no wsl.exe command: ${args.join(' ')}`) },
    }
    // A name no distribution has, so nothing of the machine is taken over.
    const engine = new WslEngine({
      distribution: `orsus-real-test-${randomUUID()}`, source: 'Ubuntu-24.04', setupTimeoutMs: 60_000, startTimeoutMs: 60_000,
      pipePath: `\\\\.\\pipe\\orsus-real-test-${randomUUID()}`,
    }, processes)
    const failure: unknown = await engine.ensure().then(() => undefined, (error: unknown) => error)
    console.log('[windows-real] wsl setup', JSON.stringify({ status, asked, withheld, stage: engine.status(), failure: String(failure) }))
    if (status === 0) {
      expect(failure).toMatchObject({ problem: 'distribution-create' })
      expect(engine.status()).toMatchObject({ stage: 'create-distribution', failed: true })
      expect(withheld.some(line => line.startsWith('--install '))).toBe(true)
    } else {
      expect(failure).toMatchObject({ problem: 'wsl-missing' })
      expect(engine.status()).toMatchObject({ stage: 'install-wsl', failed: true })
      expect(withheld).toEqual([])
    }
    await engine.stop()
  })
})
