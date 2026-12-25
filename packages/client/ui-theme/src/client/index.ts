/**
 * Browser theme registry over the `--dsw-*` token stylesheets. The service
 * owns the live theme preference (light/dark/system), resolves `system` through
 * `prefers-color-scheme`, and publishes immutable snapshots; it never touches
 * the DOM — ui-layout's presenter consumes the resolved snapshot. The Host
 * settings scope loads and stores the preference in the user-settings
 * document. The plugin also registers the Appearance and font settings rows
 * into the settings General section — the theme feature owns its own settings
 * surface. Desktop shortcuts adjust text, code, and terminal font sizes together.
 */
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { BoundActions } from '@moonweaveai/orsus-client-ui-slots'
import type { ShortcutCommandId } from '@moonweaveai/orsus-client-shortcuts/client'
import type { NormalizedBinding } from '@moonweaveai/orsus-client-shortcuts/protocol'
// Type-only: the ctx.configForms Context merge. Cross-plugin collaboration
// goes through the service, never a value import (client bundle purity gate).
import type { ConfigForm } from '@moonweaveai/orsus-client-ui-settings/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@moonweaveai/orsus-client-locale/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import { writeClipboard } from '@moonweaveai/orsus-client-ui-primitives'
import type { AppearanceRowInjected } from './AppearanceRow.tsx'
import { AppearanceRow } from './AppearanceRow.tsx'
import type { FontSettingsInjected } from './FontSettingsGroup.tsx'
import { FontSettingsGroup } from './FontSettingsGroup.tsx'
import { createAppearanceRowStore, createFontRowStore, type PersonalAppearance } from './settings-store.ts'
import { AppearanceSection, type AppearanceEffects, type HostAppearance } from './AppearanceSection.tsx'
import { MemberAppearanceService, type MemberPort, type MemberView, type Outcome } from './member-service.ts'
import { installThemeStyles } from './styles.ts'
import { en, zh, type ThemeKey } from './locales.ts'
import { ACCENT_SEEDS, ACCENT_TOKENS, appearanceTokens, isPickedAccent } from '../appearance-tokens.ts'
import {
  appearancePresentation, BASE_SIZE_MAX, BASE_SIZE_MIN, MEMBER_APPEARANCE_CACHE_KEY, normalizeAppearance, type AppearancePrefs,
} from '../member-appearance.ts'
import { generateTheme, parseThemeSpec, THEME_PRESETS, type ThemeSpec } from '../theme-spec.ts'
import {
  DEFAULT_ACCENT, DEFAULT_FONT_SIZES, DEFAULT_PREFERENCE, FONT_FAMILY_FIELDS, FONT_ROLES, FONT_SIZE_SPECS,
  fontFamilyVariable, isFontSize, isThemeAccent, isThemeDensity, isThemePreference, normalizeFontFamily, sectionFontSizes,
  THEME_PREFERENCE_FIELD, THEME_SETTINGS_NAMESPACE,
  type FontFamilies, type FontRole, type FontSizes, type ThemeAccent, type ThemeDensity, type ThemePreference, type ThemeSettings,
} from '../theme-settings.ts'

export type { AppearanceRowComponentProps, AppearanceRowInjected } from './AppearanceRow.tsx'
export type { FontSettingsGroupProps, FontSettingsInjected } from './FontSettingsGroup.tsx'
export type { AppearanceRowState, FontRowState } from './settings-store.ts'
export type { ThemeKey } from './locales.ts'
export { MemberAppearanceService } from './member-service.ts'
export type { MemberPort, MemberState, MemberView, StoredTheme } from './member-service.ts'
export type { FontFamilies, FontRole, FontSizes, ThemePreference, ThemeSettings } from '../theme-settings.ts'

/** Namespace owning this feature's settings-row copy. */
export const SETTINGS_NS = 'settings.theme'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The Appearance settings row's copy. */
    'settings.theme': ThemeKey
  }
}

/** Theme token dictionary: --dsw-alias-* overrides keyed by variable name. */
export type ThemeTokens = Record<string, string>

/**
 * One override-layer token value: both palette modes are mandatory (repeat
 * the same value when the token is scheme-invariant) so an override never
 * goes illegible when the user switches to the other scheme.
 */
export interface ThemeTokenModes {
  /** Value applied while the light base palette is active. */
  light: string
  /** Value applied while the dark base palette is active. */
  dark: string
}

/** Override-layer dictionary: token names to per-mode value pairs. */
export type ThemeTokenOverrides = Record<string, ThemeTokenModes>

/** One selectable theme: id, dark/light semantics, and alias-token overrides. */
export interface ThemeDefinition {
  /** Theme id (the setTheme argument for concrete themes). */
  id: string
  /**
   * Which base palette this theme builds on. The presenter switches
   * `body[data-ds-dark-theme]` from this field — never from the id.
   */
  colorScheme: 'light' | 'dark'
  /** Alias-layer overrides applied as inline CSS variables over the base palette. */
  tokens: ThemeTokens
}

/** Immutable theme state published on every change. */
export interface ThemeSnapshot {
  /** The persisted preference (may be `system`). */
  preference: ThemePreference
  /** Personal appearance controls on hosts exposing both fields. */
  appearance?: PersonalAppearance
  /** Integer px font sizes by role, each within its `FONT_SIZE_SPECS` range (`text` is the conversation content size). */
  fontSizes: FontSizes
  /** Normalized user font lists by role; `''` selects the role's built-in stack. */
  fontFamilies: FontFamilies
  /**
   * The resolved active theme (`system` resolved via prefers-color-scheme)
   * with override layers folded into its tokens (seq order, later layers win
   * per-token; each value picked for the active color scheme).
   */
  active: ThemeDefinition
  /** Registered themes in registration order. */
  themes: readonly ThemeDefinition[]
  /** Monotonic change counter (registry or active changes). */
  revision: number
}

