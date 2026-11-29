/**
 * Durable record schemas of the `member_preferences` storage domain.
 * @module @moonweaveai/dsh-member-preferences/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { MAX_FAVORITE_PLACES, MAX_RECENT_PLACES, type AppearancePrefs, type CustomTheme, type HomePrefs, type MemberProfile, type PlacesPrefs, type ThemeSpec } from './types.ts'

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/u).transform(value => value.toLowerCase())

/** Theme spec schema. */
export const themeSpecSchema: z.ZodType<ThemeSpec> = z.object({
  v: z.literal(1),
  base: hex,
  accent: hex,
  contrast: z.number().min(0).max(100),
  saturation: z.number().min(0).max(100),
  overrides: z.object({
    sidebar: z.union([hex, z.array(hex).length(2)]).optional(),
    text: hex.optional(),
    success: hex.optional(),
    warning: hex.optional(),
    danger: hex.optional(),
    selection: hex.optional(),
    link: hex.optional(),
  }).strict().optional(),
}).strict()

/** Appearance schema. */
export const appearanceSchema: z.ZodType<AppearancePrefs> = z.object({
  mode: z.enum(['light', 'dark', 'system']),
  lightThemeId: z.string().min(1).max(80),
  darkThemeId: z.string().min(1).max(80),
  typography: z.object({
    uiFont: z.enum(['system', 'sans', 'serif']),
    codeFont: z.string().max(200),
    baseSize: z.number().int().min(12).max(18),
    lineSpacing: z.enum(['compact', 'comfortable']),
  }),
  density: z.enum(['compact', 'default', 'comfortable']),
  messageDisplay: z.enum(['cozy', 'compact']),
  shape: z.enum(['sharp', 'default', 'round']),
  motion: z.enum(['system', 'on', 'off']),
  translucentSidebar: z.boolean(),
  agentExpressions: z.boolean(),
  fullWidthByDefault: z.boolean(),
})

const sectionIds = z.array(z.string().min(1).max(32)).max(16)
  .refine(ids => new Set(ids).size === ids.length, 'section ids must be unique')

/** Home layout schema. Rows stored before Home preferences existed read as the defaults. */
export const homePrefsSchema: z.ZodType<HomePrefs> = z.object({
  sectionOrder: sectionIds,
  hiddenSections: sectionIds,
  lastVisitAt: z.number().int().nonnegative().optional(),
}).default({ sectionOrder: [], hiddenSections: [] })

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u)

const placeEntry = z.object({ panel: z.string().min(1).max(80), label: z.string().max(120) })

/** Sidebar places schema; rows written before places existed read as empty lists. */
export const placesSchema: z.ZodType<PlacesPrefs, unknown> = z.object({
  favorites: z.array(placeEntry).max(MAX_FAVORITE_PLACES),
  recent: z.array(placeEntry).max(MAX_RECENT_PLACES),
}).default({ favorites: [], recent: [] })

/** Member profile schema. */
export const profileSchema: z.ZodType<MemberProfile, unknown> = z.object({
  appearance: appearanceSchema,
  replyLanguage: z.enum(['match-message', 'match-interface', 'en', 'zh']),
  quietHours: z.object({ enabled: z.boolean(), from: clock, to: clock }),
  region: z.object({
    timeZone: z.string().min(1).max(64).optional(),
    weekStart: z.enum(['mon', 'sun', 'sat']),
    dateFormat: z.enum(['auto', 'iso', 'long']),
    interfaceLanguage: z.enum(['zh', 'en']).optional(),
  }),
  home: homePrefsSchema,
  places: placesSchema,
})

/** Stored profile row. */
export interface ProfileRow extends MemberProfile {
  /** Revision of this row. */
  revision: number
}

/** Stored custom-theme row. */
export interface ThemeRow extends CustomTheme {
  /** Owning member. */
  principalId: string
  /** Creation order within the member. */
  seq: number
}

const profileRowSchema: z.ZodType<ProfileRow, unknown> = z.intersection(profileSchema, z.object({ revision: z.number().int().positive() }))

const themeRowSchema: z.ZodType<ThemeRow> = z.object({
  id: z.string().regex(/^custom:[\w-]{1,64}$/u),
  name: z.string().trim().min(1).max(60),
  spec: themeSpecSchema,
  principalId: z.string().min(1),
  seq: z.number().int().nonnegative(),
})

/** Storage domain: one profile row per member and one row per custom theme. */
export const memberPreferencesDomain = defineDomain({
  name: 'member_preferences',
  version: 1,
  tables: {
    profiles: domainTable<string, ProfileRow>(profileRowSchema),
    themes: domainTable<string, ThemeRow>(themeRowSchema),
  },
})
