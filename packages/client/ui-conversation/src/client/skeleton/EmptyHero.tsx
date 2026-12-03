// The composer remains in ConversationRoot so switching out of the blank-draft
// phase does not remount its textarea.

import type { RefObject } from 'react'
import {
  IconChevronDownOutlineRegular, IconFolderCloseRegular, lab,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import { workspaceTitleOf } from '@moonweaveai/dsh-util-workspace-path'
import type { ConversationContentProps } from '../contract/slots.ts'
import type { EmptyHeroCopy } from '../contract/empty-hero.ts'
import css from './HeroShell.module.css'

/** The owner's locale seat type, passed to hero chrome as a plain prop. */
type HeroTranslate = ConversationContentProps['t']

function FolderGitIcon({ className }: { className?: string | undefined }) {
  return (
    <svg className={className} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="13" r="2" />
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
      <path d="M14 13h3" />
      <path d="M7 13h3" />
    </svg>
  )
}

function BugIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m8 2 1.88 1.88" />
      <path d="M14.12 3.88 16 2" />
      <path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1" />
      <path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6" />
      <path d="M12 20v-9" />
      <path d="M6.53 9C4.6 8.8 3 7.1 3 5" />
      <path d="M6 13H2" />
      <path d="M3 21c0-2.1 1.7-3.9 3.8-4" />
      <path d="M20.97 5c0 2.1-1.6 3.8-3.5 4" />
      <path d="M22 13h-4" />
      <path d="M17.2 17c2.1.1 3.8 1.9 3.8 4" />
    </svg>
  )
}

function TestTubeIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 7 6.82 21.18a2.83 2.83 0 0 1-3.99-.01a2.83 2.83 0 0 1 0-4L17 3" />
      <path d="m16 2 6 6" />
      <path d="M12 16H4" />
    </svg>
  )
}

function FileSearchIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M4.268 21a2 2 0 0 0 1.727 1H18a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v3" />
      <path d="m9 18-1.5-1.5" />
      <circle cx="5" cy="14" r="3" />
    </svg>
  )
}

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
        ? <IconFolderCloseRegular className={css.folder} size={14} />
        : <FolderGitIcon className={css.folder} />}
      <span className={css.workspaceLabel}>{label ?? t('hero.chooseWorkspace')}</span>
      <IconChevronDownOutlineRegular className={css.chevron} size={12} />
    </button>
  )
}

/** Blank Conversation heading and its brand-mark seat. */
export type HeroShellProps = Pick<ConversationContentProps, 't' | 'renderSlot'> & {
  task?: EmptyHeroCopy
  agentName?: string | undefined
  workspace?: string | undefined
  sessionId?: SessionId | undefined
}

/**
 * Render the new Session heading above setup controls and composer.
 * @param props - Locale, optional task copy, workspace label, and slot renderer.
 * @returns The centered hero heading.
 */
export function HeroShell({ t, renderSlot, task, agentName, workspace, sessionId }: HeroShellProps) {
  const workspaceText = workspace ?? t('workspace.defaultName')
  const defaultHeading = agentName !== undefined
    ? (
      <>
        <h1>{t('hero.headline', { agent: agentName })}</h1>
        <p>{t('hero.description', { agent: agentName, workspace: workspaceText })}</p>
      </>
    )
    : (
      <>
        <h1>{t('hero.defaultHeadline')}</h1>
        <p>{t('hero.defaultDescription', { workspace: workspaceText })}</p>
      </>
    )
  return (
    <div className={css.brand}>
      <span className={css.markHitbox}>
        {renderSlot(
          'conversation.hero.brand.mark',
          { size: 48, className: css.mark, ...(sessionId === undefined ? {} : { sessionId }) },
          { fallback: <lab.BrandMark size={48} className={css.mark} /> },
        )}
      </span>
      {task !== undefined
        ? (
          <>
            <h1>{task.title}</h1>
            <p>{task.description}</p>
          </>
        )
        : agentName !== undefined
          ? defaultHeading
          : renderSlot('conversation.hero.heading', { workspace: workspaceText }, { fallback: defaultHeading })}
    </div>
  )
}

const IDEAS = [
  ['hero.idea1', BugIcon],
  ['hero.idea2', TestTubeIcon],
  ['hero.idea3', FileSearchIcon],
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
export function HeroActions({ t, setDraft }: HeroActionsProps) {
  return (
    <div className={css.actions}>
      <ul className={css.ideas} aria-label={t('hero.suggestions')}>
        {IDEAS.map(([label, Icon]) => (
          <li key={label}>
            <button type="button" className={css.idea} disabled={setDraft === undefined}
              onClick={() => { setDraft?.(t(label)) }}>
              <Icon />
              <span>{t(label)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
