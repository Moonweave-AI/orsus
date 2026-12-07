/**
 * Graceful Client adapter for the optional `sshProfiles` Remote namespace (P2-1 SSH Profile store).
 * Allows the Environment tab's SSH Profile Manager modal to list, create, update, delete, test,
 * and import `~/.ssh/config` profiles when mounted, without requiring a hard Cordis inject dependency.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/ssh-profiles
 */

import type { Context } from '@moonweaveai/cordis'
import type { RemoteResult } from '@moonweaveai/orsus-typert-protocol'

/** One SSH connection profile managed in the Environment Control Plane. */
export interface SshProfileItem {
  /** Stable profile identifier. */
  readonly id: string
  /** OpenSSH alias or readable display name. */
  readonly name: string
  /** Hostname or IP address. */
  readonly host: string
  /** TCP port number; defaults to 22. */
  readonly port: number
  /** Remote login username. */
  readonly username: string
  /** Optional path to private key file. */
  readonly identityFile?: string | undefined
  /** Optional OpenSSH ProxyJump bastion specification. */
  readonly proxyJump?: string | undefined
  /** Optional default remote workspace directory. */
  readonly workspace?: string | undefined
}

/** Form payload submitted when creating or updating an SSH profile. */
export interface SshProfileInput {
  /** Existing id when editing, omitted when creating. */
  readonly id?: string | undefined
  /** OpenSSH alias or display name. */
  readonly name: string
  /** Hostname or IP address. */
  readonly host: string
  /** TCP port number. */
  readonly port: number
  /** Remote username. */
  readonly username: string
  /** Optional private key path. */
  readonly identityFile?: string | undefined
  /** Optional ProxyJump target. */
  readonly proxyJump?: string | undefined
  /** Optional remote workspace directory. */
  readonly workspace?: string | undefined
}

/** Result of testing connectivity to one SSH profile. */
export interface SshProfileTestResult {
  /** Whether the SSH handshake/probe succeeded. */
  readonly ok: boolean
  /** Measured round-trip latency in milliseconds when reachable. */
  readonly latencyMs?: number | undefined
  /** Optional diagnostic detail on failure. */
  readonly error?: string | undefined
}

/** Result of importing profiles from `~/.ssh/config`. */
export interface SshProfileImportResult {
  /** Number of newly imported or updated profiles. */
  readonly imported: number
  /** Resulting profile list when returned directly. */
  readonly profiles?: readonly SshProfileItem[] | undefined
}

/** Normalized client interface over P2-1's optional `sshProfiles` Remote service. */
export interface SshProfilesRemote {
  /**
   * List saved SSH profiles.
   * @param signal - cancels the request.
   * @returns list of SSH profiles.
   */
  list(signal?: AbortSignal): Promise<readonly SshProfileItem[]>
  /**
   * Create or update an SSH profile.
   * @param input - profile fields.
   * @param signal - cancels the request.
   * @returns saved profile record.
   */
  save(input: SshProfileInput, signal?: AbortSignal): Promise<SshProfileItem>
  /**
   * Delete an SSH profile by id.
   * @param id - profile identifier.
   * @param signal - cancels the request.
   */
  remove(id: string, signal?: AbortSignal): Promise<void>
  /**
   * Probe SSH connectivity and measure latency.
   * @param id - profile identifier.
   * @param signal - cancels the probe.
   * @returns connectivity outcome and latency.
   */
  test(id: string, signal?: AbortSignal): Promise<SshProfileTestResult>
  /**
   * Import host entries from the user's `~/.ssh/config`.
   * @param signal - cancels the import.
   * @returns count of imported profiles and optional updated list.
   */
  importConfig(signal?: AbortSignal): Promise<SshProfileImportResult>
}

function unwrapResult<T>(raw: unknown): T {
  if (typeof raw === 'object' && raw !== null && 'ok' in raw) {
    const res = raw as RemoteResult<T>
    if (res.ok) return res.value
    throw new Error(res.error.message)
  }
  return raw as T
}

function normalizeProfile(raw: unknown): SshProfileItem | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const obj = raw as Record<string, unknown>
  const id = typeof obj.id === 'string' && obj.id.length > 0
    ? obj.id
    : typeof obj.alias === 'string' ? obj.alias : typeof obj.name === 'string' ? obj.name : undefined
  const host = typeof obj.host === 'string' ? obj.host : typeof obj.hostname === 'string' ? obj.hostname : undefined
  if (id === undefined || host === undefined) return undefined
  const name = typeof obj.name === 'string' && obj.name.length > 0
    ? obj.name
    : typeof obj.alias === 'string' && obj.alias.length > 0 ? obj.alias : id
  const username = typeof obj.username === 'string'
    ? obj.username
    : typeof obj.user === 'string' ? obj.user : ''
  const port = typeof obj.port === 'number' && Number.isFinite(obj.port) && obj.port > 0 ? obj.port : 22
  const workspace = typeof obj.workspace === 'string' && obj.workspace !== ''
    ? obj.workspace
    : typeof obj.remoteWorkdir === 'string' && obj.remoteWorkdir !== '' ? obj.remoteWorkdir : undefined
  return {
    id,
    name,
    host,
    port,
    username,
    ...(typeof obj.identityFile === 'string' && obj.identityFile !== '' ? { identityFile: obj.identityFile } : {}),
    ...(typeof obj.proxyJump === 'string' && obj.proxyJump !== '' ? { proxyJump: obj.proxyJump } : {}),
    ...(workspace !== undefined ? { workspace } : {}),
  }
}

type AnyRemoteFn = (...args: unknown[]) => Promise<unknown>

