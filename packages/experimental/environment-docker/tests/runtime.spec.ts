import { describe, expect, it } from 'vitest'
import {
  classifyRuntimeKind,
  CONTAINER_RUNTIME_KINDS,
  describeEngine,
  engineLabel,
  inferKindFromSocketPath,
  normalizeContainerArch,
  runtimeDisplayName,
  type ContainerRuntimeKind,
  type EngineInfo,
  type EngineVersion,
} from '../src/index.ts'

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

  it('reads rootless status, architecture, security options, and capacity metadata', () => {
    expect(describeEngine(version(), { SecurityOptions: ['name=seccomp,profile=builtin', 'name=rootless'] }).rootless).toBe(true)
    expect(describeEngine(version(), { Host: { Security: { Rootless: true } } }).rootless).toBe(true)
    expect(describeEngine(version(), { Host: { Security: {} } }).rootless).toBe(false)
    expect(describeEngine(version(), {}).rootless).toBe(false)

    const described = describeEngine(
      version({ Arch: 'arm64' }),
      {
        OperatingSystem: 'Docker Desktop',
        KernelVersion: '6.6.32-linuxkit',
        Architecture: 'aarch64',
        NCPU: 8,
        MemTotal: 16 * 1024 * 1024 * 1024,
        SecurityOptions: ['name=seccomp,profile=builtin'],
      },
    )
    expect(described).toMatchObject({
      arch: 'arm64',
      operatingSystem: 'Docker Desktop',
      kernelVersion: '6.6.32-linuxkit',
      cpus: 8,
      memoryBytes: 16 * 1024 * 1024 * 1024,
      securityOptions: ['name=seccomp,profile=builtin'],
    })
    expect(describeEngine(version(), { Architecture: 'x86_64', NCPU: 0, MemTotal: -1 })).toMatchObject({
      arch: 'amd64',
    })
    expect(describeEngine(version(), { NCPU: 0, MemTotal: -1 }).cpus).toBeUndefined()
    expect(describeEngine(version(), { NCPU: 0, MemTotal: -1 }).memoryBytes).toBeUndefined()
  })

  it('normalizes container architectures and renders display names for all runtime kinds', () => {
    expect(normalizeContainerArch('x86_64')).toBe('amd64')
    expect(normalizeContainerArch('x64')).toBe('amd64')
    expect(normalizeContainerArch('aarch64')).toBe('arm64')
    expect(normalizeContainerArch('riscv64')).toBe('riscv64')
    expect(normalizeContainerArch('  ')).toBeUndefined()
    expect(normalizeContainerArch(undefined)).toBeUndefined()

    for (const kind of CONTAINER_RUNTIME_KINDS) {
      expect(runtimeDisplayName(kind).length).toBeGreaterThan(0)
    }
    expect(runtimeDisplayName('docker-desktop-wsl2')).toBe('Docker Desktop (WSL2)')
    expect(runtimeDisplayName('podman-machine')).toBe('Podman Machine')
    expect(runtimeDisplayName('podman-rootless')).toBe('Podman (rootless)')
  })

  it('infers runtime kind from standard socket paths across platforms', () => {
    expect(inferKindFromSocketPath('\\\\.\\pipe\\dockerDesktopLinuxEngine', 'win32')).toBe('docker-desktop-wsl2')
    expect(inferKindFromSocketPath('\\\\.\\pipe\\docker_engine', 'win32')).toBe('docker-desktop')
    expect(inferKindFromSocketPath('/Users/alice/.docker/run/docker.sock', 'darwin')).toBe('docker-desktop')
    expect(inferKindFromSocketPath('/home/alice/.docker/desktop/docker.sock', 'linux')).toBe('docker-desktop')
    expect(inferKindFromSocketPath('/Users/alice/.orbstack/run/docker.sock', 'darwin')).toBe('orbstack')
    expect(inferKindFromSocketPath('/Users/alice/.colima/default/docker.sock', 'darwin')).toBe('colima')
    expect(inferKindFromSocketPath('/Users/alice/.local/share/containers/podman/machine/podman.sock', 'darwin')).toBe('podman-machine')
    expect(inferKindFromSocketPath('\\\\.\\pipe\\podman-machine-default', 'win32')).toBe('podman-machine')
    expect(inferKindFromSocketPath('/run/user/1000/podman/podman.sock', 'linux')).toBe('podman-rootless')
    expect(inferKindFromSocketPath('/var/run/podman/podman.sock', 'darwin')).toBe('podman-machine')
    expect(inferKindFromSocketPath('/var/run/docker.sock', 'linux')).toBe('docker-engine')
    expect(inferKindFromSocketPath('/var/run/docker.sock', 'darwin')).toBe('custom')
    expect(inferKindFromSocketPath('/srv/custom/engine.sock', 'linux')).toBe('custom')
  })

  it('classifies all runtime kinds from live Engine descriptions, sockets, and platform', () => {
    const cases: readonly [string, EngineVersion, EngineInfo, ContainerRuntimeKind, string, NodeJS.Platform, ContainerRuntimeKind][] = [
      ['Docker Desktop on macOS', version(), { OperatingSystem: 'Docker Desktop' }, 'docker-desktop', '/Users/a/.docker/run/docker.sock', 'darwin', 'docker-desktop'],
      ['Docker Desktop WSL2 by pipe', version(), { OperatingSystem: 'Docker Desktop' }, 'docker-desktop-wsl2', '\\\\.\\pipe\\dockerDesktopLinuxEngine', 'win32', 'docker-desktop-wsl2'],
      ['Docker Desktop WSL2 by kernel', version(), { OperatingSystem: 'Docker Desktop', KernelVersion: '5.15.153.1-microsoft-standard-WSL2' }, 'docker-desktop', '\\\\.\\pipe\\docker_engine', 'win32', 'docker-desktop-wsl2'],
      ['Docker Desktop WSL2 by microsoft kernel without wsl token', version(), { OperatingSystem: 'Docker Desktop', KernelVersion: '5.15.153.1-microsoft-standard' }, 'docker-desktop', '\\\\.\\pipe\\docker_engine', 'win32', 'docker-desktop-wsl2'],
      ['Colima', version(), { Name: 'colima' }, 'colima', '/Users/a/.colima/default/docker.sock', 'darwin', 'colima'],
      ['OrbStack', version(), { OperatingSystem: 'OrbStack' }, 'orbstack', '/Users/a/.orbstack/run/docker.sock', 'darwin', 'orbstack'],
      ['Podman Machine on macOS', version({ Components: [{ Name: 'Podman Engine' }] }), {}, 'podman-machine', '/Users/a/.local/share/containers/podman/machine/podman.sock', 'darwin', 'podman-machine'],
      ['Podman rootless on Linux', version({ Components: [{ Name: 'Podman Engine' }] }), { SecurityOptions: ['name=rootless'] }, 'podman-rootless', '/run/user/1000/podman/podman.sock', 'linux', 'podman-rootless'],
      ['Podman non-custom on Linux', version({ Components: [{ Name: 'Podman Engine' }] }), {}, 'docker-engine', '/var/run/docker.sock', 'linux', 'podman-rootless'],
      ['Podman custom rootful on Linux', version({ Components: [{ Name: 'Podman Engine' }] }), {}, 'custom', '/run/podman/podman.sock', 'linux', 'custom'],
      ['Docker Engine on Linux', version(), { OperatingSystem: 'Ubuntu 24.04' }, 'docker-engine', '/var/run/docker.sock', 'linux', 'docker-engine'],
      ['Docker Engine via Colima slot', version(), {}, 'colima', '/Users/a/.colima/default/docker.sock', 'darwin', 'colima'],
      ['Docker Engine via WSL2 slot', version(), {}, 'docker-desktop-wsl2', '\\\\.\\pipe\\dockerDesktopLinuxEngine', 'win32', 'docker-desktop-wsl2'],
      ['Unknown flavor keeps candidate kind', version({ Components: [], Platform: undefined }), {}, 'custom', '/srv/custom.sock', 'linux', 'custom'],
    ]
    for (const [label, ver, inf, candidate, sock, platform, expected] of cases) {
      expect(classifyRuntimeKind(describeEngine(ver, inf), candidate, sock, platform), label).toBe(expected)
    }
  })

  it('lists runtimes and renders a probe label', () => {
    const rootless = describeEngine(version({ Version: '5.2.0' }), { Runtimes: { runc: {}, runsc: {} }, SecurityOptions: ['name=rootless'] })
    expect(rootless.runtimes).toEqual(['runc', 'runsc'])
    expect(engineLabel(rootless)).toBe('docker-engine 5.2.0 (rootless)')
    expect(engineLabel(describeEngine(version(), {}))).toBe('docker-engine 27.1.0')
    expect(describeEngine(version(), {})).toMatchObject({ apiVersion: '1.46', runtimes: [] })
  })
})
