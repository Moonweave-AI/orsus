/** Execution locations are compared by device, or by device and display text. */
import { describe, expect, it } from 'vitest'
import { sameLocation, sameLocationDevice, workingDirectoryNotice, type ComparableLocation } from '../src/index.ts'

const HOST: ComparableLocation = { kind: 'host' }
const GPU: ComparableLocation = { kind: 'ssh', profileId: 'gpu-1', hostLabel: 'gpu-box' }
const VM: ComparableLocation = { kind: 'environment', environmentId: 'env-1', label: 'Research' }

describe('execution locations', () => {
  it.each([
    ['this computer twice', HOST, { kind: 'host' }, true, true],
    ['the same SSH profile and name', GPU, { ...GPU }, true, true],
    ['the same SSH profile under another name', GPU, { kind: 'ssh', profileId: 'gpu-1', hostLabel: 'renamed' }, true, false],
    ['another SSH profile under the same name', GPU, { kind: 'ssh', profileId: 'gpu-2', hostLabel: 'gpu-box' }, false, false],
    ['the same agent computer and name', VM, { ...VM }, true, true],
    ['the same agent computer without its name', VM, { kind: 'environment', environmentId: 'env-1' }, true, false],
    ['another agent computer', VM, { kind: 'environment', environmentId: 'env-2', label: 'Research' }, false, false],
    ['this computer and an SSH host', HOST, GPU, false, false],
    ['an SSH host and an agent computer', GPU, VM, false, false],
    ['an agent computer and this computer', VM, HOST, false, false],
  ] as const)('compares %s', (_case, left, right, device, exact) => {
    expect(sameLocationDevice(left, right)).toBe(device)
    expect(sameLocation(left, right)).toBe(exact)
  })

  it('treats a location kind it does not know as no device', () => {
    const later = { kind: 'later' }
    expect(sameLocationDevice(later as never, later as never)).toBe(false)
  })

  it('reports a chosen and a recovered working directory', () => {
    expect(workingDirectoryNotice('/a "b"', '/c', false)).toBe('The working directory changed from "/a \\"b\\"" to "/c".')
    expect(workingDirectoryNotice('/a', '/c', true)).toBe('The working directory "/a" is unavailable. The working directory is now "/c".')
  })
})
