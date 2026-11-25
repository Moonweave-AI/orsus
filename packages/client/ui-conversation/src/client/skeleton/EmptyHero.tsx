// The composer remains in ConversationRoot so switching out of the blank-draft
// phase does not remount its textarea.

import { useMemo, type RefObject } from 'react'
import {
  CantiluneMark, IconChevronDownOutlineRegular, IconFolderCloseRegular, IconFolderOpenRegular, relativeTime, StateDot,
} from '@moonweaveai/dsh-client-ui-primitives'
import { workspaceTitleOf } from '@moonweaveai/dsh-util-workspace-path'
import type { ConversationContentProps } from '../contract/slots.ts'
import type { EmptyHeroCopy } from '../contract/empty-hero.ts'
import css from './HeroShell.module.css'

/** The owner's locale seat type, passed to hero chrome as a plain prop. */
type HeroTranslate = ConversationContentProps['t']

/**
 * Basename label for the workspace chip (the shared derivation);
 * separator-only paths echo the raw cwd.
 * @param cwd - workspace directory path (non-empty).
 * @returns chip label.
 */
export function workspaceLabel(cwd: string): string {
  const base = workspaceTitleOf(cwd)
  return base !== '' ? base : cwd
}

/**
 * The workspace chip (folder + label + chevron), always interactive: before
 * the first message the workspace stays switchable — picking another one
 * moves the New Session flow to that workspace's blank session. Without a
 * label the chip renders its placeholder state: closed folder + the
 * "Choose workspace" call to action.
 * @param props.label - chip label (see {@link workspaceLabel}); omitted → placeholder.
 * @param props.menuOpen - menu expansion echo.
 * @param props.onClick - menu toggle.
 * @returns the chip button element.
 */
export function WorkspaceChip({ buttonRef, label, menuOpen = false, onClick, t }: {
  buttonRef?: RefObject<HTMLButtonElement>
  label?: string | undefined
  menuOpen?: boolean
  onClick?: () => void
  t: HeroTranslate
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className={css.workspace}
      aria-label={t('hero.chooseWorkspace')}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      onClick={onClick}
    >
      {label === undefined
        ? <IconFolderCloseRegular className={css.folder} size={16} />
        : <IconFolderOpenRegular className={css.folder} size={16} />}
      <span className={css.workspaceLabel}>{label ?? t('hero.chooseWorkspace')}</span>
      <IconChevronDownOutlineRegular className={css.chevron} size={12} />
    </button>
  )
}

/** Blank Conversation heading and its brand-mark seat. */
export type HeroShellProps = Pick<ConversationContentProps, 't' | 'renderSlot'> & {
  task?: EmptyHeroCopy
}

/**
 * Render the new Session heading above setup controls and composer.
 * @param props - Locale and brand-mark renderer.
 * @returns The centered hero heading.
 */
export function HeroShell({ t, renderSlot, task }: HeroShellProps) {
  return (
    <div className={css.brand}>
      <span className={css.markHitbox}>
        {renderSlot('conversation.hero.brand.mark', { size: 36, className: css.mark }, {
          fallback: <CantiluneMark size={36} className={css.mark} />,
        })}
      </span>
      <h1>{task?.title ?? t('hero.headline')}</h1>
      <p>{task?.description ?? t('hero.description')}</p>
    </div>
  )
}

const IDEAS = [
  ['hero.idea1', 'hero.idea1Detail'],
  ['hero.idea2', 'hero.idea2Detail'],
  ['hero.idea3', 'hero.idea3Detail'],
  ['hero.idea4', 'hero.idea4Detail'],
] as const

/**
 * Show only the draft suggestions supplied by the task that opened the Session.
 * @param props - task copy and native draft setter.
 * @returns keyboard-accessible draft starters when the task has them.
 */
export function TaskSuggestions({ task, t, setDraft }: {
  task: EmptyHeroCopy
  t: HeroTranslate
  setDraft?: (text: string) => void
}) {
  if (task.suggestions.length === 0) return null
  return <div className={css.taskActions}>
    <ul className={css.ideas} aria-label={t('hero.suggestions')}>
      {task.suggestions.map(suggestion => (
        <li key={suggestion.id}>
          <button type="button" className={css.idea} disabled={setDraft === undefined}
            onClick={() => { setDraft?.(suggestion.prompt) }}>
            <strong>{suggestion.label}</strong>
            <span>{suggestion.description}</span>
          </button>
        </li>
      ))}
    </ul>
  </div>
}

type HeroActionsProps = Pick<ConversationContentProps, 't' | 'useSessions' | 'useSessionStatus' | 'useWorkspaces' | 'openRecent'> & {
  setDraft?: (text: string) => void
}

/**
 * Offer draft starters and the latest host-backed workspace Sessions.
 * @param props - Action callbacks and catalog selectors.
 * @returns Suggestions and any recent non-archived workspace Sessions.
 */
export function HeroActions({ t, useSessions, useSessionStatus, useWorkspaces, setDraft, openRecent }: HeroActionsProps) {
  const workspace = useWorkspaces(value => value)
  const catalog = useSessions(value => value)
  const statuses = useSessionStatus(value => value)
  const recent = useMemo(() => {
    if (workspace.phase !== 'ready') return []
    const archived = new Set(workspace.archivedSessionIds)
    const members = new Set(workspace.items.flatMap(item => item.sessionIds))
    return catalog.ids
      .flatMap((id) => {
        const session = catalog.byId[id]
        if (session === undefined || session.blank || session.origin === 'subagent'
          || !members.has(id) || archived.has(id)) return []
        return [session]
      })
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, 3)
  }, [catalog, workspace])
  return (
    <div className={css.actions}>
      <ul className={css.ideas} aria-label={t('hero.suggestions')}>
        {IDEAS.map(([label, detail]) => (
          <li key={label}>
            <button type="button" className={css.idea} disabled={setDraft === undefined}
              onClick={() => { setDraft?.(t(label)) }}>
              <strong>{t(label)}</strong>
              <span>{t(detail)}</span>
            </button>
          </li>
        ))}
      </ul>
      {recent.length > 0 && (
        <section className={css.recent} aria-label={t('hero.recent')}>
          <h2>{t('hero.recent')}</h2>
          {recent.map((session) => {
            const status = statuses.get(session.id)
            const running = status?.running ?? session.running
            const needsAttention = status?.pendingInteraction !== undefined
            const age = relativeTime(session.updatedAt, Date.now())
            return (
              <button key={session.id} type="button" className={css.recentRow}
                onClick={() => { openRecent(session.id) }}>
                <span>{session.displayTitle}</span>
                {(running || needsAttention) && (
                  <small data-attention={needsAttention || undefined}>
                    <StateDot state={needsAttention ? 'warning' : 'ongoing'} size={6} />
                    {t(needsAttention ? 'session.needsYou' : 'hero.running')}
                  </small>
                )}
                <time dateTime={new Date(session.updatedAt).toISOString()}>{t(`hero.age.${age.unit}`, { n: age.n })}</time>
              </button>
            )
          })}
        </section>
      )}
    </div>
  )
}
