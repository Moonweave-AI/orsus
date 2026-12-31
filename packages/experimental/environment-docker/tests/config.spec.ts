import { posix } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  Config,
  CONFIG_KEYS,
  DEFAULT_PROBE_ORDER,
  DEFAULT_PROBE_TIMEOUT_MS,
  DEFAULT_SIZE_PRESET_ID,
  DEFAULT_SIZE_PRESETS,
  resolveDockerSpec,
  type ConfigInput,
  type HostFacts,
} from '../src/index.ts'

const HOST: HostFacts = { dockerHost: 'unix:///run/user/1000/docker.sock', homeDir: '/home/orsus', platform: 'linux' }

function resolve(input: ConfigInput = {}, host: HostFacts = HOST) {
  return resolveDockerSpec(Config(input), host)
}

describe('docker provider configuration', () => {
  it('keeps the known-key list equal to the schema', () => {
    expect([...CONFIG_KEYS].sort()).toEqual(Object.keys(Config.dict ?? {}).sort())
  })

  it('prioritizes open rootless engines ahead of optional BYO Docker Desktop in DEFAULT_PROBE_ORDER', () => {
    const firstDesktop = DEFAULT_PROBE_ORDER.indexOf('docker-desktop')
    const firstDesktopWsl2 = DEFAULT_PROBE_ORDER.indexOf('docker-desktop-wsl2')
    expect(DEFAULT_PROBE_ORDER.indexOf('podman-rootless')).toBeLessThan(firstDesktop)
    expect(DEFAULT_PROBE_ORDER.indexOf('podman-machine')).toBeLessThan(firstDesktop)
    expect(DEFAULT_PROBE_ORDER.indexOf('docker-engine')).toBeLessThan(firstDesktop)
    expect(firstDesktop).toBeLessThan(firstDesktopWsl2)
  })

  it('resolves rootless, non-privileged defaults from DOCKER_HOST and the home directory', () => {
    expect(resolve()).toEqual({
      socketPath: '/run/user/1000/docker.sock',
      socketPathSource: 'docker-host-env',
      probeOrder: [...DEFAULT_PROBE_ORDER],
      probeTimeoutMs: DEFAULT_PROBE_TIMEOUT_MS,
      customSockets: [],
      sizePresets: DEFAULT_SIZE_PRESETS,
      defaultSizePreset: DEFAULT_SIZE_PRESET_ID,
      fallbackBridgeNetwork: '',
      apiVersion: '',
      namePrefix: 'orsus',
      networkSubnetRange: '10.213.0.0/16',
      networkSubnetPrefix: 28,
      networkSubnetAttempts: 16,
      dataStreams: 'sockets',
      socketRoot: '/home/orsus/.orsus/environment-sockets',
      socketRootIsDefault: true,
      relayCommand: ['node', '/opt/orsus/egress-relay.mjs'],
      egressTunnelMaxStreams: 64,
      egressTunnelWindowBytes: 65_536,
      egressTunnelRestarts: 3,
      egressTunnelRestartDelayMs: 1000,
      user: '1000:1000',
      workspacePath: '/workspace',
      workspaceVolume: true,
      workspaceVolumePath: '/workspace',
      agentVolumes: true,
      helperPath: '/opt/orsus/helper',
      helperIntegrityPath: '/opt/orsus/helper.sha256',
      bridgeRuntime: 'node',
      streamLingerMs: 3000,
      rootlessDaemon: 'any',
      runtimeClass: '',
      platform: '',
      pull: 'missing',
      gpuDriver: 'nvidia',
      gpuCapabilities: [],
      pidsLimit: 768,
      tmpfs: ['/tmp', '/var/tmp'],
      tmpfsSizeMiB: 256,
      requestTimeoutMs: 30_000,
      connectionIdleMs: 60_000,
      pullTimeoutMs: 600_000,
      wsl: { distribution: 'orsus-computer', source: 'Ubuntu-24.04', setupTimeoutMs: 1_800_000, startTimeoutMs: 60_000, pipePath: expect.stringMatching(/^\\\\\.\\pipe\\orsus-engine-[0-9a-f]{8}$/u) as string },
      computer: {
        imagePinFile: '', cacheDirectory: posix.join('/home/orsus', '.orsus', 'computer', 'images'), downloadAttempts: 5,
        markerFile: posix.join('/home/orsus', '.orsus', 'computer', 'engine-state'),
        linuxSocket: posix.join('/home/orsus', '.orsus', 'computer', 'engine.sock'), startTimeoutMs: 60_000,
      },
      dataStreamsAuto: true,
      stopTimeoutSeconds: 10,
      maxFrameBytes: 4 * 1024 * 1024,
      maxPending: 32,
      leaseMs: 60_000,
    })
  })

  it('accepts a bridge program name, an absolute path, or empty for the helper bridge', () => {
    expect(resolve({ bridgeRuntime: '' }).bridgeRuntime).toBe('')
    expect(resolve({ bridgeRuntime: '/usr/local/bin/node' }).bridgeRuntime).toBe('/usr/local/bin/node')
    expect(resolve({ bridgeRuntime: 'nodejs' }).bridgeRuntime).toBe('nodejs')
  })

  it('selects data streams by Host platform and honors an explicit mode', () => {
    expect(resolve({}, { ...HOST, platform: 'darwin' }).dataStreams).toBe('admin-only')
    expect(resolve({}, { ...HOST, platform: 'win32' }).dataStreams).toBe('admin-only')
    expect(resolve({ dataStreams: 'admin-only' }).dataStreams).toBe('admin-only')
    expect(resolve({ dataStreams: 'sockets' }, { ...HOST, platform: 'darwin' }).dataStreams).toBe('sockets')
  })

  it('resolves and validates Host paths using the Host platform syntax regardless of the runner OS', () => {
    const winHost: HostFacts = { dockerHost: undefined, homeDir: 'C:\\Users\\orsus', platform: 'win32', arch: 'x64' }
    const winSpec = resolve({ socketPath: '', dataStreams: 'admin-only', computerImagePin: 'C:\\Program Files\\Orsus\\computer-image.json' }, winHost)
    expect(winSpec.socketRoot).toBe('C:\\Users\\orsus\\.orsus\\environment-sockets')
    expect(winSpec.computer).toMatchObject({
      imagePinFile: 'C:\\Program Files\\Orsus\\computer-image.json',
      cacheDirectory: 'C:\\Users\\orsus\\.orsus\\computer\\images',
      markerFile: 'C:\\Users\\orsus\\.orsus\\computer\\engine-state',
      linuxSocket: 'C:\\Users\\orsus\\.orsus\\computer\\engine.sock',
    })
    expect(() => resolve({ socketRoot: 'C:\\', dataStreams: 'admin-only' }, winHost)).toThrow('`socketRoot` must not be a filesystem root')
    expect(() => resolve({ socketRoot: 'relative\\sockets', dataStreams: 'admin-only' }, winHost)).toThrow('`socketRoot` must be an absolute path')
  })

  it('negotiates the API version unless one is configured and keeps a configured one', () => {
    expect(resolve().apiVersion).toBe('')
    expect(resolve({ apiVersion: '1.44' }).apiVersion).toBe('1.44')
  })

  it('checks the socket root length only where streams use sockets, with the macOS limit on darwin', () => {
    const long = { socketRoot: `/${'a'.repeat(70)}` }
    expect(resolve({ ...long, dataStreams: 'admin-only' }).socketRoot).toBe(long.socketRoot)
    expect(() => resolve({ socketRoot: `/${'a'.repeat(60)}`, dataStreams: 'sockets' }, { ...HOST, platform: 'darwin' })).toThrow('over the 103-byte')
    expect(resolve({ socketRoot: `/${'a'.repeat(60)}`, dataStreams: 'sockets' }).socketRoot).toHaveLength(61)
  })

  it('accepts Windows named pipes for the Engine socket', () => {
    expect(resolve({ socketPath: '\\\\.\\pipe\\docker_engine' }).socketPath).toBe('\\\\.\\pipe\\docker_engine')
    expect(resolve({ socketPath: 'npipe:////./pipe/docker_engine' }).socketPath).toBe('\\\\.\\pipe\\docker_engine')
    expect(resolve({}, { ...HOST, dockerHost: 'npipe:////./pipe/docker_engine' }).socketPath).toBe('\\\\.\\pipe\\docker_engine')
  })

  it('prefers explicit paths over Host facts and accepts both socket spellings', () => {
    expect(resolve({ socketPath: '/var/run/podman.sock', socketRoot: '/srv/socks' })).toMatchObject({
      socketPath: '/var/run/podman.sock',
      socketRoot: '/srv/socks',
      socketRootIsDefault: false,
    })
    expect(resolve({ socketPath: 'unix:///var/run/docker.sock' }).socketPath).toBe('/var/run/docker.sock')
    expect(resolve({}, { ...HOST, dockerHost: '/var/run/docker.sock' }).socketPath).toBe('/var/run/docker.sock')
  })

  it('allows omitted or auto socketPath for runtime auto-discovery and accepts fallbackBridgeNetwork', () => {
    expect(resolve({}, { ...HOST, dockerHost: undefined })).toMatchObject({ socketPath: '', socketPathSource: 'auto' })
    expect(resolve({}, { ...HOST, dockerHost: '' })).toMatchObject({ socketPath: '', socketPathSource: 'auto' })
    expect(resolve({ socketPath: 'auto' }, HOST)).toMatchObject({ socketPath: '', socketPathSource: 'auto' })
    expect(resolve({ socketPath: '/var/run/docker.sock' }, HOST)).toMatchObject({
      socketPath: '/var/run/docker.sock',
      socketPathSource: 'explicit-config',
    })
    expect(resolve({ fallbackBridgeNetwork: 'bridge' }, HOST).fallbackBridgeNetwork).toBe('bridge')
  })

  it.each([
    ['malformed fallbackBridgeNetwork', { fallbackBridgeNetwork: 'bad network!' }, HOST, '`fallbackBridgeNetwork`'],
    ['TCP DOCKER_HOST', {}, { ...HOST, dockerHost: 'tcp://127.0.0.1:2375' }, 'only Unix sockets and Windows named pipes are supported'],
    ['SSH socketPath', { socketPath: 'ssh://host' }, HOST, 'only Unix sockets and Windows named pipes are supported'],
    ['relative socketPath', { socketPath: 'docker.sock' }, HOST, '`socketPath` must be an absolute path'],
    ['relative socketRoot', { socketRoot: 'socks' }, HOST, '`socketRoot` must be an absolute path'],
    ['sockets on Windows', { dataStreams: 'sockets' }, { ...HOST, platform: 'win32' }, '`dataStreams: sockets` needs a POSIX Host'],
    ['filesystem-root socketRoot', { socketRoot: '/' }, HOST, '`socketRoot` must not be a filesystem root'],
    ['unix:// without a path', { socketPath: 'unix://rel' }, HOST, '`socketPath` must be an absolute path'],
    ['a socketRoot too long for the longest helper socket path', { socketRoot: `/${'a'.repeat(70)}` }, HOST, '`socketRoot`: the socket root is 71 bytes, so helper stream sockets reach 115 bytes, over the 107-byte Unix socket path limit'],
    ['old API', { apiVersion: '1.40' }, HOST, '`apiVersion` must be 1.41 or newer'],
    ['malformed API', { apiVersion: 'v1.41' }, HOST, '`apiVersion` must be 1.41 or newer'],
    ['bad prefix', { namePrefix: 'Bad Prefix' }, HOST, '`namePrefix`'],
    ['root user', { user: '0' }, HOST, '`user` must not be root'],
    ['root user by name', { user: 'root:wheel' }, HOST, '`user` must not be root'],
    ['malformed user', { user: 'a b' }, HOST, '`user` must be a numeric id or name'],
    ['relative workspace', { workspacePath: 'workspace' }, HOST, '`workspacePath` must be an absolute path'],
    ['relative workspace volume path', { workspaceVolumePath: 'workspace' }, HOST, '`workspaceVolumePath` must be an absolute path'],
    ['workspace volume in the helper directory', { workspaceVolumePath: '/run/orsus-helper' }, HOST, '`workspaceVolumePath`'],
    ['workspace at root', { workspacePath: '/' }, HOST, '`workspacePath` must not be the filesystem root'],
    ['empty relay command', { relayCommand: [] }, HOST, '`relayCommand`'],
    ['empty relay command part', { relayCommand: ['node', ''] }, HOST, '`relayCommand`'],
    ['helper in the reserved socket directory', { helperPath: '/run/orsus-helper/helper' }, HOST, '`helperPath`'],
    ['bridge runtime that is neither a program name nor a normalized path', { bridgeRuntime: 'a b' }, HOST, '`bridgeRuntime`'],
    ['no stream linger', { streamLingerMs: 0 }, HOST, '`streamLingerMs`'],
    ['oversized stream linger', { streamLingerMs: 2_147_483_648 }, HOST, '`streamLingerMs`'],
    ['relative integrity path', { helperIntegrityPath: 'sha' }, HOST, '`helperIntegrityPath`'],
    ['bad runtime class', { runtimeClass: '-runsc' }, HOST, '`runtimeClass` must be a plain runtime name'],
    ['bad GPU driver', { gpuDriver: '' }, HOST, '`gpuDriver` must be a plain driver name'],
    ['GPU capability that is not a name', { gpuCapabilities: ['compute,utility'] }, HOST, '`gpuCapabilities` entries must be plain capability names'],
    ['GPU capability gpu', { gpuCapabilities: ['gpu'] }, HOST, '`gpuCapabilities` must not list `gpu`'],
    ['repeated GPU capability', { gpuCapabilities: ['compute', 'compute'] }, HOST, '`gpuCapabilities` repeats a capability'],
    ['relative tmpfs', { tmpfs: ['tmp'] }, HOST, '`tmpfs` must be an absolute path'],
    ['duplicate tmpfs', { tmpfs: ['/tmp', '/tmp'] }, HOST, '`tmpfs` repeats a path'],
    ['tiny pids limit', { pidsLimit: 1 }, HOST, '`pidsLimit` must be an integer from 16'],
    ['zero tmpfs size', { tmpfsSizeMiB: 0 }, HOST, '`tmpfsSizeMiB`'],
    ['zero request timeout', { requestTimeoutMs: 0 }, HOST, '`requestTimeoutMs`'],
    ['oversized pull timeout', { pullTimeoutMs: 2_147_483_648 }, HOST, '`pullTimeoutMs`'],
    ['negative stop timeout', { stopTimeoutSeconds: -1 }, HOST, '`stopTimeoutSeconds`'],
    ['zero frame limit', { maxFrameBytes: 0 }, HOST, '`maxFrameBytes`'],
    ['too many pending', { maxPending: 129 }, HOST, '`maxPending`'],
    ['no tunnel streams', { egressTunnelMaxStreams: 0 }, HOST, '`egressTunnelMaxStreams` must be an integer from 1 to 4096'],
    ['a tunnel window below one frame', { egressTunnelWindowBytes: 16_383 }, HOST, '`egressTunnelWindowBytes` must be an integer from 16384'],
    ['negative tunnel restarts', { egressTunnelRestarts: -1 }, HOST, '`egressTunnelRestarts`'],
    ['no tunnel restart delay', { egressTunnelRestartDelayMs: 0 }, HOST, '`egressTunnelRestartDelayMs`'],
    ['short lease', { leaseMs: 100 }, HOST, '`leaseMs`'],
    ['a subnet range that is not CIDR', { networkSubnetRange: '10.213.0.0' }, HOST, '`networkSubnetRange` must be an IPv4 CIDR block'],
    ['a subnet range with host bits', { networkSubnetRange: '10.213.0.1/16' }, HOST, '`networkSubnetRange` must be an IPv4 CIDR block'],
    ['a subnet range with an impossible octet', { networkSubnetRange: '10.300.0.0/16' }, HOST, '`networkSubnetRange` must be an IPv4 CIDR block'],
    ['a public subnet range', { networkSubnetRange: '8.8.0.0/16' }, HOST, '`networkSubnetRange` must lie inside'],
    ['a subnet range wider than its private block', { networkSubnetRange: '192.0.0.0/8' }, HOST, '`networkSubnetRange` must lie inside'],
    ['a subnet range too small to divide', { networkSubnetRange: '10.0.0.0/30' }, HOST, '`networkSubnetRange` must be /29 or wider'],
    ['a subnet prefix wider than the range', { networkSubnetPrefix: 15 }, HOST, '`networkSubnetPrefix` must be an integer from 16 to 29'],
    ['a subnet prefix too long for a container', { networkSubnetPrefix: 30 }, HOST, '`networkSubnetPrefix`'],
    ['no subnet attempts', { networkSubnetAttempts: 0 }, HOST, '`networkSubnetAttempts`'],
    ['empty probeOrder', { probeOrder: [] }, HOST, '`probeOrder` must list at least one'],
    ['duplicate probeOrder', { probeOrder: ['colima', 'colima'] }, HOST, '`probeOrder` repeats runtime kind'],
    ['zero probeTimeoutMs', { probeTimeoutMs: 0 }, HOST, '`probeTimeoutMs`'],
    ['oversized probeTimeoutMs', { probeTimeoutMs: 2_147_483_648 }, HOST, '`probeTimeoutMs`'],
    ['customSockets without custom in probeOrder', { customSockets: ['/run/custom.sock'] }, HOST, '`customSockets` requires `"custom"` in `probeOrder`'],
    ['empty customSockets entry', { probeOrder: ['custom'], customSockets: [''] }, HOST, '`customSockets` must not be empty'],
    ['relative customSockets entry', { probeOrder: ['custom'], customSockets: ['rel.sock'] }, HOST, '`customSockets` must be an absolute path'],
    ['duplicate customSockets entry', { probeOrder: ['custom'], customSockets: ['unix:///run/a.sock', '/run/a.sock'] }, HOST, '`customSockets` repeats socket'],
    ['too-small preset cpus', { sizePresets: { ...DEFAULT_SIZE_PRESETS, small: { cpus: 0.25, memoryMiB: 4096, diskGiB: 20 } } }, HOST, '`sizePresets.small.cpus`'],
    ['too-small preset memoryMiB', { sizePresets: { ...DEFAULT_SIZE_PRESETS, medium: { cpus: 4, memoryMiB: 128, diskGiB: 40 } } }, HOST, '`sizePresets.medium.memoryMiB`'],
    ['zero preset diskGiB', { sizePresets: { ...DEFAULT_SIZE_PRESETS, large: { cpus: 8, memoryMiB: 16384, diskGiB: 0 } } }, HOST, '`sizePresets.large.diskGiB`'],
  ] satisfies [string, ConfigInput, HostFacts, string][])('fails at load for %s', (_label, input, host, message) => {
    expect(() => resolve(input, host)).toThrow(message)
  })

  it('rejects unknown keys and invalid nested preset or probeOrder values', () => {
    expect(() => resolveDockerSpec(Object.assign(Config({}), { surprise: 1 }), HOST)).toThrow('unknown config key "surprise"')
    expect(() => resolveDockerSpec(Object.assign(Config({}), { probeOrder: ['unknown-runtime'] }), HOST)).toThrow('unsupported runtime kind')
    expect(() => resolveDockerSpec(Object.assign(Config({}), { defaultSizePreset: 'huge' }), HOST)).toThrow('`defaultSizePreset` must be one of')
    expect(() => resolveDockerSpec(Object.assign(Config({}), {
      sizePresets: Object.assign({ ...DEFAULT_SIZE_PRESETS }, { xlarge: { cpus: 16, memoryMiB: 32768, diskGiB: 160 } }),
    }), HOST)).toThrow('unknown config key "sizePresets.xlarge"')
    expect(() => resolveDockerSpec(Object.assign(Config({}), {
      sizePresets: {
        ...DEFAULT_SIZE_PRESETS,
        small: Object.assign({ ...DEFAULT_SIZE_PRESETS.small }, { extra: 1 }),
      },
    }), HOST)).toThrow('unknown config key "sizePresets.small.extra"')
  })

  it('accepts custom probeOrder, customSockets, probeTimeoutMs, and custom sizePresets', () => {
    const spec = resolve({
      probeOrder: ['orbstack', 'colima', 'custom'],
      probeTimeoutMs: 750,
      customSockets: ['unix:///run/custom-docker.sock', 'npipe:////./pipe/custom_engine'],
      defaultSizePreset: 'large',
      sizePresets: {
        small: { cpus: 1, memoryMiB: 2048, diskGiB: 10 },
        medium: { cpus: 4, memoryMiB: 8192, diskGiB: 40 },
        large: { cpus: 12, memoryMiB: 24576, diskGiB: 120 },
      },
    })
    expect(spec.probeOrder).toEqual(['orbstack', 'colima', 'custom'])
    expect(Object.isFrozen(spec.probeOrder)).toBe(true)
    expect(spec.probeTimeoutMs).toBe(750)
    expect(spec.customSockets).toEqual(['/run/custom-docker.sock', '\\\\.\\pipe\\custom_engine'])
    expect(Object.isFrozen(spec.customSockets)).toBe(true)
    expect(spec.defaultSizePreset).toBe('large')
    expect(spec.sizePresets.large).toEqual({ cpus: 12, memoryMiB: 24576, diskGiB: 120 })
  })

  it('accepts extra GPU capabilities and freezes them', () => {
    const spec = resolve({ gpuCapabilities: ['compute', 'utility'] })
    expect(spec.gpuCapabilities).toEqual(['compute', 'utility'])
    expect(Object.isFrozen(spec.gpuCapabilities)).toBe(true)
  })

  it('accepts a runtime class, a platform, a custom prefix, and an empty tmpfs list', () => {
    expect(resolve({ runtimeClass: 'runsc', platform: 'linux/arm64', namePrefix: 'orsus-1', tmpfs: [], pull: 'never', rootlessDaemon: 'require' })).toMatchObject({
      runtimeClass: 'runsc',
      platform: 'linux/arm64',
      namePrefix: 'orsus-1',
      tmpfs: [],
      pull: 'never',
      rootlessDaemon: 'require',
    })
  })
})
