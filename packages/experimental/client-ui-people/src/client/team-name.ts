/** Presentation of the team name projected by the workspace domain. */
import type { PeopleT } from './locales.ts'
import type { TeamEntity } from './types.ts'

/**
 * Resolve the display name of a team, using the Host's display key when present.
 * @param team - team from the workspace store.
 * @param t - People translator.
 * @returns the display name.
 */
export function teamDisplayName(team: TeamEntity, t: PeopleT): string
/**
 * Resolve the display name for an optional team reference.
 * @param team - team from the workspace store, if present.
 * @param t - People translator.
 * @returns the display name, or undefined when the team is missing.
 */
export function teamDisplayName(team: TeamEntity | undefined, t: PeopleT): string | undefined
export function teamDisplayName(team: TeamEntity | undefined, t: PeopleT): string | undefined {
  if (team === undefined) return undefined
  return team.nameKey === undefined ? team.name : t(team.nameKey)
}