/** One theme token exposed to pre-definition Cordis inspection. */
export interface ThemeTokenInspection {
  /** Token name accepted by {@link ThemeRuntime.overrideTokens}. */
  name: string
  /** Intended visual role. */
  description: string
  /** CSS value category. */
  valueType: string
  /** Whether override layers must supply both palette modes. */
  requiresLightAndDark: boolean
  /** CSS custom property consumed by UI styles. */
  cssVariable?: string
}

declare module '@moonweaveai/cordis' {
  interface Context {
    theme: ThemeRuntime
  }
  interface Events {
    /**
     * Theme state changed (preference switched, registry updated, or the OS
     * color scheme changed while the preference is `system`).
     * @param snapshot - Current immutable theme snapshot.
     * @mode emit
     */
    'theme/change'(snapshot: ThemeSnapshot): void
  }
}

const BUILTIN_THEMES: readonly ThemeDefinition[] = Object.freeze([
  Object.freeze({ id: 'light', colorScheme: 'light' as const, tokens: Object.freeze({}) }),
  Object.freeze({ id: 'dark', colorScheme: 'dark' as const, tokens: Object.freeze({}) }),
])

const BUILTIN_INSPECT_TOKENS: readonly ThemeTokenInspection[] = Object.freeze([
  { name: '--dsw-bg-canvas', description: 'Application base background.', valueType: 'CSS color', requiresLightAndDark: true, cssVariable: '--dsw-bg-canvas' },
  { name: '--dsw-bg-surface', description: 'Primary surface background.', valueType: 'CSS color', requiresLightAndDark: true, cssVariable: '--dsw-bg-surface' },
  { name: '--dsw-bg-raised', description: 'Secondary raised surface background.', valueType: 'CSS color', requiresLightAndDark: true, cssVariable: '--dsw-bg-raised' },
  { name: '--dsw-bg-elevated', description: 'Overlay and popover background.', valueType: 'CSS color', requiresLightAndDark: true, cssVariable: '--dsw-bg-elevated' },
  { name: '--dsw-border-subtle', description: 'Primary subtle border.', valueType: 'CSS color', requiresLightAndDark: true, cssVariable: '--dsw-border-subtle' },
  { name: '--dsw-border-default', description: 'Secondary stronger border.', valueType: 'CSS color', requiresLightAndDark: true, cssVariable: '--dsw-border-default' },
  { name: '--dsw-accent', description: 'Primary brand accent.', valueType: 'CSS color', requiresLightAndDark: true, cssVariable: '--dsw-accent' },
  { name: '--dsw-text-1', description: 'Primary text color.', valueType: 'CSS color', requiresLightAndDark: true, cssVariable: '--dsw-text-1' },
  { name: '--dsw-text-2', description: 'Secondary text color.', valueType: 'CSS color', requiresLightAndDark: true, cssVariable: '--dsw-text-2' },
  { name: '--dsw-danger-fg', description: 'Primary error state color.', valueType: 'CSS color', requiresLightAndDark: true, cssVariable: '--dsw-danger-fg' },
  { name: '--dsw-text-3', description: 'Primary inactive state color.', valueType: 'CSS color', requiresLightAndDark: true, cssVariable: '--dsw-text-3' },
  { name: '--dsw-success-fg', description: 'Primary success state color.', valueType: 'CSS color', requiresLightAndDark: true, cssVariable: '--dsw-success-fg' },
  { name: '--dsw-warn-fg', description: 'Primary warning state color.', valueType: 'CSS color', requiresLightAndDark: true, cssVariable: '--dsw-warn-fg' },
  { name: '--dsw-bg-chrome', description: 'Sidebar column and title-row background.', valueType: 'CSS color', requiresLightAndDark: true, cssVariable: '--dsw-bg-chrome' },
])

/**
 * Theme registry and preference owner. `light`/`dark` are built in (the base
 * stylesheets carry both palettes); third-party themes register alias-layer
 * overrides. Reads go through {@link getTheme}; preference writes only
 * through {@link setTheme}; continuous sync only through the `theme/change`
 * event. {@link overrideTokens} stacks partial token layers over the active
 * theme without touching the registry.
 * The service holds the `prefers-color-scheme` media query (environment
 * sensing, not presentation) and re-emits when the OS scheme flips while the
 * preference is `system`.
 */
export class ThemeRuntime {
  private readonly ctx: ClientContext
  private readonly host: ConfigForm<ThemeSettings>
  private themes: ThemeDefinition[] = [...BUILTIN_THEMES]
  private preference: ThemePreference
  private density: ThemeDensity = 'default'
  private accent: ThemeAccent = DEFAULT_ACCENT
  private appearanceAccess: 'hidden' | 'readonly' | 'writable' = 'hidden'
  private fontSizes: FontSizes = bootstrapFontSizes()
  private fontFamilies: FontFamilies = bootstrapFontFamilies()
  private revision = 0
  /** Own settings writes not yet settled; adoption waits for zero so a Host echo of an earlier write cannot revert a later local change. */
  private pendingWrites = 0
  private snapshot: ThemeSnapshot
  private readonly media: MediaQueryList | undefined
  /** Override layers by source; seq (monotonic) is the stacking order. */
  private readonly overrides = new Map<string, { seq: number; tokens: ThemeTokenOverrides }>()
  private overrideSeq = 0
  /** The member's appearance when the Host serves member preferences; absent keeps the Host-wide settings. */
  private member: {
    appearance: AppearancePrefs
    tokens: ThemeTokens
    saveTextSize: ((px: number) => void) | undefined
    saveMode: ((mode: ThemePreference) => void) | undefined
  } | undefined
  /** Specs of the generated and custom themes registered on behalf of the member's preferences, by theme id. */
  private memberSpecs = new Map<string, ThemeSpec>()
  /** The Host's text font list, which a member's interface font choice yields to. */
  private textFontList: string

