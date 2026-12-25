/**
 * `'Waiting for you'` section: answers the newest request in place on a warm card, lists up to four short rows below,
 * and shows setup invitations (`Open a folder`, `Connect your apps`, `Invite people`) or caught-up state when empty.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/WaitingSection
 */

import { useState, type ReactNode } from 'react'
import {
  Button, EntityRichText, IconAlarmClockOutlineRegular, IconCheckOutlineRegular,
  IconCordisPluginOutlineRegular, IconEllipsisOutlineRegular, IconFolderOpenOutlineRegular,
  IconRefreshOutlineRegular, IconUsersOutlineRegular, IconWarningTriangleOutlineRegular,
  IconTile, Skeleton, SkeletonRows, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InboxDecisionAction } from '../inbox/ApprovalDialog.tsx'
import type { InboxEntity } from '../inbox/kinds.ts'
import { needsAnswerForm } from '../inbox/model.ts'
import { SenderMark } from '../sender.tsx'
import type { HomeFields, HomeNeed } from './entity.ts'
import { actorNameOf, agoText, alertText, kindKey, RISK_TONE, type HomeTranslate } from './model.ts'
import { NeedRow } from './Rows.tsx'
import css from './Home.module.css'

const SHORT_ROWS_MAX = 4

/** Props of {@link WaitingSection}. */
export interface WaitingSectionProps {
  readonly t: HomeTranslate
  readonly status: 'loading' | 'error' | 'ready'
  readonly home: HomeFields | undefined
  readonly fresh: boolean
  readonly inboxById: ReadonlyMap<string, InboxEntity>
  readonly locked?: string | undefined
  readonly reload: () => void
  readonly openInbox?: (() => void) | undefined
  readonly openItem: (id: string) => void
  readonly onLater: (need: HomeNeed) => void
  readonly onDecide?: ((decision: InboxDecisionAction, need: HomeNeed) => Promise<boolean>) | undefined
  readonly onInspectApproval?: ((item: InboxEntity) => void) | undefined
  readonly onSetupFolder?: (() => void) | undefined
  readonly onOpenApps?: (() => void) | undefined
  readonly onInvitePeople?: (() => void) | undefined
  readonly resolveTitle: (need: HomeNeed) => string
  readonly resolveDetail?: ((need: HomeNeed, full: InboxEntity | undefined) => string | undefined) | undefined
}

/**
 * Render `'Waiting for you'` or the `'Make it yours'` setup invitations when the workspace has no data yet.
 * @param props - waiting items, inbox lookup, and in-place decision/navigation callbacks.
 * @returns the section element.
 */
