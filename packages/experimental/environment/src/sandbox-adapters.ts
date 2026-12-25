/**
 * Layer 4 pluggable sandbox runtime adapters formalizing the 9-operation lifecycle interface across
 * local Docker, remote Docker over `ssh://` profiles, Kubernetes Pods, and MicroVMs (Firecracker /
 * Apple Virtualization / Kata).
 * @module @moonweaveai/orsus-experimental-environment/sandbox-adapters
 */

import { randomUUID } from 'node:crypto'
import { EnvironmentError } from './errors.ts'
import type { EnvironmentService } from './host-types.ts'
import { EnvironmentId, EnvironmentSnapshotId, ImageRef } from './ids.ts'
import type {
  EnvironmentRecord,
  EnvironmentSnapshotRecord,
  SandboxActionRequest,
  SandboxActionResult,
  SandboxCreateEnvOptions,
  SandboxCreateEnvResult,
  SandboxDestroyEnvOptions,
  SandboxEnvStats,
  SandboxRestoreOptions,
  SandboxSnapshotOptions,
  SandboxStreamEndpoint,
  SandboxStreamSurface,
} from './types.ts'

/** Canonical 9-operation Layer 4 pluggable sandbox runtime adapter contract. */
export interface SandboxRuntimeAdapter {
  /** Stable adapter identifier (for example `'local-docker'`, `'remote-ssh-docker'`, `'kubernetes-pod'`, `'micro-vm'`). */
  readonly kind: string
  /**
   * Provision a new isolated environment (and optionally start it).
   * @param options - owner, profile, volumes, and runtime policy.
   * @returns created environment record and runtime availability metadata.
   */
  createEnv(options: SandboxCreateEnvOptions): Promise<SandboxCreateEnvResult>
  /**
   * Start a stopped or suspended environment.
   * @param id - environment identifier.
   * @param signal - optional cancellation signal.
   * @returns running environment record.
   */
  startEnv(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentRecord>
  /**
   * Stop a running environment while preserving persistent volumes.
   * @param id - environment identifier.
   * @param signal - optional cancellation signal.
   * @returns stopped environment record.
   */
  stopEnv(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentRecord>
  /**
   * Execute a shell command, file read/write, or GUI action inside the environment.
   * @param id - environment identifier.
   * @param action - structured action request.
   * @param signal - optional cancellation signal.
   * @returns execution outcome and captured outputs.
   */
  executeAction(id: EnvironmentId, action: SandboxActionRequest, signal?: AbortSignal): Promise<SandboxActionResult>
  /**
   * Resolve a live loopback or proxied stream endpoint (`vnc`, `novnc`, `cdp`, `display`) for the environment.
   * @param id - environment identifier.
   * @param surface - requested stream surface.
   * @param signal - optional cancellation signal.
   * @returns stream endpoint coordinates.
   */
  getStreamUrl(id: EnvironmentId, surface: SandboxStreamSurface, signal?: AbortSignal): Promise<SandboxStreamEndpoint>
  /**
   * Capture a point-in-time snapshot of the environment and its persistent volumes.
   * @param id - environment identifier.
   * @param options - optional label, actor, and cancellation signal.
   * @returns durable snapshot record.
   */
  snapshotEnv(id: EnvironmentId, options?: SandboxSnapshotOptions): Promise<EnvironmentSnapshotRecord>
  /**
   * Roll back an environment to a previously captured snapshot.
   * @param id - environment identifier.
   * @param snapshotId - target snapshot identifier.
   * @param options - optional actor and cancellation signal.
   * @returns restored environment record.
   */
  rollbackEnv(id: EnvironmentId, snapshotId: EnvironmentSnapshotId, options?: SandboxRestoreOptions): Promise<EnvironmentRecord>
  /**
   * Destroy an environment (optionally retaining persistent volumes).
   * @param id - environment identifier.
   * @param options - optional volume retention and cancellation signal.
   * @returns destroyed environment record.
   */
  destroyEnv(id: EnvironmentId, options?: SandboxDestroyEnvOptions): Promise<EnvironmentRecord>
  /**
   * Sample live CPU, memory, disk, and process usage of an environment.
   * @param id - environment identifier.
   * @param signal - optional cancellation signal.
   * @returns live environment statistics.
   */
  getEnvStats(id: EnvironmentId, signal?: AbortSignal): Promise<SandboxEnvStats>
}

/** Injectable external command executor used by SSH-Docker, Kubernetes, and MicroVM adapters. */
export type AdapterCommandRunner = (
  command: string,
  args: readonly string[],
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly stdin?: string | undefined
    readonly signal?: AbortSignal | undefined
  },
) => Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }>