  /**
   * @param ctx - owning context (change events are emitted on it; the
   * media-query and scope listeners are released through ctx.effect on dispose).
   * @param host - durable preference scope owned by the same plugin.
   */
  constructor(ctx: ClientContext, host: ConfigForm<ThemeSettings>) {
    this.ctx = ctx
    this.host = host
    this.textFontList = this.fontFamilies.text
    this.preference = DEFAULT_PREFERENCE
    if (typeof document !== 'undefined') {
      const { dsBootAccent, dsBootDensity } = document.body.dataset
      const inlinedPreference = document.documentElement.dataset.dsThemeSource
      if (isThemePreference(inlinedPreference)) this.preference = inlinedPreference
      if (isThemeAccent(dsBootAccent)) this.accent = dsBootAccent
      if (isThemeDensity(dsBootDensity)) this.density = dsBootDensity
    }
    // Non-browser runs (node e2e booting the client tree) have no matchMedia.
    this.media = typeof matchMedia === 'undefined' ? undefined : matchMedia('(prefers-color-scheme: dark)')
    this.snapshot = this.buildSnapshot()
    if (this.media !== undefined) {
      const media = this.media
      const onChange = (): void => {
        if ((this.member?.appearance.mode ?? this.preference) !== 'system') return
        this.publish()
      }
      ctx.effect(() => {
        media.addEventListener('change', onChange)
        return () => { media.removeEventListener('change', onChange) }
      }, 'ui-theme: prefers-color-scheme listener')
    }
    const reduceMotionMedia = typeof matchMedia === 'undefined' ? undefined : matchMedia('(prefers-reduced-motion: reduce)')
    if (reduceMotionMedia !== undefined) {
      const onReduceMotionChange = (): void => {
        if (this.member === undefined) return
        const presentation = appearancePresentation(this.member.appearance, reduceMotionMedia.matches)
        this.member = { ...this.member, tokens: presentation.tokens }
        if (typeof document !== 'undefined') {
          for (const [name, value] of Object.entries(presentation.attributes)) document.body.setAttribute(name, value)
        }
        this.publish()
      }
      ctx.effect(() => {
        reduceMotionMedia.addEventListener('change', onReduceMotionChange)
        return () => { reduceMotionMedia.removeEventListener('change', onReduceMotionChange) }
      }, 'ui-theme: prefers-reduced-motion listener')
    }
    ctx.effect(() => host.subscribe(() => { this.adopt() }), 'ui-theme: settings scope adoption')
    this.adopt()
    installFontSizeShortcuts(ctx, (delta) => { this.adjustFontSizes(delta) })
  }

  /**
   * Read the current immutable theme snapshot.
   * @returns the current snapshot (stable reference until the next change).
   */
  getTheme(): ThemeSnapshot {
    return this.snapshot
  }

  /**
   * Export the current token directory without reading DOM or computed styles.
   * @returns stable JSON-safe token descriptions, including registered and override-only names.
   */
  exportInspectTokens(): ThemeTokenInspection[] {
    const tokens = new Map(BUILTIN_INSPECT_TOKENS.map(token => [token.name, token]))
    for (const theme of this.themes) {
      for (const name of Object.keys(theme.tokens)) {
        if (!tokens.has(name)) tokens.set(name, dynamicToken(name))
      }
    }
    for (const layer of this.overrides.values()) {
      for (const name of Object.keys(layer.tokens)) {
        if (!tokens.has(name)) tokens.set(name, dynamicToken(name))
      }
    }
    return [...tokens.values()].map(token => ({ ...token })).sort((left, right) => left.name.localeCompare(right.name))
  }

  /**
   * Switch the theme preference — the only user preference write entry.
   * Built-in preferences are written through the settings scope and every
   * accepted value emits `theme/change`.
   * @param id - a registered theme id or `system`; unknown ids throw.
   */
  setTheme(id: string): void {
    if (id !== 'system' && !this.themes.some(t => t.id === id)) {
      throw new Error(`theme "${id}" is not registered`)
    }
    // A member's own mode decides what is shown, so the choice is saved there.
    if (this.member?.saveMode !== undefined && isThemePreference(id)) {
      if (this.member.appearance.mode !== id) this.member.saveMode(id)
      return
    }
    if (this.preference === id) return
    this.preference = id as ThemePreference
    if (isThemePreference(id)) void this.write(() => this.host.set(THEME_PREFERENCE_FIELD, id))
    this.publish()
  }

  /**
   * Apply and save the personal list density when the Host accepts preference writes.
   * @param density - row density to apply across supported lists and navigation.
   */
  setDensity(density: ThemeDensity): void {
    if (this.appearanceAccess !== 'writable' || !isThemeDensity(density) || this.density === density) return
    this.density = density
    void this.write(() => this.host.set('density', density))
    this.publish()
  }

  /**
   * Apply and save the personal accent when the Host accepts preference writes.
   * @param accent - preset used for emphasis in the active color scheme.
   * @returns true once the accent is saved or was already set; false when it was refused or not saved.
   */
  setAccent(accent: ThemeAccent): Promise<boolean> {
    if (this.appearanceAccess !== 'writable' || !isThemeAccent(accent)) return Promise.resolve(false)
    if (this.accent === accent) return Promise.resolve(true)
    this.accent = accent
    const saved = this.write(() => this.host.set('accent', accent))
    this.publish()
    return saved
  }

  /**
   * Whether the Host offers the appearance fields it stores itself: accent, fonts, and code and terminal sizes.
   * @returns `hidden` until the Host section loads or when it lacks the fields.
   */
  hostAppearanceAccess(): 'hidden' | 'readonly' | 'writable' {
    return this.appearanceAccess
  }

  /**
   * The text font list stored on the Host.
   * @returns the normalized list, `''` when the interface font choice applies.
   */
  getTextFontList(): string {
    return this.textFontList
  }

