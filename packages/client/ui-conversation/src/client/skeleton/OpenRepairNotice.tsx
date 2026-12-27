/** The one line above a stored conversation that lacks something, with the action that repairs it. */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type {} from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionOpenIssue } from '@moonweaveai/orsus-api-session-controller/types'
import type { PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import { Button, ErrorBar, Menu } from '@moonweaveai/orsus-client-ui-primitives'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ComposerBlock } from '../contract/composer-blocks.ts'
import css from './ConversationRoot.module.css'

/** One replacement offered for a missing agent or model. */
export interface RepairChoice {
  readonly id: string
  readonly label: string
  /** Install this replacement; resolves to what is still missing. */
  readonly apply: () => Promise<SessionOpenIssue | null>
}

/** Host calls and composer control the notice needs. */
export interface OpenRepairInjected {
  /** @returns what the Session lacks, or null; null also when the Host cannot say. */
  readonly readIssue: (sessionId: SessionId) => Promise<SessionOpenIssue | null>
  /** @returns the replacements offered for a missing agent or model. */
  readonly listChoices: (sessionId: SessionId, kind: 'agent' | 'model') => Promise<readonly RepairChoice[]>
  /** Ask for a folder and use it; resolves to undefined when the person cancels. */
  readonly chooseFolder: (sessionId: SessionId) => Promise<SessionOpenIssue | null | undefined>
  /** Raise or clear this Session's composer block. */
  readonly block: (sessionId: SessionId, block: ComposerBlock | undefined) => void
}

type FailureKey = 'open.repairFailed' | 'open.agentNone' | 'open.modelNone'

/**
 * Say what a stored conversation is missing and keep the composer from sending into it.
 * A conversation that cannot be read at all is explained by its transcript; here it only loses its composer.
 * @param props - Session sources, repair calls, and locale.
 * @returns the notice, or nothing when the conversation can continue.
 */
export function OpenRepairNotice({
  sessionId, useSession, useProjection, useWorkspaces, readIssue, listChoices, chooseFolder, block, t,
}: PropsRuntime<'conversation.session.notice'> & OpenRepairInjected & PropsLocale<'conversation'>): ReactNode {
  // A subagent's conversation is continued through its parent, which is where it is repaired.
  const opened = useSession(session => session.openState === 'open' && !session.subagent)
  const unopenable = useSession(session => session.openState === 'error'
    && (session.openError?.code === 'session/unreadable' || session.openError?.code === 'session/not-found'))
  // An archived conversation is read-only and offers no repair; restoring it shows the notice again.
  const archived = useWorkspaces(workspaces => workspaces.archivedSessionIds.includes(sessionId))
  // A model picked from the composer changes this value, which asks again. Two providers may offer one model id.
  const next = useProjection('modelSelection')?.next
  const model = next === null || next === undefined ? undefined : `${next.provider}/${next.model}`
  const [found, setFound] = useState<{ readonly sessionId: SessionId; readonly issue: SessionOpenIssue | null }>()
  const [choicesState, setChoicesState] = useState<{ readonly sessionId: SessionId; readonly items: readonly RepairChoice[] }>()
  const [failureState, setFailureState] = useState<{ readonly sessionId: SessionId; readonly key: FailureKey }>()
  const activeSessionRef = useRef<SessionId | null>(sessionId)
  activeSessionRef.current = sessionId
  useEffect(() => () => { activeSessionRef.current = null }, [])

  const issue = !archived && found?.sessionId === sessionId ? found.issue : null
  const choices = choicesState?.sessionId === sessionId ? choicesState.items : undefined
  const failureKey = failureState?.sessionId === sessionId ? failureState.key : undefined

  useEffect(() => {
    if (!opened) return
    let current = true
    setFailureState(prev => prev?.sessionId === sessionId ? undefined : prev)
    // The check is advice only; a Host that cannot answer leaves the composer to report a failed send.
    void readIssue(sessionId).then((next) => { if (current) setFound({ sessionId, issue: next }) }, () => {})
    return () => { current = false }
  }, [sessionId, opened, model, readIssue])

  const kind = issue?.kind
  // Before the notice is painted, so that no message can be sent while it already shows.
  useLayoutEffect(() => {
    const reason = unopenable ? t('open.cannotContinue')
      : kind === undefined || kind === 'shortened' ? undefined : t(`open.${kind}Composer`)
    if (reason === undefined) return
    // The model seat stays usable when a model is what is missing.
    block(sessionId, { reason, ...kind === 'model' ? {} : { lockModel: true } })
    return () => { block(sessionId, undefined) }
  }, [sessionId, kind, unopenable, block, t])

  if (issue === null) return null
  if (issue.kind === 'shortened') {
    return <div className={css.openIssue} role="status" data-open-issue="shortened"><span>{t('open.shortened')}</span></div>
  }
  const targetSessionId = sessionId
  const settle = (work: Promise<SessionOpenIssue | null | undefined>): void => {
    setFailureState(undefined)
    setChoicesState(undefined)
    void work.then(
      (next) => {
        if (activeSessionRef.current !== targetSessionId || next === undefined) return
        setFound({ sessionId: targetSessionId, issue: next })
      },
      () => {
        if (activeSessionRef.current !== targetSessionId) return
        setFailureState({ sessionId: targetSessionId, key: 'open.repairFailed' })
      },
    )
  }
  const action = (
    <Button size="xs" variant="secondary" onClick={() => {
      if (issue.kind === 'folder') { settle(chooseFolder(targetSessionId)); return }
      const choiceKind = issue.kind
      setFailureState(undefined)
      void listChoices(targetSessionId, choiceKind).then(
        (items) => {
          if (activeSessionRef.current !== targetSessionId) return
          if (items.length === 0) {
            setChoicesState(undefined)
            setFailureState({ sessionId: targetSessionId, key: choiceKind === 'agent' ? 'open.agentNone' : 'open.modelNone' })
            return
          }
          setChoicesState({ sessionId: targetSessionId, items })
        },
        () => {
          if (activeSessionRef.current !== targetSessionId) return
          setFailureState({ sessionId: targetSessionId, key: 'open.repairFailed' })
        },
      )
    }}>{t(`open.${issue.kind}Action`)}</Button>
  )
  return (
    <>
      <div className={css.openIssue} role="status" data-open-issue={issue.kind}>
        <span>
          {issue.kind === 'agent' ? t('open.agent') : t(`open.${issue.kind}`, { name: issue.name })}
          {issue.kind === 'folder' && ` ${t('open.folderGrant')}`}
        </span>
        <Menu
          open={choices !== undefined}
          anchor={action}
          items={(choices ?? []).map(choice => ({ id: choice.id, label: choice.label }))}
          onSelect={(id) => {
            const choice = choices?.find(candidate => candidate.id === id)
            if (choice !== undefined) settle(choice.apply())
          }}
          onClose={() => { setChoicesState(undefined) }}
          portal
        />
      </div>
      {failureKey !== undefined && (
        <ErrorBar
          tone={failureKey === 'open.repairFailed' ? 'danger' : 'warning'}
          onDismiss={() => { setFailureState(undefined) }}
        >
          {t(failureKey)}
        </ErrorBar>
      )}
    </>
  )
}
