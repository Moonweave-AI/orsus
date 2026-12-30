import { describe, expect, it } from 'vitest'
import { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { containerBody, effectiveVolumes, environmentIdOf, gpuDeviceRequest, labelsOf, namesOf, tunnelRelayCommand, volumeLabelsOf, volumeNameOf, type EgressAttachment } from '../src/index.ts'
import { dockerSpec, ENV_ID, IMAGE, specFor } from './support/fixtures.ts'

const docker = dockerSpec('/run/docker.sock', '/run/user/1/orsus-environments')

interface BodyOptions {
  egress?: EgressAttachment
  spec?: ReturnType<typeof specFor>
  docker?: typeof docker
  socketDirectory?: string | undefined
}

function bodyOf(options: BodyOptions = {}) {
  return containerBody({
    docker: options.docker ?? docker,
    spec: options.spec ?? specFor(),
    id: ENV_ID,
    socketDirectory: 'socketDirectory' in options ? options.socketDirectory : '/run/user/1/orsus-environments/env_1',
    egress: options.egress,
  }) as { HostConfig: Record<string, unknown> } & Record<string, unknown>
}

describe('container names and labels', () => {
  it('derives deterministic names scoped by environment id', () => {
    expect(namesOf('orsus', ENV_ID)).toEqual({ container: 'orsus-env_1', network: 'orsus-net-env_1' })
    expect(volumeNameOf('orsus', ENV_ID, { name: 'workspace' })).toBe('orsus-vol-env_1-workspace')
    expect(labelsOf('orsus', ENV_ID)).toEqual({ 'orsus.prefix': 'orsus', 'orsus.environment': 'env_1' })
  })

  it('names an owner volume without the environment id, so environments of one owner mount one Engine volume', () => {
    const cache = { name: 'cache.o-resident-0123456789abcdef', scope: 'owner' } as const
    expect(volumeNameOf('orsus', ENV_ID, cache)).toBe('orsus-ovol-cache.o-resident-0123456789abcdef')
    expect(volumeNameOf('orsus', EnvironmentId('env_2'), cache)).toBe(volumeNameOf('orsus', ENV_ID, cache))
    expect(volumeNameOf('orsus', ENV_ID, { name: 'cache', scope: 'environment' })).toBe('orsus-vol-env_1-cache')
  })

  it('labels an owner volume with the prefix only, so no environment removal matches it', () => {
    expect(volumeLabelsOf('orsus', ENV_ID, { scope: 'owner' })).toEqual({ 'orsus.prefix': 'orsus' })
    expect(volumeLabelsOf('orsus', ENV_ID, {})).toEqual(labelsOf('orsus', ENV_ID))
  })

  it('recovers the environment id only from names made under the prefix', () => {
    expect(environmentIdOf('orsus', 'orsus-env_1')).toBe('env_1')
    expect(environmentIdOf('orsus', 'other-env_1')).toBeUndefined()
    expect(environmentIdOf('orsus', 'orsus-')).toBeUndefined()
    expect(namesOf('orsus', EnvironmentId('env_2')).container).toBe('orsus-env_2')
  })
})

describe('default workspace volume', () => {
  const none = specFor({ volumes: [] })

  it('adds one environment-scoped volume at the configured path when the specification names none', () => {
    expect(effectiveVolumes(docker, none)).toEqual([{ name: 'workspace-default', mountPath: '/workspace', readOnly: false }])
    expect(effectiveVolumes({ ...docker, workspaceVolumePath: '/work' }, none)).toEqual([{ name: 'workspace-default', mountPath: '/work', readOnly: false }])
    expect(bodyOf({ spec: none }).HostConfig).toMatchObject({
      ReadonlyRootfs: true,
      Mounts: [
        { Type: 'volume', Source: 'orsus-vol-env_1-workspace-default', Target: '/workspace', ReadOnly: false, VolumeOptions: { Labels: labelsOf('orsus', ENV_ID) } },
        { Type: 'bind' },
      ],
    })
  })

  it('is replaced by a specification volume for the same path or with the same name, and omitted when disabled', () => {
    const explicit = specFor({ volumes: [{ name: 'files', mountPath: '/workspace', readOnly: true }] })
    expect(effectiveVolumes(docker, explicit)).toBe(explicit.volumes)
    const renamed = specFor({ volumes: [{ name: 'workspace-default', mountPath: '/data', readOnly: false }] })
    expect(effectiveVolumes(docker, renamed)).toBe(renamed.volumes)
    expect(effectiveVolumes({ ...docker, workspaceVolume: false }, none)).toBe(none.volumes)
    const other = specFor({ volumes: [{ name: 'cache', mountPath: '/cache', readOnly: false }] })
    expect(effectiveVolumes(docker, other).map(volume => volume.mountPath)).toEqual(['/workspace', '/cache'])
  })

  it('adds writable volumes for the home and tool downloads of the agent, each replaced by a specification volume', () => {
    const agent = { ...docker, agentVolumes: true }
    expect(effectiveVolumes(agent, none)).toEqual([
      { name: 'workspace-default', mountPath: '/workspace', readOnly: false },
      { name: 'home-default', mountPath: '/home/agent', readOnly: false },
      { name: 'cache-default', mountPath: '/cache', readOnly: false },
    ])
    const shared = specFor({ volumes: [{ name: 'orsus-cache', mountPath: '/cache', readOnly: false, scope: 'owner' }] })
    expect(effectiveVolumes(agent, shared).map(volume => volume.name)).toEqual(['workspace-default', 'home-default', 'orsus-cache'])
    expect(effectiveVolumes({ ...agent, workspaceVolume: false }, none).map(volume => volume.mountPath)).toEqual(['/home/agent', '/cache'])
    expect(effectiveVolumes(docker, none).map(volume => volume.mountPath)).toEqual(['/workspace'])
  })
})

describe('container create document', () => {
  it('is unprivileged, off the host network, capability-free, and read-only with default confinement profiles', () => {
    const body = bodyOf()
    expect(body.Image).toBe(IMAGE)
    expect(body.User).toBe('1000:1000')
    expect(body.WorkingDir).toBe('/workspace')
    expect(body.HostConfig).toMatchObject({
      Privileged: false,
      NetworkMode: 'orsus-net-env_1',
      ReadonlyRootfs: true,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      Init: true,
      IpcMode: 'private',
      PidMode: '',
      RestartPolicy: { Name: 'no' },
      PidsLimit: 768,
      Memory: 1024 * 1024 * 1024,
      MemorySwap: 1024 * 1024 * 1024,
      NanoCpus: 2_000_000_000,
      ExtraHosts: ['host.docker.internal:host-gateway'],
      Tmpfs: { '/tmp': 'rw,nosuid,nodev,size=256m', '/var/tmp': 'rw,nosuid,nodev,size=256m' },
    })
    expect(body.HostConfig).not.toHaveProperty('CapAdd')
    expect(body.HostConfig).not.toHaveProperty('Runtime')
    expect(body.HostConfig).not.toHaveProperty('DeviceRequests')
    expect(body.HostConfig).not.toHaveProperty('Devices')
    expect(JSON.stringify(body)).not.toMatch(/unconfined|"host"|--privileged/u)
    expect(body.Env).toEqual([])
  })

  it('mounts environment-scoped volumes and only the helper socket directory from the Host', () => {
    const spec = specFor({ volumes: [
      { name: 'workspace', mountPath: '/workspace', readOnly: false },
      { name: 'cache', mountPath: '/cache', readOnly: true },
    ] })
    expect(bodyOf({ spec }).HostConfig.Mounts).toEqual([
      { Type: 'volume', Source: 'orsus-vol-env_1-workspace', Target: '/workspace', ReadOnly: false, VolumeOptions: { Labels: labelsOf('orsus', ENV_ID) } },
      { Type: 'volume', Source: 'orsus-vol-env_1-cache', Target: '/cache', ReadOnly: true, VolumeOptions: { Labels: labelsOf('orsus', ENV_ID) } },
      { Type: 'bind', Source: '/run/user/1/orsus-environments/env_1', Target: '/run/orsus-helper', ReadOnly: false },
    ])
  })

  it('mounts an owner volume under its owner name with the prefix label only', () => {
    const spec = specFor({ volumes: [{ name: 'cache.o-resident-0123456789abcdef', mountPath: '/cache', readOnly: false, scope: 'owner' }] })
    expect(bodyOf({ spec }).HostConfig.Mounts).toContainEqual({
      Type: 'volume',
      Source: 'orsus-ovol-cache.o-resident-0123456789abcdef',
      Target: '/cache',
      ReadOnly: false,
      VolumeOptions: { Labels: { 'orsus.prefix': 'orsus' } },
    })
  })

  it('adds the runtime class and GPU request only when configured', () => {
    const gpu = specFor({ resources: { cpus: 0.5, memoryMiB: 512, gpus: 2 } })
    const body = bodyOf({ spec: gpu, docker: dockerSpec('/run/docker.sock', '/srv/s', { runtimeClass: 'runsc', gpuDriver: 'cdi' }) })
    expect(body.HostConfig).toMatchObject({
      Runtime: 'runsc',
      DeviceRequests: [{ Driver: 'cdi', Count: 2, Capabilities: [['gpu']] }],
      NanoCpus: 500_000_000,
    })
  })

  it('requests extra GPU capabilities next to `gpu` and leaves containers without GPUs without a device request', () => {
    const docker = dockerSpec('/run/docker.sock', '/srv/s', { gpuCapabilities: ['compute', 'utility'] })
    expect(gpuDeviceRequest(docker, 1)).toEqual({ Driver: 'nvidia', Count: 1, Capabilities: [['gpu', 'compute', 'utility']] })
    const gpu = bodyOf({ spec: specFor({ resources: { cpus: 1, memoryMiB: 512, gpus: 4 } }), docker })
    expect(gpu.HostConfig.DeviceRequests).toEqual([{ Driver: 'nvidia', Count: 4, Capabilities: [['gpu', 'compute', 'utility']] }])
    expect(bodyOf({ docker }).HostConfig).not.toHaveProperty('DeviceRequests')
  })

  it('applies an egress attachment: variables, hosts, mounts, and the relay as the first process', () => {
    const egress: EgressAttachment = {
      env: { HTTPS_PROXY: 'http://127.0.0.1:3128' },
      extraHosts: ['gateway.orsus.internal:127.0.0.1'],
      mounts: [{ source: '/run/orsus/egress/abc', target: '/run/orsus-egress', readOnly: true }],
      relays: [
        { kind: 'tcp', port: 3128, socket: '/run/orsus-egress/p.sock' },
        { kind: 'dns', port: 5353, socket: '/run/orsus-egress/d.sock' },
      ],
      connect: () => { throw new Error('unused') },
      release: () => Promise.resolve(),
    }
    const body = bodyOf({ egress })
    expect(body.Env).toEqual(['HTTPS_PROXY=http://127.0.0.1:3128'])
    expect(body.Cmd).toEqual(['node', '/opt/orsus/egress-relay.mjs', 'tcp:3128=/run/orsus-egress/p.sock', 'dns:5353=/run/orsus-egress/d.sock'])
    expect(body.HostConfig).toMatchObject({ ExtraHosts: ['gateway.orsus.internal:127.0.0.1', 'host.docker.internal:host-gateway'] })
    expect(body.HostConfig.Mounts).toContainEqual({ Type: 'bind', Source: '/run/orsus/egress/abc', Target: '/run/orsus-egress', ReadOnly: true })
  })

  it('leaves the relay to the tunnel exec and mounts no Host path with `admin-only`', () => {
    const docker = dockerSpec('/run/docker.sock', '/srv/s', { dataStreams: 'admin-only', egressTunnelMaxStreams: 8, egressTunnelWindowBytes: 32_768 })
    const relays: EgressAttachment['relays'] = [
      { kind: 'tcp', port: 3128, socket: '/run/orsus-egress/p.sock' },
      { kind: 'dns', port: 5353, socket: '/run/orsus-egress/d.sock' },
    ]
    const egress: EgressAttachment = {
      env: { HTTPS_PROXY: 'http://127.0.0.1:3128' },
      extraHosts: ['gateway.orsus.internal:127.0.0.1'],
      mounts: [{ source: '/run/orsus/egress/abc', target: '/run/orsus-egress', readOnly: true }],
      relays,
      connect: () => { throw new Error('unused') },
      release: () => Promise.resolve(),
    }
    const body = bodyOf({ egress, docker, socketDirectory: undefined })
    expect(body.Cmd).toBeUndefined()
    expect(body.Env).toEqual(['HTTPS_PROXY=http://127.0.0.1:3128'])
    expect(JSON.stringify(body)).not.toContain('/run/orsus/egress/abc')
    expect((body.HostConfig.Mounts as { Type: string }[]).filter(mount => mount.Type === 'bind')).toEqual([])
    expect(tunnelRelayCommand(docker, relays)).toEqual([
      'node', '/opt/orsus/egress-relay.mjs', '--tunnel', '--max-streams=8', '--window=32768',
      'tcp:3128=/run/orsus-egress/p.sock', 'dns:5353=/run/orsus-egress/d.sock',
    ])
  })

  it('keeps the image command when there is no egress or no relay to run', () => {
    expect(bodyOf().Cmd).toBeUndefined()
    expect(bodyOf({ egress: { env: {}, extraHosts: [], mounts: [], relays: [], connect: () => { throw new Error('unused') }, release: () => Promise.resolve() } }).Cmd).toBeUndefined()
  })
})