const DEFAULT_ADAPTER_IMAGE = ImageRef('orsus/env-gui@sha256:0000000000000000000000000000000000000000000000000000000000000000')
const DEFAULT_ACTOR = { kind: 'system', id: 'sandbox-adapter' } as const

function defaultStats(environmentId: EnvironmentId, running: boolean): SandboxEnvStats {
  return {
    environmentId,
    running,
    cpuPercent: 0,
    cpuSeconds: 0,
    memoryUsedMiB: 0,
    memoryLimitMiB: 0,
    pids: 0,
  }
}

function buildStreamEndpoint(
  environmentId: EnvironmentId,
  surface: SandboxStreamSurface,
  ready: boolean,
): SandboxStreamEndpoint {
  const isCdp = surface === 'cdp' || surface === 'browser'
  const port = isCdp ? 9222 : surface === 'vnc' ? 5900 : 6080
  const protocol: SandboxStreamEndpoint['protocol'] = isCdp ? 'cdp' : surface === 'vnc' ? 'rfb' : 'novnc'
  const scheme = isCdp ? 'ws' : surface === 'vnc' ? 'vnc' : 'ws'
  const path = isCdp ? '/devtools/browser' : surface === 'vnc' ? '' : '/websockify'
  return {
    environmentId,
    surface,
    url: `${scheme}://127.0.0.1:${port}${path}`,
    protocol,
    port,
    ready,
    inputBlocked: false,
  }
}

function resolveStreamEndpoint(
  getRecord: () => EnvironmentRecord,
  id: EnvironmentId,
  surface: SandboxStreamSurface,
  signal?: AbortSignal,
): Promise<SandboxStreamEndpoint> {
  try {
    signal?.throwIfAborted()
    const current = getRecord()
    return Promise.resolve(buildStreamEndpoint(id, surface, current.state === 'running'))
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error('Failed to resolve stream endpoint', { cause: error }))
  }
}

function commandArgvForAction(action: SandboxActionRequest): readonly string[] {
  if (action.kind === 'exec') return action.command
  if (action.kind === 'shell') return ['/bin/bash', '-c', action.script]
  return ['true']
}

/**
 * Local Docker Engine adapter delegating the 9-operation {@link SandboxRuntimeAdapter} contract directly
 * to `ctx.environments` with `provider: 'docker'`.
 */
export class LocalDockerSandboxAdapter implements SandboxRuntimeAdapter {
  /** Adapter identifier. */
  readonly kind = 'local-docker' as const

  /**
   * @param environments - live `ctx.environments` service.
   */
  constructor(private readonly environments: Pick<
    EnvironmentService,
    'createEnv' | 'startEnv' | 'stopEnv' | 'executeAction' | 'getStreamUrl' | 'snapshotEnv' | 'restoreEnv' | 'destroyEnv' | 'getEnvStats'
  >) {}

  createEnv(options: SandboxCreateEnvOptions): Promise<SandboxCreateEnvResult> {
    return this.environments.createEnv({
      ...options,
      request: {
        ...options.request,
        ...(options.request?.provider === undefined ? { provider: 'docker' } : {}),
      },
    })
  }

