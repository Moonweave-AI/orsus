/**
 * `'Pick up again'` cards (recent sessions, opened pages, Space docs, and files) and the compact
 * `'While you were away'` & agent notes (digests, thoughts) section.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/PickupAndAway
 */

import { useState, type ReactNode } from 'react'
import {
  Button, EntityRichText, IconCloseOutlineRegular, IconDocumentOutlineRegular,
  IconTile, Skeleton, Toast, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { HomeFields } from './entity.ts'
import { IconMessageCircle, IconTable } from './icons.tsx'
import type { HomeTranslate } from './model.ts'
import type { HomeRecent, RecentPages } from './recents.ts'
import type { HomePickupCard } from './workspace-types.ts'
import css from './Home.module.css'

const LEGACY_DEBUG_SUMMARY_RE = /^workspace\s+(?:tasks|goals|projects)\s*\(/iu

function isLegacyDebugInsight(title: string | undefined, body: string | undefined): boolean {
  const normalizedTitle = (title ?? '').trim().toLowerCase()
  const normalizedBody = (body ?? '').trim()
  if (normalizedTitle === 'cold-start' || normalizedTitle === 'idle-exploration') return true
  return LEGACY_DEBUG_SUMMARY_RE.test(normalizedBody) || normalizedBody.includes('Workspace tasks (')
}

/** Props of {@link PickupSection}. */
export interface PickupSectionProps {
  readonly t: HomeTranslate
  readonly loading: boolean
  readonly memberId: string
  readonly cards: readonly HomePickupCard[]
  readonly useRecents?: SnapshotSelectorHook<Readonly<Record<string, readonly HomeRecent[]>>> | undefined
  readonly setRecents?: RecentPages['set'] | undefined
  readonly openRecent?: ((to: string) => void) | undefined
  readonly onOpenSession?: ((sessionId: string) => void) | undefined
  readonly onOpenDoc?: ((docId: string) => void) | undefined
  readonly onOpenFile?: ((fileId: string) => void) | undefined
  readonly onStartSession?: (() => void) | undefined
}

/**
 * Render `'Pick up again'` cards for recently opened pages, sessions, Space docs, and files.
 * @param props - merged pickup cards, tracked recents store, and navigation callbacks.
 * @returns the section element.
 */
export function PickupSection({
  t, loading, memberId, cards, useRecents, setRecents, openRecent, onOpenSession, onOpenDoc, onOpenFile, onStartSession,
}: PickupSectionProps): ReactNode {
  const trackedPages = useRecents?.(all => all[memberId]) ?? []
  const [cleared, setCleared] = useState<readonly HomeRecent[]>()

  const activateCard = (card: HomePickupCard): void => {
    switch (card.target.type) {
      case 'session': onOpenSession?.(card.target.sessionId); return
      case 'hash': openRecent?.(card.target.to); return
      case 'doc': onOpenDoc?.(card.target.docId); return
      case 'file': onOpenFile?.(card.target.fileId); return
    }
  }

  return (
    <section className={css.secFull} aria-labelledby="hm-recent">
      <div className={css.secH}>
        <h2 id="hm-recent" className={css.heading}>{t('pickup.title')}</h2>
        <span className={css.grow} />
        {trackedPages.length > 0 && setRecents !== undefined && (
          <Button variant="ghost" size="sm" onClick={() => { setCleared(trackedPages); setRecents(memberId, []) }}>
            {t('recent.clear')}
          </Button>
        )}
      </div>

      {loading && (
        <div className={css.pickupGrid} aria-label={t('loading')}>
          <Skeleton height={136} width="100%" />
          <Skeleton height={136} width="100%" />
          <Skeleton height={136} width="100%" />
          <Skeleton height={136} width="100%" />
        </div>
      )}

      {!loading && cards.length === 0 && (
        <div className={css.caughtUpCard}>
          <IconTile hue="indigo" size={36} icon={<IconMessageCircle size={20} />} />
          <div className={`${css.col} ${css.grow}`}>
            <span className={`${css.uiReg} ${css.c2}`}>{t('pickup.empty')}</span>
          </div>
          {onStartSession !== undefined && (
            <Button size="sm" variant="secondary" onClick={onStartSession}>{t('pickup.startSession')}</Button>
          )}
        </div>
      )}

      {!loading && cards.length > 0 && (
        <div className={css.pickupGrid}>
          {cards.slice(0, 4).map(card => (
            <button key={card.id} type="button" className={css.pickupCard} onClick={() => { activateCard(card) }}>
              <span className={css.pickupTop}>
                <IconTile hue={card.hue} size={28} icon={card.kind === 'session'
                  ? <IconMessageCircle size={16} />
                  : card.kind === 'file' ? <IconTable size={16} /> : <IconDocumentOutlineRegular size={16} />} />
                <span className={`${css.caption} ${css.c3} ${css.trunc}`}>{card.meta}</span>
              </span>
              <b className={`${css.ui} ${css.c1} ${css.pickupTitle}`}>{card.title}</b>
              {card.snippet !== undefined && card.snippet.trim() !== '' && (
                <span className={`${css.caption} ${css.c2} ${css.pickupSnippet}`}>{card.snippet}</span>
              )}
            </button>
          ))}
        </div>
      )}

      {cleared !== undefined && setRecents !== undefined && (
        <Toast text={t('recent.cleared')} onDone={() => { setCleared(undefined) }}
          actions={[{ prefix: ' ', label: t('recent.undo'), onClick: () => { setRecents(memberId, cleared); setCleared(undefined) } }]} />
      )}
    </section>
  )
}

/** Props of {@link AwayAndNotesSection}. */
export interface AwayAndNotesSectionProps {
  readonly t: HomeTranslate
  readonly home: HomeFields | undefined
  readonly locked?: string | undefined
  readonly openInbox?: (() => void) | undefined
  readonly openProjects?: (() => void) | undefined
  readonly onAct: (action: string, input: { readonly id: string } | { readonly at: number }, okText: string) => Promise<boolean>
}

/**
 * Render what happened while away and notes from agents (digests, thoughts) as a compact section when non-empty.
 * @param props - away runs, proactive summary, and action runner.
 * @returns the compact section, or `null` when both are empty.
 */
export function AwayAndNotesSection({
  t, home, locked, openInbox, openProjects, onAct,
}: AwayAndNotesSectionProps): ReactNode {
  const [dismissedIcebreakerId, setDismissedIcebreakerId] = kit.useRemembered<string | null>('home.icebreaker', null)
  if (home === undefined) return null

  const away = home.away ?? []
  const proactive = home.proactive
  const visibleIcebreaker = proactive?.icebreaker !== undefined
    && proactive.icebreaker.id !== dismissedIcebreakerId
    && !isLegacyDebugInsight(proactive.icebreaker.title, proactive.icebreaker.summary)
    ? proactive.icebreaker : undefined
  const visibleDigests = (proactive?.digests ?? []).filter(item => !isLegacyDebugInsight(item.title, item.body))
  const visibleThoughts = (proactive?.thoughts ?? []).filter(th => !isLegacyDebugInsight(th.topic, th.summary))
  const hasProactive = visibleIcebreaker !== undefined || visibleDigests.length > 0 || visibleThoughts.length > 0
  const hasAway = away.length > 0

  if (!hasAway && !hasProactive) return null

  return (
    <section className={css.secFull} aria-label={t('section.away')}>
      {hasAway && (
        <div className={css.away}>
          <kit.CollapsedSummary pageKey="home.away" label={t('away.label')} state={t('away.state', {
            runs: t(away.length === 1 ? 'away.state.runs.one' : 'away.state.runs', { count: away.length }),
            needs: t(home.needsCount === 1 ? 'away.state.needs.one' : 'away.state.needs', { count: home.needsCount }),
          })}>
            {away.map(row => (
              <button key={row.id} type="button" className={css.awayR} disabled={openProjects === undefined} onClick={openProjects}>
                {row.who !== undefined && <kit.PersonAvatar id={row.who.id} kind={row.who.kind} name={row.who.name} size={20} />}
                <span className={`${css.uiReg} ${css.c2} ${css.grow}`}>
                  {row.who !== undefined && <><span className={css.c1} style={{ fontWeight: 500 }}>{row.who.name}</span>{' '}</>}
                  <span className={css.c1} style={row.who === undefined ? { fontWeight: 500 } : undefined}>{row.title}</span>
                </span>
                <span className={css.st} data-v={row.outcome === 'failed' ? 'danger' : 'success'}>
                  {t(row.outcome === 'failed' ? 'away.failed' : 'away.finished')}
                </span>
              </button>
            ))}
            <div className={css.awayEnd}>
              <Button size="xs" variant="ghost" disabled={locked !== undefined} title={locked}
                onClick={() => { void onAct('markAwaySeen', { at: home.now }, t('away.seenDone')) }}>
                {t('away.seen')}
              </Button>
            </div>
          </kit.CollapsedSummary>
        </div>
      )}

      {hasProactive && proactive !== undefined && (
        <div className={css.proactiveWrap} data-home-proactive="">
          <div className={css.secH}>
            <h2 id="home-proactive" className={css.heading}>{t('proactive.home.title')}</h2>
            {proactive.runningTasks > 0 && (
              <span className={`${css.caption} ${css.c3}`}>
                {t('proactive.home.running', { count: proactive.runningTasks })}
              </span>
            )}
          </div>
          <div className={css.proactiveCard}>
            {visibleIcebreaker !== undefined && (
              <div className={css.proactiveRow}>
                <div className={`${css.col} ${css.grow} ${css.proactiveCopy}`}>
                  <span className={css.proactiveTitle}>{visibleIcebreaker.title}</span>
                  <p className={css.proactiveBody}><EntityRichText text={visibleIcebreaker.summary} /></p>
                </div>
                <div className={css.proactiveActions}>
                  {openInbox !== undefined && (
                    <Button size="xs" variant="ghost" onClick={openInbox}>{t('needs.review')}</Button>
                  )}
                  <kit.IconButton icon={IconCloseOutlineRegular} label={t('proactive.action.dismiss')} size="xs"
                    onClick={() => { setDismissedIcebreakerId(visibleIcebreaker.id) }} />
                </div>
              </div>
            )}
            {visibleDigests.map(item => (
              <div key={item.id} className={css.proactiveRow}>
                <div className={`${css.col} ${css.grow} ${css.proactiveCopy}`}>
                  <span className={css.proactiveTitle}>{item.title}</span>
                  <p className={css.proactiveBody}><EntityRichText text={item.body} /></p>
                </div>
                <div className={css.proactiveActions}>
                  <Button disabled={locked !== undefined} title={locked} size="xs" variant="secondary"
                    onClick={() => { void onAct('promoteDigest', { id: item.id }, t('proactive.action.promoted')) }}>
                    {t('proactive.action.promote')}
                  </Button>
                  <kit.IconButton icon={IconCloseOutlineRegular} label={t('proactive.action.dismiss')} size="xs"
                    disabled={locked !== undefined}
                    onClick={() => { void onAct('dismissDigest', { id: item.id }, t('proactive.action.dismissed')) }} />
                </div>
              </div>
            ))}
            {visibleThoughts.map(thought => (
              <div key={thought.id} className={css.proactiveRow}>
                <div className={`${css.col} ${css.grow} ${css.proactiveCopy}`}>
                  <span className={css.proactiveTitle}>{thought.topic}</span>
                  <p className={css.proactiveBody}><EntityRichText text={thought.summary} /></p>
                </div>
                <div className={css.proactiveActions}>
                  <Button disabled={locked !== undefined} title={locked} size="xs" variant="ghost"
                    onClick={() => { void onAct('promoteThought', { id: thought.id }, t('proactive.action.promoted')) }}>
                    {t('proactive.action.promote')}
                  </Button>
                  <kit.IconButton icon={IconCloseOutlineRegular} label={t('proactive.action.dismiss')} size="xs"
                    disabled={locked !== undefined}
                    onClick={() => { void onAct('dismissThought', { id: thought.id }, t('proactive.action.dismissed')) }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
