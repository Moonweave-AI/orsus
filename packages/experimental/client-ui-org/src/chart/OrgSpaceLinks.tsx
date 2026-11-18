/** Space tree destinations for the installed organization features. */
import { IconAgentPresetOutlineRegular, IconNewChatOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale } from '@moonweaveai/dsh-client-ui-slots'
import css from './OrgSpaceLinks.module.css'

type Props = PropsLocale<'org-chart'> & InjectFace<{
  openResidents: () => void
  openChat: () => void
  hooks: { hasChat: HostObservable<boolean> }
}>

/**
 * Open the authorized channel and resident lists without inventing empty-space records.
 * @param props - feature navigation actions and installed chat availability.
 * @returns Space child destinations.
 */
export function OrgSpaceLinks({ openResidents, openChat, useHasChat, t }: Props) {
  const hasChat = useHasChat(value => value)
  return <div className={css.links}>
    {hasChat && <button type="button" className={css.row} onClick={openChat}>
      <IconNewChatOutlineRegular size={14} /><span>{t('sidebar.channels')}</span></button>}
    <button type="button" className={css.row} onClick={openResidents}>
      <IconAgentPresetOutlineRegular size={14} /><span>{t('sidebar.agents')}</span></button>
  </div>
}
