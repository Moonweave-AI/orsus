/** One line icon for each kind of work a Session can carry. */

import {
  IconAutomationOutlineRegular, IconChecklistOutlineRegular, IconFolderKanbanOutlineRegular, IconGoalOutlineRegular,
  IconMentionOutlineRegular, IconMessagesOutlineRegular, IconMonitorOutlineRegular, IconPanelRightOutlineRegular,
  IconTerminalOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { WorkKind } from '../tree.ts'

const ICONS = {
  'conversation': IconMessagesOutlineRegular,
  'mention': IconMentionOutlineRegular,
  'task': IconChecklistOutlineRegular,
  'project': IconFolderKanbanOutlineRegular,
  'goal': IconGoalOutlineRegular,
  'automation': IconAutomationOutlineRegular,
  'computer': IconMonitorOutlineRegular,
  'side-chat': IconPanelRightOutlineRegular,
  'worker': IconTerminalOutlineRegular,
} as const

/**
 * Show the icon of one kind of work.
 * @param props.kind - kind recorded for the Session.
 * @param props.size - edge length in pixels.
 * @returns the icon.
 */
export function WorkKindIcon({ kind, size = 14 }: { readonly kind: WorkKind; readonly size?: number }) {
  const Icon = ICONS[kind]
  return <Icon size={size} />
}
