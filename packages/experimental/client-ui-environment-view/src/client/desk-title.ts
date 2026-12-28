/** The name a person reads for one desk. */
import type { DeskItem } from '../types.ts'
import type { EnvironmentTranslate } from './SshProfileModal.tsx'

/**
 * Name a desk after its agent, its page or its SSH host; a computer without any of these is simply an agent computer.
 * @param desk - projected desk.
 * @param t - copy.
 * @returns the name.
 */
export function deskTitle(desk: DeskItem, t: EnvironmentTranslate): string {
  if (desk.place === 'mine') return t('strip.thisComputer')
  if (desk.place === 'tab') return desk.title?.trim() || t('strip.browserTab')
  if (desk.agentName) return t('strip.agentComputer', { agent: desk.agentName })
  if (desk.label) return desk.label
  return desk.ordinal === undefined ? t('targetPill.container') : t('strip.computerNumbered', { number: desk.ordinal })
}
