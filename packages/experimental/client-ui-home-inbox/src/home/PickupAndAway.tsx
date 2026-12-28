/**
 * `'Pick up again'` cards (recent sessions, opened pages, Space docs, and files) and the compact
 * `'While you were away'` section with what agents found on their own.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/PickupAndAway
 */

import { useState, type ReactNode } from 'react'
import {
  Button, EntityRichText, IconDocumentOutlineRegular,
  IconTile, Skeleton, Toast, kit,
  formatUiPrimitiveText,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { HomeFields } from './entity.ts'
import { IconMessageCircle, IconTable } from './icons.tsx'
import type { HomeTranslate } from './model.ts'
import type { HomeRecent, RecentPages } from './recents.ts'
import type { HomePickupCard } from './workspace-types.ts'
import css from './Home.module.css'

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
  readonly locale?: string | undefined
  readonly home: HomeFields | undefined
  readonly locked?: string | undefined
  readonly openSession?: ((sessionId: string) => void) | undefined
  readonly openProjects?: (() => void) | undefined
  readonly onAct: (action: string, input: { readonly id: string } | { readonly at: number }, okText: string) => Promise<boolean>
}

/**
 * Render what happened while away and one line per agent that found something on its own.
 * @param props - away runs, agent results, and action runner.
 * @returns the compact section, or `null` when both are empty.
 */
export function AwayAndNotesSection({
  t, locale, home, locked, openSession, openProjects, onAct,
}: AwayAndNotesSectionProps): ReactNode {
  if (home === undefined) return null

  const away = home.away ?? []
  const worksAlone = home.worksAlone ?? []
  const hasAway = away.length > 0

  if (!hasAway && worksAlone.length === 0) return null
  const localeHint = locale !== undefined ? (locale.toLowerCase().startsWith('zh') ? '中文' : 'en') : t('panel')

  return (
    <section className={css.secFull} aria-label={t('section.away')}>
      {hasAway && (
        <div className={css.away}>
          <kit.CollapsedSummary pageKey="home.away" label={t('away.label')} state={t('away.state', {
            runs: t(away.length === 1 ? 'away.state.runs.one' : 'away.state.runs', { count: away.length }),
            needs: t(home.needsCount === 1 ? 'away.state.needs.one' : 'away.state.needs', { count: home.needsCount }),
          })}>
            {away.map((row) => {
              const whoLabel = row.who === undefined
                ? undefined
                : (row.who.name || formatUiPrimitiveText(row.who.kind === 'agent' ? 'gone.agent' : 'gone.person', undefined, localeHint))
              return (
                <button key={row.id} type="button" className={css.awayR} disabled={openProjects === undefined} onClick={openProjects}>
                  {row.who !== undefined && whoLabel !== undefined && (
                    <kit.PersonAvatar id={row.who.id} kind={row.who.kind} name={whoLabel} size={20} />
                  )}
                  <span className={`${css.uiReg} ${css.c2} ${css.grow}`}>
                    {whoLabel !== undefined && <><span className={css.c1} style={{ fontWeight: 500 }}>{whoLabel}</span>{' '}</>}
                    <span className={css.c1} style={row.who === undefined ? { fontWeight: 500 } : undefined}>{row.title}</span>
                  </span>
                  <span className={css.st} data-v={row.outcome === 'failed' ? 'danger' : 'success'}>
                    {t(row.outcome === 'failed' ? 'away.failed' : 'away.finished')}
                  </span>
                </button>
              )
            })}
            <div className={css.awayEnd}>
              <Button size="xs" variant="ghost" disabled={locked !== undefined} title={locked}
                onClick={() => { void onAct('markAwaySeen', { at: home.now }, t('away.seenDone')) }}>
                {t('away.seen')}
              </Button>
            </div>
          </kit.CollapsedSummary>
        </div>
      )}

      {worksAlone.length > 0 && (
        <div className={css.aloneCard} data-home-works-alone="">
          {worksAlone.map(row => (
            <div key={row.id} className={css.awayR}>
              <kit.PersonAvatar id={row.id} kind="agent" name={row.name} size={20} />
              <span className={`${css.uiReg} ${css.c2} ${css.grow} ${css.trunc}`}>
                <span className={css.c1} style={{ fontWeight: 500 }}>{row.name}</span>{' '}
                <EntityRichText text={row.summary} />
              </span>
              <Button size="xs" variant="ghost" disabled={openSession === undefined} onClick={() => { openSession?.(row.sessionId) }}>
                {t(row.needsYou ? 'alone.needsYou' : 'alone.open')}
              </Button>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