  /**
   * Return the accent, the code and terminal sizes, and the text and terminal fonts to their defaults in one write.
   * @returns whether the Host accepted it.
   */
  resetHostAppearance(): Promise<boolean> {
    if (this.appearanceAccess !== 'writable') return Promise.resolve(false)
    const defaults: Record<string, string | number> = {
      accent: DEFAULT_ACCENT,
      [FONT_SIZE_SPECS.code.field]: FONT_SIZE_SPECS.code.default,
      [FONT_SIZE_SPECS.terminal.field]: FONT_SIZE_SPECS.terminal.default,
      [FONT_FAMILY_FIELDS.text]: '',
      [FONT_FAMILY_FIELDS.terminal]: '',
    }
    this.accent = DEFAULT_ACCENT
    this.textFontList = ''
    this.fontSizes = Object.freeze({ ...this.fontSizes, code: DEFAULT_FONT_SIZES.code, terminal: DEFAULT_FONT_SIZES.terminal })
    this.fontFamilies = Object.freeze({ ...this.fontFamilies, text: this.memberTextStack(), terminal: '' })
    const saved = this.write(() => this.host.mutate(Object.entries(defaults).map(([field, value]) => ({ op: 'set', path: [field], value }))))
    this.publish()
    return saved
  }

  /**
   * Change one role's font size. Accepted
   * values are written through the settings scope and emit `theme/change`.
   * @param role - font role.
   * @param px - integer px within the role's `FONT_SIZE_SPECS` range; out-of-range or fractional values throw.
   * @returns true once the size is saved or was already set; false when it was not saved.
   */
  setFontSize(role: FontRole, px: number): Promise<boolean> {
    const spec = FONT_SIZE_SPECS[role]
    if (!isFontSize(role, px)) throw new Error(`${role} font size ${px} is outside ${spec.min}..${spec.max}`)
    if (this.fontSizes[role] === px) return Promise.resolve(true)
    this.fontSizes = Object.freeze({ ...this.fontSizes, [role]: px })
    const saved = this.write(() => this.host.set(spec.field, px))
    this.publish()
    return saved
  }

  /**
   * Step all font sizes within their own ranges and save changed Host fields in one mutation. A member's appearance
   * owns the text size and its range, so that step is saved with the member instead.
   * Emits one `theme/change`; no write or event occurs when every role is at its limit.
   * @param delta - one pixel to add or remove from each role's current size.
   */
  private adjustFontSizes(delta: 1 | -1): void {
    const fontSizes = { ...this.fontSizes }
    const fields: Record<string, number> = {}
    let memberSize: number | undefined
    for (const role of FONT_ROLES) {
      const { field } = FONT_SIZE_SPECS[role]
      const memberOwned = this.member !== undefined && role === 'text'
      const { min, max } = memberOwned ? { min: BASE_SIZE_MIN, max: BASE_SIZE_MAX } : FONT_SIZE_SPECS[role]
      const px = Math.max(min, Math.min(max, fontSizes[role] + delta))
      if (px === fontSizes[role]) continue
      fontSizes[role] = px
      if (memberOwned) memberSize = px
      else fields[field] = px
    }
    const ops = Object.entries(fields).map(([field, value]) => ({ op: 'set' as const, path: [field], value }))
    if (ops.length === 0 && memberSize === undefined) return
    this.fontSizes = Object.freeze(fontSizes)
    if (ops.length > 0) void this.write(() => this.host.mutate(ops))
    if (memberSize !== undefined) this.member?.saveTextSize?.(memberSize)
    this.publish()
  }

  /**
   * Change one role's font list — the only font-family write entry. The value
   * is normalized, written through the settings scope, and emits `theme/change`
   * when the normalized list differs.
   * @param role - font role.
   * @param value - comma-separated family names; a value without names restores the built-in stack.
   * @returns true once the list is saved or was already set; false when it was not saved.
   */
  setFontFamily(role: FontRole, value: string): Promise<boolean> {
    const list = normalizeFontFamily(value)
    if ((role === 'text' ? this.textFontList : this.fontFamilies[role]) === list) return Promise.resolve(true)
    if (role === 'text') this.textFontList = list
    this.fontFamilies = Object.freeze({ ...this.fontFamilies, [role]: role === 'text' ? list || this.memberTextStack() : list })
    const saved = this.write(() => this.host.set(FONT_FAMILY_FIELDS[role], list))
    this.publish()
    return saved
  }

  /** The font list of a member's interface font choice, `''` without a member or for the built-in stack. */
  private memberTextStack(): string {
    return normalizeFontFamily(this.member?.tokens['--dsw-font-family-text'] ?? '')
  }

  /** Queue one settings write, then adopt the durable section once no own write remains. */
  private write(operation: () => Promise<boolean>): Promise<boolean> {
    this.pendingWrites += 1
    // A transport failure reads as a refusal: the durable section adopted below is what stands.
    return operation().catch((_error: unknown) => false).finally(() => {
      this.pendingWrites -= 1
      this.adopt()
    })
  }

  /** Adopt the scope's accepted durable preference without writing it back. */
  private adopt(): void {
    if (this.pendingWrites > 0) return
    const { value: section, status, writable } = this.host.getSnapshot()
    if (section === undefined) return
    const appearanceAccess = status === 'ready' && isThemeDensity(section.density) && isThemeAccent(section.accent)
      ? (writable ? 'writable' : 'readonly') : 'hidden'
    if (this.member !== undefined) {
      this.adoptBesideMember(section, appearanceAccess)
      return
    }
    const density = isThemeDensity(section.density) ? section.density : 'default'
    const accent = isThemeAccent(section.accent) ? section.accent : DEFAULT_ACCENT
    const fontFamilies = durableFontFamilies(section)
    const fontSizes = sectionFontSizes(section)
    this.textFontList = fontFamilies.text
    if (this.preference === section.preference
      && this.appearanceAccess === appearanceAccess && this.density === density && this.accent === accent
      && FONT_ROLES.every(role => this.fontSizes[role] === fontSizes[role] && this.fontFamilies[role] === fontFamilies[role])) return
    this.preference = section.preference
    this.appearanceAccess = appearanceAccess
    this.density = density
    this.accent = accent
    this.fontSizes = fontSizes
    this.fontFamilies = fontFamilies
    this.publish()
  }

