/**
 * Finding and starting a command-line agent on a real Windows: a `.cmd` file below a folder with spaces and Chinese
 * characters, arguments that `cmd.exe` would read as syntax, its exit status and its GBK error text.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import {
  classifyStartFailure,
  createOutputTail,
  hostArgv,
  resolveExecutableOnPath,
  type HarnessPlatform,
} from '@moonweaveai/orsus-subagent'
import LocalSubprocessRuntime from '@moonweaveai/orsus-subprocess-local'
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { codexAppServerArgv } from '../src/run.ts'

const windows = process.platform === 'win32'
const TIMEOUT = { timeout: 30_000 }
const ECHO = 'process.stdout.write(JSON.stringify(process.argv.slice(2)))\n'
/** 不是内部或外部命令, as `cmd.exe` writes it on a Chinese Windows. */
const GBK_NOT_A_COMMAND = Buffer.from('b2bbcac7c4dab2bfbbf2cde2b2bfc3fcc1ee', 'hex')
/** The start of the file npm writes for a globally installed program. */
const NPM_SHIM = [
  '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '',
  'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"',
  '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
  '',
].join('\r\n')

describe.skipIf(!windows)('a .cmd command-line agent on real Windows (skipped: needs cmd.exe)', () => {
  const ctx = new Context()
  let fiber: { dispose(): Promise<void> } | undefined

  beforeAll(async () => { fiber = await ctx.plugin(LocalSubprocessRuntime) })
  afterAll(async () => { await fiber?.dispose() })

  async function folder(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'orsus 子代理 '))
    onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
    const bin = join(root, 'npm global 目录')
    await mkdir(bin)
    return bin
  }

  /** Start through the product's process runner and collect what the program wrote and how it ended. */
  async function run(argv: readonly string[], env: Record<string, string> = {}) {
    const child = ctx.subprocess.spawn({
      argv: [...argv], cwd: tmpdir(), env, graceMs: 2000, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    })
    let stdout = ''
    const tail = createOutputTail()
    child.stdout!.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr!.on('data', (chunk: Buffer) => { tail.push(chunk) })
    child.stdin!.end()
    const closed = Promise.all([child.stdout!, child.stderr!].map(stream => new Promise<void>((resolve) => { stream.once('close', resolve) })))
    const outcome = await child.done
    await closed
    return { outcome, stdout, output: tail.text() }
  }

  const at = (bin: string): HarnessPlatform => ({
    platform: 'win32', home: join(bin, 'no home'),
    env: { ...process.env, PATH: `"${bin}";${process.env['PATH'] ?? ''}` },
  })

  it('finds the npm file of Codex and hands every argument to its script unchanged', TIMEOUT, async () => {
    const bin = await folder()
    const script = join(bin, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    await mkdir(join(script, '..'), { recursive: true })
    await writeFile(script, ECHO)
    await writeFile(join(bin, 'codex.cmd'), NPM_SHIM)
    // npm also writes a shell script without extension, which Windows cannot start.
    await writeFile(join(bin, 'codex'), '#!/bin/sh\n')

    const env = { PATH: `"${bin}"`, PATHEXT: '.COM;.EXE;.BAT;.CMD' }
    const found = resolveExecutableOnPath('codex', env)
    expect(found?.toLowerCase()).toBe(join(bin, 'codex.cmd').toLowerCase())
    const server = await run(codexAppServerArgv(env))
    expect(server.outcome.exitCode, server.output).toBe(0)
    expect(JSON.parse(server.stdout)).toEqual(['app-server', '--stdio'])

    const hostile = ['a "quoted" word', '100%', '%PATH%', 'x & y', 'a&b|c<d>e^f', '中文 参数', 'ends with \\', '"', '']
    const echoed = await run(hostArgv(found!, hostile, at(bin)))
    expect(echoed.outcome.exitCode, echoed.output).toBe(0)
    expect(JSON.parse(echoed.stdout)).toEqual(hostile)
  })

  it('starts any other batch file through cmd.exe and refuses what cmd.exe would read as syntax', TIMEOUT, async () => {
    const bin = await folder()
    const script = join(bin, 'echo 参数.js')
    await writeFile(script, ECHO)
    const batch = join(bin, 'agent tool.cmd')
    await writeFile(batch, '@"%ORSUS_TEST_NODE%" "%ORSUS_TEST_ECHO%" %*\r\n')
    const env = { ORSUS_TEST_NODE: process.execPath, ORSUS_TEST_ECHO: script }
    const safe = ['a & b', '中文 目录', 'plain', 'x (1) | y > z', '--flag=value']
    const echoed = await run(hostArgv(batch, safe, at(bin)), env)
    expect(echoed.outcome.exitCode, echoed.output).toBe(0)
    expect(JSON.parse(echoed.stdout)).toEqual(safe)
    for (const argument of ['say "hi"', '100%', 'a&b', 'a^b']) {
      expect(() => hostArgv(batch, [argument], at(bin)), argument).toThrow('batch file')
    }
  })

  it('reads GBK error text and the exit status, and recognises "not installed"', TIMEOUT, async () => {
    const bin = await folder()
    const chinese = join(bin, 'chinese.cmd')
    await writeFile(chinese, Buffer.concat([
      Buffer.from('@chcp 936 >nul\r\n@chcp\r\n@echo '), GBK_NOT_A_COMMAND, Buffer.from(' 1>&2\r\n@exit /b 3\r\n'),
    ]))
    const said = await run(hostArgv(chinese, [], at(bin)))
    expect(said.stdout).toContain('936')
    expect(said.outcome.exitCode).toBe(3)
    expect(said.output).toBe('不是内部或外部命令')
    expect(classifyStartFailure({ outcome: said.outcome, output: said.output })).toEqual({ category: 'not-installed' })
    // The status alone says only that the program ended.
    expect(classifyStartFailure({ outcome: said.outcome, output: '' })).toEqual({ category: 'process-exit' })

    // What cmd.exe itself answers for a program that a batch file names and that is not there.
    const missing = join(bin, 'missing.cmd')
    await writeFile(missing, '@orsus-no-such-program\r\n@exit /b %errorlevel%\r\n')
    const answered = await run(hostArgv(missing, [], at(bin)))
    console.log('[windows-real] cmd.exe for a missing program', JSON.stringify({ exit: answered.outcome.exitCode, output: answered.output }))
    expect(answered.outcome.exitCode).toBe(9009)
    expect(answered.output).not.toBe('')
    expect(classifyStartFailure({ outcome: answered.outcome, output: answered.output })).toEqual({ category: 'not-installed' })
  })

  it('names a program that does not exist at all as not installed', TIMEOUT, async () => {
    expect(resolveExecutableOnPath('orsus-no-such-program')).toBeUndefined()
    let error: unknown
    try {
      await run(['orsus-no-such-program', '--version'])
    } catch (failure) {
      error = failure
    }
    expect(error).toBeDefined()
    expect(classifyStartFailure({ error })).toEqual({ category: 'not-installed', code: 'ENOENT' })
  })
})
