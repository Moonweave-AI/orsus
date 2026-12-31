/** Local account directory. Registration and password checks stay here; the platform grant still authorizes product features. */
import { largerPicture } from './profile-fields.ts'
import { newResetCode, resetDigest, resetPolicy } from './password-recovery.ts'
import { randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { credentialKey, type CredentialKey, type CredentialRecord } from '@moonweaveai/orsus-credentials'
import { z } from 'zod'

const KEYLEN = 32
/** Fixed salt used when the email is absent, so rejection does not return faster than a real check. */
const DUMMY_SALT = Buffer.alloc(16, 7)
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const DIRECTORY_KEY = credentialKey('orsus-account-platform', 'identity')
/** Non-UUID sentinel tagging sessions created while signed out so they never cross into a later sign-in. */
const PRE_LOGIN_SESSION_OWNER = 'pre-login'

const providerLink = z.string().min(1).optional()
const userRecord = z.object({
  id: z.uuid(),
  email: z.string(),
  name: z.string(),
  /** Account handle (such as GitHub login or email local-part). */
  handle: z.string().optional(),
  /** Picture URL from the provider. A local avatar does not replace this. */
  picture: z.string().optional(),
  /** Name edited inside Orsus. Absent means the provider name is shown. */
  displayName: z.string().optional(),
  /** Picture edited inside Orsus, as a data URL. Absent means the provider picture is shown. */
  displayAvatar: z.string().optional(),
  reset: z.object({ digest: z.string(), issued: z.number() }).optional(),
  password: z.object({ salt: z.string(), hash: z.string() }).optional(),
  providers: z.object({ google: providerLink, github: providerLink, apple: providerLink, email: providerLink }),
})
const directoryRecord = z.object({
  version: z.literal(1),
  activeUserId: z.uuid().nullable(),
  users: z.array(userRecord),
  /** Account that owns sessions and workspaces created before ownership was recorded. */
  legacyOwnerId: z.uuid().optional(),
  /** Session id to the account that created it. */
  owners: z.record(z.string(), z.string()).optional(),
  /** Workspace id to the accounts that created or attached it. */
  workspaceOwners: z.record(z.string(), z.array(z.string())).optional(),
})

/** One stored person. Password material is never copied out of the directory. */
export interface DirectoryUser {
  readonly id: string
  readonly email: string
  readonly name: string
  /** Account handle (GitHub login or email local-part), null when unavailable. */
  readonly handle: string | null
  /** Provider picture, null when that login had none. */
  readonly picture: string | null
  /** Orsus-only name, null when the provider name is shown. */
  readonly displayName: string | null
  /** Orsus-only picture, null when the provider picture is shown. */
  readonly displayAvatar: string | null
  /** External and email providers linked to this account. */
  readonly providers: readonly DirectoryAuthProvider[]
}

/** Person a provider or the auth broker proved, and whether that proof added them to this device. */
export interface AdmittedUser extends DirectoryUser {
  /** True when this device did not know the person before. */
  readonly created: boolean
}

/** Why a directory change was refused. */
export type DirectoryErrorCode = 'invalid' | 'conflict' | 'rejected' | 'storage'
/** Directory mutation failure with a display-safe reason code. */
export class DirectoryError extends Error {
  /** @param code - stable reason the caller can show without the stored record. */
  constructor(readonly code: DirectoryErrorCode) {
    super(`account directory: ${code}`)
    this.name = 'DirectoryError'
  }
}

/** External OAuth provider subjects linked to one person. */
export type DirectoryProvider = 'google' | 'github' | 'apple'
/** Authentication provider linked to one person, including email/password. */
export type DirectoryAuthProvider = DirectoryProvider | 'email'

/** Credential record access used by the directory. */
export interface DirectoryStore {
  /** @param key - record address. */
  readRecord(key: CredentialKey): Promise<CredentialRecord | undefined>
  /**
   * @param key - record address.
   * @param mutate - replacement for the current record.
   */
  modifyRecord(
    key: CredentialKey, mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined>
}

type StoredUser = z.infer<typeof userRecord>
type StoredDirectory = z.infer<typeof directoryRecord>

/** People who can register and sign in on this device, separate from the platform grant. */
export class AccountDirectory {
  /** @param store - credential store that already serializes record writes. */
  constructor(private readonly store: DirectoryStore) {}

  /**
   * Create an email account.
   * @param email - address the person typed.
   * @param password - secret they chose.
   * @param displayName - optional display name chosen during registration.
   * @returns the new person, not yet the active session.
   */
  async register(email: string, password: string, displayName?: string): Promise<DirectoryUser> {
    const normalized = normalizeEmail(email)
    assertPassword(password)
    const display = displayName === undefined ? '' : displayName.trim().slice(0, 200)
    const passwordRecord = await passwordMaterial(password)
    return this.update((directory) => {
      if (directory.users.some(user => user.email === normalized)) throw new DirectoryError('conflict')
      const user: StoredUser = {
        id: randomUUID(),
        email: normalized,
        name: display || nameFromEmail(normalized),
        handle: nameFromEmail(normalized),
        password: passwordRecord,
        providers: { email: normalized },
      }
      directory.users.push(user)
      return publicUser(user)
    })
  }

  /** Issue a recovery code for a password account after its cooldown.
   * @param email - normalized delivery address.
   * @returns the private code for the mail transport, if delivery is due.
   */
  async issueReset(email: string): Promise<string | undefined> {
    const address = normalizeEmail(email), code = newResetCode(), digest = await resetDigest(code)
    return this.update((directory) => {
      const user = directory.users.find(person => person.email === address)
      const now = Date.now()
      if (!user?.password || (user.reset && user.reset.issued + resetPolicy.cooldown > now)) return undefined
      user.reset = { digest, issued: now }
      return code
    })
  }

  /** Invalidate a code whose email could not be delivered.
   * @param code - undelivered code.
   */
  async cancelReset(code: string): Promise<void> {
    const digest = await resetDigest(code)
    await this.update((directory) => {
      const user = directory.users.find(person => person.reset?.digest === digest)
      if (user) delete user.reset
    })
  }

  /** Replace the password and consume its unexpired code in one credential write.
   * @param code - code from the account mailbox.
   * @param password - replacement password.
   */
  async resetPassword(code: string, password: string): Promise<void> {
    assertPassword(password)
    if (!/^[a-f0-9]{32}$/i.test(code.trim())) throw new DirectoryError('invalid')
    const digest = await resetDigest(code)
    if (!(await this.read()).users.some(person => person.reset?.digest === digest)) throw new DirectoryError('rejected')
    const material = await passwordMaterial(password)
    await this.update((directory) => {
      const user = directory.users.find(person => person.reset?.digest === digest)
      if (!user?.reset || user.reset.issued + resetPolicy.lifetime <= Date.now()) throw new DirectoryError('rejected')
      user.password = material
      delete user.reset
    })
  }

  /**
   * Remember an account the auth broker already accepted.
   * @param id - broker account id.
   * @param email - normalized address from the broker.
   * @param name - display name from the broker, or empty to derive one from the address.
   * @param handle - optional account handle from the broker.
   * @param picture - optional avatar URL from the broker.
   * @returns the local person for that address.
   */
  async admitRemote(id: string, email: string, name: string, handle = '', picture = ''): Promise<AdmittedUser> {
    const normalized = normalizeEmail(email)
    if (!z.uuid().safeParse(id).success) throw new DirectoryError('invalid')
    const display = name.trim().slice(0, 200) || nameFromEmail(normalized)
    const syncedHandle = handle.trim().replace(/^@+/u, '').slice(0, 64) || nameFromEmail(normalized)
    const syncedPicture = picture.trim().slice(0, 2_000)
    return this.update((directory) => {
      const existing = directory.users.find(user => user.email === normalized)
      if (existing !== undefined) {
        if (existing.handle === undefined && syncedHandle !== '') existing.handle = syncedHandle
        if (existing.picture === undefined && syncedPicture !== '') existing.picture = syncedPicture
        if (existing.providers.email === undefined) existing.providers.email = normalized
        return { ...publicUser(existing), created: false }
      }
      const user: StoredUser = {
        id, email: normalized, name: display, handle: syncedHandle,
        ...(syncedPicture === '' ? {} : { picture: syncedPicture }),
        providers: { email: normalized },
      }
      directory.users.push(user)
      return { ...publicUser(user), created: true }
    })
  }

  /**
   * Accept an email and password.
   * @param email - address the person typed.
   * @param password - secret they typed.
   * @returns the matching person.
   */
  async login(email: string, password: string): Promise<DirectoryUser> {
    const normalized = normalizeEmail(email)
    assertPassword(password)
    const directory = await this.read()
    const user = directory.users.find(item => item.email === normalized)
    const salt = user?.password === undefined ? DUMMY_SALT : Buffer.from(user.password.salt, 'base64url')
    const actual = await hashPassword(password, salt)
    const expected = user?.password === undefined ? undefined : Buffer.from(user.password.hash, 'base64url')
    if (user === undefined || expected === undefined || expected.byteLength !== actual.byteLength || !timingSafeEqual(expected, actual)) {
      throw new DirectoryError('rejected')
    }
    return publicUser(user)
  }

  /**
   * Create a person from a provider subject.
   * @param provider - which provider proved the subject.
   * @param subject - stable provider account id.
   * @param email - verified address from that provider.
   * @param name - display name, or empty when the provider omitted one.
   * @returns the new person.
   */
  async registerProvider(provider: DirectoryProvider, subject: string, email: string, name: string): Promise<DirectoryUser> {
    const normalized = normalizeEmail(email)
    const providerSubject = requireSubject(subject)
    return this.update((directory) => {
      if (directory.users.some(user => user.email === normalized || user.providers[provider] === providerSubject)) {
        throw new DirectoryError('conflict')
      }
      const user: StoredUser = {
        id: randomUUID(), email: normalized, name: name.trim() || nameFromEmail(normalized), providers: { [provider]: providerSubject },
      }
      directory.users.push(user)
      return publicUser(user)
    })
  }

  /**
   * Create or reuse the person a provider just proved.
   * @param provider - which provider proved the subject.
   * @param subject - stable provider account id.
   * @param email - verified address from that provider.
   * @param name - display name, or empty when the provider omitted one.
   * @param picture - provider avatar URL, or empty when unavailable.
   * @param handle - provider handle (such as GitHub login), or empty when unavailable.
   * @returns the person who may now be signed in.
   */
  async admitProvider(provider: DirectoryProvider, subject: string, email: string, name: string, picture = '', handle = ''): Promise<AdmittedUser> {
    const normalized = normalizeEmail(email)
    const providerSubject = requireSubject(subject)
    const syncedName = name.trim().slice(0, 200)
    const syncedPicture = largerPicture(picture.trim().slice(0, 2_000))
    const syncedHandle = handle.trim().replace(/^@+/u, '').slice(0, 64)
    return this.update((directory) => {
      const linked = directory.users.find(user => user.providers[provider] === providerSubject)
      const byEmail = directory.users.find(user => user.email === normalized)
      if (linked !== undefined && byEmail !== undefined && linked.id !== byEmail.id) throw new DirectoryError('conflict')
      const user = linked ?? byEmail
      if (user === undefined) {
        const created: StoredUser = {
          id: randomUUID(), email: normalized, name: syncedName || nameFromEmail(normalized),
          handle: syncedHandle || nameFromEmail(normalized),
          ...(syncedPicture === '' ? {} : { picture: syncedPicture }),
          providers: { [provider]: providerSubject },
        }
        directory.users.push(created)
        return { ...publicUser(created), created: true }
      }
      if (
        user.providers[provider] !== undefined
        && user.providers[provider] !== providerSubject
        && user.providers[provider] !== user.email
      ) {
        throw new DirectoryError('conflict')
      }
      user.providers[provider] = providerSubject
      if (syncedName !== '') user.name = syncedName
      if (syncedPicture !== '') user.picture = syncedPicture
      if (syncedHandle !== '') user.handle = syncedHandle
      else if (user.handle === undefined) user.handle = nameFromEmail(normalized)
      return { ...publicUser(user), created: false }
    })
  }

  /**
   * Change the name or picture shown in Orsus. The provider account is not updated.
   * @param id - active person.
   * @param name - replacement name, or null to show the provider name again.
   * @param avatar - data URL, or null to show the provider picture again. Undefined leaves the current picture.
   * @returns the updated person.
   */
  async updateLocalProfile(id: string, name: string | null | undefined, avatar: string | null | undefined): Promise<DirectoryUser> {
    const displayName = name === undefined || name === null ? undefined : name.trim().slice(0, 200)
    if (name !== undefined && name !== null && displayName === '') throw new DirectoryError('invalid')
    if (typeof avatar === 'string' && (avatar.length > 200_000 || !avatar.startsWith('data:image/'))) throw new DirectoryError('invalid')
    return this.update((directory) => {
      const user = directory.users.find(item => item.id === id)
      if (user === undefined || directory.activeUserId !== id) throw new DirectoryError('rejected')
      if (name === null) delete user.displayName
      else if (displayName !== undefined) user.displayName = displayName
      if (avatar === null) delete user.displayAvatar
      else if (avatar !== undefined) user.displayAvatar = avatar
      return publicUser(user)
    })
  }

  /**
   * Sessions the active person may see. The first signed-in person adopts
   * unowned legacy user sessions created before ownership tracking, excluding
   * pre-login stubs and unowned internal `resident-*` sessions.
   * @param ids - session ids being listed.
   * @returns the ids that belong to the active person. An unused directory shows every id. After any person exists, signing out shows none.
   */
  async visibleSessions(ids: readonly string[]): Promise<ReadonlySet<string>> {
    return this.update((directory) => {
      const active = directory.activeUserId
      if (active === null) return directory.users.length === 0 ? new Set(ids) : new Set<string>()
      if (directory.legacyOwnerId === undefined) directory.legacyOwnerId = active
      const owners = directory.owners ?? {}
      const visible = new Set<string>()
      for (const id of ids) {
        const owner = owners[id]
        if (owner === active || (owner === undefined && directory.legacyOwnerId === active && !id.startsWith('resident-'))) {
          visible.add(id)
        }
      }
      return visible
    })
  }

  /**
   * Remember who created a session. Sessions created while signed out are tagged
   * with a pre-login sentinel so they do not leak across a subsequent sign-in.
   * @param id - new session id.
   */
  async noteSession(id: string): Promise<void> {
    await this.update((current) => {
      if (current.activeUserId === null) {
        if (current.owners?.[id] !== undefined) return undefined
        current.owners = { ...current.owners, [id]: PRE_LOGIN_SESSION_OWNER }
        return undefined
      }
      current.owners = { ...current.owners, [id]: current.activeUserId }
      return undefined
    })
  }

  /**
   * Workspaces the active person may see. The first signed-in person adopts workspaces created before ownership was recorded.
   * @param ids - workspace ids being listed.
   * @returns the ids that belong to the active person. An unused directory shows every id. After any person exists, signing out shows none.
   */
  async visibleWorkspaces(ids: readonly string[]): Promise<ReadonlySet<string>> {
    return this.update((directory) => {
      const active = directory.activeUserId
      if (active === null) return directory.users.length === 0 ? new Set(ids) : new Set<string>()
      if (directory.legacyOwnerId === undefined) directory.legacyOwnerId = active
      const workspaceOwners = { ...directory.workspaceOwners }
      const visible = new Set<string>()
      let adopted = false
      for (const id of ids) {
        const owners = workspaceOwners[id]
        if (owners !== undefined && owners.length > 0) {
          if (owners.includes(active)) visible.add(id)
        } else if (directory.legacyOwnerId === active) {
          workspaceOwners[id] = [active]
          adopted = true
          visible.add(id)
        }
      }
      if (adopted) directory.workspaceOwners = workspaceOwners
      return visible
    })
  }

  /**
   * Remember that the active person created or attached a workspace.
   * @param id - workspace id.
   */
  async noteWorkspace(id: string): Promise<void> {
    const directory = await this.read()
    if (directory.activeUserId === null) return
    await this.update((current) => {
      const active = current.activeUserId
      if (active === null) return undefined
      const existing = current.workspaceOwners?.[id] ?? []
      if (existing.includes(active)) return undefined
      current.workspaceOwners = { ...current.workspaceOwners, [id]: [...existing, active] }
      return undefined
    })
  }

  /**
   * Check whether any account exists in the directory.
   * @returns true when at least one person is registered.
   */
  async hasUsers(): Promise<boolean> {
    return (await this.read()).users.length > 0
  }

  /**
   * List all accounts registered in the local directory.
   * @returns public directory records without password material.
   */
  async listUsers(): Promise<readonly DirectoryUser[]> {
    return (await this.read()).users.map(publicUser)
  }

  /**
   * Link a verified provider subject to an existing directory account.
   * @param provider - provider that verified the subject.
   * @param subject - stable provider account identifier.
   * @param email - verified address used to find an existing account.
   * @param name - provider display name; existing directory names remain unchanged.
   * @returns the linked account; rejects absent accounts or conflicting provider subjects.
   */
  async loginProvider(provider: DirectoryProvider, subject: string, email: string, name: string): Promise<DirectoryUser> {
    const normalized = normalizeEmail(email)
    const providerSubject = requireSubject(subject)
    void name
    return this.update((directory) => {
      const linked = directory.users.find(user => user.providers[provider] === providerSubject)
      const byEmail = directory.users.find(user => user.email === normalized)
      const user = linked ?? byEmail
      if (user === undefined) throw new DirectoryError('rejected')
      if (user.providers[provider] !== undefined && user.providers[provider] !== providerSubject) throw new DirectoryError('conflict')
      user.providers[provider] = providerSubject
      return publicUser(user)
    })
  }

  /**
   * Remember who completed sign-in.
   * @param id - directory user id.
   */
  async activate(id: string): Promise<void> {
    await this.update((directory) => {
      if (!directory.users.some(user => user.id === id)) throw new DirectoryError('rejected')
      directory.activeUserId = id
      return undefined
    })
  }

  /** Forget the active person without deleting accounts. Absent directories stay absent. */
  async clearActive(): Promise<void> {
    if (await this.store.readRecord(DIRECTORY_KEY) === undefined) return
    await this.update((directory) => {
      directory.activeUserId = null
      return undefined
    })
  }

  /**
   * Read the currently active directory account.
   * @returns the person whose sign-in completed, if one is active.
   */
  async active(): Promise<DirectoryUser | undefined> {
    const directory = await this.read()
    const user = directory.users.find(item => item.id === directory.activeUserId)
    return user === undefined ? undefined : publicUser(user)
  }

  private async read(): Promise<StoredDirectory> {
    const record = await this.store.readRecord(DIRECTORY_KEY)
    if (record === undefined) return { version: 1, activeUserId: null, users: [] }
    if (record.kind !== 'grant') throw new DirectoryError('storage')
    const parsed = directoryRecord.safeParse(record.payload)
    if (!parsed.success) throw new DirectoryError('storage')
    return parsed.data
  }

  /** Change the directory. An unchanged one is not written: every write announces itself, and its readers would ask again. */
  private async update<T>(change: (directory: StoredDirectory) => T | Promise<T>): Promise<T> {
    let result: T | undefined
    let failed: DirectoryError | undefined
    const state = { applied: false }
    await this.store.modifyRecord(DIRECTORY_KEY, async (current) => {
      const directory = current === undefined ? { version: 1 as const, activeUserId: null, users: [] } : parseStored(current)
      const before = JSON.stringify(directory)
      try { result = await change(directory); state.applied = true }
      catch (error) {
        /* v8 ignore start -- directory mutations throw DirectoryError; other throws are store faults */
        if (!(error instanceof DirectoryError)) throw error
        /* v8 ignore stop */
        failed = error
        return undefined
      }
      return JSON.stringify(directory) === before ? undefined : { kind: 'grant', payload: directory }
    })
    if (failed !== undefined) throw failed
    if (!state.applied) throw new DirectoryError('storage')
    return result as T
  }
}

function parseStored(record: CredentialRecord): StoredDirectory {
  if (record.kind !== 'grant') throw new DirectoryError('storage')
  const parsed = directoryRecord.safeParse(record.payload)
  if (!parsed.success) throw new DirectoryError('storage')
  return parsed.data
}

function publicUser(user: StoredUser): DirectoryUser {
  const providers: DirectoryAuthProvider[] = []
  if (user.providers.google !== undefined) providers.push('google')
  if (user.providers.github !== undefined) providers.push('github')
  if (user.providers.apple !== undefined) providers.push('apple')
  if (user.providers.email !== undefined || user.password !== undefined) providers.push('email')
  return {
    id: user.id, email: user.email, name: user.name,
    handle: user.handle ?? nameFromEmail(user.email),
    picture: user.picture ?? null, displayName: user.displayName ?? null, displayAvatar: user.displayAvatar ?? null,
    providers,
  }
}

function normalizeEmail(email: string): string {
  const normalized = email.trim().toLowerCase()
  if (normalized.length > 320 || !EMAIL.test(normalized)) throw new DirectoryError('invalid')
  return normalized
}

function assertPassword(password: string): void {
  if (password.length < 8 || password.length > 128) throw new DirectoryError('invalid')
}

function requireSubject(subject: string): string {
  const value = subject.trim()
  if (value.length < 1 || value.length > 512) throw new DirectoryError('invalid')
  return value
}

function nameFromEmail(email: string): string {
  return email.slice(0, email.indexOf('@'))
}

async function passwordMaterial(password: string): Promise<{ salt: string; hash: string }> {
  const salt = randomBytes(16)
  const hash = await hashPassword(password, salt)
  return { salt: salt.toString('base64url'), hash: hash.toString('base64url') }
}

function hashPassword(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, KEYLEN, (error, derived) => {
      /* v8 ignore start -- scrypt reports an OS fault; a normal password resolves */
      if (error) {
        reject(error)
        return
      }
      /* v8 ignore stop */
      resolve(derived)
    })
  })
}
