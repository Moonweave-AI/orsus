import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { WslEngine, wslProcesses, type WslProcesses } from '../src/wsl-engine.ts'

interface Facts {
  wsl: boolean
  distribution: boolean
  installNeedsRestart?: boolean
  engineFails?: boolean
  declined?: boolean
  /** The download of the distribution prints its share this many times, this far apart. */
  slowDownload?: { readonly parts: number; readonly everyMs: number }
  /** The download of the distribution prints nothing and does not end. */
  silentDownload?: boolean
  createOutput?: string
  /** What running anything inside the existing distribution answers. */
  broken?: string
  wsl1?: boolean
  infoFails?: boolean
  /** The distribution cannot be started, as while Windows updates WSL. */
  asleep?: boolean
}

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

async function setup(facts: Facts, setupTimeoutMs = 10_000, proxy?: string) {
  const directory = await mkdtemp(join(tmpdir(), 'wsl-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const calls: string[] = []
  const marks: ('ready' | 'restart')[] = []
  const answer = async (file: string, args: readonly string[]): Promise<{ code: number; output: string }> => {
    const line = `${file} ${args.join(' ')}`
    calls.push(line)
    if (args.includes('wslinfo')) return { code: 0, output: 'nat\n' }
    if (args.includes('timeout')) return { code: 124, output: '' }
    if (args.includes('--verbose')) return { code: 0, output: `  NAME              STATE           VERSION\r\n* docker-desktop    Running         2\r\n  orsus-computer    Stopped         ${facts.wsl1 ? 1 : 2}\r\n` }
    if (args[0] === '--unregister') { facts.distribution = false; delete facts.broken; return { code: 0, output: '' } }
    if (args[0] === '--set-version') { facts.wsl1 = false; return { code: 0, output: '' } }
    if (facts.broken !== undefined && line.includes(' sh -c ')) return { code: 1, output: facts.broken }
    if (facts.infoFails && line.includes('service docker start')) return { code: 3, output: 'Cannot connect to the Docker daemon' }
    if (facts.asleep && line.includes('service docker start')) return { code: 1, output: 'Wsl/Service/E_UNEXPECTED' }
    if (args[0] === '--status') return { code: facts.wsl ? 0 : 1, output: '' }
    if (file === 'powershell.exe' && facts.declined) return { code: 1223, output: '' }
    if (file === 'powershell.exe') { facts.wsl = !facts.installNeedsRestart; return { code: 0, output: '' } }
    if (args[0] === '--list') return { code: facts.distribution ? 0 : 1, output: facts.distribution ? 'orsus-computer\r\n' : '' }
    if (args[0] === '--install' && facts.createOutput !== undefined) return { code: 1, output: facts.createOutput }
    if (args[0] === '--install') { facts.distribution = true; return { code: 0, output: '' } }
    if (line.endsWith('! dpkg --audit 2>/dev/null | grep -q .')) return { code: 1, output: '' }
    if (facts.engineFails && line.includes('apt-get')) return { code: 100, output: 'E: Unable to fetch some archives' }
    return { code: 0, output: '' }
  }
  // The notice wsl.exe puts around its answers on a Chinese system with a localhost proxy.
  const notice = 'wsl: 检测到 localhost 代理配置，但未镜像到 WSL。\r\n'
  const processes: WslProcesses = {
    run: async (file, args, signal, _variables, heard) => {
      if (args[0] === '--install' && facts.silentDownload) {
        await new Promise<never>((_resolve, reject) => {
          signal.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
        })
      }
      if (args[0] === '--install' && facts.slowDownload !== undefined) {
        for (let part = 1; part <= facts.slowDownload.parts; part++) {
          await delay(facts.slowDownload.everyMs, undefined, { signal })
          heard?.(`\r[=====      ${String(part * 10)}.0% ]`)
          shares.push(engine.status()?.percent)
        }
      }
      const reply = await answer(file, args)
      return { code: reply.code, stdout: reply.output, output: notice + reply.output }
    },
    // The dial-stdio child echoes, standing for the Engine API.
    start: (file, args) => {
      calls.push(`start ${file} ${args.join(' ')}`)
      // No python3: the tunnel into WSL cannot start.
      const program = args.includes('python3') ? 'process.exit(127)' : 'process.stdin.pipe(process.stdout)'
      const child = spawn(process.execPath, ['-e', program], { stdio: ['pipe', 'pipe', 'ignore'] })
      if (args.includes('sleep')) keepAlive.push(child)
      return child
    },
  }
  const shares: (number | undefined)[] = []
  const keepAlive: ChildProcess[] = []
  const engine: WslEngine = new WslEngine({
    distribution: 'orsus-computer', source: 'Ubuntu-24.04', setupTimeoutMs, startTimeoutMs: 5000, pipePath: join(directory, 'engine.sock'),
  }, processes, { read: () => marks.at(-1), write: (state) => { marks.push(state) } },
  () => Promise.resolve(proxy))
  cleanup.push(() => engine.stop())
  /** What `wsl --shutdown` and an update of WSL do to the running distribution. */
  const shutdown = async (): Promise<void> => {
    const child = keepAlive.at(-1) as ChildProcess
    const ended = once(child, 'exit')
    child.kill()
    await ended
  }
  return { engine, calls, marks, shares, shutdown }
}

const signal = (): AbortSignal => new AbortController().signal

/** Send one request through the relay; a connection the relay closes answers nothing. */
const ask = (pipe: string): Promise<string> => new Promise((resolve) => {
  const socket = connect(pipe, () => { socket.write('GET /_ping') })
  socket.once('data', (chunk) => { resolve(chunk.toString()); socket.destroy() })
  socket.once('close', () => { resolve('') })
  socket.on('error', () => undefined)
})

// Windows names are case-insensitive: Node passes only the first of two spellings, `HTTPS_PROXY` before `https_proxy`.
it('hands the distribution its proxy variables when Windows already has them under another spelling', async () => {
  onTestFinished(() => { vi.unstubAllEnvs() })
  vi.stubEnv('HTTPS_PROXY', 'http://127.0.0.1:7890')
  const print = 'console.log(JSON.stringify(Object.entries(process.env).filter(([name]) => name.toUpperCase() === "HTTPS_PROXY")))'
  const result = await wslProcesses.run(process.execPath, ['-e', print], signal(), { https_proxy: 'http://relay' })
  expect(JSON.parse(result.stdout)).toEqual([['https_proxy', 'http://relay']])
})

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
    ])
    expect(await ask(pipe)).toBe('GET /_ping')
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
    expect(engine.status()).toMatchObject({ stage: 'install-engine', failed: true, problem: 'engine-install' })
    facts.engineFails = false
    calls.length = 0
    await engine.ensure()
    expect(calls.some(call => call.includes('--install'))).toBe(false)
    // Never the default distribution (docker-desktop on many PCs), and no shell between wsl.exe and the arguments.
    const inside = calls.filter(call => call.includes('--user'))
    expect(inside.every(call => call.includes('wsl.exe --distribution orsus-computer --user root --exec '))).toBe(true)
  })

  it('takes over a half set up distribution that lists next to the notice and repairs the engine package', async () => {
    const { engine, calls } = await setup({ wsl: true, distribution: true, wsl1: true })
    await engine.ensure()
    expect(calls).toContain('wsl.exe --set-version orsus-computer 2')
    expect(calls.some(call => call.startsWith('wsl.exe --install'))).toBe(false)
    expect(calls.some(call => call.includes('dpkg --configure -a'))).toBe(true)
  })

  it('creates a distribution again only when its disk is gone and no setup ever finished', async () => {
    const lost = 'Error code: Wsl/Service/CreateInstance/MountDisk/HCS/ERROR_FILE_NOT_FOUND'
    const first = await setup({ wsl: true, distribution: true, broken: lost })
    await first.engine.ensure()
    expect(first.calls).toContain('wsl.exe --unregister orsus-computer')
    expect(first.calls.some(call => call.startsWith('wsl.exe --install'))).toBe(true)
    const facts: Facts = { wsl: true, distribution: true }
    const later = await setup(facts)
    await later.engine.ensure()
    facts.broken = lost
    later.calls.length = 0
    await expect(later.engine.ensure()).rejects.toThrow('wsl --unregister orsus-computer')
    expect(later.calls).not.toContain('wsl.exe --unregister orsus-computer')
    expect(later.engine.status()).toMatchObject({ failed: true, problem: 'distribution-broken', detail: expect.stringContaining('ERROR_FILE_NOT_FOUND') as string })
  })

  it('keeps a distribution whose virtual machine cannot start because another file is missing', async () => {
    // A `kernel=` line in `.wslconfig` that names no file fails like this; the disk of the distribution is intact.
    const { engine, calls } = await setup({ wsl: true, distribution: true, broken: 'Error code: Wsl/Service/CreateInstance/CreateVm/HCS/ERROR_FILE_NOT_FOUND' })
    await expect(engine.ensure()).rejects.toThrow('wsl --shutdown')
    expect(calls).not.toContain('wsl.exe --unregister orsus-computer')
  })

  it('carries what the engine answered when it never comes up', async () => {
    const { engine } = await setup({ wsl: true, distribution: true, infoFails: true }, 300)
    await expect(engine.ensure()).rejects.toThrow('Cannot connect to the Docker daemon')
    expect(engine.status()).toMatchObject({ stage: 'start-engine', failed: true, problem: 'engine-start' })
  })

  it('starts an engine that was set up before with one command', async () => {
    const { engine, calls } = await setup({ wsl: true, distribution: true })
    const pipe = await engine.ensure()
    await engine.stop()
    calls.length = 0
    expect(await engine.ensure()).toBe(pipe)
    expect(calls.filter(call => !call.startsWith('start '))).toEqual([expect.stringContaining('service docker start')])
    expect(await ask(pipe)).toBe('GET /_ping')
  })

  it('goes through every step when the quick start of a finished setup fails', async () => {
    const facts: Facts = { wsl: true, distribution: true }
    const { engine, calls } = await setup(facts)
    await engine.ensure()
    await engine.stop()
    facts.infoFails = true
    calls.length = 0
    await expect(engine.ensure()).rejects.toThrow('Cannot connect to the Docker daemon')
    expect(calls).toContain('wsl.exe --status')
  })

  it('starts the distribution again at the next connection after Windows ended it', async () => {
    const facts: Facts = { wsl: true, distribution: true }
    const { engine, calls, shutdown } = await setup(facts)
    const pipe = await engine.ensure()
    await shutdown()
    calls.length = 0
    expect(await Promise.all([ask(pipe), ask(pipe), ask(pipe)])).toEqual(['GET /_ping', 'GET /_ping', 'GET /_ping'])
    // One start serves every connection that waited for it.
    expect(calls.filter(call => call.includes('service docker start'))).toHaveLength(1)
    await shutdown()
    facts.asleep = true
    expect(await ask(pipe)).toBe('')
    facts.asleep = false
    expect(await ask(pipe)).toBe('GET /_ping')
  })

  it('installs directly and says what was read when the proxy cannot be brought into WSL', async () => {
    const { engine } = await setup({ wsl: true, distribution: false, engineFails: true }, 10_000, 'http://127.0.0.1:9')
    await expect(engine.ensure()).rejects.toThrow('networkingMode=mirrored')
    expect(engine.status()).toMatchObject({ stage: 'install-engine', problem: 'proxy-unreachable', detail: expect.stringContaining('tunnel:') as string })
  })

  it('gives a download no total limit while it prints, and shows its share', async () => {
    const { engine, shares } = await setup({ wsl: true, distribution: false, slowDownload: { parts: 8, everyMs: 120 } }, 600)
    await engine.ensure()
    expect(shares).toEqual([10, 20, 30, 40, 50, 60, 70, 80])
  })

  it('ends a step that stays silent and says so', async () => {
    const { engine } = await setup({ wsl: true, distribution: false, silentDownload: true }, 300)
    await expect(engine.ensure()).rejects.toThrow('made no progress')
    expect(engine.status()).toMatchObject({ stage: 'create-distribution', failed: true, problem: 'setup-stalled' })
  })

  it('remembers a pending restart and continues after it', async () => {
    const { engine } = await setup({ wsl: false, distribution: false, installNeedsRestart: true })
    await expect(engine.setup(signal())).rejects.toThrow('Orsus continues by itself')
    expect(engine.resumes()).toBe(true)
  })

  it('says so when the person answers Windows’ question with no', async () => {
    const { engine } = await setup({ wsl: false, distribution: false, declined: true })
    await expect(engine.setup(signal())).rejects.toThrow('answered with no')
    expect(engine.status()).toMatchObject({ stage: 'install-wsl', failed: true, problem: 'wsl-declined' })
  })

  it('names virtualisation that is off in the firmware, also in UTF-16 output', async () => {
    const { engine } = await setup({ wsl: true, distribution: false, createOutput: 'Error: 0x80370102'.split('').join('\0') })
    await expect(engine.ensure()).rejects.toThrow('BIOS/UEFI')
    expect(engine.status()).toMatchObject({ stage: 'enable-virtualization', failed: true, problem: 'virtualization' })
  })
})
