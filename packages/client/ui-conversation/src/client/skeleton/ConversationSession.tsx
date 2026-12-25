/** Strict per-session header/body content inserted into the resident conversation layout. */

import clsx from 'clsx'
import { useRef } from 'react'
import { Button, StateDot } from '@moonweaveai/orsus-client-ui-primitives'
import type {} from '@moonweaveai/orsus-session-turn-outline/client'
import { formatReadableSessionTitle } from '@moonweaveai/orsus-api-session-controller/readable-names'
import type { SessionListState, SessionSummary } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {
  ConversationSessionHeaderSlotProps, ConversationSessionSlotProps,
} from '../contract/slots.ts'
import { resolveActiveView } from '../view-selection.ts'
import { DefaultConversationViews } from './DefaultConversationViews.tsx'
import css from './ConversationRoot.module.css'

/** Full props composed from the strict session body contract. */
export type ConversationSessionProps = ConversationSessionSlotProps

/** Full props composed from the strict session header contract. */
export type ConversationSessionHeaderProps = ConversationSessionHeaderSlotProps

interface Breadcrumb {
  readonly id: SessionId
  readonly displayTitle: string
  readonly subagent: boolean
}

function deriveAncestry(list: SessionListState, id: SessionId): readonly Breadcrumb[] {
  const chain: Breadcrumb[] = []
  const seen = new Set<SessionId>()
  let cursor: SessionId | undefined = id
  while (cursor !== undefined) {
    if (seen.has(cursor)) break
    seen.add(cursor)
    const summary: SessionSummary | undefined = list.byId[cursor]
    if (summary === undefined) break
    chain.unshift({
      id: summary.id,
      displayTitle: summary.displayTitle,
      subagent: summary.origin === 'subagent',
    })
    if (summary.origin !== 'subagent') break
    cursor = summary.parentId
  }
  return chain
}

function equalBreadcrumbs(left: readonly Breadcrumb[], right: readonly Breadcrumb[]): boolean {
  return left.length === right.length
    && left.every((item, index) => {
      const other = right.at(index)
      return other !== undefined && item.id === other.id && item.displayTitle === other.displayTitle
    })
}

/** Copy for the request a Session waits on; every kind that is not named here asks for an approval. */
function pendingLabel(kind: string): 'session.needsYou' | 'session.planReview' | 'session.needsAnswer' {
  switch (kind) {
    case 'question': return 'session.needsAnswer'
    case 'plan-review': return 'session.planReview'
    default: return 'session.needsYou'
  }
}

/**
 * Renders Session header chrome above the resident conversation scrollport.
 * @param props - Strict Session store, view ledger, navigation, render, and locale shares.
 * @returns Session navigation controls, with title and tabs after conversation starts.
 */
