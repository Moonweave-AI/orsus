/**
 * The Windows Computer Use helper run for real: Windows PowerShell 5.1 parses the script and runs it as the driver
 * starts it. Nothing is clicked or typed and no picture is taken. The only window used is one this file opens.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { promisify } from 'node:util'
import { Context } from '@moonweaveai/cordis'
import LocalSubprocessRuntime from '@moonweaveai/orsus-subprocess-local'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { ApplicationAuthorizationResult } from '../src/application-access.ts'
import { spawnHelperChannel } from '../src/drivers/helper-channel.ts'
import {
  buildWindowsHelperArgv,
  createWindowsCuaBackend,
  WINDOWS_UIA_HELPER_SCRIPT,
} from '../src/drivers/windows-driver.ts'
import { NativeClient, type NativeChannelFactory, type NativeClientConfig } from '../src/native-client.ts'
import { runsOtherPrograms } from '../src/script-hosts.ts'

const windows = process.platform === 'win32'
const system32 = win32.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32')
const powershell = win32.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const TIMEOUT = { timeout: 120_000 }
const TITLE = 'Orsus real test window'

const config: NativeClientConfig = {
  helperPath: 'powershell.exe',
  cwd: tmpdir(),
  timeoutMs: 60_000,
  connectTimeoutMs: 60_000,
  screenshotTimeoutMs: 60_000,
  axTimeoutMs: 60_000,
  maxRequestBytes: 64 * 1024,
  maxResponseBytes: 8 * 1024 * 1024,
  graceMs: 3000,
  textEventIntervalMs: 0,
}

/** The environment without a module path, so Windows PowerShell builds its own, whatever shell started this run. */
const cleanEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'))

async function ask(command: string, env: Record<string, string> = {}): Promise<string> {
  const { stdout } = await promisify(execFile)(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
    { env: { ...cleanEnv(), ...env }, windowsHide: true, timeout: 60_000 })
  return stdout.trim()
}

/** Process ids of the Windows PowerShell processes that run the helper script. */
async function helperPids(): Promise<number[]> {
  // The name is joined here so that this query does not find itself.
  const out = await ask("Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | "
    + "Where-Object { $_.CommandLine -like ('*OrsusW' + 'in32*') } | ForEach-Object { $_.ProcessId }")
  return out.split(/\s+/u).filter(Boolean).map(Number)
}

function started(child: ChildProcess): number {
  onTestFinished(() => { child.kill() })
  if (child.pid === undefined) throw new Error(`${child.spawnfile} did not start`)
  return child.pid
}

