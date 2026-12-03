/**
 * Host owner of the `memberPreferences` Remote namespace: one member's
 * appearance, custom themes, reply language, quiet hours, and region as the
 * Settings pages read and write them.
 *
 * @module @moonweaveai/dsh-api-settings-controller/src/member-preferences.ts
 */

import { Context } from '@moonweaveai/cordis'
import type { MemberPreferencesView, MemberProfilePatch, SavedTheme, ThemeSpec } from '@moonweaveai/dsh-member-preferences/types'
import { MemberPreferencesError } from '@moonweaveai/dsh-member-preferences'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'

/** Member key of the Host's local owner, whose devices share one preference record. */
export const OWNER_MEMBER = 'owner'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Host owner of the `memberPreferences` Remote namespace. */
    memberPreferencesController: MemberPreferencesController
  }
}

/**
 * Host service backing the generated `ctx.remote.memberPreferences` namespace.
 * Only the owner Peer reaches it; stale revisions report `member-preferences/conflict`
 * so the page re-reads instead of treating the write as invalid.
 */
export class MemberPreferencesController extends TypertRemoteService {
  private activeUserId: string | null = null
  private migratedOwner = false

  /** @param ctx - Host context where the member-preferences service may be mounted. */
  constructor(ctx: Context) {
    super(ctx, 'memberPreferencesController', { namespace: 'memberPreferences' })
    const syncIdentity = (identity: unknown): void => {
      const userId = extractActiveUserId(identity)
      this.activeUserId = userId
      if (userId !== null) void this.migrateOwnerToAccount(userId)
    }
    ctx.on('cantilune-account/identity-changed' as never, syncIdentity as never)
    const refreshFromAccount = (): void => {
      const account = activeAccountReader(ctx)
      if (account === undefined) return
      void account.getActiveIdentity().then(syncIdentity, () => undefined)
    }
    refreshFromAccount()
    ctx.inject(['cantiluneAccount'] as never, () => {
      refreshFromAccount()
    })
  }

  /**
   * Read the caller's preferences.
   * @returns appearance, themes, reply language, quiet hours, region, and the revision.
   * @throws RemoteError when the service is absent or the caller is not the owner.
   */
  @Remote
  get(): MemberPreferencesView {
    return this.service().get(this.member())
  }

  /**
   * Merge a patch into the caller's preferences.
   * @param patch - fields to change.
   * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
   * @returns preferences after the write.
   * @throws RemoteError `member-preferences/conflict` for a stale revision, `member-preferences/rejected` for any other refusal.
   */
  @Remote
  update(patch: MemberProfilePatch, expectedRevision: number | undefined): Promise<MemberPreferencesView> {
    return this.run(async () => this.service().update(await this.resolveMember(), patch, expectedRevision))
  }

  /**
   * Return the caller's appearance to the defaults.
   * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
   * @returns preferences after the write.
   * @throws RemoteError as {@link update}.
   */
  @Remote
  reset(expectedRevision: number | undefined): Promise<MemberPreferencesView> {
    return this.run(async () => this.service().reset(await this.resolveMember(), expectedRevision))
  }

  /**
   * Create or replace one custom theme.
   * @param theme - `id` replaces that theme; omit it to create.
   * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
   * @returns the stored theme and preferences after the write.
   * @throws RemoteError as {@link update}.
   */
  @Remote
  saveTheme(theme: { id?: string; name: string; spec: ThemeSpec }, expectedRevision: number | undefined): Promise<SavedTheme> {
    return this.run(async () => this.service().saveTheme(await this.resolveMember(), theme, expectedRevision))
  }

  /**
   * Delete one custom theme; a mode slot using it returns to the built-in theme.
   * @param id - theme id.
   * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
   * @returns preferences after the write.
   * @throws RemoteError as {@link update}.
   */
  @Remote
  deleteTheme(id: string, expectedRevision: number | undefined): Promise<MemberPreferencesView> {
    return this.run(async () => this.service().deleteTheme(await this.resolveMember(), id, expectedRevision))
  }

  private member(): string {
    const invocation = this.ctx.invocation
    if (invocation !== undefined) {
      const lookup: unknown = this.ctx.get('verifiedSpaceMember' as string)
      if (typeof lookup === 'function') {
        const verified: unknown = (lookup as (peer: unknown) => unknown)(invocation.peer)
        if (typeof verified === 'object' && verified !== null && 'principalId' in verified && typeof verified.principalId === 'string') {
          return verified.principalId
        }
      }
    }
    if (principalOf(invocation) !== undefined) {
      throw new RemoteError('member-preferences/forbidden', 'Preferences are edited from the owner session.', {})
    }
    return this.activeUserId !== null ? `account-${this.activeUserId}` : OWNER_MEMBER
  }

  private async resolveMember(): Promise<string> {
    const account = activeAccountReader(this.ctx)
    if (account !== undefined) {
      try {
        const identity = await account.getActiveIdentity()
        const userId = extractActiveUserId(identity)
        this.activeUserId = userId
        if (userId !== null) await this.migrateOwnerToAccount(userId)
      } catch {
        // Keep the last known active identity when the account reader is temporarily unavailable.
      }
    }
    return this.member()
  }

  private async migrateOwnerToAccount(userId: string): Promise<void> {
    if (this.migratedOwner) return
    const service = this.ctx.get('memberPreferences')
    if (service === undefined) return
    const target = `account-${userId}`
    const existing = service.get(target)
    if (existing.revision > 0 || existing.themes.length > 0) {
      this.migratedOwner = true
      return
    }
    const legacy = service.get(OWNER_MEMBER)
    if (legacy.revision === 0 && legacy.themes.length === 0) return
    this.migratedOwner = true
    try {
      for (const theme of legacy.themes) {
        await service.saveTheme(target, { id: theme.id, name: theme.name, spec: theme.spec })
      }
      const { timeZone, ...regionRest } = legacy.region
      await service.update(target, {
        appearance: legacy.appearance,
        replyLanguage: legacy.replyLanguage,
        quietHours: legacy.quietHours,
        region: { ...regionRest, timeZone: timeZone ?? null },
        home: legacy.home.lastVisitAt === undefined ? {} : { lastVisitAt: legacy.home.lastVisitAt },
        places: legacy.places,
      })
    } catch {
      // Migration failure leaves the target bucket readable with defaults.
    }
  }

  private service(): NonNullable<Context['memberPreferences']> {
    const service = this.ctx.get('memberPreferences')
    if (service === undefined) {
      throw new RemoteError('gateway/internal', 'member-preferences service is absent: mount @moonweaveai/dsh-member-preferences in the profile composition', {})
    }
    return service
  }

  private async run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation()
    } catch (error: unknown) {
      if (error instanceof RemoteError) throw error
      if (error instanceof MemberPreferencesError) {
        throw new RemoteError(error.code === 'conflict' ? 'member-preferences/conflict' : 'member-preferences/rejected', error.message, { code: error.code })
      }
      throw error
    }
  }
}

interface ActiveAccountReader {
  getActiveIdentity(): Promise<unknown>
}

function activeAccountReader(ctx: Context): ActiveAccountReader | undefined {
  const account = ctx.get('cantiluneAccount' as string) as Partial<ActiveAccountReader> | undefined
  return typeof account?.getActiveIdentity === 'function' ? (account as ActiveAccountReader) : undefined
}

function extractActiveUserId(identity: unknown): string | null {
  if (typeof identity === 'object' && identity !== null && 'userId' in identity && typeof identity.userId === 'string' && identity.userId !== '') {
    return identity.userId
  }
  return null
}
