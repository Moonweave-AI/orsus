/**
 * Value types of per-member preferences. Browser-safe: no runtime imports.
 * @module @moonweaveai/cantilune-member-preferences/types
 */

/** Hex color `#rrggbb` in a theme spec; validated at the storage boundary. */
export type HexColor = string

/** Optional per-role colors that replace generated values. */
export interface ThemeOverrides {
  /** Sidebar: one color or a two-stop gradient. */
  sidebar?: HexColor | HexColor[] | undefined
  /** Primary text. */
  text?: HexColor | undefined
  /** Success. */
  success?: HexColor | undefined
  /** Warning. */
  warning?: HexColor | undefined
  /** Danger. */
  danger?: HexColor | undefined
  /** Selection. */
  selection?: HexColor | undefined
  /** Link. */
  link?: HexColor | undefined
}

/** Versioned custom-theme specification (see client ui-theme `theme-spec`). */
export interface ThemeSpec {
  /** Spec version. */
  v: 1
  /** Base color. */
  base: HexColor
  /** Accent color. */
  accent: HexColor
  /** Contrast, 0 to 100. */
  contrast: number
  /** Saturation, 0 to 100. */
  saturation: number
  /** Optional overrides. */
  overrides?: ThemeOverrides | undefined
}

/** One member's custom theme. */
export interface CustomTheme {
  /** Stable id, prefixed `custom:`. */
  id: string
  /** Display name, unique per member. */
  name: string
  /** Generator input. */
  spec: ThemeSpec
}

/** Typography preferences. */
export interface TypographyPrefs {
  /** Interface font choice. */
  uiFont: 'system' | 'sans' | 'serif'
  /** Code font list; empty keeps the built-in stack. */
  codeFont: string
  /** Base size in px, 12 to 18. */
  baseSize: number
  /** Line spacing. */
  lineSpacing: 'compact' | 'comfortable'
}

/** Appearance preferences. */
export interface AppearancePrefs {
  /** Color mode. */
  mode: 'light' | 'dark' | 'system'
  /** Theme id for the light slot. */
  lightThemeId: string
  /** Theme id for the dark slot. */
  darkThemeId: string
  /** Typography. */
  typography: TypographyPrefs
  /** Interface density. */
  density: 'compact' | 'default' | 'comfortable'
  /** Message display. */
  messageDisplay: 'cozy' | 'compact'
  /** Corner radius. */
  shape: 'sharp' | 'default' | 'round'
  /** Reduce motion. */
  motion: 'system' | 'on' | 'off'
  /** Translucent sidebar where supported. */
  translucentSidebar: boolean
  /** Avatars change with agent state. */
  agentExpressions: boolean
  /** Reading pages use the full width by default. */
  fullWidthByDefault: boolean
}

/** Language an agent replies in. */
export type ReplyLanguage = 'match-message' | 'match-interface' | 'en' | 'zh'

/** Recurring daily window in which the member is not notified. */
export interface QuietHours {
  /** Whether the window is active. */
  enabled: boolean
  /** Window start, `HH:MM` in the member's time zone. */
  from: string
  /** Window end, `HH:MM`; an end before the start wraps past midnight. */
  to: string
}

/** Region preferences. */
export interface RegionPrefs {
  /** IANA time zone; absent follows the device. */
  timeZone?: string | undefined
  /** First day of the week. */
  weekStart: 'mon' | 'sun' | 'sat'
  /** Date format. */
  dateFormat: 'auto' | 'iso' | 'long'
  /** Interface language the member's devices use; recorded so `match-interface` reaches the Host. */
  interfaceLanguage?: 'zh' | 'en' | undefined
}

/** Home page layout and visit marker of one member. */
export interface HomePrefs {
  /** Home section ids in display order. Empty keeps the page's default order; ids missing from the list follow in default order. */
  readonly sectionOrder: readonly string[]
  /** Home section ids the member hides. Hiding deletes nothing. */
  readonly hiddenSections: readonly string[]
  /** Epoch milliseconds when the member last left Home; absent before the first visit. */
  readonly lastVisitAt?: number | undefined
}

/** One pinned or recently opened sidebar destination. */
export interface PlaceEntry {
  /** Global panel id the entry opens. */
  panel: string
  /** Label captured when the entry was recorded. */
  label: string
}

/** Sidebar Favorites (pin order) and Recent (newest first), kept per member so every device shows the same lists. */
export interface PlacesPrefs {
  /** Pinned places, at most {@link MAX_FAVORITE_PLACES}. */
  favorites: PlaceEntry[]
  /** Recently opened places, at most {@link MAX_RECENT_PLACES}. */
  recent: PlaceEntry[]
}