  /** Adopt the Host fields that a member's appearance does not carry: accent, text and terminal fonts, and code and terminal sizes. */
  private adoptBesideMember(section: ThemeSettings, appearanceAccess: 'hidden' | 'readonly' | 'writable'): void {
    const { code, terminal } = sectionFontSizes(section)
    const families = durableFontFamilies(section)
    const accent = isThemeAccent(section.accent) ? section.accent : DEFAULT_ACCENT
    if (this.fontSizes.code === code && this.fontSizes.terminal === terminal && this.fontFamilies.terminal === families.terminal
      && this.textFontList === families.text && this.accent === accent && this.appearanceAccess === appearanceAccess) return
    this.accent = accent
    this.appearanceAccess = appearanceAccess
    this.textFontList = families.text
    this.fontSizes = Object.freeze({ ...this.fontSizes, code, terminal })
    this.fontFamilies = Object.freeze({
      ...this.fontFamilies, text: families.text || this.memberTextStack(), terminal: families.terminal,
    })
    this.publish()
  }

  /**
   * Apply one member's appearance preferences: register the generated
   * built-in and custom themes, resolve the mode and its light or dark slot,
   * and take typography, density, shape, and motion from the preferences.
   * Re-applying replaces the previous member themes; an unusable custom spec
   * is skipped so one bad theme cannot block the rest.
   * @param appearance - the member's appearance preferences.
   * @param customThemes - the member's custom themes.
   * @param saveTextSize - save a text size chosen with the font-size keys in the member's preferences; absent, the size
   * lasts until the preferences are applied again.
   * @param saveMode - save the light, dark or system choice made through {@link setTheme} in the member's preferences.
   */
  applyMember(
    appearance: AppearancePrefs, customThemes: readonly { id: string; spec: unknown }[], saveTextSize?: (px: number) => void,
    saveMode?: (mode: ThemePreference) => void,
  ): void {
    const normalized = normalizeAppearance(appearance)
    const specs = new Map<string, ThemeSpec>()
    for (const preset of THEME_PRESETS) {
      if (preset.stylesheet !== true) specs.set(preset.id, preset.spec)
    }
    for (const custom of customThemes) {
      const parsed = parseThemeSpec(custom.spec)
      if (parsed.ok) specs.set(custom.id, parsed.spec)
    }
    const generated: ThemeDefinition[] = [...specs].map(([id, spec]) => ({ id, ...generateTheme(spec) }))
    this.themes = [...this.themes.filter(theme => !this.memberSpecs.has(theme.id)), ...generated]
    this.memberSpecs = specs
    const reduces = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    const presentation = appearancePresentation(normalized, reduces)
    this.member = { appearance: normalized, tokens: presentation.tokens, saveTextSize, saveMode }
    this.density = normalized.density
    this.fontSizes = Object.freeze({ ...this.fontSizes, text: normalized.typography.baseSize })
    this.fontFamilies = Object.freeze({
      ...this.fontFamilies,
      text: this.textFontList || this.memberTextStack(),
      code: normalizeFontFamily(normalized.typography.codeFont),
    })
    if (typeof document !== 'undefined') {
      for (const [name, value] of Object.entries(presentation.attributes)) document.body.setAttribute(name, value)
    }
    this.publish()
  }

  /** Body attributes written by {@link applyMember} and cleaned on {@link clearMember}. */
  private static readonly MEMBER_APPEARANCE_BODY_ATTRIBUTES = [
    'data-message-display',
    'data-density',
    'data-reduce-motion',
    'data-translucent-sidebar',
    'data-layout-full-width',
  ] as const

  /** Return to the Host-wide settings: unregister member themes and drop the member's presentation. */
  clearMember(): void {
    if (this.member === undefined) return
    this.themes = this.themes.filter(theme => !this.memberSpecs.has(theme.id))
    this.memberSpecs = new Map()
    this.member = undefined
    if (typeof document !== 'undefined') {
      for (const attr of ThemeRuntime.MEMBER_APPEARANCE_BODY_ATTRIBUTES) {
        document.body.removeAttribute(attr)
      }
    }
    this.adopt()
    this.publish()
  }

  /**
   * Register a theme. Duplicate id throws (single occupant per id; the
   * built-in pair counts; `system` is a preference, not a registrable id).
   * @param definition - theme id, colorScheme, and alias-token overrides.
   * @returns disposer. Disposing the theme backing the active preference
   * resets the preference to the default so the UI never keeps tokens of an
   * unregistered theme.
   */
  register(definition: ThemeDefinition): () => void {
    if (definition.id === 'system') throw new Error('"system" is a preference, not a registrable theme id')
    if (this.themes.some(t => t.id === definition.id)) {
      throw new Error(`theme "${definition.id}" is already registered`)
    }
    this.themes = [...this.themes, definition]
    this.publish()
    return () => {
      if (!this.themes.some(t => t.id === definition.id)) return
      this.themes = this.themes.filter(t => t.id !== definition.id)
      if (this.preference === definition.id) {
        this.preference = DEFAULT_PREFERENCE
      }
      this.publish()
    }
  }

  /**
   * Stack a token override layer on top of the active theme — the token-level
   * analogue of slot shading: the base theme stays untouched, layers compose
   * in seq order with later layers winning per-token, and removing a layer
   * restores whatever it covered. Calling again with the same source replaces
   * that source's whole layer and restacks it on top (effect re-registration
   * semantics). Emits `theme/change` with the recomposed snapshot.
   * @param source - layer identity; one layer per source (dynamic packages
   * pass their package id — the façade pins it, so it also names the layer's
   * origin for inspection).
   * @param tokens - token-name → `{ light, dark }` value pairs. Validated at
   * runtime (model-authored callers reach this boundary with untyped JS);
   * a bare string value throws a teaching error.
   * @returns disposer removing exactly the layer this call created; a no-op
   * once the source has re-overridden (the newer layer is not torn down).
   */
  overrideTokens(source: string, tokens: ThemeTokenOverrides): () => void {
    const layer = { seq: this.overrideSeq++, tokens: validateOverrides(source, tokens) }
    this.overrides.set(source, layer)
    this.publish()
    return () => {
      if (this.overrides.get(source) !== layer) return
      this.overrides.delete(source)
      this.publish()
    }
  }

