/**
 * Revision-checked read and write operations on per-member preferences.
 * @module @moonweaveai/orsus-member-preferences/service
 */

import type { Domain } from '@moonweaveai/orsus-storage-domain'
import { memberPreferencesDomain, profileSchema, themeSpecSchema, type ProfileRow, type ThemeRow } from './schema.ts'
import type {
  AppearancePatch, CustomTheme, MemberPreferencesChange, MemberPreferencesErrorCode, MemberPreferencesView, MemberProfile,
  MemberProfilePatch, ThemeSpec,
} from './types.ts'

/** Open `member_preferences` storage. */
export type MemberPreferencesDomain = Domain<typeof memberPreferencesDomain>

/** Failure of a preference operation, with a stable code. */
export class MemberPreferencesError extends Error {
  /**
   * @param code - stable failure code.
   * @param message - actionable description.
   */
  constructor(readonly code: MemberPreferencesErrorCode, message: string) {
    super(message)
    this.name = 'MemberPreferencesError'
  }
}

/**
 * Built-in profile: the starting point of a member who has stored nothing, unless
 * {@link MemberPreferences.registerStartingAppearance} supplies another appearance.
 */
export const DEFAULT_PROFILE: MemberProfile = Object.freeze({
  appearance: Object.freeze({
    mode: 'system', lightThemeId: 'light', darkThemeId: 'dark',
    typography: Object.freeze({ uiFont: 'sans', codeFont: '', baseSize: 14, lineSpacing: 'comfortable' }),
    density: 'default', messageDisplay: 'cozy', shape: 'default', motion: 'system',
    translucentSidebar: false, agentExpressions: true, fullWidthByDefault: false,
  }),
  replyLanguage: 'match-message',
  quietHours: Object.freeze({ enabled: false, from: '22:00', to: '07:00' }),
  region: Object.freeze({ weekStart: 'mon', dateFormat: 'auto' }),
  home: Object.freeze({ sectionOrder: [], hiddenSections: [] }),
  places: Object.freeze({ favorites: [], recent: [] }),
} as const)

const MAX_THEMES = 50
const keyOf = (principalId: string, id: string): string => `${principalId}\u0000${id}`

/** Service over the `member_preferences` domain; every write is atomic and emits one change. */
export class MemberPreferences {
  private startingAppearance: (() => AppearancePatch) | undefined

  /**
   * @param domain - open storage.
   * @param announce - called after each durable write with the new revision.
   * @param createId - unique id source for new themes.
   */
  constructor(
    private readonly domain: MemberPreferencesDomain,
    private readonly announce: (change: MemberPreferencesChange) => void,
    private readonly createId: () => string,
  ) {}

  /**
   * Read one member's preferences; a member with no record reads the defaults at revision 0.
   * @param principalId - member.
   * @returns the current view.
   */
  get(principalId: string): MemberPreferencesView {
    const row = this.domain.table('profiles').get(principalId)
    return { ...row ?? { ...this.startingProfile(), revision: 0 }, themes: this.themesOf(principalId) }
  }

  /**
   * Start members who have stored nothing from Host-wide appearance values. The first write of any preference stores
   * them with the member's profile; {@link reset} still returns to the built-in appearance.
   * @param read - reads the current Host-wide values; called on each read and first write.
   * @returns the disposer that returns new members to the built-in appearance.
   */
  registerStartingAppearance(read: () => AppearancePatch): () => void {
    this.startingAppearance = read
    return () => { if (this.startingAppearance === read) this.startingAppearance = undefined }
  }

  /**
   * Merge a patch into the member's profile.
   * @param principalId - member.
   * @param patch - fields to change.
   * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
   * @returns the view after the write.
   * @throws MemberPreferencesError `conflict` for a stale revision, `invalid` for a rejected value or unknown custom theme slot.
   */
  update(principalId: string, patch: MemberProfilePatch, expectedRevision?: number): Promise<MemberPreferencesView> {
    return this.commit(principalId, expectedRevision, (tx) => {
      const current = this.profileIn(tx, principalId)
      const merged = this.parse({
        appearance: {
          ...current.appearance,
          ...patch.appearance,
          typography: { ...current.appearance.typography, ...patch.appearance?.typography },
        },
        replyLanguage: patch.replyLanguage ?? current.replyLanguage,
        quietHours: { ...current.quietHours, ...patch.quietHours },
        region: mergeRegion(current.region, patch.region),
        home: { ...current.home, ...patch.home },
        places: { ...current.places, ...patch.places },
      })
      for (const id of [merged.appearance.lightThemeId, merged.appearance.darkThemeId]) {
        if (id.startsWith('custom:') && tx.table('themes').get(keyOf(principalId, id)) === undefined) {
          throw new MemberPreferencesError('invalid', `Theme ${id} does not exist for this member.`)
        }
      }
      return merged
    })
  }

  /**
   * Return appearance to the defaults; custom themes, reply language, quiet hours, and region stay.
   * @param principalId - member.
   * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
   * @returns the view after the write.
   */
  reset(principalId: string, expectedRevision?: number): Promise<MemberPreferencesView> {
    return this.commit(principalId, expectedRevision, tx =>
      ({ ...this.profileIn(tx, principalId), appearance: DEFAULT_PROFILE.appearance }))
  }

