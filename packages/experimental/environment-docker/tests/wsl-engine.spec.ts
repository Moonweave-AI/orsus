import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WslEngine, type WslProcesses } from '../src/wsl-engine.ts'

interface Facts {
  wsl: boolean
  distribution: boolean
  installNeedsRestart?: boolean
  engineFails?: boolean
  declined?: boolean
  createOutput?: string
}

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

async function setup(facts: Facts) {
  const directory = await mkdtemp(join(tmpdir(), 'wsl-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const calls: string[] = []
  const marks: ('ready' | 'restart')[] = []
  const processes: WslProcesses = {
    run: async (file, args) => {
      const line = `${file} ${args.join(' ')}`
      calls.push(line)
      if (args[0] === '--status') return { code: facts.wsl ? 0 : 1, output: '' }
      if (file === 'powershell.exe' && facts.declined) return { code: 1223, output: '' }
      if (file === 'powershell.exe') { facts.wsl = !facts.installNeedsRestart; return { code: 0, output: '' } }
      if (args[0] === '--list') return { code: facts.distribution ? 0 : 1, output: facts.distribution ? 'orsus-computer\r\n' : '' }
      if (args[0] === '--install' && facts.createOutput !== undefined) return { code: 1, output: facts.createOutput }
      if (args[0] === '--install') { facts.distribution = true; return { code: 0, output: '' } }
      if (line.endsWith('command -v dockerd >/dev/null 2>&1')) return { code: 1, output: '' }
      if (facts.engineFails && line.includes('apt-get')) return { code: 100, output: 'E: Unable to fetch some archives' }
      return { code: 0, output: '' }
    },
    // The dial-stdio child echoes, standing for the Engine API.
    start: (file, args) => {
      calls.push(`start ${file} ${args.join(' ')}`)
      return spawn(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], { stdio: ['pipe', 'pipe', 'ignore'] })
    },
  }
  const engine = new WslEngine({
    distribution: 'orsus-computer', source: 'Ubuntu-24.04', setupTimeoutMs: 10_000, pipePath: join(directory, 'engine.sock'),
  }, processes, 1, { read: () => marks.at(-1), write: (state) => { marks.push(state) } })
  cleanup.push(() => engine.stop())
  return { engine, calls, marks }
}

const signal = (): AbortSignal => new AbortController().signal

describe('WslEngine', () => {
  it('installs WSL with consent, creates the distribution, starts the engine and relays the API', async () => {
    const { engine, calls } = await setup({ wsl: false, distribution: false })
    const pipe = await engine.setup(signal())
    expect(calls.filter(call => !call.startsWith('start '))).toEqual([
      'wsl.exe --status',
      expect.stringContaining('-Verb RunAs'),
      'wsl.exe --status',
      'wsl.exe --status',
      'wsl.exe --list --quiet',
      'wsl.exe --install --distribution Ubuntu-24.04 --name orsus-computer --no-launch',
      expect.stringContaining('apt-get install -y docker.io'),
      expect.stringContaining('service docker start'),
      expect.stringContaining('docker info'),
    ])
    const reply = await new Promise<string>((resolve) => {
      const socket = connect(pipe, () => { socket.write('GET /_ping') })
      socket.once('data', (chunk) => { resolve(chunk.toString()); socket.destroy() })
    })
    expect(reply).toBe('GET /_ping')
    expect(calls).toContain('start wsl.exe --distribution orsus-computer --user root --exec docker system dial-stdio')
    expect(engine.status()).toBeUndefined()
  })

  it('never starts the installer by itself and reports a needed restart', async () => {
    const quiet = await setup({ wsl: false, distribution: false })
    await expect(quiet.engine.ensure()).rejects.toThrow('need WSL2')
    expect(quiet.calls).toEqual(['wsl.exe --status'])
    const restart = await setup({ wsl: false, distribution: false, installNeedsRestart: true })
    await expect(restart.engine.setup(signal())).rejects.toThrow('Restart Windows')
    expect(restart.engine.status()).toEqual({ stage: 'restart-required', failed: true })
  })

  it('keeps the failed step and continues from it when set up again', async () => {
    const facts = { wsl: true, distribution: false, engineFails: true }
    const { engine, calls } = await setup(facts)
    await expect(engine.ensure()).rejects.toThrow('Unable to fetch some archives')
    expect(engine.status()).toEqual({ stage: 'install-engine', failed: true })
    facts.engineFails = false
    calls.length = 0
    await engine.ensure()
    expect(calls.some(call => call.includes('--install'))).toBe(false)
  })

  it('remembers a pending restart and continues after it', async () => {
    const { engine } = await setup({ wsl: false, distribution: false, installNeedsRestart: true })
    await expect(engine.setup(signal())).rejects.toThrow('Orsus continues by itself')
    expect(engine.resumes()).toBe(true)
  })

  it('says so when the person answers Windows’ question with no', async () => {
    const { engine } = await setup({ wsl: false, distribution: false, declined: true })
    await expect(engine.setup(signal())).rejects.toThrow('answered with no')
    expect(engine.status()).toEqual({ stage: 'install-wsl', failed: true })
  })

  it('names virtualisation that is off in the firmware, also in UTF-16 output', async () => {
    const { engine } = await setup({ wsl: true, distribution: false, createOutput: 'Error: 0x80370102'.split('').join('\0') })
    await expect(engine.ensure()).rejects.toThrow('BIOS/UEFI')
    expect(engine.status()).toEqual({ stage: 'enable-virtualization', failed: true })
  })
})
