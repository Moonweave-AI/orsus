import { describe, expect, it } from 'vitest'
import { describeEngine, engineLabel, type EngineInfo, type EngineVersion } from '../src/index.ts'

function version(overrides: Partial<EngineVersion> = {}): EngineVersion {
  return { Version: '27.1.0', ApiVersion: '1.46', Components: [{ Name: 'Engine' }], Platform: { Name: 'Docker Engine - Community' }, ...overrides }
}

describe('engine identification', () => {
  it.each([
    ['Docker Engine', version(), {}, 'docker-engine'],
    ['Podman', version({ Components: [{ Name: 'Podman Engine' }], Platform: { Name: 'linux/amd64/fedora-40' } }), {}, 'podman'],
    ['OrbStack', version(), { OperatingSystem: 'OrbStack', Name: 'orbstack' }, 'orbstack'],
    ['Colima', version(), { Name: 'colima' }, 'colima'],
    ['Docker Desktop', version(), { OperatingSystem: 'Docker Desktop' }, 'docker-desktop'],
    ['unknown', version({ Components: [], Platform: undefined }), {}, 'unknown'],
  ] satisfies [string, EngineVersion, EngineInfo, string][])('recognizes %s', (_label, document, info, flavor) => {
    expect(describeEngine(document, info).flavor).toBe(flavor)
  })

  it('reads rootless status from security options or Podman host security', () => {
    expect(describeEngine(version(), { SecurityOptions: ['name=seccomp,profile=builtin', 'name=rootless'] }).rootless).toBe(true)
    expect(describeEngine(version(), { Host: { Security: { Rootless: true } } }).rootless).toBe(true)
    expect(describeEngine(version(), { Host: { Security: {} } }).rootless).toBe(false)
    expect(describeEngine(version(), {}).rootless).toBe(false)
  })

  it('lists runtimes and renders a probe label', () => {
    const rootless = describeEngine(version({ Version: '5.2.0' }), { Runtimes: { runc: {}, runsc: {} }, SecurityOptions: ['name=rootless'] })
    expect(rootless.runtimes).toEqual(['runc', 'runsc'])
    expect(engineLabel(rootless)).toBe('docker-engine 5.2.0 (rootless)')
    expect(engineLabel(describeEngine(version(), {}))).toBe('docker-engine 27.1.0')
    expect(describeEngine(version(), {})).toMatchObject({ apiVersion: '1.46', runtimes: [] })
  })
})
