import { describe, expect, it } from 'vitest'
import { runErrorAnnotations } from './github-run-errors.ts'

type Module = Parameters<typeof runErrorAnnotations>[0][number]

/** A test file with the given failed tests and file errors. */
const file = (relativeModuleId: string, failed: readonly string[], errors: readonly string[] = [], state = 'passed'): Module => ({
  relativeModuleId,
  state: () => state,
  children: { allTests: (state?: string) => (state === 'failed' ? failed : []).map(fullName => ({ fullName })) },
  errors: () => errors.map(message => ({ message, name: 'Error' })),
} as never)

describe('annotations of a GitHub test run', () => {
  it('writes nothing for a run without failures', () => {
    expect(runErrorAnnotations([file('a.spec.ts', [])], [])).toEqual([])
  })

  it('names every failed test and file in one annotation', () => {
    expect(runErrorAnnotations([
      file('a.spec.ts', ['first > works', 'costs 5%']), file('b.spec.ts', [], ['Cannot find module\nin b']),
    ], [])).toEqual([
      '::error title=Failed tests (3)::a.spec.ts > first > works%0Aa.spec.ts > costs 5%25%0Ab.spec.ts: Cannot find module',
    ])
  })

  it('names the cause and the file of a worker that stopped', () => {
    expect(runErrorAnnotations([file('a.spec.ts', []), file('d.spec.ts', [], [], 'queued')], [
      { name: 'Error', message: '[vitest-pool]: Worker forks emitted error.', cause: { name: 'Error', message: 'Worker exited unexpectedly' } },
    ])).toEqual([
      '::error title=Error outside a test::Error: [vitest-pool]: Worker forks emitted error.%0Acaused by Error: Worker exited unexpectedly',
      '::error title=Files without a result (1)::d.spec.ts',
    ])
  })

  it('shows an error that belongs to no test and has no source position', () => {
    expect(runErrorAnnotations([], [
      { name: 'Error', message: 'Worker exited unexpectedly', stack: 'Error: Worker exited unexpectedly\n    at pool.js:1:2', VITEST_TEST_PATH: 'c.spec.ts' },
    ])).toEqual([
      '::error title=Error outside a test::Error: Worker exited unexpectedly%0Awhile running c.spec.ts%0A    at pool.js:1:2',
    ])
  })
})
