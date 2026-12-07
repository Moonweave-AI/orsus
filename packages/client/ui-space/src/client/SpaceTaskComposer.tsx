/** Explicit instructions, input pages, and conversation choice for one task attempt. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { formatReadableSessionTitle } from '@moonweaveai/orsus-api-session-controller/readable-names'
import { Button, Input, Modal, StateDot, IconAgentPresetOutlineRegular, IconPaperclipOutlineRegular,
  IconDeliverDocRegular, IconNewChatOutlineRegular, IconPlusOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceActions, SpaceScreen } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import { SpaceValuePicker } from './SpaceDocumentBlocks.tsx'
import css from './SpaceTaskComposer.module.css'
import { SpaceTaskLocation } from './SpaceTaskLocation.tsx'
import { spacePagePath } from './page-location.ts'
import { directoryAssignee, directoryRunRefusal } from './assignees.ts'

/**
 * Keep user-authored requirements separate from the page body and review exact inputs before execution.
 * @param props - the selected task, authorized page catalog, host commands, and localized copy.
 * @returns the execution composer; it creates no run until the subsequent confirmation.
 */
export function SpaceTaskComposer({ screen, actions, t, management }: {
  readonly screen: SpaceScreen
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
  readonly management?: ReactNode
}) {
  const page = screen.snapshot?.pages.find(item => item.id === screen.executionPageId)
  const agreement = screen.snapshot?.taskMeta.find(item => item.pageId === screen.executionPageId)
  const [showManagement, setShowManagement] = useState(false)
  const activeRun = screen.executionSelection === null
    ? screen.snapshot?.runs.find(run => run.taskPageId === screen.executionPageId && run.endedAt === null) : undefined
  const needsTaskRecovery = screen.executionSelection === null && page?.kind === 'task'
    && page.status !== 'draft' && page.status !== 'queued' && page.status !== 'rework'
  const blockedByLifecycle = activeRun !== undefined || needsTaskRecovery
  const [instruction, setInstruction] = useState(screen.executionSelection === null ? agreement?.objective ?? '' : '')
  const [inputs, setInputs] = useState<readonly string[]>(
    screen.executionSelection !== null && screen.executionPageId !== null ? [screen.executionPageId] : [],
  )
  const [executionRootPageId, setExecutionRootPageId] = useState<string | null>(() => {
    const previous = screen.snapshot?.runs.filter(run => run.taskPageId === screen.executionPageId)
      .toSorted((left, right) => right.startedAt.localeCompare(left.startedAt))[0]?.executionSnapshot?.executionRootPageId
    return previous != null && screen.snapshot?.creatableParentPageIds.includes(previous) ? previous : null
  })
  const [parentId, setParentId] = useState<string | null>(screen.executionPageId)
  const [selectedAgent, setSelectedAgent] = useState(page?.assigneeAgentId ?? '')
  const [command, setCommand] = useState('')
  const [mountId, setMountId] = useState('')
  const [sessionChoice, setSessionChoice] = useState<{ kind: 'new' } | { kind: 'existing'; id: string } | null>(null)
  const [sessionLoading, setSessionLoading] = useState(false)
  const currentActions = useRef(actions)
  currentActions.current = actions
  const [sessions, setSessions] = useState<Awaited<ReturnType<SpaceActions['taskSessions']>>>([])
  const [query, setQuery] = useState('')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [inputError, setInputError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const upload = useRef<HTMLInputElement>(null)
  const agents = screen.snapshot?.agents.filter(item => item.status === 'active' && item.mayOwnTasks) ?? []
  const agentId = screen.executionSelection === null ? page?.assigneeAgentId : selectedAgent
  const listed = directoryAssignee(screen.snapshot, agentId)
  const runRefusal = listed === undefined ? undefined : directoryRunRefusal(listed)
  // A directory agent's run takes a new Session of its own and no execution root, command, or mounted file, so those
  // choices are neither offered nor sent. Only a Space agent record has conversations a run can continue.
  const sessionAgentId = listed === undefined ? agentId : undefined
  useEffect(() => {
    let active = true
    setSessions([])
    setSessionChoice(null)
    setSessionError(null)
    setSessionLoading(Boolean(sessionAgentId))
    if (sessionAgentId) void currentActions.current.taskSessions(sessionAgentId, true).then(
      (value) => { if (active) setSessions(value) },
      (error: unknown) => { if (active) setSessionError(error instanceof Error ? error.message : String(error)) },
    ).finally(() => { if (active) setSessionLoading(false) })
    return () => { active = false }
  }, [sessionAgentId, screen.actorId, screen.spaceId, reload, activeRun?.id, activeRun?.phase])
  if (page === undefined) return null
  const idleSessions = sessions.filter(item => item.activeRunId === null && !item.running)
  const matchingSessions = idleSessions.filter(item => item.directoryMismatch !== true)
  const createdTask = screen.snapshot?.pages.find(item => item.id === screen.executionCreatedPageId)
  const selectedParent = createdTask === undefined ? parentId : createdTask.parentId
  const authorizedLocation = selectedParent === null ? screen.snapshot?.canCreateRoot === true
    : screen.snapshot?.creatableParentPageIds.includes(selectedParent) === true
  const pages = (screen.snapshot?.pages ?? []).filter(item => item.lifecycle === 'active'
    && (listed === undefined || item.bodyKind !== 'mount-file')
    && (query === '' || item.title.toLocaleLowerCase().includes(query.toLocaleLowerCase())))
  return <Modal open title={t(showManagement ? 'execution.manageRun' : 'execution.compose')} closeLabel={t('confirm.cancel')} onClose={actions.dismissExecution}
    className={css.dialog ?? ''} contentClassName={css.scrollContent ?? ''} footer={showManagement ?
      <Button size="sm" variant="ghost" onClick={() => { setShowManagement(false) }}>{t('execution.backToCompose')}</Button> : <>
        <Button size="sm" variant="ghost" onClick={actions.dismissExecution}>{t('confirm.cancel')}</Button>
        <Button size="sm" variant="primary" disabled={busy || blockedByLifecycle || (screen.executionSelection !== null && createdTask === undefined && !authorizedLocation) || (listed === undefined && sessionChoice === null) || instruction.trim() === '' || !agentId || runRefusal !== undefined || (listed === undefined && command.trim() !== '' && mountId === '')}
          onClick={() => {
            // The button is disabled until both exist, so these filters pass exactly one value each.
            const choices = [listed === undefined ? sessionChoice : { kind: 'new' as const }].filter(item => item !== null)
            const ids = [agentId].filter((item): item is string => !!item)
            for (const choice of choices) for (const id of ids) {
              setBusy(true)
              setInputError(null)
              void actions.prepareRecordRun(page.id, { executionRootPageId: listed === undefined ? executionRootPageId : null,
                instruction, inputPageIds: inputs, sessionId: choice.kind === 'new' ? null : choice.id, agentId: id,
                ...(screen.executionSelection === null ? {} : { parentId: selectedParent }),
                ...(listed !== undefined || command.trim() === '' ? {} : { command: { mountId, command } }) })
                .then((handled) => { if (!handled) setInputError(t('record.unsaved')) })
                .catch((error: unknown) => { setInputError(error instanceof Error ? error.message : String(error)) })
                .finally(() => { setBusy(false) })
            }
          }}>{t(busy ? 'execution.reviewing' : 'execution.review')}</Button>
      </>}>
    {screen.error === null ? null : <p className={css.error} role="alert">{screen.error}</p>}
    {showManagement ? management : <div className={css.content}>
      {!blockedByLifecycle ? null : <div className={css.notice} role="status">
        <strong><StateDot state={activeRun === undefined ? 'idle' : activeRun.phase === 'submitted' ? 'warning' : 'ongoing'} />{activeRun === undefined ? t(`status.${page.status ?? 'draft'}`) : t(`agent.workspace.phase.${activeRun.phase}`)}</strong>
        <p>{t(activeRun === undefined ? 'execution.closedTask'
          : activeRun.phase === 'submitted' ? 'execution.awaitingAcceptance' : 'execution.activeRun')}</p>
        {management === undefined ? null : <Button size="sm" variant="ghost" onClick={() => { setShowManagement(true) }}>{t('execution.manageRun')}</Button>}
      </div>}
      {screen.executionIssue === undefined ? null : <p className={css.error} role="alert">{t(screen.executionIssue === 'sourceChanged' ? 'execution.sourceChanged' : screen.executionIssue)}</p>}
      <div className={css.target}><IconDeliverDocRegular size={17} />
        <span>{spacePagePath(screen.snapshot?.pages ?? [], page.id)}</span></div>
      {screen.executionSelection === null || screen.snapshot === null ? null : <div className={css.field}>
        <span><IconDeliverDocRegular size={15} />{t('task.location')}</span>
        <SpaceTaskLocation snapshot={screen.snapshot} value={selectedParent} onChange={setParentId}
          locked={busy || screen.executionCreatedPageId !== null} t={t} />
      </div>}
      {listed !== undefined ? null : <div className={css.field}><span><IconDeliverDocRegular size={15} />{t('execution.root')}</span>
        <SpaceValuePicker t={t} label={t('execution.root')} value={executionRootPageId ?? ''} locked={busy}
          options={[{ id: '', label: t('execution.rootTask'), icon: null }, ...(screen.snapshot?.pages ?? [])
            .filter(item => screen.snapshot?.creatableParentPageIds.includes(item.id))
            .map(item => ({ id: item.id, label: spacePagePath(screen.snapshot?.pages ?? [], item.id),
              icon: <IconDeliverDocRegular size={15} /> }))]}
          onSelect={(value) => { setExecutionRootPageId(value || null) }} />
        <small>{t('execution.rootHint')}</small>
      </div>}
      {screen.executionSelection === null ? null : <blockquote className={css.selection}>{screen.executionSelection.text}</blockquote>}
      <label className={css.requirement}><span>{t('execution.instruction')}</span>
        <textarea autoFocus rows={5} aria-label={t('execution.instruction')} placeholder={t('execution.placeholder')}
          value={instruction} onChange={(event) => { setInstruction(event.target.value) }} />
      </label>
      <div className={css.field}><span><IconAgentPresetOutlineRegular size={15} />{t('task.assignee')}</span>
        <SpaceValuePicker t={t} label={t('task.assignee')} value={agentId ?? ''} locked={busy}
          options={[...agents, ...(listed === undefined ? [] : [listed])]
            .map(agent => ({ id: agent.id, label: agent.name, icon: <IconAgentPresetOutlineRegular /> }))}
          onSelect={(id) => {
            if (screen.executionSelection === null) void actions.assign(page.id, id)
            else setSelectedAgent(id)
          }} />
        {listed === undefined ? null : <small role="status">{t(runRefusal ?? 'run.directoryAgent.scope')}</small>}
      </div>
      {listed !== undefined ? null : <>
        <div className={css.field}><span><IconNewChatOutlineRegular size={15} />{t('execution.session')}</span>
          <SpaceValuePicker t={t} label={t('execution.session')} value={sessionChoice === null ? '' : sessionChoice.kind === 'new' ? 'new' : `session:${sessionChoice.id}`} locked={busy}
            options={[{ id: '', label: t('execution.chooseSession'), icon: <IconNewChatOutlineRegular /> },
              { id: 'new', label: t('execution.newSession'), icon: <IconPlusOutlineRegular /> },
              ...matchingSessions.map(item => ({
                id: `session:${item.sessionId}`, label: formatReadableSessionTitle(item.title, t('execution.untitledSession')), icon: <IconNewChatOutlineRegular />,
              }))]}
            onSelect={(id) => {
              if (id === '') setSessionChoice(null)
              else if (id === 'new') setSessionChoice({ kind: 'new' })
              else for (const session of matchingSessions.filter(item => `session:${item.sessionId}` === id)) {
                setSessionChoice({ kind: 'existing', id: session.sessionId })
              }
            }} />
        </div>
        {sessionLoading ? <p className={css.sessionHint} role="status">{t('execution.loadingSessions')}</p>
          : sessionError === null && idleSessions.length === 0
            ? <p className={css.sessionHint}>{t('execution.noSessions')}</p> : null}
        {idleSessions.length === matchingSessions.length ? null : <p className={css.sessionHint}>{t('execution.sessionDirectoryMismatch')}</p>}
        {sessionError === null ? null : <p className={css.error} role="alert">{sessionError}
          <Button size="sm" variant="ghost" onClick={() => { setReload(value => value + 1) }}>{t('editor.retry')}</Button>
        </p>}
        <details className={css.executionCommand} open={screen.executionSelection?.allowWrite === false || undefined}>
          <summary>{t('execution.command')}</summary>
          <p>{t('execution.commandHint')}</p>
          <SpaceValuePicker t={t} label={t('execution.directory')} value={mountId} locked={busy}
            options={(screen.snapshot?.mounts ?? []).filter(mount => mount.status === 'active').map(mount => ({
              id: mount.id, label: mount.label ?? mount.directoryWorkspaceId, icon: <IconDeliverDocRegular />,
            }))} onSelect={setMountId} />
          <Input className={css.inlineInput as string} value={command} aria-label={t('execution.command')} placeholder={t('execution.commandPlaceholder')}
            onChange={(event) => { setCommand(event.target.value) }} />
        </details>
      </>}
      <section className={css.inputs}>
        {inputError === null ? null : <p className={css.error} role="alert">{inputError}</p>}
        <div className={css.inputHeading}><span><IconPaperclipOutlineRegular size={15} />{t('execution.inputs')}</span>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { upload.current?.click() }}>
            <IconPlusOutlineRegular size={15} />{t('page.upload')}</Button></div>
        <p>{t('execution.inputsHint')}</p>
        <form className={css.webInput} onSubmit={(event) => {
          event.preventDefault()
          if (url.trim() === '' || busy) return
          setBusy(true)
          setInputError(null)
          void actions.createExternalPage(url, url, page.id).then((id) => {
            if (id !== null) { setInputs(current => [...current, id]); setUrl('') }
          }).catch((error: unknown) => { setInputError(error instanceof Error ? error.message : String(error)) })
            .finally(() => { setBusy(false) })
        }}>
          <Input className={css.inlineInput ?? ''} type="url" value={url} aria-label={t('execution.webInput')} placeholder={t('execution.webInput')}
            onChange={(event) => { setUrl(event.target.value) }} />
          <Button type="submit" size="sm" variant="ghost" disabled={busy || url.trim() === ''}>
            <IconPlusOutlineRegular size={15} />{t('execution.addInput')}</Button>
        </form>
        <Input className={css.inlineInput ?? ''} value={query} aria-label={t('execution.findInputs')} placeholder={t('execution.findInputs')}
          onChange={(event) => { setQuery(event.target.value) }} />
        <div className={css.pageList}>
          {pages.map(item => <label key={item.id} className={css.pageChoice}>
            <input type="checkbox" checked={inputs.includes(item.id)} disabled={busy} onChange={(event) => {
              setInputs(current => event.target.checked ? [...current, item.id] : current.filter(id => id !== item.id))
            }} />
            <IconDeliverDocRegular size={15} /><span>{item.title}</span>
          </label>)}
        </div>
        <input ref={upload} hidden type="file" multiple aria-label={t('execution.upload')}
          onChange={(event) => {
            const files = [...(event.target.files ?? [])]
            event.target.value = ''
            setBusy(true)
            setInputError(null)
            void (async () => {
              for (const file of files) {
                const id = await actions.uploadFile(file, page.id)
                if (id !== null) setInputs(current => [...current, id])
              }
            })().catch((error: unknown) => { setInputError(error instanceof Error ? error.message : String(error)) })
              .finally(() => { setBusy(false) })
          }} />
      </section>
    </div>}
  </Modal>
}
