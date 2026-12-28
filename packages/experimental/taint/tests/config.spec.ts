/** Validation and defaults of the taint settings. */

import { describe, expect, it } from 'vitest'
import { Config, SINK_CLASSES, TaintConfigInvalid, type ConfigInput } from '../src/index.ts'
import { resolveTaintSpec } from '../src/config.ts'

const resolve = (input: ConfigInput = {}) => resolveTaintSpec(Config(input))

describe('resolveTaintSpec', () => {
  it('gives every sink class a policy and refuses the two widening classes by default', () => {
    const spec = resolve()
    expect(Object.keys(spec.sinks).toSorted()).toEqual([...SINK_CLASSES].toSorted())
    expect(spec.sinks['egress-widen']).toBe('approve')
    expect(spec.sinks['environment-widen']).toBe('approve')
    expect(spec.sinks['external-send']).toBe('approve')
    expect(spec.mcpSink).toBe('external-send')
    expect(spec.signalEgress).toBe(true)
  })

  it('keeps a configured policy for one class and defaults the others', () => {
    const spec = resolve({ sinks: { 'external-send': 'allow' } })
    expect(spec.sinks['external-send']).toBe('allow')
    expect(spec.sinks['memory-write']).toBe('approve')
  })

  it('turns the MCP rule off with none and expands * patterns in untrusted tool names', () => {
    const spec = resolve({ mcpSink: 'none', untrustedTools: ['browser_*', 'a.b'] })
    expect(spec.mcpSink).toBeUndefined()
    expect(spec.untrustedTools.map(pattern => pattern.test('browser_click'))).toEqual([true, false])
    expect(spec.untrustedTools[1]?.test('axb')).toBe(false)
  })

  it('normalizes trusted file roots', () => {
    expect(resolve({ trustedFileRoots: ['/srv/docs/../docs/'] }).trustedFileRoots).toEqual(['/srv/docs'])
  })

  it.each<[string, ConfigInput, string]>([
    ['a relative trusted root', { trustedFileRoots: ['docs'] }, 'trustedFileRoots'],
    ['an empty path argument list', { pathArguments: [] }, 'pathArguments'],
    ['a path argument with a space', { pathArguments: ['file path'] }, 'pathArguments'],
    ['a tool name with a slash', { fileReadTools: ['a/b'] }, 'fileReadTools'],
    ['a pattern with a bracket', { untrustedTools: ['a[b]'] }, 'untrustedTools'],
    ['a wildcard in routineTools', { routineTools: ['canti_*_query'] }, 'routineTools'],
    ['a rule with an argument but no values', { sinkTools: [{ tool: 't', sink: 'external-send', argument: 'a' }] }, 'sinkTools[0]'],
    ['a rule with values but no argument', { sinkTools: [{ tool: 't', sink: 'external-send', values: ['x'] }] }, 'sinkTools[0]'],
    ['a rule with a bad tool name', { sinkTools: [{ tool: 'a b', sink: 'external-send' }] }, 'sinkTools[0].tool'],
  ])('rejects %s at load', (_label, input, field) => {
    expect(() => resolve(input)).toThrow(expect.objectContaining({ field, code: 'config-invalid' }) as Error)
    expect(() => resolve(input)).toThrow(TaintConfigInvalid)
  })

  it('rejects an approval argument limit that is too small', () => {
    expect(() => resolveTaintSpec(Object.assign(Config({}), { maxApprovalArgumentChars: 15 }))).toThrow(TaintConfigInvalid)
    expect(() => resolveTaintSpec(Object.assign(Config({}), { maxApprovalArgumentChars: 20.5 }))).toThrow(TaintConfigInvalid)
  })

  it('rejects a tracked-file limit that is not a positive integer', () => {
    expect(() => resolveTaintSpec(Object.assign(Config({}), { maxTrackedFiles: 0 }))).toThrow(TaintConfigInvalid)
    expect(() => resolveTaintSpec(Object.assign(Config({}), { maxTrackedFiles: 1.5 }))).toThrow(TaintConfigInvalid)
  })
})