/** Maximum pinned places. */
export const MAX_FAVORITE_PLACES = 12
/** Maximum remembered recent places. */
export const MAX_RECENT_PLACES = 8

/** Everything stored for one member except custom themes. */
export interface MemberProfile {
  /** Appearance. */
  appearance: AppearancePrefs
  /** Agent reply language. */
  replyLanguage: ReplyLanguage
  /** Quiet hours. */
  quietHours: QuietHours
  /** Region. */
  region: RegionPrefs
  /** Home layout and last visit. */
  home: HomePrefs
  /** Sidebar Favorites and Recent. */
  places: PlacesPrefs
}

/** One member's preferences as read. */
export interface MemberPreferencesView extends MemberProfile {
  /** Revision of the profile; bumps on every accepted write. */
  revision: number
  /** The member's custom themes in creation order. */
  themes: CustomTheme[]
}

/** Typography fields to change. */
export interface TypographyPatch {
  /** Interface font choice. */
  uiFont?: TypographyPrefs['uiFont']
  /** Code font list. */
  codeFont?: string
  /** Base size in px. */
  baseSize?: number
  /** Line spacing. */
  lineSpacing?: TypographyPrefs['lineSpacing']
}

/** Appearance fields to change. */
export interface AppearancePatch {
  /** Color mode. */
  mode?: AppearancePrefs['mode']
  /** Theme id for the light slot. */
  lightThemeId?: string
  /** Theme id for the dark slot. */
  darkThemeId?: string
  /** Typography fields, merged field by field. */
  typography?: TypographyPatch
  /** Interface density. */
  density?: AppearancePrefs['density']
  /** Message display. */
  messageDisplay?: AppearancePrefs['messageDisplay']
  /** Corner radius. */
  shape?: AppearancePrefs['shape']
  /** Reduce motion. */
  motion?: AppearancePrefs['motion']
  /** Translucent sidebar. */
  translucentSidebar?: boolean
  /** Agent expressions. */
  agentExpressions?: boolean
  /** Full width by default. */
  fullWidthByDefault?: boolean
}

/** Quiet-hours fields to change. */
export interface QuietHoursPatch {
  /** Whether the window is active. */
  enabled?: boolean
  /** Window start. */
  from?: string
  /** Window end. */
  to?: string
}

/** Region fields to change. */
export interface RegionPatch {
  /** IANA zone; `null` clears it. */
  timeZone?: string | null
  /** First day of the week. */
  weekStart?: RegionPrefs['weekStart']
  /** Date format. */
  dateFormat?: RegionPrefs['dateFormat']
  /** Interface language. */
  interfaceLanguage?: RegionPrefs['interfaceLanguage']
}

/** Home fields to change. A list replaces the stored list; an empty list restores the default. */
export interface HomePatch {
  /** Section ids in display order. */
  sectionOrder?: readonly string[]
  /** Section ids to hide. */
  hiddenSections?: readonly string[]
  /** Epoch milliseconds of the member's last visit. */
  lastVisitAt?: number
}

/** Partial update of {@link MemberProfile}. */
export interface MemberProfilePatch {
  /** Appearance fields to change. */
  appearance?: AppearancePatch
  /** New reply language. */
  replyLanguage?: ReplyLanguage
  /** Quiet-hours fields to change. */
  quietHours?: QuietHoursPatch
  /** Region fields to change. */
  region?: RegionPatch
  /** Home fields to change. */
  home?: HomePatch
  /** Replaces the Favorites and Recent lists; omitted lists stay. */
  places?: Partial<PlacesPrefs>
}

/** Payload of the `member-preferences/changed` event. */
export interface MemberPreferencesChange {
  /** Member whose preferences changed. */
  principalId: string
  /** New revision. */
  revision: number
}

/** Stable failure codes of {@link MemberPreferences}. */
export type MemberPreferencesErrorCode = 'conflict' | 'invalid' | 'theme-not-found' | 'theme-name-taken'

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * One member's preferences changed durably.
     * @param change - member and new revision; clients re-read through the Remote.
     * @mode emit
     */
    'member-preferences/changed'(change: MemberPreferencesChange): void
  }
}

/** Result of saving one theme. */
export interface SavedTheme {
  /** The stored theme. */
  theme: CustomTheme
  /** Preferences after the write. */
  view: MemberPreferencesView
}
