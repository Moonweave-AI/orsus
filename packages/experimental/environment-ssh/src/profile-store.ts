/**
 * Durable SSH profile store backed by `ctx.storageDomain` when mounted,
 * with an atomic JSON file fallback under `$ORSUS_HOME/ssh-profiles.json`.
 * Never persists plaintext passwords or passphrases.
 * @module @moonweaveai/orsus-experimental-environment-ssh/profile-store
 */

import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { resolveOrsusHome } from '@moonweaveai/orsus-home-paths'
import { defineDomain, domainTable, type Domain, type DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { z } from 'zod'
import { SSH_ALIAS_PATTERN } from './alias.ts'
import type { SshProfile, SshProfileHealth } from './types.ts'

const HEX_64 = /^[0-9a-f]{64}$/
const HOST_SAFE = /^[a-zA-Z0-9][a-zA-Z0-9_.:@-]*$/
const USERNAME_SAFE = /^$|^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$/
const CREDENTIAL_REF_SAFE = /^[A-Za-z_][A-Za-z0-9_]*$/
const PROXY_JUMP_SAFE = /^[a-zA-Z0-9_][a-zA-Z0-9_.:@,-]*$/

/** Strict Zod schema for one persisted {@link SshProfileHealth} record. */
export const sshProfileHealthSchema: z.ZodType<SshProfileHealth> = z.object({
  ok: z.boolean(),
  latencyMs: z.number().nonnegative(),
  checkedAt: z.number().int().nonnegative(),
  remoteOs: z.string().min(1).optional(),
  hasNode: z.boolean().optional(),
  hasHelper: z.boolean().optional(),
  error: z.string().optional(),
}).strict()

/**
 * Strict Zod schema for one durable {@link SshProfile} record.
 * Unknown keys — including any plaintext `password`, `passphrase`, or `secret` — are rejected.
 */
export const sshProfileSchema: z.ZodType<SshProfile> = z.object({
  id: z.string().min(1),
  alias: z.string().regex(SSH_ALIAS_PATTERN, 'alias must be a valid SSH alias without "@"'),
  host: z.string().regex(HOST_SAFE, 'host must be a valid hostname, IP, or OpenSSH alias'),
  port: z.number().int().min(1).max(65535),
  username: z.string().regex(USERNAME_SAFE, 'username contains invalid characters'),
  authMethod: z.enum(['agent', 'key', 'password', 'ssh-config']),
  identityFile: z.string().min(1).refine(v => !v.startsWith('-') && !/[\r\n\0]/u.test(v)).optional(),
  credentialRef: z.string().regex(CREDENTIAL_REF_SAFE, 'credentialRef must be a valid credential reference name').optional(),
  proxyJump: z.string().regex(PROXY_JUMP_SAFE, 'proxyJump contains invalid characters').optional(),
  remoteWorkdir: z.string().startsWith('/', 'remoteWorkdir must be an absolute POSIX path').optional(),
  helperPath: z.string().startsWith('/', 'helperPath must be an absolute POSIX path').optional(),
  helperHash: z.string().regex(HEX_64, 'helperHash must be a lowercase SHA-256 hex digest').optional(),
  knownHostFingerprint: z.string().min(1).optional(),
  strictHostKeyChecking: z.enum(['yes', 'accept-new']),
  forwardAgent: z.boolean().optional(),
  keepaliveSeconds: z.number().int().min(1).max(3600).optional(),
  autoReconnect: z.boolean(),
  lastHealth: sshProfileHealthSchema.optional(),
  source: z.enum(['manual', 'ssh-config', 'static']).optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
}).strict()

const jsonStoreSchema = z.object({
  version: z.literal(1),
  profiles: z.array(sshProfileSchema),
}).strict()

/** Storage domain specification for `ssh_profiles`. Version 1. */
export const sshProfilesDomainSpec = defineDomain({
  name: 'ssh_profiles',
  version: 1,
  tables: {
    profiles: domainTable<string, SshProfile>(sshProfileSchema),
  },
})

/** Opened handle of the `ssh_profiles` storage domain. */
export type SshProfilesDomain = Domain<typeof sshProfilesDomainSpec>

/** Options configuring {@link SshProfileStore}. */
export interface SshProfileStoreOptions {
  /** Mounted `ctx.storageDomain` facility; takes precedence over the JSON fallback when supplied. */
  readonly storageDomain?: DomainFacility | undefined
  /** Explicit JSON store file path used when `storageDomain` is unavailable; defaults to `$ORSUS_HOME/ssh-profiles.json`. */
  readonly jsonPath?: string | undefined
}

/**
 * Durable store for SSH connection profiles.
 * Uses `ctx.storageDomain` when mounted, otherwise persists atomically to `$ORSUS_HOME/ssh-profiles.json`.
 */
export class SshProfileStore {
  private readonly records = new Map<string, SshProfile>()
  private readonly jsonPath: string
  private storageDomain: DomainFacility | undefined
  private domain: SshProfilesDomain | undefined
  private writeQueue: Promise<unknown> = Promise.resolve()
  private opened = false
  private closed = false

  /**
   * @param options - storage domain facility and/or explicit JSON fallback path.
   */
  constructor(options: SshProfileStoreOptions = {}) {
    this.storageDomain = options.storageDomain
    this.jsonPath = options.jsonPath ?? join(resolveOrsusHome(), 'ssh-profiles.json')
  }

  private isClosed(): boolean {
    return this.closed
  }

  /**
   * Attach a late-mounted `ctx.storageDomain` facility, hydrating stored SQLite rows and syncing
   * any already-loaded profiles into the domain so subsequent mutations persist in SQLite.
   * @param storageDomain - mounted storage domain facility.
   * @returns current merged list of stored SSH profiles.
   */
  async attachStorageDomain(storageDomain: DomainFacility): Promise<readonly SshProfile[]> {
    if (this.closed) return this.list()
    if (this.domain !== undefined && this.storageDomain === storageDomain) return this.list()
    this.storageDomain = storageDomain
    const openedDomain = await storageDomain.open(sshProfilesDomainSpec)
    if (this.isClosed()) {
      await openedDomain.close()
      return this.list()
    }
    this.domain = openedDomain
    const table = openedDomain.table('profiles')
    for (const [, profile] of table.entries()) {
      if (!this.records.has(profile.id)) {
        this.records.set(profile.id, profile)
      }
    }
    for (const profile of this.records.values()) {
      if (table.get(profile.id) === undefined) {
        await table.put(profile.id, profile)
      }
    }
    this.opened = true
    return this.list()
  }

  /**
   * Open the backing store and hydrate all saved SSH profiles into memory.
   * Safe to call multiple times; subsequent calls are no-ops.
   */
  async open(): Promise<void> {
    if (this.opened) return
    if (this.storageDomain !== undefined) {
      this.domain = await this.storageDomain.open(sshProfilesDomainSpec)
      for (const [, profile] of this.domain.table('profiles').entries()) {
        this.records.set(profile.id, profile)
      }
      this.opened = true
      return
    }
    try {
      const raw = await readFile(this.jsonPath, 'utf8')
      const parsed = jsonStoreSchema.parse(JSON.parse(raw))
      for (const profile of parsed.profiles) {
        this.records.set(profile.id, profile)
      }
    } catch (error) {
      if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
    }
    this.opened = true
  }

  /**
   * List all stored SSH profiles sorted by alias ascending.
   * @returns snapshot array of stored profiles.
   */
  list(): readonly SshProfile[] {
    return [...this.records.values()].sort((a, b) => a.alias.localeCompare(b.alias))
  }

  /**
   * Look up one stored SSH profile by id.
   * @param id - profile identifier.
   * @returns the matching profile, or `undefined` when absent.
   */
  get(id: string): SshProfile | undefined {
    return this.records.get(id)
  }

  /**
   * Look up one stored SSH profile by OpenSSH alias.
   * @param alias - profile alias.
   * @returns the matching profile, or `undefined` when absent.
   */
  getByAlias(alias: string): SshProfile | undefined {
    for (const profile of this.records.values()) {
      if (profile.alias === alias) return profile
    }
    return undefined
  }

  /**
   * Look up one stored SSH profile by either id or alias.
   * @param idOrAlias - profile id or alias.
   * @returns the matching profile, or `undefined` when absent.
   */
  find(idOrAlias: string): SshProfile | undefined {
    return this.records.get(idOrAlias) ?? this.getByAlias(idOrAlias)
  }

  /**
   * Persist one validated SSH profile, replacing any existing entry with the same id.
   * @param profile - complete profile record (strictly checked against {@link sshProfileSchema}).
   * @returns the stored profile record.
   */
  async put(profile: SshProfile): Promise<SshProfile> {
    this.assertOpen()
    const validated = sshProfileSchema.parse(profile)
    return this.enqueue(async () => {
      if (this.domain !== undefined) {
        await this.domain.table('profiles').put(validated.id, validated)
        this.records.set(validated.id, validated)
        return validated
      }
      this.records.set(validated.id, validated)
      await this.flushJson()
      return validated
    })
  }

  /**
   * Remove one SSH profile by id.
   * @param id - profile identifier to delete.
   * @returns `true` if a profile existed and was removed, `false` otherwise.
   */
  async delete(id: string): Promise<boolean> {
    this.assertOpen()
    return this.enqueue(async () => {
      if (!this.records.has(id)) return false
      if (this.domain !== undefined) {
        await this.domain.table('profiles').delete(id)
        this.records.delete(id)
        return true
      }
      this.records.delete(id)
      await this.flushJson()
      return true
    })
  }

  /**
   * Update the cached {@link SshProfileHealth} on an existing profile.
   * @param id - profile identifier.
   * @param health - freshly measured probe result.
   * @returns the updated profile, or `undefined` if `id` no longer exists.
   */
  async updateHealth(id: string, health: SshProfileHealth): Promise<SshProfile | undefined> {
    const existing = this.records.get(id)
    if (existing === undefined) return undefined
    const validatedHealth = sshProfileHealthSchema.parse(health)
    return this.put({ ...existing, lastHealth: validatedHealth, updatedAt: Date.now() })
  }

  /** Drain pending writes and close the underlying storage domain if open. */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.writeQueue.catch(() => undefined)
    const domain = this.domain
    this.domain = undefined
    await domain?.close()
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('SshProfileStore is closed')
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(work, work)
    this.writeQueue = next.then(() => undefined, () => undefined)
    return next
  }

  private async flushJson(): Promise<void> {
    const dir = dirname(this.jsonPath)
    await mkdir(dir, { recursive: true })
    const payload = `${JSON.stringify({ version: 1, profiles: this.list() }, null, 2)}\n`
    const tempPath = `${this.jsonPath}.${process.pid}.${randomUUID()}.tmp`
    try {
      await writeFile(tempPath, payload, { encoding: 'utf8', mode: 0o600 })
      if (process.platform !== 'win32') {
        await chmod(tempPath, 0o600).catch(() => {})
      }
      await rename(tempPath, this.jsonPath)
    } catch (error) {
      await rm(tempPath, { force: true }).catch((_rmError: unknown) => {
        // Preserve the original write or rename error when temp cleanup fails.
      })
      throw error
    }
  }
}
