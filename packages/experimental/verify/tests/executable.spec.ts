import { afterEach, describe, expect, it } from 'vitest'
import { VerifyError } from '../src/index.ts'
import { bootVerify, callOptions, finished, rejectedCode, type BootedVerify } from './support/harness.ts'

let booted: BootedVerify | undefined

afterEach(async () => {
  await booted?.dispose()
  booted = undefined
})

describe('executable verifier', () => {
  it('accepts a command that exits with the expected code and runs it in the call directory', async () => {
    booted = await bootVerify()
    booted.process.next(finished('3 passed'))
    const result = await booted.verifiers.verifyDetailed('executable', { argv: ['pytest', '-q'], stdin: 'input' }, callOptions({ cwd: '/work/project' }))

    expect(result).toMatchObject({ status: 'supported', findings: [] })
    expect(booted.process.requests[0]).toMatchObject({ argv: ['pytest', '-q'], cwd: '/work/project', stdin: 'input', timeoutMs: 600_000 })
  })

  it('rejects a failing command and reports the exit code', async () => {
    booted = await bootVerify()
    booted.process.next(finished('', { exitCode: 1, stderr: '1 failed' }))
    const result = await booted.verifiers.verifyDetailed('executable', { argv: ['pytest'] }, callOptions())
    expect(result.status).toBe('contradicted')
    expect(result.findings[0]).toMatchObject({ code: 'EXIT_CODE', message: 'the command exited with code 1, expected 0' })
  })

  it('accepts a nonzero exit code that the artifact expects', async () => {
    booted = await bootVerify()
    booted.process.next(finished('', { exitCode: 3 }))
    const result = await booted.verifiers.verifyDetailed('executable', { argv: ['probe'], expectExitCode: 3 }, callOptions())
    expect(result.status).toBe('supported')
  })

  it('reports a command ended by a signal', async () => {
    booted = await bootVerify()
    booted.process.next(finished('', { exitCode: null }))
    const result = await booted.verifiers.verifyDetailed('executable', { argv: ['probe'] }, callOptions())
    expect(result.findings[0]?.message).toBe('the command was ended by a signal, expected 0')
  })

  it('leaves a timed-out command unverified and never exceeds the configured timeout', async () => {
    booted = await bootVerify({ config: { processTimeoutMs: 1000 } })
    booted.process.next(finished('', { timedOut: true, exitCode: null })).next(finished('ok'))
    const timedOut = await booted.verifiers.verifyDetailed('executable', { argv: ['sleep'], timeoutMs: 5000 }, callOptions({ claim: 'Slow.' }))
    expect(timedOut.status).toBe('unverified')
    expect(timedOut.findings[0]).toMatchObject({ code: 'TIMEOUT', message: 'the command did not finish within 1000 ms' })
    expect(booted.process.requests[0]?.timeoutMs).toBe(1000)

    await booted.verifiers.verify('executable', { argv: ['fast'], timeoutMs: 200 }, callOptions({ claim: 'Fast.' }))
    expect(booted.process.requests[1]?.timeoutMs).toBe(200)
  })

  it('labels the source with a sanitized program name, never a path', async () => {
    booted = await bootVerify()
    booted.process.next(finished('ok'))
    const claimId = await booted.verifiers.verify('executable', { argv: ['/opt/my tools/run it.sh'] }, callOptions())
    const [link] = booted.ctx.evidence.linksOf(claimId)
    expect(booted.ctx.evidence.getSource(link!.sourceId)?.locator).toBe('process/run_it.sh')
  })

  it('surfaces a missing program as an error, not a verdict', async () => {
    booted = await bootVerify()
    booted.process.next(new VerifyError('program "nope" is not available in the environment', 'VERIFY_TOOL_UNAVAILABLE'))
    expect(await rejectedCode(booted.verifiers.verify('executable', { argv: ['nope'] }, callOptions()))).toBe('VERIFY_TOOL_UNAVAILABLE')
    expect(booted.ctx.evidence.listClaims()).toEqual([])
  })

  it.each([
    ['an empty argv', { argv: [] }],
    ['an empty program', { argv: [''] }],
    ['an unknown field', { argv: ['x'], shell: true }],
    ['a negative exit code', { argv: ['x'], expectExitCode: -1 }],
  ])('rejects %s', async (_name, artifact) => {
    booted = await bootVerify()
    expect(await rejectedCode(booted.verifiers.verify('executable', artifact, callOptions()))).toBe('VERIFY_ARTIFACT_INVALID')
  })
})
