/** Layer 4 pluggable SandboxRuntimeAdapter implementations and registry behavior. */
import { describe, expect, it, vi } from 'vitest'
import {
  KubernetesPodSandboxAdapter,
  LocalDockerSandboxAdapter,
  MicroVmSandboxAdapter,
  RemoteSshDockerSandboxAdapter,
  SandboxRuntimeAdapterRegistry,
  type AdapterCommandRunner,
  type EnvironmentService,
} from '../src/index.ts'
import { EnvironmentId, EnvironmentSnapshotId, ImageRef } from '../src/ids.ts'
import type { EnvironmentOwner } from '../src/types.ts'

const OWNER: EnvironmentOwner = { kind: 'resident', id: 'agent-sandbox-test' }
const TEST_IMAGE = ImageRef('orsus/env-gui@sha256:1111111111111111111111111111111111111111111111111111111111111111')

function recordingRunner(): {
  readonly calls: Array<{ command: string; args: readonly string[]; env?: Readonly<Record<string, string | undefined>> }>
  readonly runner: AdapterCommandRunner
} {
  const calls: Array<{ command: string; args: readonly string[]; env?: Readonly<Record<string, string | undefined>> }> = []
  const runner: AdapterCommandRunner = async (command, args, options) => {
    calls.push({ command, args, ...(options?.env === undefined ? {} : { env: options.env }) })
    return { exitCode: 0, stdout: 'ok\n', stderr: '' }
  }
  return { calls, runner }
}

