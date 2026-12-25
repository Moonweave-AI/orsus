import { memo } from 'react'
import type { PropsRenderSlots } from '@moonweaveai/orsus-client-ui-slots'
import type { ChatNodeViewProps } from '../contract/slots.ts'
import css from './ModelSwitchRow.module.css'

type ModelSwitchRowProps = ChatNodeViewProps<'model-switch'>
  & PropsRenderSlots<'conversation.chat.system-mark' | 'conversation.chat.model-name'>

// Stands in for the model name while the sentence is translated, so the slot can render it.
const NAME = '\u0000'

/** The line saying that another model was selected. */
export const ModelSwitchRow = memo(function ModelSwitchRow({ node, renderSlot, t }: ModelSwitchRowProps) {
  const { provider, model } = node.data
  const [before, after] = t('model.switched', { model: NAME }).split(NAME)
  return (
    <div className={css.root}>
      {renderSlot('conversation.chat.system-mark', {})}
      <span>{before}{renderSlot('conversation.chat.model-name', { provider, model }, { fallback: model })}{after}</span>
    </div>
  )
})