describe.skipIf(!windows)('Windows Computer Use helper on real Windows (skipped: needs Windows PowerShell 5.1)', () => {
  const ctx = new Context()
  let fiber: { dispose(): Promise<void> } | undefined

  beforeAll(async () => { fiber = await ctx.plugin(LocalSubprocessRuntime) })
  afterAll(async () => { await fiber?.dispose() })

  function client(factory: NativeChannelFactory = createWindowsCuaBackend().createChannel): NativeClient {
    const helper = new NativeClient({ subprocess: ctx.subprocess }, config, factory)
    onTestFinished(() => helper.dispose())
    return helper
  }

  const request = (helper: NativeClient, method: string, params: Record<string, string | number> = {}) =>
    helper.request(method, params, AbortSignal.timeout(90_000))

  it('parses in Windows PowerShell 5.1 without a syntax error', TIMEOUT, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orsus-cua-parse-'))
    onTestFinished(() => rm(directory, { recursive: true, force: true }))
    const script = join(directory, 'helper.ps1')
    await writeFile(script, WINDOWS_UIA_HELPER_SCRIPT)
    const out = await ask('$tokens = $null; $errors = $null; '
      + '[void][System.Management.Automation.Language.Parser]::ParseInput([IO.File]::ReadAllText($env:ORSUS_SCRIPT), [ref]$tokens, [ref]$errors); '
      + 'Write-Output "major=$($PSVersionTable.PSVersion.Major)"; '
      + '$errors | ForEach-Object { "line $($_.Extent.StartLineNumber): $($_.Message)" }', { ORSUS_SCRIPT: script })
    expect(out).toBe('major=5')
  })

  it('answers through the driver\'s own command line, lists a window, reads its controls, and leaves no process', TIMEOUT, async () => {
    // As under a `pwsh` step or a PowerShell 7 terminal: its module folders come first.
    const newer = win32.join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'PowerShell', '7', 'Modules')
    vi.stubEnv('PSModulePath', `${newer};${process.env['PSModulePath'] ?? ''}`)
    onTestFinished(() => { vi.unstubAllEnvs() })

    const form = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      'Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.Form; '
      + `$f.Text = '${TITLE}'; $f.Add_Shown({ [Console]::Out.WriteLine('shown'); [Console]::Out.Flush() }); `
      + '[System.Windows.Forms.Application]::Run($f)'], { env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
    const formPid = started(form)
    await new Promise<void>((resolve, reject) => {
      let said = ''
      form.stderr.on('data', (chunk: Buffer) => { said += chunk.toString() })
      form.stdout.on('data', (chunk: Buffer) => { if (chunk.toString().includes('shown')) resolve() })
      form.once('exit', (code) => { reject(new Error(`the test window closed with ${String(code)}: ${said}`)) })
    })

    const before = await helperPids()
    const helper = client()
    const capabilities = z.object({
      platform: z.literal('windows'),
      permissions: z.object({ accessibility: z.boolean(), screenRecording: z.boolean() }),
      sessionLocked: z.boolean(),
    }).loose().parse(await request(helper, 'getCapabilities'))
    console.log('[windows-real] getCapabilities', JSON.stringify(capabilities))
    expect(capabilities.permissions.screenRecording).toBe(!capabilities.sessionLocked)
    if (capabilities.sessionLocked) expect(capabilities.permissions.accessibility).toBe(false)
    else expect(capabilities.permissions.accessibility).toBe(true)

    const running = (await helperPids()).filter(pid => !before.includes(pid))
    expect(running).toHaveLength(1)

    z.array(z.object({ pid: z.number(), name: z.string() })).parse(await request(helper, 'listApps'))
    const app = z.object({ appHandle: z.string(), pid: z.literal(formPid) }).loose()
      .parse(await request(helper, 'getApp', { selector: `win-${formPid}` }))
    const Listed = z.object({
      windowId: z.number(), pid: z.number(), title: z.string(),
      bounds: z.object({ width: z.number(), height: z.number() }).loose(),
    }).loose()
    const listed = z.array(Listed).parse(await request(helper, 'listWindows', { appHandle: app.appHandle }))
    const window = listed.find(entry => entry.title === TITLE)
    expect(window, JSON.stringify(listed)).toBeDefined()
    expect(window!.pid).toBe(formPid)
    expect(window!.bounds.width).toBeGreaterThan(0)
    const state = z.object({ tree: z.string(), snapshotId: z.string() }).loose()
      .parse(await request(helper, 'getState', { appHandle: app.appHandle, windowId: window!.windowId, maxElements: 50, maxDepth: 3 }))
    expect(state.tree).toContain(TITLE)

    await helper.dispose()
    expect((await helperPids()).filter(pid => running.includes(pid))).toEqual([])
  })

  it('gives a signed system program a lasting identity and never offers "Always allow" for a shell', TIMEOUT, async () => {
    // Ping is signed through a Windows catalog, not inside its file. It only talks to this computer.
    const ping = win32.join(system32, 'PING.EXE')
    const first = started(spawn(ping, ['-n', '90', '127.0.0.1'], { stdio: 'ignore', windowsHide: true }))
    const second = started(spawn(ping, ['-n', '90', '127.0.0.1'], { stdio: 'ignore', windowsHide: true }))
    const shell = started(spawn(win32.join(system32, 'cmd.exe'), ['/d', '/q', '/k'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true }))
    const helper = client()
    const identity = async (pid: number) => {
      const reply = z.object({ authorization: z.json() }).loose().parse(await request(helper, 'getApp', { selector: `win-${pid}` }))
      return ApplicationAuthorizationResult.parse(reply.authorization)
    }
    const program = await identity(first)
    expect(program.persistable, program.executablePath).toBe(true)
    expect(program.executablePath.toLowerCase()).toBe(ping.toLowerCase())
    expect((await identity(second)).id).toBe(program.id)
    // The identity follows the signer, so it survives a Windows update of the file.
    const signer = await ask('$s = Get-AuthenticodeSignature -LiteralPath $env:ORSUS_PROGRAM; "$($s.Status)`n$($s.SignerCertificate.Subject)"',
      { ORSUS_PROGRAM: ping })
    const [status, subject] = signer.split(/\r?\n/u)
    expect(status).toBe('Valid')
    expect(program.id).toBe(createHash('sha256').update(`file|${program.executablePath.toLowerCase()}|signer:${subject}`).digest('hex'))
    expect(runsOtherPrograms(program.executablePath)).toBe(false)

    const command = await identity(shell)
    expect(command.persistable).toBe(true)
    expect(runsOtherPrograms(command.executablePath)).toBe(true)
  })

  it('says HELPER_CONSTRAINED in Constrained Language Mode, set for this child process only', TIMEOUT, async () => {
    const argv = [...buildWindowsHelperArgv({ shellExecutable: powershell })]
    argv[argv.length - 1] = `$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'\n${argv.at(-1)}`
    const helper = client(owner => spawnHelperChannel(owner.subprocess, { argv, cwd: tmpdir(), graceMs: 3000 }))
    await expect(request(helper, 'getCapabilities')).rejects.toThrow(/^HELPER_CONSTRAINED: .*in ConstrainedLanguage mode/u)
  })
})