  private buildSnapshot(): ThemeSnapshot {
    const mode = this.member?.appearance.mode ?? this.preference
    const systemDark = this.media?.matches === true
    const slot = this.member === undefined ? mode : this.slotTheme(this.member.appearance, mode, systemDark)
    const resolvedId = slot === 'system' ? (systemDark ? 'dark' : 'light') : slot
    // A member slot can name a theme that no longer exists; the built-in palette of the requested mode stands in.
    const fallbackId = mode === 'dark' || (mode !== 'light' && systemDark) ? 'dark' : 'light'
    const active = this.themes.find(t => t.id === resolvedId) ?? this.themes.find(t => t.id === fallbackId)
    /* v8 ignore next 2 -- needs a registry without light/dark, which register()/dispose() cannot produce */
    if (active === undefined) throw new Error(`theme registry lost "${resolvedId}"`)
    return Object.freeze({
      preference: mode,
      ...(this.appearanceAccess === 'hidden' && this.member === undefined ? {} : {
        appearance: Object.freeze({ density: this.density, accent: this.accent, writable: this.appearanceAccess === 'writable' }),
      }),
      fontSizes: this.fontSizes,
      fontFamilies: this.fontFamilies,
      active: this.composeActive(active),
      themes: Object.freeze([...this.themes]),
      revision: this.revision,
    })
  }

  /**
   * Fold the override layers into the active definition: seq order, later
   * layers win per-token, each value picked for the active color scheme (the
   * presenter consumes the composed snapshot and needs no override awareness).
   * Without layers the registered definition passes through by identity.
   */
  private composeActive(active: ThemeDefinition): ThemeDefinition {
    const personal = { ...appearanceTokens(this.density), ...this.member?.tokens }
    const fontVars = new Set(['--dsw-content-font-size', '--dsw-font-scale', '--dsw-font-family-text', '--dsw-font-family-code-user'])
    for (const name of fontVars) Reflect.deleteProperty(personal, name)
    const picked = isPickedAccent(this.accent) ? this.accent : undefined
    if (this.overrides.size === 0 && Object.keys(personal).length === 0 && picked === undefined) return active
    const tokens: ThemeTokens = { ...personal, ...active.tokens }
    if (picked !== undefined) {
      // A generated theme gets the accent refitted to its own surfaces; other themes leave it to the stylesheet preset.
      const spec = this.memberSpecs.get(active.id)
      const refitted = spec === undefined ? {} : generateTheme({ ...spec, accent: ACCENT_SEEDS[picked], saturation: 100 }).tokens
      for (const name of ACCENT_TOKENS) {
        const value = refitted[name]
        if (value === undefined) Reflect.deleteProperty(tokens, name)
        else tokens[name] = value
      }
    }
    for (const layer of [...this.overrides.values()].sort((a, b) => a.seq - b.seq)) {
      for (const [name, modes] of Object.entries(layer.tokens)) {
        tokens[name] = modes[active.colorScheme]
      }
    }
    return Object.freeze({ ...active, tokens: Object.freeze(tokens) })
  }

  /** Theme id of the slot the effective mode selects. */
  private slotTheme(appearance: AppearancePrefs, mode: ThemePreference, systemDark: boolean): string {
    if (mode === 'light') return appearance.lightThemeId
    if (mode === 'dark') return appearance.darkThemeId
    return systemDark ? appearance.darkThemeId : appearance.lightThemeId
  }

  private publish(): void {
    this.revision += 1
    this.snapshot = this.buildSnapshot()
    this.ctx.emit('theme/change', this.snapshot)
  }
}

/**
 * Read the font sizes the Host boot script wrote on `body` before any plugin
 * ran, so the initial snapshot matches first paint and ui-layout's presenter
 * does not flash the schema defaults while the settings read is in flight.
 * Non-browser runs, mounts without the boot script, and out-of-range values
 * fall back to each role's default; the durable settings adoption still lands afterwards.
 */
function bootstrapFontSizes(): FontSizes {
  /* v8 ignore next -- needs a documentless run (node e2e booting the client tree), not constructible under jsdom */
  if (typeof document === 'undefined') return DEFAULT_FONT_SIZES
  const read = (role: FontRole): number => {
    const parsed = Number.parseInt(document.body.style.getPropertyValue(FONT_SIZE_SPECS[role].variable), 10)
    return isFontSize(role, parsed) ? parsed : FONT_SIZE_SPECS[role].default
  }
  return Object.freeze({ text: read('text'), code: read('code'), terminal: read('terminal') })
}

/** Font lists the Host boot script wrote on `body`, read for the same first-paint reason as {@link bootstrapFontSizes}. */
function bootstrapFontFamilies(): FontFamilies {
  /* v8 ignore next -- needs a documentless run (node e2e booting the client tree), not constructible under jsdom */
  if (typeof document === 'undefined') return Object.freeze({ text: '', code: '', terminal: '' })
  const style = document.body.style
  return Object.freeze({
    text: normalizeFontFamily(style.getPropertyValue(fontFamilyVariable('text'))),
    code: normalizeFontFamily(style.getPropertyValue(fontFamilyVariable('code'))),
    terminal: normalizeFontFamily(style.getPropertyValue(fontFamilyVariable('terminal'))),
  })
}

/** Normalized font lists from one accepted settings section (hand-edited documents may hold raw input). */
function durableFontFamilies(section: ThemeSettings): FontFamilies {
  return Object.freeze({
    text: normalizeFontFamily(section.textFontFamily),
    code: normalizeFontFamily(section.codeFontFamily),
    terminal: normalizeFontFamily(section.terminalFontFamily),
  })
}

