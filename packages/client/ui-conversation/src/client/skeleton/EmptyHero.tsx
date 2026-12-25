// The composer remains in ConversationRoot so switching out of the blank-draft
// phase does not remount its textarea.

import type { Ref } from 'react'
import {
  IconFileSearchOutlineRegular, Button, IconChevronDownOutlineRegular, IconFolderCloseRegular, kit,
  IconBugOutlineRegular, IconTestTubeOutlineRegular, IconFolderGitOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { workspaceTitleOf } from '@moonweaveai/orsus-util-workspace-path'
import type { ConversationContentProps } from '../contract/slots.ts'
import type { EmptyHeroCopy } from '../contract/empty-hero.ts'
import css from './HeroShell.module.css'

/** The owner's locale seat type, passed to hero chrome as a plain prop. */
type HeroTranslate = ConversationContentProps['t']

function FileSearchIcon() {
  return <IconFileSearchOutlineRegular size={16} />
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
  buttonRef?: Ref<HTMLButtonElement>
  label?: string | undefined
  menuOpen?: boolean
  onClick?: () => void
  t: HeroTranslate
}) {
  return (
    <Button
      ref={buttonRef}
      variant="ghost"
      size="sm"
      className={css.workspace}
      aria-label={t('hero.chooseWorkspace')}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      onClick={onClick}
    >
      {label === undefined
        ? <IconFolderCloseRegular className={css.folder} size={14} />
        : <IconFolderGitOutlineRegular className={css.folder} />}
      <span className={css.workspaceLabel}>{label ?? t('hero.chooseWorkspace')}</span>
      <IconChevronDownOutlineRegular className={css.chevron} size={12} />
    </Button>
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
          { fallback: <kit.BrandMark size={48} className={css.mark} /> },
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
  ['hero.idea1', IconBugOutlineRegular],
  ['hero.idea2', IconTestTubeOutlineRegular],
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
