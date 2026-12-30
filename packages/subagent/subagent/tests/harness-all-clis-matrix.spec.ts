/**
 * Every catalogued CLI: the state shown before a task, Windows npm shims, WSL-only installs, and the causes named
 * when a one-shot CLI fails.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { installProxyFromEnvironment } from '../../../util/http-proxy/src/index.ts'
import {
  CliProbes,
  findExecutable,
  findWslPrograms,
  HARNESS_CATALOG,
  HarnessRegistry,
  HarnessScheduler,
  launchArgv,
  type CliProbeResult,
  type HarnessPlatform,
  type HarnessRegistryConfig,
} from '../src/index.ts'

const STAND_IN_DIR = resolve(dirname(fileURLToPath(import.meta.url)), './fixtures/stand-in-cli')

const tempHome = (): string => {
  const home = mkdtempSync(join(tmpdir(), 'orsus-matrix-'))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  return home
}

const registry = async (probeDeps: NonNullable<HarnessRegistryConfig['probeDeps']>): Promise<Context> => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(HarnessRegistry, { persistencePath: join(tempHome(), 'harnesses.json'), probeDeps })
  return ctx
}

/** A CLI that answers every question and reports the given sign-in state. */
const answering = (signedIn: boolean, help = 'Usage: cli') => (_command: string, args: readonly string[]) => {
  if (args.includes('--version')) return Promise.resolve({ exitCode: 0, stdout: '0.0.1', stderr: '' })
  if (args.includes('--help')) return Promise.resolve({ exitCode: 0, stdout: help, stderr: '' })
  return Promise.resolve(signedIn
    ? { exitCode: 0, stdout: 'Logged in', stderr: '' }
    : { exitCode: 1, stdout: '{"loggedIn": false}', stderr: '' })
}

describe.each(HARNESS_CATALOG.map(entry => [entry.id, entry] as const))('%s before a task', (id, entry) => {
  const binary = entry.binaries[0] as string

  it('is ready whatever its version number, or asks to sign in', async () => {
    const ready = await registry({ resolveBinary: () => Promise.resolve(`/bin/${binary}`), execCommand: answering(true), env: {} })
    await expect(ready.harnessRegistry.probeHarness(id)).resolves.toMatchObject({ readiness: 'ready', version: '0.0.1' })
    if (entry.authCheckArgs === undefined) return
    const out = await registry({ resolveBinary: () => Promise.resolve(`/bin/${binary}`), execCommand: answering(false), env: {} })
    await expect(out.harnessRegistry.probeHarness(id)).resolves.toMatchObject({ readiness: 'needs-sign-in' })
  })

  it('starts an npm shim in a folder with spaces and Chinese characters through the program it names', () => {
    const folder = 'C:\\Users\\张伟\\AppData\\Roaming\\npm 工具'
    for (const [extension, text] of [
      ['cmd', '@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\pkg\\cli.js" %*\r\n'],
      ['ps1', '& "$basedir/node$exe" "$basedir/node_modules/pkg/cli.js" $args\n'],
    ] as const) {
      const shim = `${folder}\\${binary}.${extension}`
      const at: HarnessPlatform = {
        platform: 'win32',
        home: 'C:\\Users\\张伟',
        env: { PATH: folder },
        isExecutable: path => path === shim || path === `${folder}\\${binary}`,
        readText: path => path === shim ? text : '#!/bin/sh\n',
        listDir: () => [],
      }
      expect(findExecutable(entry.binaries, at, entry.homeDirs)).toBe(shim)
      expect(launchArgv(shim, entry.args, at)).toEqual([process.execPath, `${folder}\\node_modules\\pkg\\cli.js`, ...entry.args])
    }
  })
})

const WSL = 'C:\\Windows\\System32\\wsl.exe'
const windows = (installed = true): HarnessPlatform => ({
  platform: 'win32',
  home: 'C:\\Users\\张伟',
  env: { PATH: 'C:\\Windows\\System32' },
  isExecutable: path => installed && path.toLowerCase() === WSL.toLowerCase(),
  listDir: () => [],
})
/** `wsl.exe` writes UTF-16; read as UTF-8 it has a zero byte after every character. */
const utf16 = (text: string): string => Buffer.from(`\uFEFF${text}`, 'utf16le').toString('utf8')

