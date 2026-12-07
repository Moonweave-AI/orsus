import { describe, expect, it } from 'vitest'
import type { EnvironmentLease } from '@moonweaveai/cantilune-experimental-environment'
import { readEnvironmentFile, resolveDeclared } from '../src/artifacts.ts'
import { BenchError } from '../src/index.ts'
import { fakeHelper } from './helper.ts'

function remoteLease(connection: ReturnType<typeof fakeHelper>): EnvironmentLease {
  const lease: Partial<EnvironmentLease> = { requireConnection: () => ({ kind: 'remote-helper', transport: 'exec-stdio', connection, close: () => Promise.resolve() }) }
  return lease as EnvironmentLease
}

const signal = new AbortController().signal

describe('environment artifacts', () => {
  it('reads a regular file and reports a missing path as absent', async () => {
    const lease = remoteLease(fakeHelper({}, { '/workspace/out.txt': 'result' }))
    expect(Buffer.from(await readEnvironmentFile(lease, '/workspace/out.txt', 100, signal) ?? []).toString()).toBe('result')
    expect(await readEnvironmentFile(lease, '/workspace/none.txt', 100, signal)).toBeUndefined()
  })

  it('refuses a directory, an oversized file, and a failing helper with BENCH_ARTIFACT_FAILED', async () => {
    const helper = fakeHelper({}, { '/workspace/out.txt': 'result' })
    const lease = remoteLease(helper)
    await expect(readEnvironmentFile(lease, '/workspace', 100, signal)).rejects.toMatchObject({ code: 'BENCH_ARTIFACT_FAILED' })
    await expect(readEnvironmentFile(lease, '/workspace/out.txt', 3, signal)).rejects.toMatchObject({ code: 'BENCH_ARTIFACT_FAILED' })
    const broken = remoteLease({ ...helper, request: () => Promise.reject(new Error('helper down')) })
    const error = await readEnvironmentFile(broken, '/workspace/out.txt', 100, signal).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(BenchError)
    expect(error).toMatchObject({ code: 'BENCH_ARTIFACT_FAILED', message: 'Declared artifact /workspace/out.txt could not be read.' })
  })

  it('reads nothing from the Host world', async () => {
    const lease: Partial<EnvironmentLease> = { requireConnection: () => ({ kind: 'host', isolation: 'same-world', providers: { fs: undefined, subprocess: undefined, sandbox: undefined }, close: () => Promise.resolve() }) }
    await expect(readEnvironmentFile(lease as EnvironmentLease, '/workspace/a', 1, signal)).rejects.toMatchObject({ code: 'BENCH_ARTIFACT_FAILED' })
  })

  it('resolves a declared path against the workspace', () => {
    expect(resolveDeclared('/workspace', 'out/a.txt')).toBe('/workspace/out/a.txt')
    expect(resolveDeclared('/workspace', '/tmp/a.txt')).toBe('/tmp/a.txt')
  })
})
