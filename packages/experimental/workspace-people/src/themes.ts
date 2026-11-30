/**
 * The `theme` kind and the lab's theme actions, as adapters over the per-member preferences.
 * @module @moonweaveai/dsh-experimental-workspace-people/themes
 */

import { z } from 'zod'
import type { CustomTheme, MemberPreferencesView, ThemeSpec } from '@moonweaveai/dsh-member-preferences/types'
import {
  EntityId, type ActionDefinition, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import { THEME_KIND, invalid, pageOf, putPatch, translate, type PeopleContext, type PeopleEnv } from './support.ts'

/** Accent colors behind the lab's accent numbers 1 to 8, in order. */
const ACCENTS = ['#3d6da3', '#4f8a6b', '#b8742a', '#a3475a', '#6a5acd', '#2f8f9d', '#8a6d3b', '#6b7280'] as const
/** Base color of each lab base. */
const BASES = { light: '#ffffff', dark: '#14161a' } as const
/** Contrast of each lab density: compact themes use stronger separation. */
const CONTRAST = { comfortable: 50, compact: 70 } as const
const BUILT_IN = ['light', 'dark'] as const
const SATURATION = 50

type Base = keyof typeof BASES
type Density = keyof typeof CONTRAST

const saveThemeInput = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(32),
  base: z.enum(['light', 'dark']),
  accent: z.number().int().min(1).max(ACCENTS.length),
  density: z.enum(['comfortable', 'compact']),
})
const themeRefInput = z.object({ id: z.string().min(1) })

const toSpec = (input: z.infer<typeof saveThemeInput>): ThemeSpec => ({
  v: 1, base: BASES[input.base], accent: ACCENTS[input.accent - 1] as string, contrast: CONTRAST[input.density], saturation: SATURATION,
})

/** The save input that reproduces a theme entity. */
const inputOf = (row: WorkspaceEntity): { id: string; name: string; base: Base; accent: number; density: Density } => ({
  id: row.id, name: row['name'] as string, base: row['base'] as Base, accent: row['accent'] as number, density: row['density'] as Density,
})

const baseOf = (spec: ThemeSpec): Base => spec.base === BASES.dark ? 'dark' : 'light'

function entityOf(view: MemberPreferencesView, theme: CustomTheme): WorkspaceEntity {
  const base = baseOf(theme.spec)
  const slot = base === 'dark' ? view.appearance.darkThemeId : view.appearance.lightThemeId
  return {
    id: EntityId(theme.id),
    rev: view.revision,
    name: theme.name,
    base,
    accent: ACCENTS.indexOf(theme.spec.accent as (typeof ACCENTS)[number]) + 1,
    density: theme.spec.contrast >= CONTRAST.compact ? 'compact' : 'comfortable',
    builtin: false,
    active: slot === theme.id,
  }
}

function builtInEntity(view: MemberPreferencesView, id: Base): WorkspaceEntity {
  const slot = id === 'dark' ? view.appearance.darkThemeId : view.appearance.lightThemeId
  return {
    id: EntityId(id), rev: view.revision, name: id === 'dark' ? 'Dark' : 'Light', base: id, accent: 1, density: 'comfortable',
    builtin: true, active: slot === id,
  }
}

function themesOf(view: MemberPreferencesView): WorkspaceEntity[] {
  return [...BUILT_IN.map(id => builtInEntity(view, id)), ...view.themes.map(theme => entityOf(view, theme))]
}

function readView(ctx: PeopleContext, actor: WorkspaceActor): MemberPreferencesView {
  return ctx.memberPreferences.get(actor.id)
}

function humanOnly(actor: WorkspaceActor): void {
  if (actor.kind === 'agent') throw invalid('people.human-only')
}

function findTheme(ctx: PeopleContext, actor: WorkspaceActor, id: string): WorkspaceEntity {
  const found = themesOf(readView(ctx, actor)).find(row => row.id === id)
  if (found === undefined) throw invalid('theme.not-found', { id })
  return found
}

