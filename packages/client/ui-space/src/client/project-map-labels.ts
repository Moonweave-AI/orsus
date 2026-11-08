/** Localized task and milestone status used by project diagrams and their details. */
import type { ProjectMapNode } from './project-map.ts'
import type { SpaceTranslate } from './SpacePage.tsx'

/**
 * Describe the current item state, including acceptance invalidated by changed evidence.
 * @param node - Authorized project item.
 * @param t - Current locale translator.
 * @returns Visible task or milestone status.
 */
export function projectNodeStatus(node: ProjectMapNode, t: SpaceTranslate): string {
  if (node.kind === 'task' && node.state === 'done' && node.attention) return t('workbench.stage.needs_attention')
  if (node.kind === 'task') return t(`status.${node.state}`)
  return node.state === 'accepted' ? t('workbench.projectMap.complete') : node.state === 'awaiting_acceptance'
    ? t('workbench.milestonePending') : t(`workbench.stage.${node.state}`)
}
