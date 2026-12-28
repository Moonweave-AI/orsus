/**
 * Helper links: the SSH runtime seam of the provider, the default `@moonweaveai/orsus-ssh`
 * implementation for static aliases, and the auto-bootstrapping reconnecting factory for
 * dynamic {@link SshProfile} targets.
 * @module @moonweaveai/orsus-experimental-environment-ssh/link
 */

import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import { orsusCachePath } from '@moonweaveai/orsus-home-paths'
import type { RemoteHelperConnection } from '@moonweaveai/orsus-remote-helper'
import {
  SshConnection,
  bootstrapRemoteHelper,
  type RemoteRuntimeSource,
  type SshCommandExecutor,
  type SshConnectionStateChange,
  type SshRuntimeLimit,
  type SshSecretResolver,
  type SshSessionPool,
  type SshSetupProgress,
} from '@moonweaveai/orsus-ssh'
import type { SshAliasConnectionConfig } from './alias.ts'
import { sshSessionKey, sshTargetOf } from './profile-target.ts'
import type { SshProfile } from './types.ts'

/** One live helper session to an SSH host. */
export interface SshHelperLink {
  /**
   * Verified helper connection over the session. Requests, process observation, stream forwarding,
   * and PTC launch coordinates all use this one connection; the link owns it, so callers must not
   * `dispose()` it.
   */
  readonly connection: RemoteHelperConnection
  /**
   * Optional state-transition subscription exposed by reconnecting links.
   * @param listener - callback receiving `'connecting' | 'connected' | 'reconnecting' | 'disconnected'`.
   * @returns disposer removing the listener.
   */
  readonly onStateChange?: ((listener: (change: SshConnectionStateChange) => void) => () => void) | undefined
  /** Why the server serves files only, when it cannot run the helper. */
  readonly limit?: SshRuntimeLimit | undefined
  /**
   * Run remote helper cleanup, then release the SSH session; idempotent.
   * @returns resolution once the session is released.
   */
  dispose(): Promise<void>
}

/** Opens helper links; the provider owns every link it opens. */
export interface SshHelperLinkFactory {
  /**
   * Connect to the helper of one alias and verify its identity.
   * @param alias - OpenSSH host alias.
   * @param config - deployment-owned helper coordinates for `alias`.
   * @param signal - cancels the attempt; the SSH process is stopped and the call rejects without waiting for the handshake deadline.
   * @returns a verified link.
   */
  open(alias: string, config: SshAliasConnectionConfig, signal?: AbortSignal): Promise<SshHelperLink>
}

/**
 * Link factory over `@moonweaveai/orsus-ssh`: each link owns one `SshConnection` in its own
 * Cordis context, so aliases never share the `ctx.ssh` slot of the Host context.
 */
export const sshConnectionLinks: SshHelperLinkFactory = {
  async open(alias, config, signal) {
    signal?.throwIfAborted()
    // Disposing a Cordis fiber waits for its startup to settle, so a cancelled handshake is stopped
    // through the connection itself: disposing it kills the SSH process and fails the startup.
    let connection: SshConnection | undefined
    const adopt = (owned: SshConnection): void => { connection = owned }
    class OwnedSshConnection extends SshConnection {
      constructor(ctx: Context, owned: ConstructorParameters<typeof SshConnection>[1]) {
        super(ctx, owned)
        adopt(this)
      }
    }
    const root = new Context()
    const fiber = root.plugin(OwnedSshConnection, { host: alias, ...config })
    const cancelled = Promise.withResolvers<never>()
    const onAbort = (): void => { cancelled.reject(signal?.reason) }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      await Promise.race([fiber, cancelled.promise])
    } catch (error: unknown) {
      await connection?.dispose()
      await fiber.dispose()
      throw error
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
    const active = root.ssh
    return {
      connection: active,
      ...(typeof active.onStateChange === 'function' ? { onStateChange: listener => active.onStateChange(listener) } : {}),
      dispose: () => fiber.dispose(),
    }
  },
}