describe('a CLI installed only inside WSL', () => {
  it('asks one running distribution once for every missing program of a scan, and does not start it', async () => {
    const commands: (readonly string[])[] = []
    const ctx = await registry({
      platform: 'win32',
      env: { PATH: 'C:\\Windows\\System32' },
      fileExists: path => path.toLowerCase() === WSL.toLowerCase(),
      listDir: () => [],
      readText: () => undefined,
      execCommand: (command, args) => {
        expect(command.toLowerCase()).toBe(WSL.toLowerCase())
        commands.push(args)
        return Promise.resolve(args[0] === '--list'
          ? { exitCode: 0, stdout: utf16('docker-desktop\r\nUbuntu-24.04\r\n'), stderr: '' }
          : { exitCode: 0, stdout: 'codex\n', stderr: '' })
      },
    })
    const all = await ctx.harnessRegistry.probeAll(undefined, { force: true })
    expect(commands).toHaveLength(2)
    expect(commands[1]?.slice(0, 4)).toEqual(['--distribution', 'Ubuntu-24.04', '--exec', 'sh'])
    expect(commands[1]).toEqual(expect.arrayContaining(['codex', 'claude', 'aider']))
    expect(all.find(item => item.id === 'codex')).toMatchObject({ installed: false, readiness: 'wsl-only' })
    expect(all.find(item => item.id === 'codex')?.diagnostic).toContain('only inside WSL')
    expect(all.find(item => item.id === 'claude-code')).toMatchObject({ readiness: 'not-installed' })
    expect(ctx.harnessRegistry.launchCommand('codex')).toBeUndefined()
  })

  it.each([
    ['no distribution is running', { exitCode: 0, stdout: '' }],
    ['the list command fails', { exitCode: 4_294_967_295, stdout: utf16('There are no running distributions.\r\n') }],
  ])('looks no further when %s', async (_name, answer) => {
    let calls = 0
    const found = await findWslPrograms(['codex'], [], () => { calls += 1; return Promise.resolve(answer) }, windows())
    expect([...found]).toEqual([])
    expect(calls).toBe(1)
  })

  it('runs nothing without wsl.exe', async () => {
    let calls = 0
    await findWslPrograms(['codex'], [], () => { calls += 1; return Promise.resolve({ exitCode: 0, stdout: '' }) }, windows(false))
    expect(calls).toBe(0)
  })
})

describe.each(HARNESS_CATALOG
  .filter(entry => entry.protocol === 'cli' || entry.protocol === 'stream-json')
  .map(entry => [entry.id, entry] as const))('a failing one-shot run of %s', (id, entry) => {
  const runScript = async (args: readonly string[]) => {
    const home = tempHome()
    const ctx = await registry({
      resolveBinary: () => Promise.resolve(process.execPath),
      execCommand: () => Promise.resolve({ exitCode: 0, stdout: '1.0.0', stderr: '' }),
    })
    await ctx.harnessRegistry.registerCustomHarness({
      id: `test-${id}`, displayName: entry.displayName, command: process.execPath, args: [...args], protocol: 'cli',
    })
    await ctx.harnessRegistry.updateSettings(`test-${id}`, { enabled: true })
    await ctx.plugin(HarnessScheduler, { defaultCwd: home, cliGraceMs: 250 })
    const run = ctx.harnessScheduler.dispatch({ prompt: 'check', label: id, preferredHarness: `test-${id}`, allowFailover: false })
    return ctx.harnessScheduler.waitForRun(run.runId)
  }

  it('completes with the stand-in program', async () => {
    const script = join(STAND_IN_DIR, entry.protocol === 'stream-json' ? 'stream.mjs' : 'plain.mjs')
    await expect(runScript([script])).resolves.toMatchObject({ status: 'completed' })
  })

  it.each([
    ['an old version', 'process.stderr.write("error: unrecognized option --yes-always\\n"); process.exit(2)', 'too-old'],
    ['no sign-in', 'process.stderr.write("Error: Not logged in.\\n"); process.exit(1)', 'sign-in'],
    ['a stopped proxy', 'process.stderr.write("connect ECONNREFUSED 127.0.0.1:7890\\n"); process.exit(1)', 'proxy'],
    ['a crash', 'process.stderr.write("RuntimeError boom\\n"); process.exit(1)', 'process-exit'],
    ['a task that fails after its first output', 'process.stdout.write("working\\n"); process.stderr.write("test server: ECONNREFUSED 127.0.0.1:8080, unknown option\\n"); process.exitCode = 1', 'process-exit'],
  ])('names %s', async (_name, script, category) => {
    const run = await runScript(['-e', script])
    expect(run.status).toBe('failed')
    expect(run.diagnostic).toContain(`category: ${category}`)
    expect(run.diagnostic).toContain('Error output:')
  })
})