/**
 * Runtime shape check for one override layer (model-authored callers pass
 * untyped JS through the dynamic-package façade, so the static type cannot
 * enforce the pair shape there). Returns a defensive per-token copy so later
 * caller mutation cannot reach the stored layer.
 */function validateOverrides(source: string, tokens: ThemeTokenOverrides): ThemeTokenOverrides {
  const validated: ThemeTokenOverrides = {}
  for (const [name, value] of Object.entries<unknown>(tokens)) {
    if (typeof value === 'string') {
      throw new TypeError(
        `theme override "${name}" from "${source}" is a bare string — pass { light: ${JSON.stringify(value)}, dark: ${JSON.stringify(value)} } `
        + '(repeat the value when it is the same in both palettes); a single value goes illegible when the user switches color scheme',
      )
    }
    if (typeof value !== 'object' || value === null
      || typeof (value as { light?: unknown }).light !== 'string'
      || typeof (value as { dark?: unknown }).dark !== 'string') {
      throw new TypeError(
        `theme override "${name}" from "${source}" must map to a { light, dark } pair of strings — one value per color scheme`,
      )
    }
    const modes = value as ThemeTokenModes
    validated[name] = { light: modes.light, dark: modes.dark }
  }
  return validated
}

function dynamicToken(name: string): ThemeTokenInspection {
  return {
    name,
    description: 'Theme token registered by the current Client composition.',
    valueType: 'CSS value',
    requiresLightAndDark: true,
    ...(name.startsWith('--') ? { cssVariable: name } : {}),
  }
}

/** Register desktop font-size keys when keyboard and locale services are available. */
function installFontSizeShortcuts(ctx: ClientContext, adjust: (delta: 1 | -1) => void): void {
  ctx.inject(['shortcuts', 'locale'], (scope) => {
    if (scope.shortcuts.runtime !== 'desktop') return
    const t = scope.locale.bind(SETTINGS_NS)
    const combinations: { binding: NormalizedBinding; delta: 1 | -1 }[] = []
    // Fixed bindings drive both reservation and matching.
    for (const [direction, code, delta] of [['increase', 'Equal', 1], ['decrease', 'Minus', -1]] as const) {
      const binding = { code, modifiers: ['primary'] as const }
      const bindings = direction === 'increase'
        ? [binding, { code, modifiers: ['primary', 'shift'] as const }] as const : [binding] as const
      for (const candidate of bindings) {
        combinations.push({ binding: scope.shortcuts.describeBinding(candidate).binding as NormalizedBinding, delta })
      }
      scope.effect(() => scope.shortcuts.registerFixed({
        id: `fontSize.${direction}` as ShortcutCommandId, label: () => t(`fontSize.text.${direction}`),
        keys: scope.shortcuts.describeBinding(binding).keys,
        bindings, group: 'application',
      }), `ui-theme: ${direction} font size reference`)
    }
    scope.effect(() => scope.shortcuts.observeFixedInput((input) => {
      if (input.type === 'reset') return
      const { gesture, context } = input
      if (gesture.composing || gesture.defaultPrevented || gesture.repeat || context.region === 'terminal') return
      const matched = combinations.find(({ binding }) => binding.code === gesture.code
        && (['control', 'alt', 'shift', 'meta'] as const).every(modifier => gesture[modifier] === binding.modifiers.includes(modifier)))
      if (matched === undefined) return
      input.consume()
      adjust(matched.delta)
    }), 'ui-theme: font size input')
  })
}

/**
 * Required services: settings transport plus slots/locale for the Appearance
 * row. `remote` carries the forwarded settings invalidation that
 * `ctx.configForms.get(entryId)` subscribes to on this context;
 * `remote.memberPreferences` is the member preference namespace, which the
 * Remote assembly mounts asynchronously after this plugin would otherwise run.
 */
export const inject = ['slots', 'locale', 'remote', 'remote.memberPreferences', 'configForms']

/**
 * Client plugin body: provide the theme service and register the
 * feature-owned Appearance and font settings rows into the General section's item
 * slot (a feature owns its settings surface). Desktop font-size shortcuts share
 * all three font-size settings when the keyboard service is available.
 * @param ctx - client cordis context.
 */
export function apply(ctx: ClientContext): void {
  installThemeStyles(ctx)
  ctx.effect(() => ctx.locale.register(SETTINGS_NS, { zh, en }), 'ui-theme: settings row dictionaries')
  const host = ctx.configForms.get<ThemeSettings>(THEME_SETTINGS_NAMESPACE)
  const theme = new ThemeRuntime(ctx, host)
  ctx.provide('theme', theme)

  const store = createAppearanceRowStore()
  let bound: BoundActions<typeof store> | undefined
  const fontStore = createFontRowStore()
  let fontBound: BoundActions<typeof fontStore> | undefined
  const sync = (snapshot: ThemeSnapshot): void => {
    bound?.sync(snapshot.preference, snapshot.revision, snapshot.appearance)
    fontBound?.sync(snapshot.fontSizes, snapshot.fontFamilies, snapshot.revision)
  }
  ctx.on('theme/change', sync)
  const injected = (actions: BoundActions<typeof store>): AppearanceRowInjected => {
    bound = actions
    // Re-sync from the getter so no event is lost between registration and
    // first render (the store's revision guard drops stale duplicates).
    sync(theme.getTheme())
    return {
      setTheme: (id) => { theme.setTheme(id) },
      setDensity: (density) => { theme.setDensity(density) },
      setAccent: (accent) => { void theme.setAccent(accent) },
    }
  }
  const legacyRows: (() => void)[] = []
  legacyRows.push(ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'appearance',
    order: 10,
    store,
    locale: SETTINGS_NS,
    inject: injected,
  }, AppearanceRow)))

  legacyRows.push(ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'font-size',
    order: 11,
    store: fontStore,
    locale: SETTINGS_NS,
    inject: (actions: BoundActions<typeof fontStore>): FontSettingsInjected => {
      fontBound = actions
      sync(theme.getTheme())
      return {
        setFontFamily: (role, value) => { void theme.setFontFamily(role, value) },
        setFontSize: (role, px) => { void theme.setFontSize(role, px) },
      }
    },
  }, FontSettingsGroup)))
  installMemberAppearance(ctx, theme, host, legacyRows)
}