/** Opens helper links directly for dynamic {@link SshProfile} records with auto-bootstrap and auto-reconnect. */
export interface SshProfileLinkFactory {
  /**
   * Bootstrap (when needed) and connect to a dynamic SSH profile.
   * @param profile - durable SSH profile record.
   * @param resolveSecret - optional lazy secret resolver backed by `ctx.credentials`.
   * @param signal - cancels bootstrap, including a transfer of Node.js, or the handshake.
   * @param onProgress - observes the steps of preparing the server.
   * @returns a live helper link (reconnecting when `profile.autoReconnect` is enabled).
   */
  openProfile(
    profile: SshProfile,
    resolveSecret?: SshSecretResolver,
    signal?: AbortSignal,
    onProgress?: (progress: SshSetupProgress) => void,
  ): Promise<SshHelperLink>
  /**
   * Close the connections kept for a profile after its release, when it was changed or removed.
   * @param profileId - profile identifier.
   */
  forget?(profileId: string): Promise<void>
  /**
   * Close every connection kept after a release.
   * @returns resolution once they are closed.
   */
  close?(): Promise<void>
}

/** Options configuring {@link createProfileSshLinkFactory}. */
export interface ProfileSshLinkFactoryOptions {
  /** Optional Host context for registering the reconnecting helper connection. */
  readonly hostCtx?: Context | undefined
  /** Optional deployment-owned known_hosts file for bootstrap and helper traffic. */
  readonly knownHostsFile?: string | undefined
  /** Optional OpenSSH client config file read instead of the person's default one. */
  readonly sshConfigFile?: string | undefined
  /** Optional SSH command runner override used by helper bootstrap in tests. */
  readonly executor?: SshCommandExecutor | undefined
  /** Optional client platform override. */
  readonly platform?: NodeJS.Platform | undefined
  /** Read the PTC worker source a Node host receives; defaults to {@link readPtcBootstrap}. */
  readonly ptcBootstrap?: (() => Promise<string>) | undefined
  /** Where Node.js for a server without one comes from; defaults to the pinned release kept in the Orsus cache. */
  readonly runtime?: RemoteRuntimeSource | undefined
  /** Node.js programs of a server looked for besides `PATH` and the home folder; defaults to the usual system places. */
  readonly systemNodePaths?: readonly string[] | undefined
  /** Keeps one signed-in client through checking, preparing and starting the helper. */
  readonly sessions?: SshSessionPool | undefined
  /** How long a released connection stays open for the next use of the same host; `0` closes it at once. */
  readonly idleMs?: number | undefined
}

/**
 * Read the built PTC worker of the installed Node runtime. It imports only Node built-ins, so one file runs on the host.
 * @returns the worker's ESM source.
 */
export function readPtcBootstrap(): Promise<string> {
  const manifest = fileURLToPath(import.meta.resolve('@moonweaveai/orsus-ptc-runtime-node/package.json'))
  return readFile(join(dirname(manifest), 'lib', 'process.js'), 'utf8')
}

/**
 * Create the canonical dynamic-profile link factory using {@link bootstrapRemoteHelper}
 * and {@link SshConnection} (with exponential-backoff auto-reconnect when enabled).
 * @param options - optional Host context, command executor, and platform overrides.
 * @returns profile link factory.
 */