function registerThemeActions({ ctx }: PeopleEnv): Array<() => void> {
  const workspace = ctx.workspaceDomain
  const outcome = (view: MemberPreferencesView, id: string) => ({
    value: id,
    patches: themesOf(view).map(row => putPatch(THEME_KIND, row)),
  })
  return [
    workspace.registerAction('saveTheme', {
      authority: 'routine', actionClass: 'workforce', input: saveThemeInput,
      plan(input, actor) {
        humanOnly(actor)
        if (input.id !== undefined && BUILT_IN.includes(input.id as Base)) throw invalid('theme.built-in', { name: input.name })
        const before = input.id === undefined ? undefined : findTheme(ctx, actor, input.id)
        const minted = { id: input.id ?? input.name }
        return {
          get target() { return { kind: THEME_KIND, id: EntityId(minted.id), label: input.name } },
          text: { key: before === undefined ? 'people.theme-created' : 'people.theme-updated', params: { name: input.name } },
          async apply() {
            const { theme, view } = await translate(() => ctx.memberPreferences.saveTheme(
              actor.id, { ...input.id === undefined ? {} : { id: input.id }, name: input.name, spec: toSpec(input) },
            ))
            minted.id = theme.id
            return outcome(view, theme.id)
          },
          inverse: () => before === undefined
            ? { action: 'deleteTheme', input: { id: minted.id } }
            : { action: 'saveTheme', input: inputOf(before) },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof saveThemeInput>>),
    workspace.registerAction('useTheme', {
      authority: 'routine', actionClass: 'workforce', input: themeRefInput,
      plan(input, actor) {
        humanOnly(actor)
        const theme = findTheme(ctx, actor, input.id)
        const { appearance } = readView(ctx, actor)
        const side = theme['base'] === 'dark' ? 'darkThemeId' : 'lightThemeId'
        const prior = { id: appearance[side], mode: appearance.mode }
        return {
          target: { kind: THEME_KIND, id: EntityId(input.id), label: theme['name'] as string },
          text: { key: 'people.theme-used', params: { name: theme['name'] as string } },
          async apply() {
            const view = await translate(() => ctx.memberPreferences.update(actor.id, {
              appearance: { [side]: input.id, mode: theme['base'] as Base },
            }))
            return outcome(view, input.id)
          },
          inverse: () => ({ action: 'restoreAppearance', input: { side, id: prior.id, mode: prior.mode } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof themeRefInput>>),
    workspace.registerAction('restoreAppearance', {
      authority: 'routine', actionClass: 'workforce',
      input: z.object({ side: z.enum(['lightThemeId', 'darkThemeId']), id: z.string().min(1), mode: z.enum(['light', 'dark', 'system']) }),
      plan(input, actor) {
        humanOnly(actor)
        const { appearance } = readView(ctx, actor)
        return {
          target: { kind: THEME_KIND, id: EntityId(input.id), label: input.id },
          text: { key: 'people.theme-restored', params: { id: input.id } },
          async apply() {
            const view = await translate(() => ctx.memberPreferences.update(
              actor.id, { appearance: { [input.side]: input.id, mode: input.mode } },
            ))
            return outcome(view, input.id)
          },
          inverse: () => ({ action: 'restoreAppearance', input: { side: input.side, id: appearance[input.side], mode: appearance.mode } }),
        }
      },
    }),
    workspace.registerAction('deleteTheme', {
      authority: 'routine', actionClass: 'workforce', input: themeRefInput,
      plan(input, actor) {
        humanOnly(actor)
        const before = findTheme(ctx, actor, input.id)
        if (before['builtin'] === true) throw invalid('theme.built-in', { name: before['name'] as string })
        return {
          target: { kind: THEME_KIND, id: EntityId(input.id), label: before['name'] as string },
          text: { key: 'people.theme-deleted', params: { name: before['name'] as string } },
          async apply() {
            const view = await translate(() => ctx.memberPreferences.deleteTheme(actor.id, input.id))
            return {
              value: input.id,
              patches: [...themesOf(view).map(row => putPatch(THEME_KIND, row))],
            }
          },
          // The recreated theme gets a new id because the preferences service mints ids.
          inverse: () => ({ action: 'saveTheme', input: { name: before['name'] as string, base: before['base'] as Base, accent: before['accent'] as number, density: before['density'] as Density } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof themeRefInput>>),
  ]
}

/**
 * Register the member-scoped `theme` kind and its actions.
 * @param env - services and revision counters.
 * @returns one disposer that removes every registration.
 */
export function registerThemes(env: PeopleEnv): () => void {
  const { ctx } = env
  const disposers = [
    ctx.workspaceDomain.registerKind(THEME_KIND, {
      list: (filter, actor) => pageOf(themesOf(readView(ctx, actor)), filter),
      get: (id, actor) => themesOf(readView(ctx, actor)).find(row => row.id === id),
    }),
    ...registerThemeActions(env),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
