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
  /** @param ctx - Host context where the member-preferences service may be mounted. */
  constructor(ctx: Context) {
    super(ctx, 'memberPreferencesController', { namespace: 'memberPreferences' })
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
    return this.run(() => this.service().update(this.member(), patch, expectedRevision))
  }

  /**
   * Return the caller's appearance to the defaults.
   * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
   * @returns preferences after the write.
   * @throws RemoteError as {@link update}.
   */
  @Remote
  reset(expectedRevision: number | undefined): Promise<MemberPreferencesView> {
    return this.run(() => this.service().reset(this.member(), expectedRevision))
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
    return this.run(() => this.service().saveTheme(this.member(), theme, expectedRevision))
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
    return this.run(() => this.service().deleteTheme(this.member(), id, expectedRevision))
  }

  private member(): string {
    if (principalOf(this.ctx.invocation) !== undefined) {
      throw new RemoteError('member-preferences/forbidden', 'Preferences are edited from the owner session.', {})
    }
    return OWNER_MEMBER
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
