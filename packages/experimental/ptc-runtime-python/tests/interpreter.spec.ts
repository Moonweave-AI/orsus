import { describe, expect, it } from 'vitest'
import { PythonInterpreterUnavailableError, resolveManagedPython } from '../src/interpreter.ts'
import type { UvFindOutcome } from '../src/interpreter.ts'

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

describe('resolveManagedPython', () => {
  it('asks uv for 3.12 and returns the reported path', () => {
    const asked: string[] = []
    const path = resolveManagedPython((version) => {
      asked.push(version)
      return { kind: 'exited', status: 0, stdout: '/home/u/.local/share/uv/python/cpython-3.12/bin/python3.12\n', stderr: '' }
    })
    expect(asked).toEqual(['3.12'])
    expect(path).toBe('/home/u/.local/share/uv/python/cpython-3.12/bin/python3.12')
  })

  it('reports uv-missing and names the install command when uv is not on PATH', () => {
    const error = failureOf({ kind: 'spawn-failed', code: 'ENOENT', message: 'spawn uv ENOENT' })
    expect(error.reason).toBe('uv-missing')
    expect(error.message).toContain('uv python install 3.12')
  })

  it('reports python-not-installed when uv finds no 3.12', () => {
    const error = failureOf({ kind: 'exited', status: 2, stdout: '', stderr: 'error: No interpreter found for Python 3.12\n' })
    expect(error.reason).toBe('python-not-installed')
    expect(error.message).toContain('uv python install 3.12')
  })

  it('reports python-not-installed when uv succeeds with empty output', () => {
    expect(failureOf({ kind: 'exited', status: 0, stdout: '\n', stderr: '' }).reason).toBe('python-not-installed')
  })

  it('reports uv-failed with the diagnostic for other failures and never falls back', () => {
    const exit = failureOf({ kind: 'exited', status: 1, stdout: '', stderr: 'boom\n' })
    expect(exit.reason).toBe('uv-failed')
    expect(exit.message).toContain('boom')
    expect(failureOf({ kind: 'spawn-failed', code: 'EACCES', message: 'spawn uv EACCES' }).reason).toBe('uv-failed')
  })
})
