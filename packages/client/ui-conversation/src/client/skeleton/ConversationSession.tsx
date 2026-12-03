/** Strict per-session header/body content inserted into the resident conversation layout. */

import clsx from 'clsx'
import { useRef } from 'react'
import { StateDot } from '@moonweaveai/dsh-client-ui-primitives'
import type { SessionListState, SessionSummary } from '@moonweaveai/dsh-api-session-controller/client'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type {
  ConversationSessionHeaderSlotProps, ConversationSessionSlotProps,
} from '../contract/slots.ts'
import { resolveActiveView } from '../view-selection.ts'
import { ContextMeter } from './ContextMeter.tsx'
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

function FolderGitSmallIcon() {
  return (
    <svg width="13" height="13" style={{ flexShrink: 0 }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="13" r="2" />
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
      <path d="M14 13h3" />
      <path d="M7 13h3" />
    </svg>
  )
}

/** Last path segment of a workspace root, or the whole path for a root directory. */
function workspaceName(cwd: string): string {
  const segments = cwd.split(/[\\/]/u).filter(segment => segment !== '')
  return segments.at(-1) ?? cwd
}

function equalBreadcrumbs(left: readonly Breadcrumb[], right: readonly Breadcrumb[]): boolean {
  return left.length === right.length
    && left.every((item, index) => {
      const other = right.at(index)
      return other !== undefined && item.id === other.id && item.displayTitle === other.displayTitle
    })
}

/**
 * Renders Session header chrome above the resident conversation scrollport.
 * @param props - Strict Session store, view ledger, navigation, render, and locale shares.
 * @returns Session navigation controls, with title and tabs after conversation starts.
 */
export function ConversationSessionHeader({
  sessionId, hideChrome, useSessions, useSessionStatus, useConversationViews, useStore, useProjection,
  renderSlot, open, selectView, t,
}: ConversationSessionHeaderProps) {
  const tabs = useConversationViews(value => value)
  const selectedId = useStore(s => s.view)
  const active = resolveActiveView(tabs, selectedId)
  const ancestry = useSessions(s => deriveAncestry(s, sessionId), equalBreadcrumbs)
  const status = useSessionStatus(snapshot => snapshot.get(sessionId))
  const summary = useSessions(list => list.byId[sessionId])
  const cwd = summary?.cwd
  const isBlank = summary?.blank === true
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
                      const label = last && (isBlank || item.displayTitle === '') ? t('session.newSession') : item.displayTitle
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
                                  {renderSlot('conversation.session.header.title', {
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
                    {ancestry.length === 0 && <span className={css.crumbCurrent}>{isBlank ? t('session.newSession') : sessionId}</span>}
                  </nav>
                  {active?.id === 'trajectory' && tabs.some(tab => tab.id === 'chat')
                    && status?.pendingInteraction !== undefined ? (
                      <button type="button" className={clsx(css.sessionState, css.needsAttention)}
                        aria-label={t('session.reviewPending')}
                        onClick={() => {
                          selectView('chat')
                          chatTab.current?.focus()
                        }}>
                        <StateDot state="warning" size={6} />{t('session.needsYou')}
                      </button>
                    ) : status?.pendingInteraction !== undefined ? (
                      <span className={clsx(css.sessionState, css.needsAttention)}>
                        <StateDot state="warning" size={6} />{t('session.needsYou')}
                      </span>
                    ) : status?.running === true ? (
                      <span className={clsx(css.sessionState, css.runningState)}><StateDot state="ongoing" size={6} />{t('hero.running')}</span>
                    ) : isBlank ? (
                      <span className={css.sessionState}><StateDot state="idle" size={6} />{t('session.notStarted')}</span>
                    ) : null}
                  <div className={css.headerActions}>
                    {renderSlot('conversation.session.header.actions', {})}
                  </div>
                </div>
                {((cwd !== undefined && cwd !== '') || headerAgent !== null) && (
                  <div className={css.deckMeta}>
                    {cwd !== undefined && cwd !== '' && (
                      <>
                        <span className={css.metaSep} aria-hidden="true" />
                        <span className={css.metaWs} data-session-workspace="">
                          <FolderGitSmallIcon />
                          <span className={css.workspaceLabel} title={cwd}>{workspaceName(cwd)}</span>
                        </span>
                      </>
                    )}
                    {headerAgent !== null && (
                      <>
                        <span className={css.metaSep} aria-hidden="true" />
                        <span className={css.metaAgent}>{headerAgent}</span>
                      </>
                    )}
                  </div>
                )}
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
            {!isBlank && <ContextMeter useProjection={useProjection} t={t} />}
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