export function createProfileSshLinkFactory(options: ProfileSshLinkFactoryOptions = {}): SshProfileLinkFactory {
  const open = async (
    profile: SshProfile,
    resolveSecret?: SshSecretResolver,
    signal?: AbortSignal,
    onProgress?: (progress: SshSetupProgress) => void,
  ): Promise<SshHelperLink> => {
    signal?.throwIfAborted()
    const ptcBootstrap = await (options.ptcBootstrap ?? readPtcBootstrap)()
    const target = sshTargetOf(profile, options)
    const session = options.sessions === undefined || options.executor !== undefined
      ? undefined : { pool: options.sessions, key: sshSessionKey(profile) }
    const prepare = (shared: typeof session) => bootstrapRemoteHelper({
      ...target,
      session: shared,
      strictHostKeyChecking: profile.strictHostKeyChecking,
      forwardAgent: profile.forwardAgent,
      keepaliveSeconds: profile.keepaliveSeconds,
      helperPath: profile.helperPath,
      helperHash: profile.helperHash,
      remoteWorkdir: profile.remoteWorkdir,
      resolveSecret,
      platform: options.platform,
      ptcBootstrap,
      runtime: options.runtime ?? { cacheDirectory: orsusCachePath('node-runtimes') },
      systemNodePaths: options.systemNodePaths,
      onProgress,
    }, signal, options.executor)
    let bootstrapped = await prepare(session)
    // The session that checked the server now starts the helper, carrying any file the server lacks.
    let held = bootstrapped.mode === 'posix-fallback' || session === undefined ? undefined : await session.pool.take(session.key)
    if (bootstrapped.mode !== 'posix-fallback' && bootstrapped.install !== undefined) {
      // Without that session the files are sent by commands of their own.
      if (held === undefined) bootstrapped = await prepare(undefined)
      else held.before(bootstrapped.install)
    }

    if (bootstrapped.mode === 'posix-fallback') {
      const fallback = bootstrapped.connection
      return {
        connection: fallback,
        limit: bootstrapped.limit,
        dispose: () => fallback.dispose(),
      }
    }

    const { host, ...destination } = target
    const connectionConfig: SshAliasConnectionConfig = {
      launch: bootstrapped.launch,
      helper: bootstrapped.helper,
      helperHash: bootstrapped.helperHash,
      workspace: bootstrapped.workspace,
      ...destination,
      strictHostKeyChecking: profile.strictHostKeyChecking,
      ...(profile.forwardAgent === undefined ? {} : { forwardAgent: profile.forwardAgent }),
      ...(profile.keepaliveSeconds === undefined ? {} : { keepaliveSeconds: profile.keepaliveSeconds }),
      autoReconnect: profile.autoReconnect,
      ...(resolveSecret === undefined ? {} : { resolveSecret }),
      ...(options.platform === undefined ? {} : { platform: options.platform }),
      ...(held === undefined ? {} : {
        // A reconnect signs in anew: the server has the files by then.
        takeSession: () => {
          const next = held
          held = undefined
          return Promise.resolve(next)
        },
      }),
    }

    onProgress?.({ stage: 'start' })
    // A session the helper's client did not take is closed, also when the connection failed.
    const link = await sshConnectionLinks.open(host, connectionConfig, signal).finally(() => { held?.close() })
    const remoteHelper = options.hostCtx?.get('remoteHelper')
    if (remoteHelper !== undefined) {
      const regName = `ssh:${profile.alias}`
      const unregister = remoteHelper.replaceConnection(regName, link.connection)
      return {
        connection: link.connection,
        onStateChange: link.onStateChange,
        dispose: async () => {
          try {
            await unregister()
          } finally {
            await link.dispose()
          }
        },
      }
    }
    return link
  }
  return keepIdle(open, options.idleMs ?? 0)
}

/** A released connection waiting for the next use of its host. */
interface Kept {
  readonly profileId: string
  readonly link: SshHelperLink
  readonly timer: NodeJS.Timeout
  readonly unwatch: (() => void) | undefined
}

/** Keep released connections open for `idleMs`, so that using a host again needs no new sign-in. */
function keepIdle(open: SshProfileLinkFactory['openProfile'], idleMs: number): SshProfileLinkFactory {
  const kept = new Map<string, Kept>()
  const forgotten = new Map<string, number>()
  let closed = false
  const take = (key: string): SshHelperLink | undefined => {
    const entry = kept.get(key)
    if (entry === undefined) return undefined
    kept.delete(key)
    clearTimeout(entry.timer)
    entry.unwatch?.()
    return entry.link
  }
  const lease = (key: string, profileId: string, link: SshHelperLink): SshHelperLink => {
    let lost = false
    const unwatch = link.onStateChange?.((change) => { if (change.state !== 'connected') lost = true })
    const generation = forgotten.get(profileId) ?? 0
    let released: Promise<void> | undefined
    return {
      ...link,
      dispose: () => released ??= (async () => {
        unwatch?.()
        const stale = closed || lost || generation !== (forgotten.get(profileId) ?? 0) || kept.has(key)
        if (idleMs <= 0 || link.limit !== undefined || stale) {
          await link.dispose()
          return
        }
        const drop = (): void => { void take(key)?.dispose().catch(() => {}) }
        const timer = setTimeout(drop, idleMs)
        timer.unref()
        kept.set(key, {
          profileId, link, timer,
          unwatch: link.onStateChange?.((change) => { if (change.state !== 'connected') drop() }),
        })
      })(),
    }
  }
  const disposeKept = async (matches: (entry: Kept) => boolean): Promise<void> => {
    const keys = [...kept].filter(([, entry]) => matches(entry)).map(([key]) => key)
    await Promise.all(keys.map(async (key) => { await take(key)?.dispose() }))
  }
  return {
    async openProfile(profile, resolveSecret, signal, onProgress) {
      signal?.throwIfAborted()
      const key = sshSessionKey(profile)
      const link = take(key) ?? await open(profile, resolveSecret, signal, onProgress)
      return lease(key, profile.id, link)
    },
    forget: (profileId) => {
      forgotten.set(profileId, (forgotten.get(profileId) ?? 0) + 1)
      return disposeKept(entry => entry.profileId === profileId)
    },
    close: () => {
      closed = true
      return disposeKept(() => true)
    },
  }
}