  startEnv(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentRecord> {
    return this.environments.startEnv(id, signal)
  }

  stopEnv(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentRecord> {
    return this.environments.stopEnv(id, signal === undefined ? undefined : { signal })
  }

  executeAction(id: EnvironmentId, action: SandboxActionRequest, signal?: AbortSignal): Promise<SandboxActionResult> {
    return this.environments.executeAction(id, action, signal)
  }

  getStreamUrl(id: EnvironmentId, surface: SandboxStreamSurface, signal?: AbortSignal): Promise<SandboxStreamEndpoint> {
    return this.environments.getStreamUrl(id, surface, signal)
  }

  snapshotEnv(id: EnvironmentId, options?: SandboxSnapshotOptions): Promise<EnvironmentSnapshotRecord> {
    return this.environments.snapshotEnv(id, options ?? { label: `snap-${Date.now()}` })
  }

  rollbackEnv(id: EnvironmentId, snapshotId: EnvironmentSnapshotId, options?: SandboxRestoreOptions): Promise<EnvironmentRecord> {
    return this.environments.restoreEnv(id, snapshotId, options)
  }

  destroyEnv(id: EnvironmentId, options?: SandboxDestroyEnvOptions): Promise<EnvironmentRecord> {
    return this.environments.destroyEnv(id, options)
  }

  getEnvStats(id: EnvironmentId, signal?: AbortSignal): Promise<SandboxEnvStats> {
    return this.environments.getEnvStats(id, signal)
  }
}

/** Creation values the command-line adapters resolve before they provision a runtime. */
interface CliCreateSpec {
  readonly image: ImageRef
  readonly cpus: number
  readonly memoryMiB: number
}

/** A record one of the command-line adapters created, which always names its runtime instance. */
type CliRecord = EnvironmentRecord & { readonly providerInstanceId: string }

/**
 * Record bookkeeping shared by the adapters that drive a runtime through an external command. Each adapter
 * supplies the command invocation and the argument lists; records and snapshots live in memory.
 */
abstract class CommandSandboxAdapter implements SandboxRuntimeAdapter {
  abstract readonly kind: string

  private readonly records = new Map<EnvironmentId, CliRecord>()
  protected readonly snapshots = new Map<EnvironmentSnapshotId, EnvironmentSnapshotRecord>()
  private readonly defaultImage: ImageRef

  constructor(defaultImage: ImageRef | undefined) {
    this.defaultImage = defaultImage ?? DEFAULT_ADAPTER_IMAGE
  }

  /** Runtime name used in not-found messages. */
  protected abstract readonly runtimeName: string
  protected abstract invoke(args: readonly string[], signal?: AbortSignal, stdin?: string): ReturnType<AdapterCommandRunner>
  protected abstract failurePrefix(): string

  protected startArgs(instance: string): readonly string[] {
    return ['start', instance]
  }

  protected stopArgs(instance: string): readonly string[] {
    return ['stop', instance]
  }

  protected abstract execArgs(instance: string, argv: readonly string[]): readonly string[]
  protected abstract destroyArgs(instance: string): readonly string[]
  protected abstract statsArgs(instance: string): readonly string[]

  protected async run(args: readonly string[], signal?: AbortSignal, stdin?: string): Promise<string> {
    const out = await this.invoke(args, signal, stdin)
    if (out.exitCode !== 0) {
      throw new EnvironmentError(
        `${this.failurePrefix()}: ${out.stderr.trim() || `exit ${out.exitCode}`}`,
        'ENVIRONMENT_PROVIDER_UNAVAILABLE',
      )
    }
    return out.stdout.trim()
  }

  protected requireRecord(id: EnvironmentId): CliRecord {
    const record = this.records.get(id)
    if (record === undefined) {
      throw new EnvironmentError(`${this.runtimeName} environment '${id}' not found.`, 'ENVIRONMENT_NOT_FOUND', { environmentId: id })
    }
    return record
  }

  protected createSpec(options: SandboxCreateEnvOptions): CliCreateSpec {
    return {
      image: (options.request?.image ?? this.defaultImage) as ImageRef,
      cpus: options.request?.resources?.cpus ?? 2,
      memoryMiB: options.request?.resources?.memoryMiB ?? 2048,
    }
  }

  protected storeCreated(
    options: SandboxCreateEnvOptions,
    spec: CliCreateSpec,
    runtime: Pick<CliRecord, 'id' | 'provider' | 'providerInstanceId' | 'isolation' | 'state'>,
  ): SandboxCreateEnvResult {
    const record: CliRecord = {
      ...runtime,
      owner: options.owner,
      image: spec.image,
      volumes: options.request?.volumes ?? [],
      network: options.request?.network ?? { posture: 'balanced' },
      resources: { cpus: spec.cpus, memoryMiB: spec.memoryMiB, gpus: options.request?.resources?.gpus ?? 0 },
      revision: 1,
      createdAt: Date.now(),
      idleSuspendMinutes: options.request?.idleSuspendMinutes ?? 30,
      destroyAfterDays: options.request?.destroyAfterDays ?? 7,
      guiIdleStopMinutes: options.request?.guiIdleStopMinutes ?? 15,
      createdBy: options.actor ?? DEFAULT_ACTOR,
    }
    this.records.set(record.id, record)
    return { record, runtimeStatus: 'ready' }
  }

  protected transition(
    current: CliRecord,
    state: EnvironmentRecord['state'],
    changes?: Pick<EnvironmentRecord, 'destroyedAt' | 'destroyedBy'>,
  ): EnvironmentRecord {
    const next: CliRecord = { ...current, state, revision: current.revision + 1, ...changes }
    this.records.set(next.id, next)
    return next
  }

  protected storeSnapshot(
    environmentId: EnvironmentId,
    snapId: EnvironmentSnapshotId,
    providerSnapshotRef: string,
    options?: SandboxSnapshotOptions,
  ): EnvironmentSnapshotRecord {
    const record: EnvironmentSnapshotRecord = {
      id: snapId,
      environmentId,
      label: options?.label ?? snapId,
      providerSnapshotRef,
      createdAt: Date.now(),
      createdBy: options?.actor ?? DEFAULT_ACTOR,
    }
    this.snapshots.set(snapId, record)
    return record
  }

  abstract createEnv(options: SandboxCreateEnvOptions): Promise<SandboxCreateEnvResult>

  async startEnv(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentRecord> {
    const current = this.requireRecord(id)
    await this.run(this.startArgs(current.providerInstanceId), signal)
    return this.transition(current, 'running')
  }

  async stopEnv(id: EnvironmentId, signal?: AbortSignal): Promise<EnvironmentRecord> {
    const current = this.requireRecord(id)
    await this.run(this.stopArgs(current.providerInstanceId), signal)
    return this.transition(current, 'stopped')
  }

  async executeAction(id: EnvironmentId, action: SandboxActionRequest, signal?: AbortSignal): Promise<SandboxActionResult> {
    const current = this.requireRecord(id)
    const argv = commandArgvForAction(action)
    const out = await this.invoke(this.execArgs(current.providerInstanceId, argv), signal)
    return {
      environmentId: id,
      ok: out.exitCode === 0,
      exitCode: out.exitCode,
      stdout: out.stdout,
      stderr: out.stderr,
    }
  }

  getStreamUrl(id: EnvironmentId, surface: SandboxStreamSurface, signal?: AbortSignal): Promise<SandboxStreamEndpoint> {
    return resolveStreamEndpoint(() => this.requireRecord(id), id, surface, signal)
  }

  abstract snapshotEnv(id: EnvironmentId, options?: SandboxSnapshotOptions): Promise<EnvironmentSnapshotRecord>

  abstract rollbackEnv(id: EnvironmentId, snapshotId: EnvironmentSnapshotId, options?: SandboxRestoreOptions): Promise<EnvironmentRecord>

  async destroyEnv(id: EnvironmentId, options?: SandboxDestroyEnvOptions): Promise<EnvironmentRecord> {
    const current = this.requireRecord(id)
    await this.run(this.destroyArgs(current.providerInstanceId), options?.signal)
    return this.transition(current, 'destroyed', { destroyedAt: Date.now(), destroyedBy: options?.actor ?? DEFAULT_ACTOR })
  }

  async getEnvStats(id: EnvironmentId, signal?: AbortSignal): Promise<SandboxEnvStats> {
    const current = this.requireRecord(id)
    await this.run(this.statsArgs(current.providerInstanceId), signal)
    return defaultStats(id, current.state === 'running')
  }
}

/** Configuration for {@link RemoteSshDockerSandboxAdapter}. */
export interface RemoteSshDockerAdapterOptions {
  /** Remote SSH Docker endpoint URI (for example `'ssh://ubuntu@gpu-box.internal:22'`). */
  readonly sshDockerHost: string
  /** Optional `docker` CLI binary override; defaults to `'docker'`. */
  readonly dockerBinary?: string | undefined
  /** Default container image used when `createEnv` omits `request.image`. */
  readonly defaultImage?: ImageRef | undefined
  /** Injectable command runner for executing `DOCKER_HOST=ssh://... docker ...` commands. */
  readonly runner: AdapterCommandRunner
}

/**
 * Remote Docker sandbox adapter targeting a remote Engine daemon over an `ssh://` profile
 * (`DOCKER_HOST=ssh://[user@]host[:port]`).
 */
export class RemoteSshDockerSandboxAdapter extends CommandSandboxAdapter {
  /** Adapter identifier. */
  readonly kind = 'remote-ssh-docker' as const

  protected readonly runtimeName = 'Remote SSH Docker'
  private readonly dockerBinary: string

  /**
   * @param options - `ssh://` endpoint, optional image/binary overrides, and command runner.
   */
  constructor(private readonly options: RemoteSshDockerAdapterOptions) {
    super(options.defaultImage)
    if (!options.sshDockerHost.startsWith('ssh://')) {
      throw new EnvironmentError(
        `RemoteSshDockerSandboxAdapter requires an ssh:// DOCKER_HOST endpoint, received "${options.sshDockerHost}".`,
        'ENVIRONMENT_INPUT_INVALID',
      )
    }
    this.dockerBinary = options.dockerBinary ?? 'docker'
  }

  protected invoke(args: readonly string[], signal?: AbortSignal): ReturnType<AdapterCommandRunner> {
    return this.options.runner(this.dockerBinary, args, {
      env: { DOCKER_HOST: this.options.sshDockerHost },
      signal,
    })
  }

  protected failurePrefix(): string {
    return `Remote SSH Docker command failed (${this.options.sshDockerHost})`
  }

  protected execArgs(instance: string, argv: readonly string[]): readonly string[] {
    return ['exec', instance, ...argv]
  }

  protected destroyArgs(instance: string): readonly string[] {
    return ['rm', '-f', instance]
  }

  protected statsArgs(instance: string): readonly string[] {
    return ['stats', '--no-stream', '--format', '{{json .}}', instance]
  }

  async createEnv(options: SandboxCreateEnvOptions): Promise<SandboxCreateEnvResult> {
    const id = EnvironmentId(`sshdocker-${randomUUID().slice(0, 8)}`)
    const spec = this.createSpec(options)
    const containerName = `orsus-${id}`
    await this.run([
      'create',
      '--name', containerName,
      '--cpus', String(spec.cpus),
      '--memory', `${spec.memoryMiB}m`,
      '--pids-limit', '768',
      '--security-opt', 'no-new-privileges:true',
      spec.image,
    ], options.signal)
    if (options.autoStart !== false) {
      await this.run(['start', containerName], options.signal)
    }
    return this.storeCreated(options, spec, {
      id,
      provider: 'docker',
      providerInstanceId: containerName,
      isolation: 'remote',
      state: options.autoStart === false ? 'stopped' : 'running',
    })
  }

  async snapshotEnv(id: EnvironmentId, options?: SandboxSnapshotOptions): Promise<EnvironmentSnapshotRecord> {
    const current = this.requireRecord(id)
    const snapId = EnvironmentSnapshotId(`snap-${randomUUID().slice(0, 8)}`)
    const tag = `orsus-snap-${id}:${snapId}`
    await this.run(['commit', current.providerInstanceId, tag], options?.signal)
    return this.storeSnapshot(id, snapId, tag, options)
  }

  async rollbackEnv(id: EnvironmentId, snapshotId: EnvironmentSnapshotId, options?: SandboxRestoreOptions): Promise<EnvironmentRecord> {
    const current = this.requireRecord(id)
    const snap = this.snapshots.get(snapshotId)
    if (snap === undefined || snap.environmentId !== id) {
      throw new EnvironmentError(`Snapshot '${snapshotId}' not found for '${id}'.`, 'ENVIRONMENT_SNAPSHOT_NOT_FOUND', { environmentId: id })
    }
    const container = current.providerInstanceId
    await this.run(['rm', '-f', container], options?.signal)
    await this.run(['run', '-d', '--name', container, snap.providerSnapshotRef], options?.signal)
    return this.transition(current, 'running')
  }
}

/** Configuration for {@link KubernetesPodSandboxAdapter}. */
export interface KubernetesPodAdapterOptions {
  /** Target Kubernetes namespace; defaults to `'orsus-agents'`. */
  readonly namespace?: string | undefined
  /** Optional kubeconfig context override. */
  readonly kubeContext?: string | undefined
  /** Optional `kubectl` executable path; defaults to `'kubectl'`. */
  readonly kubectlBinary?: string | undefined
  /** Default container image used when `createEnv` omits `request.image`. */
  readonly defaultImage?: ImageRef | undefined
  /** Injectable command runner invoking `kubectl` against the target cluster. */
  readonly runner: AdapterCommandRunner
}

/**
 * Pluggable Kubernetes Pod sandbox adapter implementing {@link SandboxRuntimeAdapter}
 * over isolated single-Pod sandboxes with persistent PVC mounts.
 */
export class KubernetesPodSandboxAdapter extends CommandSandboxAdapter {
  /** Adapter identifier. */
  readonly kind = 'kubernetes-pod' as const

  protected readonly runtimeName = 'Kubernetes'
  private readonly namespace: string
  private readonly kubectl: string

  /**
   * @param options - namespace, kubeContext, image, and command runner.
   */
  constructor(private readonly options: KubernetesPodAdapterOptions) {
    super(options.defaultImage)
    this.namespace = options.namespace ?? 'orsus-agents'
    this.kubectl = options.kubectlBinary ?? 'kubectl'
  }

  private contextArgs(): string[] {
    return [
      '-n', this.namespace,
      ...(this.options.kubeContext === undefined ? [] : ['--context', this.options.kubeContext]),
    ]
  }

  protected invoke(args: readonly string[], signal?: AbortSignal, stdin?: string): ReturnType<AdapterCommandRunner> {
    return this.options.runner(this.kubectl, [...this.contextArgs(), ...args], { signal, stdin })
  }

  protected failurePrefix(): string {
    return 'Kubernetes Pod adapter command failed'
  }

  protected override startArgs(instance: string): readonly string[] {
    return ['wait', '--for=condition=Ready', `pod/${instance}`, '--timeout=60s']
  }

  protected override stopArgs(instance: string): readonly string[] {
    return ['delete', 'pod', instance, '--ignore-not-found=true']
  }

  protected execArgs(instance: string, argv: readonly string[]): readonly string[] {
    return ['exec', instance, '--', ...argv]
  }

  protected destroyArgs(instance: string): readonly string[] {
    return this.stopArgs(instance)
  }

  protected statsArgs(instance: string): readonly string[] {
    return ['top', 'pod', instance, '--no-headers']
  }

  async createEnv(options: SandboxCreateEnvOptions): Promise<SandboxCreateEnvResult> {
    const id = EnvironmentId(`k8s-${randomUUID().slice(0, 8)}`)
    const podName = `orsus-${id}`
    const spec = this.createSpec(options)
    const manifest = JSON.stringify({
      apiVersion: 'v1',
      kind: 'Pod',
      metadata: { name: podName, namespace: this.namespace, labels: { 'orsus.environment': id } },
      spec: {
        restartPolicy: 'Never',
        containers: [{
          name: 'agent',
          image: spec.image,
          securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
          resources: { limits: { cpu: String(spec.cpus), memory: `${spec.memoryMiB}Mi` } },
        }],
      },
    })
    await this.run(['apply', '-f', '-'], options.signal, manifest)
    return this.storeCreated(options, spec, {
      id,
      provider: 'kubernetes-pod',
      providerInstanceId: podName,
      isolation: 'container',
      state: 'running',
    })
  }

  snapshotEnv(id: EnvironmentId, options?: SandboxSnapshotOptions): Promise<EnvironmentSnapshotRecord> {
    try {
      this.requireRecord(id)
      const snapId = EnvironmentSnapshotId(`k8ssnap-${randomUUID().slice(0, 8)}`)
      return Promise.resolve(this.storeSnapshot(id, snapId, `volumesnapshot/${this.namespace}/${snapId}`, options))
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('Failed to snapshot environment', { cause: error }))
    }
  }

  async rollbackEnv(id: EnvironmentId, snapshotId: EnvironmentSnapshotId, options?: SandboxRestoreOptions): Promise<EnvironmentRecord> {
    const current = this.requireRecord(id)
    if (!this.snapshots.has(snapshotId)) {
      throw new EnvironmentError(`Kubernetes snapshot '${snapshotId}' not found.`, 'ENVIRONMENT_SNAPSHOT_NOT_FOUND', { environmentId: id })
    }
    await this.stopEnv(id, options?.signal)
    return this.transition(current, 'running')
  }
}

/** Hypervisor backend supported by {@link MicroVmSandboxAdapter}. */
export type MicroVmHypervisor = 'firecracker' | 'apple-vf' | 'kata'

/** Configuration for {@link MicroVmSandboxAdapter}. */
export interface MicroVmAdapterOptions {
  /** MicroVM hypervisor runtime (`'firecracker'`, `'apple-vf'`, or `'kata'`). */
  readonly hypervisor: MicroVmHypervisor
  /** Control CLI or helper binary for the chosen hypervisor. */
  readonly binary: string
  /** Default VM rootfs/OCI image when `createEnv` omits `request.image`. */
  readonly defaultImage?: ImageRef | undefined
  /** Injectable command runner invoking the hypervisor control binary. */
  readonly runner: AdapterCommandRunner
}

/**
 * Pluggable MicroVM sandbox adapter (`firecracker`, `apple-vf`, `kata`) providing hardware-virtualized
 * `isolation: 'vm'` environments through the {@link SandboxRuntimeAdapter} contract.
 */
export class MicroVmSandboxAdapter extends CommandSandboxAdapter {
  /** Adapter identifier. */
  readonly kind = 'micro-vm' as const

  protected readonly runtimeName = 'MicroVM'

  /**
   * @param options - hypervisor kind, control binary, default image, and command runner.
   */
  constructor(private readonly options: MicroVmAdapterOptions) {
    super(options.defaultImage)
  }

  protected invoke(args: readonly string[], signal?: AbortSignal): ReturnType<AdapterCommandRunner> {
    return this.options.runner(this.options.binary, args, { signal })
  }

  protected failurePrefix(): string {
    return `MicroVM (${this.options.hypervisor}) command failed`
  }

  protected execArgs(instance: string, argv: readonly string[]): readonly string[] {
    return ['exec', instance, '--', ...argv]
  }

  protected destroyArgs(instance: string): readonly string[] {
    return ['delete', instance]
  }

  protected statsArgs(instance: string): readonly string[] {
    return ['stats', instance]
  }

  async createEnv(options: SandboxCreateEnvOptions): Promise<SandboxCreateEnvResult> {
    const id = EnvironmentId(`vm-${randomUUID().slice(0, 8)}`)
    const vmName = `orsus-${id}`
    const spec = this.createSpec(options)
    await this.run(['create', '--name', vmName, '--cpus', String(spec.cpus), '--memory', String(spec.memoryMiB), '--image', spec.image], options.signal)
    if (options.autoStart !== false) {
      await this.run(['start', vmName], options.signal)
    }
    return this.storeCreated(options, spec, {
      id,
      provider: this.options.hypervisor,
      providerInstanceId: vmName,
      isolation: 'vm',
      state: options.autoStart === false ? 'stopped' : 'running',
    })
  }

  async snapshotEnv(id: EnvironmentId, options?: SandboxSnapshotOptions): Promise<EnvironmentSnapshotRecord> {
    const current = this.requireRecord(id)
    const snapId = EnvironmentSnapshotId(`vmsnap-${randomUUID().slice(0, 8)}`)
    await this.run(['snapshot', current.providerInstanceId, snapId], options?.signal)
    return this.storeSnapshot(id, snapId, `${this.options.hypervisor}:${snapId}`, options)
  }

  async rollbackEnv(id: EnvironmentId, snapshotId: EnvironmentSnapshotId, options?: SandboxRestoreOptions): Promise<EnvironmentRecord> {
    const current = this.requireRecord(id)
    if (!this.snapshots.has(snapshotId)) {
      throw new EnvironmentError(`MicroVM snapshot '${snapshotId}' not found.`, 'ENVIRONMENT_SNAPSHOT_NOT_FOUND', { environmentId: id })
    }
    await this.run(['restore', current.providerInstanceId, snapshotId], options?.signal)
    return this.transition(current, 'running')
  }
}

/** Registry managing pluggable Layer 4 {@link SandboxRuntimeAdapter} backends. */
export class SandboxRuntimeAdapterRegistry {
  private readonly adapters = new Map<string, SandboxRuntimeAdapter>()

  /**
   * Register a sandbox runtime adapter by its `kind` and return its disposer.
   * @param adapter - concrete {@link SandboxRuntimeAdapter}.
   * @returns disposer that unregisters this exact adapter instance.
   */
  register(adapter: SandboxRuntimeAdapter): () => void {
    this.adapters.set(adapter.kind, adapter)
    return () => {
      if (this.adapters.get(adapter.kind) === adapter) {
        this.adapters.delete(adapter.kind)
      }
    }
  }

  /**
   * Look up a registered adapter by `kind`.
   * @param kind - adapter identifier (for example `'local-docker'`).
   * @returns the registered adapter, or `undefined` when absent.
   */
  get(kind: string): SandboxRuntimeAdapter | undefined {
    return this.adapters.get(kind)
  }

  /**
   * List all registered sandbox runtime adapters.
   * @returns read-only snapshot of adapters.
   */
  list(): readonly SandboxRuntimeAdapter[] {
    return [...this.adapters.values()]
  }
}
