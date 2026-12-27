/** An independent, expandable notice explaining a non-human Turn trigger. */
import { useId, useState, type ComponentType } from 'react'
import {
  IconAgentPresetOutlineRegular, IconClockOutlineRegular, IconBranchOutlineRegular,
  IconChevronDownOutlineRegular, IconContextInjectionOutlineRegular, IconCordisPluginOutlineRegular,
  IconGoalOutlineRegular, IconGlobeOutlineRegular, IconPaperPlaneOutlineRegular, IconQueueOutlineRegular,
  type IconProps,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { ChatNodeViewProps } from '../contract/slots.ts'
import { formatMessageClock } from './message-chrome.ts'
import { NoticeBody } from './ContextBody.tsx'
import { automationText, lookReason, reminderText, turnTriggerDetails, type TurnTriggerIcon } from './turn-trigger.ts'
import { chatWorker } from './worker-notice.ts'
import css from './TurnTriggerNodeView.module.css'

const TRIGGER_ICONS: Record<TurnTriggerIcon, ComponentType<IconProps>> = {
  request: IconContextInjectionOutlineRegular,
  goal: IconGoalOutlineRegular,
  agent: IconPaperPlaneOutlineRegular,
  team: IconAgentPresetOutlineRegular,
  subagent: IconAgentPresetOutlineRegular,
  github: IconBranchOutlineRegular,
  webhook: IconGlobeOutlineRegular,
  schedule: IconClockOutlineRegular,
  job: IconQueueOutlineRegular,
  plugin: IconCordisPluginOutlineRegular,
}

/** Render recorded trigger attribution above the whole-Turn disclosure. */
export function TurnTriggerNodeView({ node, t, renderFactorySlot }:
Pick<ChatNodeViewProps<'turn-trigger'>, 'node' | 't' | 'renderFactorySlot'>) {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  const details = turnTriggerDetails(node.data)
  const look = lookReason(node.data)
  const reminder = look === null ? reminderText(node.data) ?? automationText(node.data) : t(look)
  const TriggerIcon = TRIGGER_ICONS[details.icon]
  const date = new Date(node.data.time)
  const time = formatMessageClock(node.data.time, t)
  const worker = chatWorker(node.data.source)
  if (worker !== undefined) return renderFactorySlot('conversation.chat.worker', worker)
  return (
    <section className={css.root} data-turn-trigger>
      <button className={css.header} type="button" aria-expanded={open} aria-controls={bodyId} onClick={() => { setOpen(!open) }}>
        <span className={css.icon} aria-hidden><TriggerIcon size={14} /></span>
        <span className={css.title}>{t(details.title)}</span>
        {reminder !== null && <span className={css.preview}>{reminder}</span>}
        <time className={css.time} dateTime={date.toISOString()}>{time}</time>
        <IconChevronDownOutlineRegular size={12} className={open ? css.openChevron : css.chevron} />
      </button>
      {open && <div id={bodyId} className={css.body}>
        <p className={css.explanation}>{t('message.trigger.explanation')}</p>
        <div className={css.content}>
          {reminder ?? <NoticeBody content={node.data.content} source={node.data.source} t={t} />}
        </div>
      </div>}
    </section>
  )
}
