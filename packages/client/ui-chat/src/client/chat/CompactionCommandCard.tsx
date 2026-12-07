// Only a structured checkpoint uses the compaction marker; all other outcomes
// retain the command's complete settlement text.

import { OrsusMark } from '@moonweaveai/orsus-client-ui-primitives'
import type { ChatViewSlotProps, CommandRowOwnerProps } from '../contract/slots.ts'
import { CompactionItem } from './CompactionItem.tsx'
import { GenericCommandCard } from './GenericCommandCard.tsx'

const COMPACTION_ICON = <OrsusMark size={14} />

interface CompactionCommandCardProps extends CommandRowOwnerProps {
  t: ChatViewSlotProps['t']
}

/**
 * Render one manual compaction lifecycle without duplicating its checkpoint marker.
 * @param props - command row payload, optional compaction checkpoint, and locale seat.
 * @returns the compaction checkpoint row or running/outcome command card.
 */
export function CompactionCommandCard({ node, compaction, t }: CompactionCommandCardProps) {
  if (compaction !== undefined) {
    return (
      <CompactionItem
        node={compaction}
        title={t('message.compaction.commandTitle')}
        fallbackSummary={node.outcome?.text ?? null}
        t={t}
      />
    )
  }
  if (node.outcome !== null) return <GenericCommandCard node={node} t={t} icon={COMPACTION_ICON} />
  return <GenericCommandCard node={node} t={t} icon={COMPACTION_ICON} runningSummary={t('message.compaction.running')} />
}