function methodOf(
  target: Record<string, unknown>,
  names: readonly string[],
): { readonly name: string; readonly fn: AnyRemoteFn } | undefined {
  for (const name of names) {
    const candidate = target[name]
    if (typeof candidate === 'function') return { name, fn: candidate.bind(target) as AnyRemoteFn }
  }
  return undefined
}

function toUpsertProfilePayload(input: SshProfileInput): Record<string, unknown> {
  return {
    ...(input.id !== undefined && input.id.length > 0 ? { id: input.id } : {}),
    alias: input.name,
    host: input.host,
    port: input.port,
    username: input.username,
    ...(input.identityFile !== undefined && input.identityFile !== '' ? { identityFile: input.identityFile } : {}),
    ...(input.proxyJump !== undefined && input.proxyJump !== '' ? { proxyJump: input.proxyJump } : {}),
    ...(input.workspace !== undefined && input.workspace !== '' ? { remoteWorkdir: input.workspace } : {}),
  }
}

/**
 * Adapt a dynamically discovered `remote.sshProfiles` namespace (mounted by P2-1) into {@link SshProfilesRemote}.
 * @param ctx - Client Cordis context.
 * @returns normalized `SshProfilesRemote` adapter, or `undefined` when `sshProfiles` is not mounted.
 */
export function resolveSshProfilesRemote(ctx: Context): SshProfilesRemote | undefined {
  const fromKey: unknown = ctx.get('remote.sshProfiles' as string)
  const remoteRoot: unknown = ctx.get('remote' as string)
  const fromRemote = typeof remoteRoot === 'object' && remoteRoot !== null && 'sshProfiles' in remoteRoot
    ? (remoteRoot as Record<string, unknown>).sshProfiles
    : undefined
  const raw = fromKey ?? fromRemote
  if (typeof raw !== 'object' || raw === null) return undefined
  const target = raw as Record<string, unknown>
  const listMethod = methodOf(target, ['listProfiles', 'list'])
  if (listMethod === undefined) return undefined
  const createMethod = methodOf(target, ['upsertProfile', 'create', 'add', 'save', 'upsert'])
  const updateMethod = methodOf(target, ['upsertProfile', 'update', 'save', 'upsert'])
  const deleteMethod = methodOf(target, ['deleteProfile', 'delete', 'remove'])
  const testMethod = methodOf(target, ['testConnection', 'test', 'probe'])
  const importMethod = methodOf(target, ['importSshConfig', 'importConfig', 'importFromConfig'])

  return {
    async list(signal) {
      const value = unwrapResult<unknown>(await listMethod.fn(signal))
      const candidate = typeof value === 'object' && value !== null && 'profiles' in value
        ? (value as Record<string, unknown>).profiles
        : undefined
      const rows = Array.isArray(value) ? value : Array.isArray(candidate) ? candidate : []
      return rows.map(normalizeProfile).filter((item): item is SshProfileItem => item !== undefined)
    },
    async save(input, signal) {
      const method = input.id !== undefined && updateMethod !== undefined ? updateMethod : createMethod
      if (method === undefined) throw new Error('SSH profile save is unavailable')
      let rawResult: unknown
      if (method.name === 'upsertProfile') {
        rawResult = await method.fn(toUpsertProfilePayload(input), signal)
      } else if (input.id !== undefined && method === updateMethod && updateMethod?.name !== createMethod?.name) {
        rawResult = await method.fn(input.id, input, signal)
      } else {
        rawResult = await method.fn(input, signal)
      }
      const value = unwrapResult<unknown>(rawResult)
      const normalized = normalizeProfile(value)
      return normalized ?? { ...input, id: input.id ?? input.name }
    },
    async remove(id, signal) {
      if (deleteMethod === undefined) throw new Error('SSH profile delete is unavailable')
      unwrapResult<unknown>(await deleteMethod.fn(id, signal))
    },
    async test(id, signal) {
      if (testMethod === undefined) throw new Error('SSH profile test is unavailable')
      const value = unwrapResult<unknown>(await testMethod.fn(id, signal))
      if (typeof value === 'object' && value !== null) {
        const obj = value as Record<string, unknown>
        return {
          ok: obj.ok === true || obj.reachable === true || obj.connected === true,
          ...(typeof obj.latencyMs === 'number' ? { latencyMs: obj.latencyMs } : {}),
          ...(typeof obj.error === 'string' ? { error: obj.error } : {}),
        }
      }
      return { ok: Boolean(value) }
    },
    async importConfig(signal) {
      if (importMethod === undefined) throw new Error('SSH config import is unavailable')
      const rawResult = importMethod.name === 'importSshConfig'
        ? await importMethod.fn({}, signal)
        : await importMethod.fn(signal)
      const value = unwrapResult<unknown>(rawResult)
      if (typeof value === 'number') return { imported: value }
      if (Array.isArray(value)) {
        const profiles = value.map(normalizeProfile).filter((item): item is SshProfileItem => item !== undefined)
        return { imported: profiles.length, profiles }
      }
      if (typeof value === 'object' && value !== null) {
        const obj = value as Record<string, unknown>
        if (Array.isArray(obj.imported)) {
          const profiles = obj.imported.map(normalizeProfile).filter((item): item is SshProfileItem => item !== undefined)
          return { imported: profiles.length, profiles }
        }
        const list = Array.isArray(obj.profiles)
          ? obj.profiles.map(normalizeProfile).filter((item): item is SshProfileItem => item !== undefined)
          : undefined
        const count = typeof obj.imported === 'number'
          ? obj.imported
          : typeof obj.count === 'number' ? obj.count : (list?.length ?? 0)
        return { imported: count, ...(list === undefined ? {} : { profiles: list }) }
      }
      return { imported: 0 }
    },
  }
}
