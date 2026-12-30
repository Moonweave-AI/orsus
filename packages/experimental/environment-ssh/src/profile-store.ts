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
  problem: z.enum(['unknown-host-key', 'changed-host-key', 'auth', 'key-file', 'unknown-host', 'refused', 'timeout', 'no-route',
    'no-client', 'old-node', 'vpn-down', 'fake-dns', 'slow', 'other']).optional(),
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
  label: z.string().min(1).max(64).optional(),
  hidden: z.boolean().optional(),
  port: z.number().int().min(1).max(65535),
  username: z.string().regex(USERNAME_SAFE, 'username contains invalid characters'),
  authMethod: z.enum(['agent', 'key', 'password', 'ssh-config']),
  identityFile: z.string().min(1).refine(v => !v.startsWith('-') && !/[\r\n\0]/u.test(v)).optional(),
  credentialRef: z.string().regex(CREDENTIAL_REF_SAFE, 'credentialRef must be a valid credential reference name').optional(),
  proxyJump: z.string().regex(PROXY_JUMP_SAFE, 'proxyJump contains invalid characters').optional(),
  proxyCommand: z.string().min(1).refine(v => !/[\r\n\0]/u.test(v), 'proxyCommand must not contain control characters').optional(),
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
  private readonly storageDomain: DomainFacility | undefined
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
    return this.enqueue(async () => {
      if (this.closed || this.domain !== undefined) return this.list()
      await this.load(storageDomain)
      return this.list()
    })
  }

  /** Open the backing store once, serialized with profile mutations and late storage attachment. */
  async open(): Promise<void> {
    return this.enqueue(async () => {
      if (!this.opened && !this.closed) await this.load(this.storageDomain)
    })
  }

  private async load(storageDomain?: DomainFacility): Promise<void> {
    let fallback: readonly SshProfile[] | undefined
    try {
      const raw = await readFile(this.jsonPath, 'utf8')
      fallback = jsonStoreSchema.parse(JSON.parse(raw.replace(/^\uFEFF/u, ''))).profiles
    } catch (error) {
      if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
    }
    const merged = new Map<string, SshProfile>()
    const domain = await storageDomain?.open(sshProfilesDomainSpec)
    try {
      if (this.isClosed()) return
      const table = domain?.table('profiles')
      for (const [id, profile] of table?.entries() ?? []) merged.set(id, profile)
      const aliases = new Set([...merged.values()].map(profile => profile.alias))
      for (const profile of fallback ?? []) {
        if (merged.has(profile.id)) continue
        if (aliases.has(profile.alias)) throw new Error(`Duplicate SSH profile alias "${profile.alias}" during migration`)
        aliases.add(profile.alias)
        merged.set(profile.id, profile)
      }
      if (table !== undefined && fallback !== undefined) {
        // Each insert is idempotent. Keep the source intact until every row is durable.
        for (const [id, profile] of merged) {
          if (table.get(id) === undefined) await table.put(id, profile)
        }
        await rename(this.jsonPath, `${this.jsonPath}.migrated-${randomUUID()}`)
      }
      this.records.clear()
      for (const [id, profile] of merged) this.records.set(id, profile)
      this.domain = domain
      this.opened = true
    } finally {
      if (domain !== this.domain) await domain?.close()
    }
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
    return this.enqueue(() => this.persist(validated))
  }

  private async persist(profile: SshProfile): Promise<SshProfile> {
    const other = this.getByAlias(profile.alias)
    if (other !== undefined && other.id !== profile.id) throw new Error(`Duplicate SSH profile alias "${profile.alias}"`)
    if (this.domain !== undefined) {
      await this.domain.table('profiles').put(profile.id, profile)
    } else {
      await this.flushJson([...this.list().filter(item => item.id !== profile.id), profile])
    }
    this.records.set(profile.id, profile)
    return profile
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
      } else {
        await this.flushJson(this.list().filter(item => item.id !== id))
      }
      this.records.delete(id)
      return true
    })
  }

  /**
   * Update the cached {@link SshProfileHealth} on an existing profile.
   * @param id - profile identifier.
   * @param health - freshly measured probe result.
   * @param expected - snapshot the probe measured.
   * @returns the updated profile, or `undefined` after a concurrent edit or deletion.
   */
  async updateHealth(id: string, health: SshProfileHealth, expected?: SshProfile): Promise<SshProfile | undefined> {
    this.assertOpen()
    const validatedHealth = sshProfileHealthSchema.parse(health)
    return this.enqueue(async () => {
      const existing = this.records.get(id)
      if (existing === undefined || (expected !== undefined && expected !== existing)) return undefined
      return this.persist({ ...existing, lastHealth: validatedHealth, updatedAt: Date.now() })
    })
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

  private async flushJson(profiles: readonly SshProfile[]): Promise<void> {
    const dir = dirname(this.jsonPath)
    await mkdir(dir, { recursive: true })
    const payload = `${JSON.stringify({ version: 1, profiles }, null, 2)}\n`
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