describe('Layer 4 SandboxRuntimeAdapter', () => {
  it('routes LocalDockerSandboxAdapter calls through EnvironmentService', async () => {
    const record = {
      id: EnvironmentId('env-local-1'),
      owner: OWNER,
      provider: 'docker',
      isolation: 'container' as const,
      image: TEST_IMAGE,
      volumes: [],
      network: { posture: 'balanced' as const },
      resources: { cpus: 2, memoryMiB: 2048, gpus: 0 },
      state: 'running' as const,
      revision: 1,
      createdAt: 1,
      idleSuspendMinutes: 30,
      destroyAfterDays: 7,
      guiIdleStopMinutes: 15,
      createdBy: { kind: 'system' as const, id: 'test' },
    }
    const snap = {
      id: EnvironmentSnapshotId('snap-1'),
      environmentId: record.id,
      label: 'checkpoint',
      providerSnapshotRef: 'docker:snap-1',
      createdAt: 2,
      createdBy: { kind: 'system' as const, id: 'test' },
    }
    const service = {
      createEnv: vi.fn(async () => ({ record, runtimeStatus: 'ready' as const })),
      startEnv: vi.fn(async () => record),
      stopEnv: vi.fn(async () => ({ ...record, state: 'stopped' as const })),
      executeAction: vi.fn(async () => ({ environmentId: record.id, ok: true, exitCode: 0, stdout: 'hi', stderr: '' })),
      getStreamUrl: vi.fn(async () => ({
        environmentId: record.id,
        surface: 'cdp' as const,
        url: 'ws://127.0.0.1:9222/devtools/browser',
        protocol: 'cdp' as const,
        port: 9222,
        ready: true,
        inputBlocked: false,
      })),
      snapshotEnv: vi.fn(async () => snap),
      restoreEnv: vi.fn(async () => record),
      destroyEnv: vi.fn(async () => ({ ...record, state: 'destroyed' as const })),
      getEnvStats: vi.fn(async () => ({
        environmentId: record.id,
        running: true,
        cpuPercent: 5,
        cpuSeconds: 1,
        memoryUsedMiB: 100,
        memoryLimitMiB: 1000,
        pids: 12,
      })),
    } as Partial<EnvironmentService> as EnvironmentService

    const adapter = new LocalDockerSandboxAdapter(service)
    expect(adapter.kind).toBe('local-docker')
    const created = await adapter.createEnv({ owner: OWNER })
    expect(created.record.id).toBe(record.id)
    expect((await adapter.startEnv(record.id)).state).toBe('running')
    expect((await adapter.stopEnv(record.id)).state).toBe('stopped')
    expect((await adapter.executeAction(record.id, { kind: 'shell', script: 'echo hi' })).stdout).toBe('hi')
    expect((await adapter.getStreamUrl(record.id, 'cdp')).port).toBe(9222)
    expect((await adapter.snapshotEnv(record.id, { label: 'checkpoint' })).id).toBe(snap.id)
    expect((await adapter.rollbackEnv(record.id, snap.id)).state).toBe('running')
    expect((await adapter.getEnvStats(record.id)).pids).toBe(12)
    expect((await adapter.destroyEnv(record.id)).state).toBe('destroyed')
  })

  it('executes RemoteSshDockerSandboxAdapter over DOCKER_HOST=ssh:// and rejects non-ssh hosts', async () => {
    const { calls, runner } = recordingRunner()
    expect(() => new RemoteSshDockerSandboxAdapter({ sshDockerHost: 'tcp://evil:2375', runner })).toThrow(/ssh:\/\//u)

    const adapter = new RemoteSshDockerSandboxAdapter({ sshDockerHost: 'ssh://ops@build-box.internal', runner })
    const { record } = await adapter.createEnv({ owner: OWNER, request: { image: TEST_IMAGE } })
    expect(record.isolation).toBe('remote')
    expect(calls[0]?.env?.DOCKER_HOST).toBe('ssh://ops@build-box.internal')

    const execRes = await adapter.executeAction(record.id, { kind: 'exec', command: ['uname', '-a'] })
    expect(execRes.ok).toBe(true)
    const snap = await adapter.snapshotEnv(record.id, { label: 'pre-upgrade' })
    await adapter.rollbackEnv(record.id, snap.id)
    const stream = await adapter.getStreamUrl(record.id, 'desktop')
    expect(stream.port).toBe(6080)
    await adapter.stopEnv(record.id)
    await adapter.startEnv(record.id)
    await adapter.destroyEnv(record.id)
  })

  it('provisions and manages KubernetesPodSandboxAdapter and MicroVmSandboxAdapter', async () => {
    const k8sRec = recordingRunner()
    const k8s = new KubernetesPodSandboxAdapter({ namespace: 'orsus-agents', runner: k8sRec.runner })
    const k8sCreated = await k8s.createEnv({ owner: OWNER })
    expect(k8sCreated.record.provider).toBe('kubernetes-pod')
    expect(k8sRec.calls[0]?.command).toBe('kubectl')
    const k8sSnap = await k8s.snapshotEnv(k8sCreated.record.id)
    await k8s.rollbackEnv(k8sCreated.record.id, k8sSnap.id)
    await k8s.getEnvStats(k8sCreated.record.id)
    await k8s.destroyEnv(k8sCreated.record.id)

    const vmRec = recordingRunner()
    const vm = new MicroVmSandboxAdapter({ hypervisor: 'apple-vf', binary: 'orsus-vmctl', runner: vmRec.runner })
    const vmCreated = await vm.createEnv({ owner: OWNER })
    expect(vmCreated.record.isolation).toBe('vm')
    const vmAction = await vm.executeAction(vmCreated.record.id, { kind: 'shell', script: 'id' })
    expect(vmAction.ok).toBe(true)
    const vmSnap = await vm.snapshotEnv(vmCreated.record.id)
    await vm.rollbackEnv(vmCreated.record.id, vmSnap.id)
    await vm.destroyEnv(vmCreated.record.id)

    const registry = new SandboxRuntimeAdapterRegistry()
    const disposeK8s = registry.register(k8s)
    const disposeVm = registry.register(vm)
    expect(registry.get('kubernetes-pod')).toBe(k8s)
    expect(registry.get('micro-vm')).toBe(vm)
    expect(registry.list()).toHaveLength(2)
    disposeK8s()
    expect(registry.get('kubernetes-pod')).toBeUndefined()
    disposeVm()
    expect(registry.list()).toHaveLength(0)
  })
})

describe('command-line adapter failures', () => {
  const scripted = (): { runner: AdapterCommandRunner; fail: (stderr: string) => void; calls: (readonly string[])[] } => {
    let failure: { exitCode: number; stdout: string; stderr: string } | undefined
    const calls: (readonly string[])[] = []
    return {
      calls,
      fail: (stderr) => { failure = { exitCode: 3, stdout: '', stderr } },
      runner: async (_command, args) => {
        calls.push(args)
        return failure ?? { exitCode: 0, stdout: 'ok\n', stderr: '' }
      },
    }
  }

  it.each([
    ['Remote SSH Docker command failed (ssh://build-box)', 'Remote SSH Docker', (runner: AdapterCommandRunner) =>
      new RemoteSshDockerSandboxAdapter({ sshDockerHost: 'ssh://build-box', runner })],
    ['Kubernetes Pod adapter command failed', 'Kubernetes', (runner: AdapterCommandRunner) =>
      new KubernetesPodSandboxAdapter({ kubeContext: 'staging', runner })],
    ['MicroVM (kata) command failed', 'MicroVM', (runner: AdapterCommandRunner) =>
      new MicroVmSandboxAdapter({ hypervisor: 'kata', binary: 'vmctl', runner })],
  ])('reports "%s" with the command error and names unknown environments', async (prefix, runtime, make) => {
    const { runner, fail, calls } = scripted()
    const adapter = make(runner)
    const { record } = await adapter.createEnv({ owner: OWNER })
    await adapter.startEnv(record.id)
    expect((await adapter.executeAction(record.id, { kind: 'shell', script: 'id' })).ok).toBe(true)
    expect(calls.at(-1)).toContain(record.providerInstanceId)
    expect((await adapter.getEnvStats(record.id)).running).toBe(true)

    fail('daemon unreachable\n')
    await expect(adapter.getEnvStats(record.id)).rejects.toMatchObject({
      message: `${prefix}: daemon unreachable`, code: 'ENVIRONMENT_PROVIDER_UNAVAILABLE',
    })
    fail('  ')
    await expect(adapter.startEnv(record.id)).rejects.toThrow(`${prefix}: exit 3`)

    await expect(adapter.startEnv(EnvironmentId('missing'))).rejects.toMatchObject({
      message: `${runtime} environment 'missing' not found.`, code: 'ENVIRONMENT_NOT_FOUND',
    })
  })

  it.each([
    ['remote-ssh-docker', (runner: AdapterCommandRunner) =>
      new RemoteSshDockerSandboxAdapter({ sshDockerHost: 'ssh://build-box', runner })],
    ['micro-vm', (runner: AdapterCommandRunner) =>
      new MicroVmSandboxAdapter({ hypervisor: 'kata', binary: 'vmctl', runner })],
  ])('leaves a %s environment stopped when autoStart is off', async (_kind, make) => {
    const { runner, calls } = scripted()
    const { record } = await make(runner).createEnv({ owner: OWNER, autoStart: false })
    expect(record.state).toBe('stopped')
    expect(calls.map(args => args[0])).toEqual(['create'])
  })
})
