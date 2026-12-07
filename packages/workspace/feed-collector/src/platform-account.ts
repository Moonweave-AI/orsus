/** Cleanup of legacy, unverified platform credentials; these records never authenticate feeds. */
import { brandString } from '@moonweaveai/cantilune-brand'
import { credentialKey, type CredentialProvider } from '@moonweaveai/cantilune-credentials'
import { feedCatalog } from './catalog.ts'
import type { FeedAccountResult, FeedSourceId, PlatformAccountConnection } from './types.ts'

interface StoredPlatformGrant {
  account: string
  password: string
  revision: string
}

interface StoredPlatformAccounts {
  version: 1
  grants: Record<string, StoredPlatformGrant>
}

const KEY = credentialKey('feed-collector', 'platform-account')
const VALID_SOURCES = new Set<string>(feedCatalog.map(source => source.id))

function isValidField(value: string): boolean {
  return value.length > 0 && value.length <= 256 && !/[\u0000\r\n]/.test(value)
}

function isValidRevision(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

function parseStoredAccounts(value: unknown): StoredPlatformAccounts {
  if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1) {
    return { version: 1, grants: {} }
  }
  if (!('grants' in value) || !value.grants || typeof value.grants !== 'object' || Array.isArray(value.grants)) {
    return { version: 1, grants: {} }
  }
  const grants: Record<string, StoredPlatformGrant> = {}
  const storedGrants = value.grants as Record<string, unknown>
  for (const [source, raw] of Object.entries(storedGrants)) {
    if (!VALID_SOURCES.has(source) || !raw || typeof raw !== 'object') continue
    if (!('account' in raw) || typeof raw.account !== 'string' || !isValidField(raw.account)) continue
    if (!('password' in raw) || typeof raw.password !== 'string' || !isValidField(raw.password)) continue
    if (!('revision' in raw) || !isValidRevision(raw.revision)) continue
    grants[source] = {
      account: raw.account,
      password: raw.password,
      revision: raw.revision,
    }
  }
  return { version: 1, grants }
}

/** Store interface required for managing platform accounts. */
export type PlatformAccountStore = Pick<CredentialProvider, 'readRecord' | 'modifyRecord'>

/** List and remove legacy platform credentials without treating them as sign-in grants. */
export class PlatformAccounts {
  private busy = false

  constructor(
    private readonly store: PlatformAccountStore,
    private readonly lifetime: AbortSignal,
  ) {}

  /** List legacy saved account names without exposing passwords.
   * @returns Unverified saved credentials, solely for cleanup.
   */
  async connections(): Promise<PlatformAccountConnection[]> {
    const stored = await this.read()
    return Object.entries(stored.grants).map(([source, grant]) => ({
      source: brandString<FeedSourceId>(source),
      account: grant.account,
    }))
  }

  /** Read a legacy saved account name for cleanup.
   * @param source - Catalog source identifier.
   * @returns Unverified saved identity, or null when absent.
   */
  async connection(source: FeedSourceId): Promise<PlatformAccountConnection | null> {
    const stored = await this.read()
    const grant = stored.grants[source]
    return grant ? { source, account: grant.account } : null
  }

  /** Legacy credentials cannot authenticate feed requests.
   * @param source - Catalog source identifier, retained for API compatibility.
   * @returns Always null; use the verified provider's account key.
   */
  accountKey(source: FeedSourceId): Promise<null> {
    void source
    return Promise.resolve(null)
  }

  /** Legacy credentials are never supplied to feed providers.
   * @param source - Catalog source identifier, retained for API compatibility.
   * @returns Always null.
   */
  credentials(source: FeedSourceId): Promise<null> {
    void source
    return Promise.resolve(null)
  }

  /** Reject generic password sign-in without modifying saved credentials.
   * @param source - Catalog source identifier.
   * @param account - Unverified platform account name.
   * @param password - Unverified platform password or token.
   * @returns Invalid input or unavailable; sign in through the platform's browser or authorization flow.
   */
  connectResult(
    source: FeedSourceId,
    account: string,
    password: string,
  ): Promise<FeedAccountResult<PlatformAccountConnection>> {
    if (!VALID_SOURCES.has(source) || !isValidField(account.trim()) || !isValidField(password)) {
      return Promise.resolve({ ok: false, code: 'invalid-input' })
    }
    return Promise.resolve({ ok: false, code: 'unavailable' })
  }

  /** Remove the saved account and password for a feed source.
   * @param source - Catalog source identifier.
   * @returns Whether the operation succeeded.
   */
  async disconnect(source: FeedSourceId): Promise<boolean> {
    if (!VALID_SOURCES.has(source) || this.busy) return false
    this.busy = true
    try {
      await this.store.modifyRecord(KEY, (current) => {
        this.lifetime.throwIfAborted()
        const existing = parseStoredAccounts(current?.kind === 'grant' ? current.payload : undefined)
        if (!(source in existing.grants)) return Promise.resolve(undefined)
        const { [source]: _removed, ...nextGrants } = existing.grants
        return Promise.resolve({
          kind: 'grant',
          payload: { version: 1, grants: nextGrants },
        })
      })
      return true
    } catch {
      return false
    } finally {
      this.busy = false
    }
  }

  private async read(): Promise<StoredPlatformAccounts> {
    const record = await this.store.readRecord(KEY)
    return parseStoredAccounts(record?.kind === 'grant' ? record.payload : undefined)
  }
}
