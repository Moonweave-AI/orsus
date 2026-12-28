/** Right panel: facts of the open group with its members, or of the open friend. */
import { Button, ErrorState, IconButton, IconCloseOutlineRegular, SkeletonRows, Tag, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { WechatContact } from '@moonweaveai/orsus-experimental-messages/capture-types'
import type { GroupView } from './controller.ts'
import type { WechatT } from './format.ts'
import css from './WeChat.module.css'

/** Props of {@link Details}. */
export interface DetailsProps {
  readonly t: WechatT
  readonly group: GroupView | undefined
  readonly friend: WechatContact | undefined
  readonly onMoreMembers: () => void
  readonly onRetry: () => void
  readonly onClose?: (() => void) | undefined
}

/**
 * Render the details of the open conversation.
 * @param props - group view, friend record and commands.
 * @returns the panel.
 */
export function Details({ t, group, friend, onMoreMembers, onRetry, onClose }: DetailsProps) {
  const facts = group?.group
  const fact = (label: string, value: string | null) => (
    <div className={css.fact}><dt>{label}</dt><dd>{value ?? t('notSet')}</dd></div>
  )
  return (
    <aside className={css.details} aria-label={t('details')}>
      <div className={css.detailsHead}>
        <span className={css.detailsTitle}>{t('details')}</span>
        {onClose !== undefined && (
          <IconButton size="md" icon={IconCloseOutlineRegular} label={t('closeDetails')} onClick={onClose} />
        )}
      </div>
      {group?.status === 'loading' && <SkeletonRows rows={5} label={t('loading')} />}
      {group?.status === 'failed' && <ErrorState compact centered title={t('detailsFailed')} desc={t('conversationFailed')} retryLabel={t('retry')} onRetry={onRetry} />}
      {facts && (
        <>
          <h2 className={css.detailsName}>{facts.name}</h2>
          <p className={css.detailsSub}>{facts.memberCount === null ? t('memberCountUnknown') : t('memberCount', { count: facts.memberCount })}</p>
          <dl className={css.facts}>
            {fact(t('owner'), facts.ownerName ?? t('ownerUnknown'))}
            {fact(t('announcement'), facts.announcement ?? t('noAnnouncement'))}
          </dl>
          <h3 className={css.membersTitle}>{t('members')}</h3>
          <ul className={css.members}>
            {group.members.map(member => (
              <li key={member.contactId} className={css.member}>
                <span aria-hidden="true"><kit.Avatar kind="human" name={member.name} size={24} /></span>
                <span className={css.rowText}>
                  <span className={css.rowName}>{member.name}</span>
                  {member.memberName !== null && member.memberName !== member.name && (
                    <span className={css.rowLine}>{t('groupNickname', { name: member.memberName })}</span>
                  )}
                </span>
                {member.owner && <Tag>{t('ownerMark')}</Tag>}
                {member.friend && <Tag>{t('friendMark')}</Tag>}
              </li>
            ))}
          </ul>
          {group.cursor !== null && (
            <div className={css.more}>
              {group.more === 'failed' && <span role="alert">{t('moreFailed')}</span>}
              <Button variant="ghost" size="sm" loading={group.more === 'loading'} onClick={onMoreMembers}>{t('loadMore')}</Button>
            </div>
          )}
        </>
      )}
      {group?.status === 'ready' && !facts && (friend
        ? (
          <>
            <h2 className={css.detailsName}>{friend.name}</h2>
            <dl className={css.facts}>
              {fact(t('remark'), friend.remark)}
              {fact(t('nickname'), friend.nickname)}
              {fact(t('alias'), friend.alias)}
              {fact(t('contactId'), friend.contactId)}
            </dl>
          </>
        )
        : <p className={css.detailsSub}>{t('noFacts')}</p>)}
    </aside>
  )
}