  /**
   * Create a custom theme, or replace the spec and name of an existing one.
   * @param principalId - member.
   * @param input - `id` selects an existing theme; omit to create.
   * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
   * @returns the saved theme and the view after the write.
   * @throws MemberPreferencesError `invalid`, `theme-not-found`, or `theme-name-taken`.
   */
  async saveTheme(
    principalId: string, input: { id?: string; name: string; spec: ThemeSpec }, expectedRevision?: number,
  ): Promise<{ theme: CustomTheme; view: MemberPreferencesView }> {
    const parsed = themeSpecSchema.safeParse(input.spec)
    const name = input.name.trim()
    if (!parsed.success || name === '' || name.length > 60) throw new MemberPreferencesError('invalid', 'Theme needs a name of 1 to 60 characters and a valid spec.')
    const saved: { theme?: CustomTheme } = {}
    const view = await this.commit(principalId, expectedRevision, (tx) => {
      const rows = [...tx.table('themes').entries()].filter(([, row]) => row.principalId === principalId).map(([, row]) => row)
      if (input.id === undefined && rows.length >= MAX_THEMES) throw new MemberPreferencesError('invalid', `At most ${MAX_THEMES} custom themes.`)
      const existing = input.id === undefined ? undefined : rows.find(row => row.id === input.id)
      if (input.id !== undefined && existing === undefined) throw new MemberPreferencesError('theme-not-found', `Theme ${input.id} does not exist.`)
      if (rows.some(row => row.id !== input.id && row.name.toLowerCase() === name.toLowerCase())) {
        throw new MemberPreferencesError('theme-name-taken', `A theme named "${name}" already exists.`)
      }
      const row: ThemeRow = {
        id: existing?.id ?? `custom:${this.createId()}`, name, spec: parsed.data, principalId,
        seq: existing?.seq ?? rows.reduce((max, entry) => Math.max(max, entry.seq + 1), 0),
      }
      tx.table('themes').put(keyOf(principalId, row.id), row)
      saved.theme = { id: row.id, name: row.name, spec: row.spec }
      return this.profileIn(tx, principalId)
    })
    return { theme: saved.theme as CustomTheme, view }
  }

  /**
   * Delete a custom theme; a mode slot that used it returns to the built-in theme for its side.
   * @param principalId - member.
   * @param id - theme id.
   * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
   * @returns the view after the write.
   * @throws MemberPreferencesError `theme-not-found`.
   */
  deleteTheme(principalId: string, id: string, expectedRevision?: number): Promise<MemberPreferencesView> {
    return this.commit(principalId, expectedRevision, (tx) => {
      if (!tx.table('themes').delete(keyOf(principalId, id))) throw new MemberPreferencesError('theme-not-found', `Theme ${id} does not exist.`)
      const current = this.profileIn(tx, principalId)
      const { appearance } = current
      return {
        ...current,
        appearance: {
          ...appearance,
          lightThemeId: appearance.lightThemeId === id ? DEFAULT_PROFILE.appearance.lightThemeId : appearance.lightThemeId,
          darkThemeId: appearance.darkThemeId === id ? DEFAULT_PROFILE.appearance.darkThemeId : appearance.darkThemeId,
        },
      }
    })
  }

  private themesOf(principalId: string): CustomTheme[] {
    return [...this.domain.table('themes').entries()]
      .map(([, row]) => row).filter(row => row.principalId === principalId)
      .sort((a, b) => a.seq - b.seq).map(({ id, name, spec }) => ({ id, name, spec }))
  }

  private profileIn(tx: Parameters<Parameters<MemberPreferencesDomain['transaction']>[0]>[0], principalId: string): MemberProfile {
    return tx.table('profiles').get(principalId) ?? this.startingProfile()
  }

  private startingProfile(): MemberProfile {
    const patch = this.startingAppearance?.()
    if (patch === undefined) return DEFAULT_PROFILE
    const { appearance } = DEFAULT_PROFILE
    return this.parse({
      ...DEFAULT_PROFILE,
      appearance: { ...appearance, ...patch, typography: { ...appearance.typography, ...patch.typography } },
    })
  }

  private parse(value: unknown): MemberProfile {
    const result = profileSchema.safeParse(value)
    if (!result.success) throw new MemberPreferencesError('invalid', `Rejected preference value: ${result.error.issues.map(issue => issue.path.join('.')).join(', ')}.`)
    return result.data
  }

  private async commit(
    principalId: string, expected: number | undefined,
    build: (tx: Parameters<Parameters<MemberPreferencesDomain['transaction']>[0]>[0]) => MemberProfile,
  ): Promise<MemberPreferencesView> {
    const revision = await this.domain.transaction((tx) => {
      const current: ProfileRow | undefined = tx.table('profiles').get(principalId)
      const at = current?.revision ?? 0
      if (expected !== undefined && expected !== at) {
        throw new MemberPreferencesError('conflict', `Preferences changed since revision ${expected}; now at ${at}.`)
      }
      const next = build(tx)
      tx.table('profiles').put(principalId, { ...next, revision: at + 1 })
      return at + 1
    })
    this.announce({ principalId, revision })
    return this.get(principalId)
  }
}

function mergeRegion(current: MemberProfile['region'], patch: MemberProfilePatch['region']): MemberProfile['region'] {
  if (patch === undefined) return current
  const { timeZone, ...rest } = patch
  const base = { ...current, ...rest }
  if (timeZone === null) {
    const { timeZone: _dropped, ...without } = base
    return without
  }
  return timeZone === undefined ? base : { ...base, timeZone }
}
