/**
 * Discovery of real container runtimes for the opt-in e2e and isolation suites. Nothing here starts
 * a daemon or pulls an image: a target is ready only when its Engine socket answers and
 * `ORSUS_ENV_IMAGE` names a digest-pinned image that is already present or may be pulled.
 */
import { request } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import {
  Config as EnvironmentConfig,
  createEnvironmentPlugin,
  isDigestPinnedImageRef,
  ImageRef,
  type EnvironmentActor,
  type EnvironmentOwner,
  type EnvironmentRecord,
} from '@moonweaveai/orsus-experimental-environment'
import { Config, createEnvironmentDockerPlugin, describeEngine, EngineClient, type DataStreams, type EngineFlavor } from '../../src/index.ts'

/** One runtime under test. */
export interface RuntimeTarget {
  /** `docker` for any non-Podman Engine, `podman` for Podman. */
  readonly kind: 'docker' | 'podman'
  /** Engine socket path, or `undefined` when none is configured on this machine. */
  readonly socketPath: string | undefined
  /** Whether the socket answered `/version` with a matching engine flavor. */
  readonly ready: boolean
  /** Why the target is skipped, or `undefined` when ready. */
  readonly skipReason: string | undefined
  /** `sockets` only for a non-rootless Engine on this Linux Host's own kernel; every other Engine carries administrative requests only. */
  readonly dataStreams: DataStreams
}

/** Digest-pinned image with `sh`, `cat`, `grep`, `bash`, and the helper at `/opt/orsus/helper` (for example `env-core`). */
export const E2E_IMAGE = process.env.ORSUS_ENV_IMAGE

/**
 * Directory holding each stack's helper socket root. It must be visible to the Engine for bind mounts, which
 * a VM-backed Engine such as Colima limits to shared directories (the home directory); the default suits a native Linux Engine.
 */
const E2E_ROOT = process.env.ORSUS_ENV_E2E_ROOT ?? '/tmp'

function defaultDockerSocket(): string {
  const host = process.env.DOCKER_HOST
  return host?.startsWith('unix://') === true ? host.slice('unix://'.length) : '/var/run/docker.sock'
}

function defaultPodmanSocket(): string {
  const runtime = process.env.XDG_RUNTIME_DIR
  return runtime === undefined ? '/run/podman/podman.sock' : `${runtime}/podman/podman.sock`
}

async function describeTarget(socketPath: string): Promise<{ flavor: EngineFlavor; rootless: boolean } | undefined> {
  const client = new EngineClient({ socketPath, apiVersion: '', requestTimeoutMs: 2000 })
  // An absent or silent socket means the runtime is not installed here; the target skips.
  return Promise.all([client.version(), client.info()]).then(([version, info]) => {
    const described = describeEngine(version, info)
    return { flavor: described.flavor, rootless: described.rootless }
  }, () => undefined)
}

/**
 * Probe the configured Docker and Podman sockets.
 * @returns one target per runtime kind; unreachable or mismatched sockets are marked not ready.
 */
export async function discoverTargets(): Promise<RuntimeTarget[]> {
  const targets: RuntimeTarget[] = []
  for (const kind of ['docker', 'podman'] as const) {
    const socketPath = kind === 'docker'
      ? process.env.ORSUS_ENV_DOCKER_SOCKET ?? defaultDockerSocket()
      : process.env.ORSUS_ENV_PODMAN_SOCKET ?? defaultPodmanSocket()
    const described = await describeTarget(socketPath)
    const matches = described !== undefined && (kind === 'podman') === (described.flavor === 'podman')
    const skipReason = !matches
      ? `no ${kind} Engine answers on its socket`
      : E2E_IMAGE === undefined || !isDigestPinnedImageRef(E2E_IMAGE)
        ? 'ORSUS_ENV_IMAGE must name a digest-pinned image'
        : undefined
    const dataStreams = process.platform === 'linux' && described?.flavor === 'docker-engine' && !described.rootless ? 'sockets' : 'admin-only'
    targets.push({ kind, socketPath, ready: skipReason === undefined, skipReason, dataStreams })
  }
  return targets
}

/** A running environment service over a real Engine socket with a unique name prefix. */
export interface Stack {
  readonly ctx: Context
  readonly engine: EngineClient
  readonly prefix: string
  readonly owner: EnvironmentOwner
  readonly actor: EnvironmentActor
  /**
   * Provision an environment of the e2e image with one `workspace` volume.
   * @param posture - network posture; the default `disabled` needs no egress service.
   */
  provision(posture?: 'disabled' | 'strict' | 'balanced'): Promise<EnvironmentRecord>
  /** Stop everything and remove every object under the prefix, even after a failed test. */
  close(): Promise<void>
}

/**
 * Mount the environment service and the docker provider over a real Engine.
 * @param target - a ready runtime target.
 * @param mountEgress - optional step that mounts `ctx.egress` (with Host-side test hooks) before the docker plugin loads.
 * @returns the stack; callers must `close()` it.
 */
export async function openStack(
  target: RuntimeTarget,
  mountEgress?: (ctx: Context, socketRoot: string) => Promise<void>,
): Promise<Stack> {
  const prefix = `dshe2e-${Math.random().toString(36).slice(2, 10)}`
  const root = await mkdtemp(join(E2E_ROOT, 'orsus-e2e-'))
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date()) }), EnvironmentConfig({
    providers: ['docker'],
    defaultImage: E2E_IMAGE,
    defaultMemoryMiB: 512,
    defaultCpus: 1,
  }))
  await mountEgress?.(ctx, root)
  await ctx.plugin(createEnvironmentDockerPlugin({}), Config({
    socketPath: target.socketPath as string,
    socketRoot: root,
    dataStreams: target.dataStreams,
    namePrefix: prefix,
  }))
  const engine = new EngineClient({ socketPath: target.socketPath as string, apiVersion: '', requestTimeoutMs: 30_000 })
  const owner: EnvironmentOwner = { kind: 'resident', id: 'e2e' }
  const actor: EnvironmentActor = { kind: 'system', id: 'e2e' }
  return {
    ctx,
    engine,
    prefix,
    owner,
    actor,
    provision: async (posture = 'disabled') => {
      const spec = await ctx.environments.resolve({
        provider: 'docker',
        image: ImageRef(E2E_IMAGE as string),
        network: { posture },
        volumes: [{ name: 'workspace', mountPath: '/workspace', readOnly: false }],
      })
      return ctx.environments.provision(spec, owner, actor)
    },
    close: async () => {
      const failures: unknown[] = []
      for (const record of ctx.environments.list({ provider: 'docker' })) {
        await ctx.environments.destroy(record.id, actor, { keepVolumes: false }).then(undefined, (error: unknown) => {
          failures.push(error)
        })
      }
      await ctx.fiber.dispose()
      const left = await engine.listOwned(prefix)
      for (const name of left.containers) await engine.removeContainer(name)
      for (const name of left.networks) await engine.removeNetwork(name)
      for (const name of left.volumes) await engine.removeVolume(name)
      await rm(root, { recursive: true, force: true })
      if (failures.length > 0) throw new AggregateError(failures, 'environments could not be destroyed')
    },
  }
}

/**
 * Read a JSON document from the Engine API without going through the provider, so a probe checks
 * the container as the Engine reports it.
 * @param socketPath - Engine socket.
 * @param path - API path; the request carries no version prefix, so the Engine answers in its own newest version.
 * @returns the parsed document.
 */
export async function rawGet(socketPath: string, path: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path, method: 'GET', agent: false }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.once('end', () => { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) })
      res.once('error', reject)
    })
    req.once('error', reject)
    req.end()
  })
}
