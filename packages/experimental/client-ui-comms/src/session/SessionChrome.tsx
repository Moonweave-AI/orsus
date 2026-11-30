/** Header seat of the Session chrome: a button that opens the {@link SessionPanel} of the work session the open Session follows. */
import { useRef, useState, type ReactNode } from 'react'
import { IconShieldOutlineRegular, lab, useDismissOnOutsidePointer } from '@moonweaveai/dsh-client-ui-primitives'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import type {} from '@moonweaveai/dsh-client-ui-conversation/client'
import type { KindView } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import type { AllowanceEntity, CheckpointEntity, PersonEntity, SessionEntity } from '../kinds.ts'
import type { SessionContainer } from './container.ts'
import { SessionPanel } from './SessionPanel.tsx'
import type { SessionTranslate } from './translate.ts'
import css from './SessionPanel.module.css'

/** Props of {@link SessionChrome}: the seat's runtime props, the container's hook selectors, and the translator. */
export type SessionChromeProps =
  & Pick<PropsRuntime<'conversation.session.header.utilities'>, 'sessionId'>
  & Pick<SessionContainer, 'act'>
  & {
    readonly useWorkSessions: <T>(select: (view: KindView<SessionEntity>) => T) => T
    readonly useCheckpoints: <T>(select: (items: readonly CheckpointEntity[]) => T) => T
    readonly useAllowances: <T>(select: (items: readonly AllowanceEntity[]) => T) => T
    readonly usePeople: <T>(select: (items: readonly PersonEntity[]) => T) => T
    readonly t: SessionTranslate
  }

/**
 * Find the work session that follows a product Session.
 * @param items - work sessions of the signed-in member.
 * @param sessionId - id of the open product Session.
 * @returns the work session, or undefined when none follows it.
 */
export function workSessionOf(items: readonly SessionEntity[], sessionId: string): SessionEntity | undefined {
  return items.find(item => item.sessionId === sessionId)
}

/**
 * Render the header button of the Session chrome. Nothing renders while no work session follows the open Session.
 * @param props - the open Session id, hook selectors, action entry point, and translator.
 * @returns the button and its popover, or null.
 */
export function SessionChrome(props: SessionChromeProps): ReactNode {
  const { sessionId, act, t } = props
  const view = props.useWorkSessions(value => value)
  const checkpoints = props.useCheckpoints(value => value)
  const allowances = props.useAllowances(value => value)
  const people = props.usePeople(value => value)
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useDismissOnOutsidePointer(root, open, setOpen)
  const session = workSessionOf(view.items, sessionId)
  if (session === undefined) return null
  const run = (name: string, input: Parameters<SessionContainer['act']>[1]): void => { void act(name, input) }
  return (
    <div className={css.chrome} ref={root}>
      <lab.IconButton icon={IconShieldOutlineRegular} label={t('session')} pressed={open} aria-expanded={open}
        onClick={() => { setOpen(!open) }} />
      {open && (
        <div className={css.chromePop}>
          <SessionPanel session={session} checkpoints={checkpoints} allowances={allowances} people={people} now={Date.now()}
            loading={view.status === 'loading'} error={view.status === 'error'} t={t}
            onRename={(title) => { run('renameSession', { id: session.id, title }) }}
            onClose={() => { run('closeSession', { id: session.id }) }}
            onReopen={() => { run('reopenSession', { id: session.id }) }}
            onCheckpoint={(request) => { run('createCheckpoint', { session: session.id, ...request }) }}
            onRevert={(id) => { run('requestRevert', { checkpoint: id }) }}
            onRevoke={(id) => { run('revokeAllowance', { id }) }}
            onGrant={(choice) => { run('grantAllowance', { agent: session.agent, session: session.id, ...choice }) }} />
        </div>
      )}
    </div>
  )
}
