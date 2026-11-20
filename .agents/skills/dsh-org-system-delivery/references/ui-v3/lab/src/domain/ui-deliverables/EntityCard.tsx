/** EntityCard: a finished object the agent produced (agent on probation, charter version, offboarding receipt, automation) as a flat row with one link. Lands in `ui-deliverables`. */
import { Button } from '../../ds/index.ts'
import { IconBot, IconCheckCircle, IconZap } from '../../ds/index.ts'
import { IconFileText } from '../ui-conversation/icons.tsx'
import { Tile, type Hue } from '../ui-conversation/Tile.tsx'
import { loc, useLang } from '../../i18n/index.ts'
import type { EntityCardData } from '../../store/domains/conversation.ts'
import css from './deliverables.module.css'

const ICON = { resident: IconBot, charter: IconFileText, offboarding: IconCheckCircle, automation: IconZap } as const
const HUE: Record<EntityCardData['type'], Hue> = { resident: 'violet', charter: 'indigo', offboarding: 'slate', automation: 'teal' }

export function EntityCard({ card, onOpen }: { card: EntityCardData; onOpen?: () => void }) {
  const lang = useLang()
  const Icon = ICON[card.type]
  return (
    <div className={css.presented} data-entity={card.type}>
      <Tile hue={HUE[card.type]} size={40}><Icon size={20} /></Tile>
      <span className={css.txt}><strong>{loc(card.title, lang)}</strong><span>{loc(card.body, lang)}</span></span>
      {onOpen && <Button size="sm" variant="ghost" onClick={onOpen}>{loc(card.action, lang)}</Button>}
    </div>
  )
}