/** Narrow one Remote answer to an {@link Outcome}, converting a thrown transport failure to a refusal. */
async function outcomeOf<T, U>(
  call: () => Promise<{ ok: true; value: T } | { ok: false; error: { code: string; message: string } }>,
  map: (value: T) => U,
): Promise<Outcome<U>> {
  try {
    const answer = await call()
    return answer.ok ? { ok: true, value: map(answer.value) } : { ok: false, code: answer.error.code, message: answer.error.message }
  } catch (error) {
    return { ok: false, code: 'transport', message: error instanceof Error ? error.message : String(error) }
  }
}

/** Convert a wire view into the page's validated shape; a stored theme whose spec no longer validates is left out. */
function viewOf(
  raw: { revision: number; appearance: unknown; themes: readonly { id: string; name: string; spec: unknown }[] },
): MemberView {
  const themes = raw.themes.flatMap((theme) => {
    const parsed = parseThemeSpec(theme.spec)
    return parsed.ok ? [{ id: theme.id, name: theme.name, spec: parsed.spec }] : []
  })
  return { revision: raw.revision, appearance: normalizeAppearance(raw.appearance), themes }
}

/** The appearance this browser last applied for a member, or undefined when storage is blocked, empty, or unreadable. */
function readCachedView(): MemberView | undefined {
  try {
    const raw = JSON.parse(localStorage.getItem(MEMBER_APPEARANCE_CACHE_KEY) ?? 'null') as Partial<Parameters<typeof viewOf>[0]> | null
    return raw === null ? undefined : viewOf({ revision: 0, appearance: raw.appearance, themes: raw.themes ?? [] })
  } catch (_error: unknown) {
    // Blocked storage or a damaged entry: the page starts with the Host settings.
    return undefined
  }
}

/** Keep the applied appearance for the next start, or drop it when the Host serves none. */
function writeCachedView(view: MemberView | undefined): void {
  try {
    if (view === undefined) localStorage.removeItem(MEMBER_APPEARANCE_CACHE_KEY)
    else localStorage.setItem(MEMBER_APPEARANCE_CACHE_KEY, JSON.stringify({ appearance: view.appearance, themes: view.themes }))
  } catch (_error: unknown) {
    // Blocked or full storage: only the next start shows the Host settings first.
  }
}

/** Offer a text file for download through a temporary object URL. */
function downloadText(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  URL.revokeObjectURL(url)
}

/**
 * Mount the per-member Appearance page: load the member's preferences, follow
 * changes from other windows, apply them to the theme service, and retire the
 * Host-wide Appearance and font rows once the member's own are available. The
 * appearance of the last visit stands until the Host answers.
 */
function installMemberAppearance(
  ctx: ClientContext, theme: ThemeRuntime, host: ConfigForm<ThemeSettings>, legacyRows: readonly (() => void)[],
): void {
  const t = ctx.locale.bind(SETTINGS_NS)
  const remote = ctx.remote.memberPreferences
  const port: MemberPort = {
    get: () => outcomeOf(() => remote.get(), viewOf),
    update: (patch, revision) => {
      const { fullWidth, ...rest } = patch.appearance
      const wireAppearance = fullWidth === undefined
        ? rest
        : { ...rest, fullWidthByDefault: fullWidth }
      return outcomeOf(() => remote.update({ appearance: wireAppearance }, revision), viewOf)
    },
    reset: revision => outcomeOf(() => remote.reset(revision), viewOf),
    saveTheme: (input, revision) => outcomeOf(() => remote.saveTheme(input, revision), (saved) => {
      const view = viewOf(saved.view)
      const stored = view.themes.find(entry => entry.id === saved.theme.id)
      return { theme: stored ?? { id: saved.theme.id, name: saved.theme.name, spec: input.spec }, view }
    }),
    deleteTheme: (id, revision) => outcomeOf(() => remote.deleteTheme(id, revision), viewOf),
  }
  const service = new MemberAppearanceService(port)
  let retired = false
  const saveTextSize = (baseSize: number): void => { void service.update({ typography: { baseSize } }) }
  const saveMode = (mode: ThemePreference): void => { void service.update({ mode }) }
  const cached = readCachedView()
  if (cached !== undefined) theme.applyMember(cached.appearance, cached.themes, saveTextSize, saveMode)
  ctx.effect(() => service.subscribe(() => {
    const { view } = service.getSnapshot()
    writeCachedView(view)
    if (view === undefined) {
      theme.clearMember()
      return
    }
    theme.applyMember(view.appearance, view.themes, saveTextSize, saveMode)
    if (!retired) {
      retired = true
      for (const dispose of legacyRows) dispose()
    }
  }), 'ui-theme: member appearance to theme service')
  ctx.effect(() => ctx.remote.$on('member-preferences/changed', ({ revision }) => { service.changed(revision) }), 'ui-theme: member preference changes')
  // A member who has stored nothing is shown the Host-wide appearance, so its changes are read again.
  ctx.effect(() => host.subscribe(() => {
    if (service.getSnapshot().view?.revision === 0) void service.load()
  }), 'ui-theme: Host-wide appearance of a member without stored preferences')
  ctx.effect(() => () => { theme.clearMember() }, 'ui-theme: member appearance retraction')
  void service.load()
  const effects: AppearanceEffects = {
    copyText: text => writeClipboard(text),
    downloadText,
    translucentSidebar: ctx.get('shortcuts')?.runtime === 'desktop',
  }
  const hostAppearance: HostAppearance = {
    subscribe: listener => ctx.on('theme/change', listener),
    getSnapshot: () => theme.getTheme(),
    access: () => theme.hostAppearanceAccess(),
    textFontList: () => theme.getTextFontList(),
    setAccent: accent => theme.setAccent(accent),
    setFontSize: (role, px) => theme.setFontSize(role, px),
    setFontFamily: (role, value) => theme.setFontFamily(role, value),
    reset: () => theme.resetHostAppearance(),
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'appearance', order: -5, label: () => t('member.nav'), locale: SETTINGS_NS,
    inject: () => ({ service, effects, host: hostAppearance }),
  }, AppearanceSection))
}
