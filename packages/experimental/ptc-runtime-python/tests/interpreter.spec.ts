import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import * as rootExports from '../src/index.ts'
import type { Config, PythonInterpreterUnavailableReason } from '../src/index.ts'
import { PythonPtcRuntime } from '../src/index.ts'
import { MANAGED_PYTHON_VERSION, PythonInterpreterUnavailableError, resolveManagedPython, runUvFind } from '../src/interpreter.ts'
import type { UvFindOutcome } from '../src/interpreter.ts'
import { createRuntimeContext } from './setup.ts'

function runnerOf(outcome: UvFindOutcome): (version: string) => UvFindOutcome {
  return () => outcome
}

function failureOf(outcome: UvFindOutcome): PythonInterpreterUnavailableError {
  try {
    resolveManagedPython(runnerOf(outcome))
  } catch (error: unknown) {
    if (error instanceof PythonInterpreterUnavailableError) return error
    throw error
  }
  throw new Error('expected resolveManagedPython to throw')
}

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  onTestFinished(async () => { await rm(dir, { recursive: true, force: true }) })
  return dir
}

async function writeExecutable(dir: string, name: string, script: string): Promise<string> {
  const file = join(dir, name)
  await writeFile(file, script, { mode: 0o755 })
  await chmod(file, 0o755)
  return file
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('resolveManagedPython', () => {
  it('asks uv for 3.12 and returns the reported absolute path', () => {
    const asked: string[] = []
    const path = resolveManagedPython((version) => {
      asked.push(version)
      return { kind: 'exited', status: 0, stdout: '/home/u/.local/share/uv/python/cpython-3.12/bin/python3.12\n', stderr: '' }
    })
    expect(asked).toEqual([MANAGED_PYTHON_VERSION])
    expect(path).toBe('/home/u/.local/share/uv/python/cpython-3.12/bin/python3.12')
  })

  it('reports uv-missing and names the install command when uv is not on PATH', () => {
    const error = failureOf({ kind: 'spawn-failed', code: 'ENOENT', message: 'spawn uv ENOENT' })
    expect(error.reason).toBe('uv-missing')
    expect(error.message).toContain('uv python install 3.12')
  })

  it('reports python-not-installed when uv finds no managed 3.12 (with or without stderr)', () => {
    const withStderr = failureOf({ kind: 'exited', status: 2, stdout: '', stderr: 'error: No interpreter found for Python 3.12\n' })
    expect(withStderr.reason).toBe('python-not-installed')
    expect(withStderr.message).toContain('uv python install 3.12')

    const silent = failureOf({ kind: 'exited', status: 2, stdout: '', stderr: '' })
    expect(silent.reason).toBe('python-not-installed')
    expect(silent.message).toContain('uv python install 3.12')
  })

  it('reports python-not-installed when uv succeeds with empty output', () => {
    expect(failureOf({ kind: 'exited', status: 0, stdout: '\n', stderr: '' }).reason).toBe('python-not-installed')
  })

  it('rejects a non-absolute path reported by uv as uv-failed', () => {
    for (const candidate of ['./.venv/bin/python3', 'python3']) {
      const error = failureOf({ kind: 'exited', status: 0, stdout: `${candidate}\n`, stderr: '' })
      expect(error.reason).toBe('uv-failed')
      expect(error.message).toContain('non-absolute path')
    }
  })

  it('reports uv-failed with the diagnostic or exit status for other failures and never falls back', () => {
    const withStderr = failureOf({ kind: 'exited', status: 1, stdout: '', stderr: 'boom\n' })
    expect(withStderr.reason).toBe('uv-failed')
    expect(withStderr.message).toContain('boom')

    const withoutStderr = failureOf({ kind: 'exited', status: 1, stdout: '', stderr: '' })
    expect(withoutStderr.reason).toBe('uv-failed')
    expect(withoutStderr.message).toContain('exit status 1')

    expect(failureOf({ kind: 'spawn-failed', code: 'EACCES', message: 'spawn uv EACCES' }).reason).toBe('uv-failed')
  })
})

describe('runUvFind', () => {
  it('restricts uv to managed installations in a neutral cwd with virtualenv and uv overrides stripped', async () => {
    const binDir = await makeTempDir('orsus-uv-stub-')
    const outDir = await makeTempDir('orsus-uv-capture-')
    const captureFile = join(outDir, 'capture.txt')
    await writeExecutable(binDir, 'uv', [
      '#!/bin/sh',
      '{',
      '  printf "PWD=%s\\n" "$(pwd -P)"',
      '  printf "ARGS=%s\\n" "$*"',
      '  for k in VIRTUAL_ENV CONDA_PREFIX UV_PYTHON UV_PYTHON_PREFERENCE UV_SYSTEM_PYTHON UV_MANAGED_PYTHON UV_NO_MANAGED_PYTHON UV_PYTHON_DOWNLOADS UV_CONFIG_FILE UV_PROJECT UV_WORKING_DIR; do',
      '    eval "v=\\${$k-__UNSET__}"',
      '    printf "%s=%s\\n" "$k" "$v"',
      '  done',
      `} > ${JSON.stringify(captureFile)}`,
      'printf "/managed/cpython-3.12/bin/python3.12\\n"',
    ].join('\n'))

    vi.stubEnv('PATH', `${binDir}:/usr/bin:/bin`)
    for (const key of [
      'VIRTUAL_ENV', 'CONDA_PREFIX', 'UV_PYTHON', 'UV_PYTHON_PREFERENCE',
      'UV_SYSTEM_PYTHON', 'UV_MANAGED_PYTHON', 'UV_NO_MANAGED_PYTHON',
      'UV_PYTHON_DOWNLOADS', 'UV_CONFIG_FILE', 'UV_PROJECT', 'UV_WORKING_DIR',
    ]) {
      vi.stubEnv(key, 'poisoned-value')
    }

    const outcome = runUvFind('3.12')
    expect(outcome).toEqual({
      kind: 'exited',
      status: 0,
      stdout: '/managed/cpython-3.12/bin/python3.12\n',
      stderr: '',
    })

    const { readFile } = await import('node:fs/promises')
    const captured = Object.fromEntries(
      (await readFile(captureFile, 'utf8')).trim().split('\n').map((line) => {
        const idx = line.indexOf('=')
        return [line.slice(0, idx), line.slice(idx + 1)]
      }),
    )
    expect(captured['PWD']).toBe('/')
    expect(captured['ARGS']).toBe('python find --system --managed-python --no-project --no-config --no-python-downloads 3.12')
    for (const key of [
      'VIRTUAL_ENV', 'CONDA_PREFIX', 'UV_PYTHON', 'UV_PYTHON_PREFERENCE',
      'UV_SYSTEM_PYTHON', 'UV_MANAGED_PYTHON', 'UV_NO_MANAGED_PYTHON',
      'UV_PYTHON_DOWNLOADS', 'UV_CONFIG_FILE', 'UV_PROJECT', 'UV_WORKING_DIR',
    ]) {
      expect(captured[key]).toBe('__UNSET__')
    }
  })

  it('captures non-zero exit status with and without stderr', async () => {
    const binDir = await makeTempDir('orsus-uv-fail-')
    await writeExecutable(binDir, 'uv', '#!/bin/sh\necho "no managed 3.12" >&2\nexit 2\n')
    vi.stubEnv('PATH', `${binDir}:/usr/bin:/bin`)

    expect(runUvFind('3.12')).toEqual({
      kind: 'exited',
      status: 2,
      stdout: '',
      stderr: 'no managed 3.12\n',
    })

    await writeExecutable(binDir, 'uv', '#!/bin/sh\nexit 1\n')
    expect(runUvFind('3.12')).toEqual({
      kind: 'exited',
      status: 1,
      stdout: '',
      stderr: '',
    })
  })

  it('reports ENOENT as spawn-failed when uv is absent from PATH', async () => {
    const emptyDir = await makeTempDir('orsus-uv-empty-')
    vi.stubEnv('PATH', emptyDir)

    const outcome = runUvFind('3.12')
    expect(outcome.kind).toBe('spawn-failed')
    if (outcome.kind === 'spawn-failed') {
      expect(outcome.code).toBe('ENOENT')
    }
  })

  it('reports a uv executable that cannot start as spawn-failed', async () => {
    const binDir = await makeTempDir('orsus-uv-unstartable-')
    await writeExecutable(binDir, 'uv', '#!/nonexistent/orsus-interpreter\n')
    vi.stubEnv('PATH', `${binDir}:/usr/bin:/bin`)

    expect(runUvFind('3.12')).toMatchObject({ kind: 'spawn-failed', code: 'ENOENT' })
  })

  it('ignores empty and relative PATH entries when locating uv', async () => {
    const binDir = await makeTempDir('orsus-uv-rel-path-')
    await writeExecutable(binDir, 'uv', '#!/bin/sh\nprintf "/hijacked/python3\\n"\n')
    const relDir = relative(process.cwd(), binDir)
    vi.stubEnv('PATH', `::.:${relDir}:`)

    const outcome = runUvFind('3.12')
    expect(outcome.kind).toBe('spawn-failed')
    if (outcome.kind === 'spawn-failed') {
      expect(outcome.code).toBe('ENOENT')
    }
    expect(() => resolveManagedPython()).toThrow(PythonInterpreterUnavailableError)
  })
})

describe('PythonPtcRuntime — managed interpreter load validation', () => {
  it('exports PythonInterpreterUnavailableError and its reason type without leaking internal helpers', () => {
    const reason: PythonInterpreterUnavailableReason = 'uv-missing'
    const error = new rootExports.PythonInterpreterUnavailableError(reason, 'missing')
    expect(error).toBeInstanceOf(PythonInterpreterUnavailableError)
    expect('MANAGED_PYTHON_VERSION' in rootExports).toBe(false)
    expect('resolveManagedPython' in rootExports).toBe(false)
  })

  it('rejects plugin load with PythonInterpreterUnavailableError and does not register ptcRuntime when uv is missing', async () => {
    const emptyDir = await makeTempDir('orsus-no-uv-')
    vi.stubEnv('PATH', emptyDir)
    const ctx = await createRuntimeContext()
    await expect(ctx.plugin(PythonPtcRuntime)).rejects.toSatisfy(
      (error: unknown) => error instanceof PythonInterpreterUnavailableError && error.reason === 'uv-missing',
    )
    expect(ctx.get('ptcRuntime')).toBeUndefined()
  })

  it('rejects plugin load before probing when uv reports a non-executable or non-regular path', async () => {
    const binDir = await makeTempDir('orsus-uv-bad-path-')
    const targetDir = await makeTempDir('orsus-uv-bad-target-')
    const directoryPath = join(targetDir, 'not-a-file')
    await mkdir(directoryPath)
    const nonExecFile = join(targetDir, 'not-executable')
    await writeFile(nonExecFile, '#!/bin/sh\necho "cpython 3 12 0"\n', { mode: 0o644 })

    vi.stubEnv('PATH', `${binDir}:/usr/bin:/bin`)
    for (const candidate of [join(targetDir, 'missing-python'), directoryPath, nonExecFile, './relative-python']) {
      await writeExecutable(binDir, 'uv', `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(candidate)}\n`)
      const ctx = await createRuntimeContext()
      await expect(ctx.plugin(PythonPtcRuntime)).rejects.toSatisfy(
        (error: unknown) => error instanceof PythonInterpreterUnavailableError && error.reason === 'uv-failed',
      )
      expect(ctx.get('ptcRuntime')).toBeUndefined()
    }
  })

  it('treats null pythonBin (empty YAML scalar) as omitted instead of crashing on null.includes', async () => {
    const binDir = await makeTempDir('orsus-uv-null-cfg-')
    const fakePython = await writeExecutable(binDir, 'fake-cpython', '#!/bin/sh\necho "cpython 3 12 0"\n')
    await writeExecutable(binDir, 'uv', `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(fakePython)}\n`)
    vi.stubEnv('PATH', `${binDir}:/usr/bin:/bin`)

    // Schemastery preserves `null` on optional string fields when `pythonBin:` is empty in YAML.
    const nullConfig: Config = JSON.parse('{"pythonBin":null}') as Config
    const ctx = await createRuntimeContext()
    const fiber = await ctx.plugin(PythonPtcRuntime, nullConfig)
    expect(ctx.get('ptcRuntime')).toBeDefined()
    await fiber.dispose()

    // With uv absent, null pythonBin fails with PythonInterpreterUnavailableError rather than TypeError.
    const emptyDir = await makeTempDir('orsus-uv-null-missing-')
    vi.stubEnv('PATH', emptyDir)
    const missingCtx = await createRuntimeContext()
    await expect(missingCtx.plugin(PythonPtcRuntime, nullConfig)).rejects.toSatisfy(
      (error: unknown) => error instanceof PythonInterpreterUnavailableError && error.reason === 'uv-missing',
    )
    expect(missingCtx.get('ptcRuntime')).toBeUndefined()
  })

  it('boots when TMPDIR points at a non-directory or missing path', async () => {
    const binDir = await makeTempDir('orsus-uv-unusable-tmp-')
    const fakePython = await writeExecutable(binDir, 'fake-cpython', '#!/bin/sh\necho "cpython 3 12 0"\n')
    await writeExecutable(binDir, 'uv', `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(fakePython)}\n`)
    const filePath = join(binDir, 'not-a-dir')
    await writeFile(filePath, '')
    vi.stubEnv('PATH', `${binDir}:/usr/bin:/bin`)

    for (const badTmp of [filePath, join(binDir, 'missing-dir')]) {
      vi.stubEnv('TMPDIR', badTmp)
      const ctx = await createRuntimeContext()
      const fiber = await ctx.plugin(PythonPtcRuntime)
      expect(ctx.get('ptcRuntime')).toBeDefined()
      await fiber.dispose()
    }
  })

  it('rejects empty and NUL-containing pythonBin strings at load', async () => {
    const ctx = await createRuntimeContext()
    await expect(ctx.plugin(PythonPtcRuntime, { pythonBin: '' })).rejects.toThrow(/non-empty path without NUL bytes/)
    await expect(ctx.plugin(PythonPtcRuntime, { pythonBin: 'py\0thon3' })).rejects.toThrow(/non-empty path without NUL bytes/)
  })
})