export function ConversationSessionHeader({
  sessionId, hideChrome, useSessions, useSessionStatus, useConversationViews, useStore, useProjection,
  renderSlot, open, selectView, t, useSession,
}: ConversationSessionHeaderProps) {
  const tabs = useConversationViews(value => value)
  const selectedId = useStore(s => s.view)
  const active = resolveActiveView(tabs, selectedId)
  const ancestry = useSessions(s => deriveAncestry(s, sessionId), equalBreadcrumbs)
  const status = useSessionStatus(snapshot => snapshot.get(sessionId))
  const summary = useSessions(list => list.byId[sessionId])
  const stopped = useProjection('turnEnding') === true
  const isBlank = summary?.blank === true
  const idle = useSession(session => session.openState) === 'open' && summary !== undefined && !isBlank
  const chatTab = useRef<HTMLButtonElement>(null)
  const showTabs = !hideChrome && tabs.length > 1
  const headerAgent = renderSlot('conversation.session.header.agent', { isBlank }, { fallback: null })
  return (
    <>
      <div className={css.titleRow}>
        {!hideChrome && (
          <>
            <div className={css.titleCluster}>
              <div className={css.titleDeck}>
                <div className={css.deckTop}>
                  <nav className={css.crumbs} aria-label={t('session.hierarchy')}>
                    {ancestry.map((item, index) => {
                      const last = index === ancestry.length - 1
                      const label = last && isBlank
                        ? t('session.newSession')
                        : formatReadableSessionTitle(
                          item.displayTitle,
                          last ? t('session.newSession') : t('session.untitled'),
                        )
                      const title = last
                        ? (
                          <span className={clsx(css.crumb, item.subagent && css.crumbSubagent, css.crumbCurrent)}>
                            {label}
                          </span>
                        )
                        : (
                          <button
                            type="button"
                            className={clsx(css.crumb, item.subagent && css.crumbSubagent)}
                            onClick={() => { open(item.id) }}
                          >
                            {label}
                          </button>
                        )
                      const lineage = last || item.subagent
                      const lineageOwner = {
                        lineageSessionId: item.id,
                        displayTitle: label,
                        ...last ? {} : { openTitle: () => { open(item.id) } },
                      }
                      return (
                        <span key={item.id} className={css.crumbSeg}>
                          {index > 0 && <span className={css.crumbSep}>/</span>}
                          {lineage
                            ? item.subagent
                              ? renderSlot(
                                'conversation.session.header.lineage',
                                lineageOwner,
                                { fallback: title },
                              )
                              : (
                                <>
                                  {isBlank && last ? title : renderSlot('conversation.session.header.title', {
                                    displayTitle: label,
                                  }, { fallback: title })}
                                  {renderSlot(
                                    'conversation.session.header.lineage',
                                    lineageOwner,
                                    { fallback: null },
                                  )}
                                </>
                              )
                            : title}
                        </span>
                      )
                    })}
                    {ancestry.length === 0 && (
                      <span className={css.crumbCurrent}>
                        {isBlank ? t('session.newSession') : t('session.untitled')}
                      </span>
                    )}
                  </nav>
                  {active?.id === 'trajectory' && tabs.some(tab => tab.id === 'chat')
                    && status?.pendingInteraction !== undefined ? (
                      <Button size="xs" variant="ghost" className={clsx(css.sessionState, css.needsAttention)}
                        aria-label={t('session.reviewPending')}
                        onClick={() => {
                          selectView('chat')
                          chatTab.current?.focus()
                        }}>
                        <StateDot state="warning" size={10} />{t(pendingLabel(status.pendingInteraction.kind))}
                      </Button>
                    ) : status?.pendingInteraction !== undefined ? (
                      <span className={clsx(css.sessionState, css.needsAttention)}>
                        <StateDot state="warning" size={10} />{t(pendingLabel(status.pendingInteraction.kind))}
                      </span>
                    ) : status?.running === true ? (
                      <span className={clsx(css.sessionState, css.runningState)}><StateDot state="ongoing" size={10} />{t('hero.running')}</span>
                    ) : stopped ? (
                      <span className={clsx(css.sessionState, css.stoppedState)}><StateDot state="error" size={10} />{t('session.stopped')}</span>
                    ) : idle ? (
                      <span className={clsx(css.sessionState, css.idleState)}><StateDot state="idle" size={10} />{t('session.idle')}</span>
                    ) : null}
                  {renderSlot('conversation.session.header.status', {})}
                  <div className={css.headerActions}>
                    {renderSlot('conversation.session.header.actions', {})}
                  </div>
                </div>
                {headerAgent !== null && <div className={css.deckMeta}>{headerAgent}</div>}
              </div>
            </div>
            {showTabs && (
              <div className={css.tabs} role="tablist" data-conversation-tabs="">
                {tabs.map(viewTab => (
                  <button
                    ref={viewTab.id === 'chat' ? chatTab : undefined}
                    key={viewTab.id}
                    type="button"
                    role="tab"
                    aria-selected={viewTab.id === active?.id}
                    className={clsx(css.tab, viewTab.id === active?.id && css.tabActive)}
                    onClick={() => { selectView(viewTab.id) }}
                  >
                    {viewTab.label}
                  </button>
                ))}
              </div>
            )}
            <div className={css.headerUtilities}>
              {renderSlot('conversation.session.header.utilities', {})}
            </div>
          </>
        )}
        <div className={css.headerCorner} data-conversation-header-corner="">
          {renderSlot('conversation.session.header.corner', {})}
        </div>
      </div>
    </>
  )
}

/**
 * Renders the active Session view inside the resident scrollport and keeps
 * the input draft mirrored while blank Hero chrome is visible.
 * @param props - Strict Session input/store, view ledger, and render shares.
 * @returns the active view area, or null while the Session remains blank.
 */
export function ConversationSession(props: ConversationSessionProps) {
  return <DefaultConversationViews {...props} />
}