export function WaitingSection({
  t, status, home, fresh, inboxById, locked, reload, openInbox, openItem, onLater,
  onDecide, onInspectApproval, onSetupFolder, onOpenApps, onInvitePeople, resolveTitle, resolveDetail,
}: WaitingSectionProps): ReactNode {
  const [reply, setReply] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)

  if (status === 'ready' && home !== undefined && home.needs.length === 0 && fresh) {
    const folderDone = home.onboarding.steps.some(s => s.id === 'folder' && s.done)
    const inviteDone = home.onboarding.steps.some(s => s.id === 'invite' && s.done)
    const appsCount = home.connectedAppsCount ?? 0
    return (
      <section className={css.secFull} aria-labelledby="home-setup">
        <div className={css.secH}>
          <h2 id="home-setup" className={css.heading}>{t('setup.title')}</h2>
        </div>
        <div className={css.setupGrid}>
          <div className={css.inviteCard}>
            <IconTile hue="sky" size={36} icon={<IconFolderOpenOutlineRegular size={20} />} />
            <b className={css.inviteTitle}>{t('setup.folder.title')}</b>
            <p className={css.inviteDesc}>{t('setup.folder.desc')}</p>
            <div className={css.inviteFooter}>
              {folderDone
                ? <span className={css.st} data-v="success">{t('setup.folder.done')}</span>
                : (
                  <Button variant="primary" size="md" disabled={locked !== undefined || onSetupFolder === undefined}
                    title={locked} onClick={onSetupFolder}>
                    {t('setup.folder.cta')}
                  </Button>
                )}
            </div>
          </div>
          <div className={css.inviteCard}>
            <IconTile hue="violet" size={36} icon={<IconCordisPluginOutlineRegular size={20} />} />
            <b className={css.inviteTitle}>{t('setup.apps.title')}</b>
            <p className={css.inviteDesc}>{t('setup.apps.desc')}</p>
            <div className={css.inviteFooter}>
              {appsCount > 0
                ? <span className={css.st} data-v="success">{t('setup.apps.done', { count: appsCount })}</span>
                : (
                  <Button variant="secondary" size="md" disabled={onOpenApps === undefined} onClick={onOpenApps}>
                    {t('setup.apps.cta')}
                  </Button>
                )}
            </div>
          </div>
          <div className={css.inviteCard}>
            <IconTile hue="emerald" size={36} icon={<IconUsersOutlineRegular size={20} />} />
            <b className={css.inviteTitle}>{t('setup.invite.title')}</b>
            <p className={css.inviteDesc}>{t('setup.invite.desc')}</p>
            <div className={css.inviteFooter}>
              {inviteDone
                ? <span className={css.st} data-v="success">{t('setup.invite.done')}</span>
                : (
                  <Button variant="secondary" size="md" disabled={locked !== undefined || onInvitePeople === undefined}
                    title={locked} onClick={onInvitePeople}>
                    {t('setup.invite.cta')}
                  </Button>
                )}
            </div>
          </div>
        </div>
      </section>
    )
  }

  const runDecision = async (decision: InboxDecisionAction, need: HomeNeed): Promise<void> => {
    if (onDecide === undefined || busyId !== null) return
    setBusyId(need.id)
    try {
      const ok = await onDecide(decision, need)
      if (ok && decision.kind === 'answer') setReply('')
    } finally {
      setBusyId(null)
    }
  }

  const top = home?.needs[0]
  const fullTop = top === undefined ? undefined : inboxById.get(top.id)
  const rest = home?.needs.slice(1, 1 + SHORT_ROWS_MAX) ?? []
  const shownCount = (top === undefined ? 0 : 1) + rest.length
  const totalWaiting = home === undefined ? 0 : Math.max(home.needsCount, home.needs.length)
  const overflowCount = Math.max(0, totalWaiting - shownCount)

  return (
    <section className={css.sec} aria-labelledby="home-needs">
      <div className={css.secH}>
        <h2 id="home-needs" className={css.heading}>{t('needs.title')}</h2>
        {home !== undefined && home.needs.length > 0 && (
          <span className={`${css.secCount} ${css.tnum}`}>{home.needsCount}</span>
        )}
        <span className={css.grow} />
        {openInbox !== undefined && (
          <Button variant="ghost" size="sm" onClick={openInbox}>{t('needs.openInbox')}</Button>
        )}
      </div>

      {status === 'loading' && (
        <div className={css.waitingSkeleton} aria-label={t('loading')}>
          <Skeleton height={132} width="100%" />
          <SkeletonRows rows={3} avatar label={t('loading')} />
        </div>
      )}

      {status === 'error' && (
        <div className={css.banner} role="alert">
          <IconWarningTriangleOutlineRegular size={16} />
          <span className={css.grow}>{t('needs.error')}</span>
          <Button size="xs" variant="ghost" icon={<IconRefreshOutlineRegular size={14} />} onClick={reload}>
            {t('retry')}
          </Button>
        </div>
      )}

      {home !== undefined && home.needs.length === 0 && (
        <div className={css.caughtUpCard}>
          <IconTile hue="emerald" size={36} icon={<IconCheckOutlineRegular size={20} />} />
          <div className={css.col}>
            <span className={`${css.ui} ${css.c1}`}>{t('needs.clear')}</span>
            <span className={`${css.uiReg} ${css.c3}`}>{t('needs.clearHint')}</span>
          </div>
        </div>
      )}

      {home !== undefined && top !== undefined && (() => {
        const actorName = actorNameOf(t, top.from)
        const headline = resolveTitle(top)
        const recorded = resolveDetail?.(top, fullTop) ?? top.consequence ?? top.body
        const alert = top.from.id === 'automations' && recorded !== undefined
        const detail = alert ? alertText(t, recorded) : recorded
        const canInspect = onInspectApproval !== undefined
          && fullTop !== undefined
          && fullTop.kind === 'approval'
          && (fullTop.toolCall !== undefined || fullTop.request !== undefined)
        const questions = fullTop?.questions ?? top.questions ?? []
        const options = questions.flatMap(q => q.options)
        // Several questions take one answer each, which the Inbox form asks for.
        const answerable = top.kind === 'question' && !needsAnswerForm(questions)
        const deciding = busyId === top.id
        const canWrite = locked === undefined && onDecide !== undefined

        return (
          <>
            <div className={css.warmCard}>
              <div className={css.warmAvatar}>
                <SenderMark
                  id={top.from.id}
                  kind={top.from.kind}
                  name={actorName}
                  size={36}
                  {...(top.from.kind === 'agent' ? { activity: 'approval' as const, presence: true } : {})}
                />
              </div>
              <div className={css.warmBodyCol}>
                <div className={css.warmMeta}>
                  <span className={css.warmWho}>{actorName}</span>
                  <span>·</span>
                  <span>{t(kindKey(top.kind))}</span>
                  <span>·</span>
                  <span className={css.tnum}>{agoText(t, top.at, home.now)}</span>
                </div>
                <div className={css.warmTitle}>
                  <button type="button" className={css.warmTitleBtn} onClick={() => { openItem(top.id) }}>
                    <EntityRichText text={headline} interactive={false} />
                  </button>
                </div>
                {detail !== undefined && detail.trim() !== '' && (
                  <p className={css.warmDesc} title={alert && detail !== recorded ? recorded : undefined}>
                    <EntityRichText text={detail} interactive={false} />
                  </p>
                )}

                {answerable && canWrite && (
                  <div className={css.warmQuestion}>
                    {options.length > 0 && (
                      <div className={css.warmChoices}>
                        {options.map(opt => (
                          <Button key={opt.label} size="sm" variant="secondary" disabled={deciding}
                            onClick={() => { void runDecision({ kind: 'answer', id: top.id, answer: { choice: opt.label } }, top) }}>
                            {opt.label}
                          </Button>
                        ))}
                      </div>
                    )}
                    <div className={css.warmReplyRow}>
                      <input
                        className={css.warmReplyInput}
                        value={reply}
                        placeholder={t('needs.answerPlaceholder')}
                        aria-label={t('needs.answerPlaceholder')}
                        disabled={deciding}
                        onChange={(e) => { setReply(e.target.value) }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && reply.trim() !== '') {
                            e.preventDefault()
                            void runDecision({ kind: 'answer', id: top.id, answer: { text: reply.trim() } }, top)
                          }
                        }}
                      />
                      <Button size="sm" variant="primary" disabled={deciding || reply.trim() === ''}
                        onClick={() => { void runDecision({ kind: 'answer', id: top.id, answer: { text: reply.trim() } }, top) }}>
                        {t('needs.sendAnswer')}
                      </Button>
                    </div>
                  </div>
                )}

                <div className={css.warmActions}>
                  {top.kind === 'approval' && (
                    <>
                      <Button size="md" variant="primary" disabled={!canWrite || deciding} title={locked}
                        onClick={() => { void runDecision({ kind: 'allow', id: top.id, scope: 'once' }, top) }}>
                        {t('needs.allowOnce')}
                      </Button>
                      {canInspect && (
                        <Button size="md" variant="secondary" onClick={() => { onInspectApproval(fullTop) }}>
                          {t('needs.seeChanges')}
                        </Button>
                      )}
                      <Button size="md" variant={canInspect ? 'ghost' : 'secondary'} disabled={!canWrite || deciding} title={locked}
                        onClick={() => { void runDecision({ kind: 'deny', id: top.id }, top) }}>
                        {t('needs.deny')}
                      </Button>
                      <Button size="md" variant="ghost" onClick={() => { openItem(top.id) }}>
                        {t('needs.seeInInbox')}
                      </Button>
                    </>
                  )}
                  {(top.kind === 'decision' || top.kind === 'review') && (
                    <>
                      <Button size="md" variant="primary" disabled={!canWrite || deciding} title={locked}
                        onClick={() => { void runDecision({ kind: 'answer', id: top.id, answer: { choice: 'approved' } }, top) }}>
                        {t('needs.accept')}
                      </Button>
                      <Button size="md" variant="secondary" disabled={!canWrite || deciding} title={locked}
                        onClick={() => { void runDecision({ kind: 'answer', id: top.id, answer: { choice: 'rejected' } }, top) }}>
                        {t('needs.refuse')}
                      </Button>
                      <Button size="md" variant="ghost" onClick={() => { openItem(top.id) }}>
                        {t('needs.seeInInbox')}
                      </Button>
                    </>
                  )}
                  {top.kind !== 'approval' && top.kind !== 'decision' && top.kind !== 'review' && (
                    <Button size="md" variant={answerable ? 'ghost' : 'secondary'} onClick={() => { openItem(top.id) }}>
                      {t('needs.seeInInbox')}
                    </Button>
                  )}
                  {top.snoozable && locked === undefined && (
                    <kit.IconButton icon={IconAlarmClockOutlineRegular} label={t('needs.later')} size="xs"
                      onClick={() => { onLater(top) }} />
                  )}
                  <span className={css.grow} />
                  {top.risk !== undefined && (
                    <span className={css.st} data-v={RISK_TONE[top.risk]}>{t(`risk.${top.risk}`)}</span>
                  )}
                </div>
              </div>
            </div>

            {rest.length > 0 && (
              <div className={css.waitingRows} role="list">
                {rest.map(need => (
                  <NeedRow
                    key={need.id}
                    t={t}
                    need={locked === undefined ? need : { ...need, snoozable: false }}
                    now={home.now}
                    title={resolveTitle(need)}
                    locked={locked}
                    onOpen={openItem}
                    onLater={onLater}
                    onAllow={onDecide === undefined ? undefined : (n) => { void runDecision({ kind: 'allow', id: n.id, scope: 'once' }, n) }}
                    onDeny={onDecide === undefined ? undefined : (n) => { void runDecision({ kind: 'deny', id: n.id }, n) }}
                  />
                ))}
              </div>
            )}

            {overflowCount > 0 && openInbox !== undefined && (
              <button type="button" className={css.moreRow} onClick={openInbox}>
                <span className={css.moreIcon}><IconEllipsisOutlineRegular size={16} /></span>
                <span>{t('needs.more', { count: overflowCount })}</span>
              </button>
            )}
          </>
        )
      })()}
    </section>
  )
}