describe('what reaches a CLI from Orsus', () => {
  it('counts a sign-in variable only when the CLI receives it', async () => {
    const signedOut = answering(false)
    const probed = async (env: Record<string, string>) => {
      const ctx = await registry({ resolveBinary: () => Promise.resolve('/bin/claude'), execCommand: signedOut, env })
      return ctx.harnessRegistry.probeHarness('claude-code')
    }
    await expect(probed({})).resolves.toMatchObject({ readiness: 'needs-sign-in' })
    await expect(probed({ ANTHROPIC_API_KEY: ' ' })).resolves.toMatchObject({ readiness: 'needs-sign-in' })
    // A credential that names no sign-in of this CLI does not count.
    await expect(probed({ OPENAI_API_KEY: 'k' })).resolves.toMatchObject({ readiness: 'needs-sign-in' })
    // The provider's own key is on the list of variables Orsus forwards to external CLIs.
    await expect(probed({ ANTHROPIC_API_KEY: 'k' })).resolves.toMatchObject({
      readiness: 'ready', auth: { method: 'env', detail: 'ANTHROPIC_API_KEY' },
    })
    await expect(probed({ CLAUDE_CODE_USE_VERTEX: '1' })).resolves.toMatchObject({
      readiness: 'ready', auth: { method: 'env', detail: 'CLAUDE_CODE_USE_VERTEX' },
    })
  })

  it('marks a Codex without app-server as needing an update and names the command', async () => {
    const ctx = await registry({
      resolveBinary: () => Promise.resolve('/bin/codex'),
      execCommand: (_command, args) => Promise.resolve(args.includes('--version')
        ? { exitCode: 0, stdout: 'codex-cli 0.1.0', stderr: '' }
        : { exitCode: 2, stdout: '', stderr: "error: unrecognized subcommand 'app-server'" }),
      env: {},
    })
    await expect(ctx.harnessRegistry.probeHarness('codex')).resolves.toMatchObject({
      readiness: 'needs-update', needsUpdate: true, updateCommand: 'npm install -g @openai/codex@latest',
    })
  })

  it('hands a CLI the proxy that is set in Windows alone, as Orsus itself uses it', async () => {
    const dispose = await installProxyFromEnvironment({ get: () => undefined, systemProxy: true }, () => {}, {
      platform: 'win32',
      query: () => Promise.resolve('    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:7890\r\n'),
    })
    onTestFinished(dispose)
    const home = tempHome()
    const ctx = await registry({
      resolveBinary: () => Promise.resolve(process.execPath),
      execCommand: () => Promise.resolve({ exitCode: 0, stdout: '1.0.0', stderr: '' }),
    })
    await ctx.harnessRegistry.registerCustomHarness({
      id: 'proxied', displayName: 'Proxied', command: process.execPath, protocol: 'cli',
      args: ['-e', 'process.stdout.write(String(process.env.HTTPS_PROXY))'],
    })
    await ctx.harnessRegistry.updateSettings('proxied', { enabled: true })
    await ctx.plugin(HarnessScheduler, { defaultCwd: home })
    const run = ctx.harnessScheduler.dispatch({ prompt: 'p', label: 'p', preferredHarness: 'proxied' })
    await expect(ctx.harnessScheduler.waitForRun(run.runId)).resolves.toMatchObject({ output: 'http://127.0.0.1:7890' })
  })
})

describe('the shared probes', () => {
  it('runs one probe for callers that ask together and stops it when all of them gave up', async () => {
    const probes = new CliProbes(() => 'v1')
    const stops: AbortSignal[] = []
    const answer = Promise.withResolvers<CliProbeResult>()
    const run = (stop: AbortSignal): Promise<CliProbeResult> => { stops.push(stop); return answer.promise }
    const first = new AbortController()
    const second = new AbortController()
    const asked = [probes.ask('cli', ['--help'], run, first.signal), probes.ask('cli', ['--help'], run, second.signal)]
    expect(stops).toHaveLength(1)
    first.abort(new Error('first gave up'))
    await expect(asked[0]).rejects.toThrow('first gave up')
    expect(stops[0]?.aborted).toBe(false)
    second.abort(new Error('second gave up'))
    await expect(asked[1]).rejects.toThrow('second gave up')
    expect(stops[0]?.aborted).toBe(true)
  })

  it('asks again after a probe that did not end by itself', async () => {
    const probes = new CliProbes(() => 'v1')
    let runs = 0
    const run = (): Promise<CliProbeResult> => Promise.resolve({ exitCode: runs++ === 0 ? null : 0, stdout: '', stderr: '' })
    for (let turn = 0; turn < 3; turn += 1) await probes.ask('cli', ['--help'], run)
    expect(runs).toBe(2)
  })
})

describe('a PowerShell script that is not an npm shim', () => {
  it('runs under the person’s own execution policy', () => {
    const argv = launchArgv('C:\\tools\\agent.ps1', ['acp'], { ...windows(false), readText: () => 'Write-Output hi' })
    expect(argv).toEqual(expect.arrayContaining(['-File', 'C:\\tools\\agent.ps1', 'acp']))
    expect(argv).not.toContain('-ExecutionPolicy')
  })
})
