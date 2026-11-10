/** Teams overview, durable work lists, and editable member responsibilities. */
import { useEffect, useRef, useState, type ChangeEvent, type CompositionEvent } from 'react'
import type { PropsRuntime } from '@moonweaveai/dsh-client-ui-slots'
import { Button, Input, Menu, Modal, StateDot, Tooltip, useDismissOnOutsidePointer, IconUsersOutlineRegular, IconPlusOutlineRegular,
  IconChevronRightOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { TeamActivity, TeamMember, TeamTask, TeamTaskGroup } from '@moonweaveai/dsh-space/types'
import type { SpaceInjected } from './index.ts'
import type { SpaceScreen } from './store.ts'
import { Avatar } from './SpaceConversationIdentity.tsx'
import { AgentModelPicker, AgentPresetPicker, PageSetPicker, SpaceExecutionOverlays, type SpaceTranslate } from './SpacePage.tsx'
import { SpaceIconPicker } from './SpaceIconPicker.tsx'
import { SpaceTaskLocation } from './SpaceTaskLocation.tsx'
import { SpaceTaskPeek } from './SpaceTaskPeek.tsx'
import { teamModelName, teamActivitySummary, teamTaskLabel } from './team-presentation.ts'
import { teamAddress, teamResourceDenied } from './team-resource.ts'
import { spacePagePath } from './page-location.ts'
import { SpaceTeamActivity } from './SpaceTeamActivity.tsx'
import css from './SpaceTeams.module.css'

type ResourceReader = Pick<PropsRuntime<'main'>, 'useResource'>
type MemberWithActivity = TeamMember & { readonly recentActivity: readonly TeamActivity[] }
const GROUPS: readonly TeamTaskGroup[] = ['needsAttention', 'inProgress', 'notStarted', 'recentComplete']

/**
 * Render the authorized people directory, task groups, and shared activity log.
 * @param props - shared space state, generated Teams operations, and framework resource reads.
 * @returns the Teams overview or a selected member's role and activity.
 */
export function SpaceTeams(props: SpaceInjected & PropsRuntime<'main'> & { onOverview?: () => void }) {
  const identity = props.useSpace(value => `${value.spaceId}:${value.actorId}`)
  return <TeamWorkspace key={identity} {...props} />
}

function TeamWorkspace(props: SpaceInjected & PropsRuntime<'main'> & { onOverview?: () => void }) {
  const { useSpace, useResource, t, actions, navigate } = props
  const screen = useSpace(value => value)
  const [memberId, setMemberId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [query, setQuery] = useState('')
  const [history, setHistory] = useState(false)
  const [taskId, setTaskId] = useState<string | null>(null)
  const [taskCreate, setTaskCreate] = useState(false)
  const [taskTitle, setTaskTitle] = useState('')
  const [taskParent, setTaskParent] = useState<string | null>(null)
  const [models, setModels] = useState<Awaited<ReturnType<SpaceInjected['loadModels']>> | null>(null)
  const [modelError, setModelError] = useState<string | null>(null)
  const [modelRetry, setModelRetry] = useState(0)
  const { loadModels } = props
  useEffect(() => {
    let active = true
    void loadModels().then((catalog) => { if (active) { setModels(catalog); setModelError(null) } }, (error: unknown) => {
      if (active) setModelError(error instanceof Error ? error.message : String(error))
    })
    return () => { active = false }
  }, [loadModels, modelRetry])
  const taskTrigger = useRef<HTMLButtonElement | null>(null)
  const contentFocus = useRef<HTMLElement>(null)
  const spaceId = screen.spaceId
  const actorId = screen.actorId ?? 'owner'
  const resource = useResource<'team'>(spaceId === null ? '' : teamAddress(spaceId, actorId, 'overview'))
  const denied = teamResourceDenied(resource)
  const overview = !denied && resource.value?.kind === 'overview' ? resource.value.value : undefined
  const selected = overview?.members.find(member => member.id === memberId)
  const taskPages = new Map(screen.snapshot?.pages.filter(page => page.kind === 'task' && page.lifecycle === 'active').map(page => [page.id, page]))
  const running = new Set(screen.snapshot?.runs.filter(run => run.endedAt === null
    && (run.phase === 'starting' || run.phase === 'running') && taskPages.has(run.taskPageId)).map(run => run.taskPageId))
  const weekStart = new Date()
  weekStart.setHours(0, 0, 0, 0)
  weekStart.setDate(weekStart.getDate() - (weekStart.getDay() + 6) % 7)
  const completed = screen.snapshot?.taskMeta.filter(task => taskPages.get(task.pageId)?.status === 'done'
    && task.currentAcceptance?.current === true
    && task.acceptedAt !== null && new Date(task.acceptedAt).getTime() >= weekStart.getTime()).length ?? 0
  const closePeek = (): void => {
    setTaskId(null)
    if (taskTrigger.current?.isConnected === true) taskTrigger.current.focus()
    else contentFocus.current?.focus()
  }
  const title = selected?.name ?? t('teams.panel')
  return <div className={css.page} onPointerDown={(event) => {
    if (taskId !== null && event.target instanceof Element && event.target.closest('[data-team-task-peek]') === null) closePeek()
  }}>
    <header className={css.header} data-member={selected === undefined ? undefined : true} data-window-drag>
      <div className={css.heading}>
        {selected === undefined ? <IconUsersOutlineRegular size={22} /> : <button type="button" className={css.back}
          onClick={() => { setMemberId(null) }}>{t('teams.panel')}<IconChevronRightOutlineRegular size={14} /></button>}
        <h1>{title}</h1><span className={css.subtitle}>{denied ? '' : screen.snapshot?.space.title}</span>
      </div>
      <div className={css.headerActions}>
        {props.onOverview === undefined ? null : <Button size="sm" variant="ghost" onClick={props.onOverview}>{t('workbench.back')}</Button>}
        <Button size="sm" variant="ghost" onClick={() => { navigate('members') }}>{t('nav.members')}</Button>
        <Button size="sm" onClick={() => { setCreating(true) }}><IconPlusOutlineRegular size={15} />{t('agent.new')}</Button>
      </div>
    </header>
    <main className={css.content} ref={contentFocus} tabIndex={-1}>
      {screen.error === null ? null : <p className={css.notice} role="alert">{screen.error}</p>}
      {modelError === null ? null : <p className={css.notice} role="alert">{modelError}<Button size="sm" variant="ghost"
        onClick={() => { setModelRetry(value => value + 1) }}>{t('editor.retry')}</Button></p>}
      {resource.status === 'failed' ? <p className={css.notice} role="alert">{resource.failure?.message ?? t('teams.loadFailed')}<Button size="sm" variant="ghost"
        onClick={() => { void actions.refresh() }}>{t('editor.retry')}</Button></p> : null}
      {spaceId === null ? <div className={css.empty}><p>{t('teams.chooseSpace')}</p><Button onClick={() => { navigate('home') }}>{t('entry.home')}</Button></div>
        : overview === undefined ? resource.status === 'failed' ? null
          : <div className={css.loading} role="status" aria-label={t('teams.loading')}><StateDot state="ongoing" size={24} /></div>
          : <>
            {selected === undefined ? <section aria-label={t('teams.members')}>
              <div className={css.sectionHeader}><h2>{t('teams.members')}</h2><span>{overview.members.length}</span></div>
              <div className={css.members}>{overview.members.map(member => <MemberCard key={member.id} member={member}
                peers={overview.members} screen={screen} t={t} models={models} onOpen={() => { setMemberId(member.id) }} />)}</div>
            </section> : <MemberRole key={selected.id} {...props} member={selected} peers={overview.members} screen={screen} />}
            {selected === undefined ? <section aria-label={t('teams.tasks')}>
              <div className={css.sectionHeader}><h2>{t('teams.tasks')}</h2><div className={css.taskControls}>
                <Button size="sm" variant="ghost" onClick={() => { setHistory(value => !value) }}>{t(history ? 'teams.currentTasks' : 'teams.history')}</Button>
                <Input className={css.taskSearch ?? ''} aria-label={t('teams.search')} placeholder={t('teams.search')} value={query}
                  onChange={(event) => { setQuery(event.target.value) }} />
                <Button size="sm" disabled={screen.snapshot?.canCreateRoot !== true && screen.snapshot?.creatableParentPageIds.length === 0}
                  onClick={() => {
                    const allowed = screen.snapshot?.creatableParentPageIds ?? []
                    setTaskParent(screen.pageId !== null && allowed.includes(screen.pageId) ? screen.pageId
                      : screen.snapshot?.canCreateRoot === true ? null : allowed[0] ?? null)
                    setTaskCreate(true)
                  }}><IconPlusOutlineRegular size={15} />{t('task.new')}</Button>
              </div></div>
              <div className={css.summary}>
                <span>{t('teams.group.needsAttention')}<strong>{overview.groups.find(page => page.group === 'needsAttention')?.total ?? 0}</strong></span>
                <span>{t('teams.running')}<strong>{running.size}</strong></span>
                <span>{t('teams.weekCompleted')}<strong>{completed}</strong></span>
              </div>
              {(history ? ['history'] as const : GROUPS).map(group => <TaskGroup key={`${spaceId}:${actorId}:${query}:${group}`}
                useResource={useResource} spaceId={spaceId} actorId={actorId} group={group} memberId={undefined}
                count={overview.groups.find(page => page.group === group)?.total} selectedTaskId={taskId}
                query={query} screen={screen} members={overview.members} t={t} onRetry={() => { void actions.refresh() }}
                onOpen={(task, trigger) => {
                  taskTrigger.current = trigger; setTaskId(task.id)
                }} />)}
            </section> : null}
            <section aria-label={t('teams.activity')}>
              <div className={css.sectionHeader}><h2>{t('teams.activity')}</h2></div>
              <SpaceTeamActivity key={`${spaceId}:${actorId}:${selected?.id ?? ''}`} useResource={useResource} spaceId={spaceId}
                actorId={actorId} memberId={selected?.id} members={overview.members} avatars={screen.avatars}
                openPage={props.openPage} t={t} onRetry={() => { void actions.refresh() }} />
            </section>
          </>}
    </main>
    {creating ? <Modal open title={t('agent.new')} closeLabel={t('confirm.cancel')} className={css.editorModal ?? ''}
      onClose={() => { setCreating(false) }}><MemberRole {...props} member={null} peers={overview?.members ?? []}
        screen={screen} onCreated={() => { setCreating(false) }} onCancel={() => { setCreating(false) }} /></Modal> : null}
    <Modal open={taskCreate} title={t('task.new')} closeLabel={t('confirm.cancel')} onClose={() => { setTaskCreate(false) }}>
      <form className={css.form} onSubmit={(event) => {
        event.preventDefault()
        void actions.createPage('task', taskTitle, taskParent).then((success) => {
          if (!success) return
          setTaskCreate(false); setTaskTitle(''); navigate('page')
        })
      }}><Input value={taskTitle} aria-label={t('teams.taskTitle')} placeholder={t('teams.taskTitle')} required
          onChange={(event) => { setTaskTitle(event.target.value) }} />
        {screen.snapshot === null ? null : <div><span>{t('task.location')}</span>
          <SpaceTaskLocation snapshot={screen.snapshot} value={taskParent} onChange={setTaskParent} t={t} /></div>}
        <Button type="submit" variant="primary" disabled={taskTitle.trim() === ''}>{t('create.action')}</Button></form>
    </Modal>
    {taskId === null || denied ? null : <SpaceTaskPeek key={taskId} {...props} taskId={taskId} screen={screen} onClose={closePeek} />}
    <SpaceExecutionOverlays {...props} screen={screen} />
  </div>
}

function MemberCard({ member, peers, screen, t, models, onOpen }: {
  member: MemberWithActivity
  peers: readonly TeamMember[]
  screen: SpaceScreen
  t: SpaceTranslate
  models: Awaited<ReturnType<SpaceInjected['loadModels']>> | null
  onOpen: () => void
}) {
  const activity = member.recentActivity[0]
  const peersText = member.collaboratorIds.map(id => peers.find(peer => peer.id === id)?.name).filter(Boolean).join(', ')
  return <button type="button" className={css.memberCard} onClick={onOpen}>
    <span className={css.memberName}><Avatar avatar={member.avatar} name={member.name}
      src={member.avatar.kind === 'image' ? screen.avatars[member.avatar.blobId] : undefined} /><strong>{member.name}</strong></span>
    <span className={css.secondary}>{member.kind === 'human' ? t('teams.human') : teamModelName(member.modelId, models, t)}</span>
    <span className={css.cardLine}>{t('teams.collaborators')}: {peersText || t('teams.none')}</span>
    <span className={css.cardActivity}>{activity === undefined ? t('teams.noActivity') : <>
      {teamActivitySummary(activity, t)}
      <time dateTime={activity.at}>{new Date(activity.at).toLocaleString()}</time></>}</span>
  </button>
}

type MemberDraft = {
  name: string
  duty: string
  instructions: string
  modelId: string
  toolPreset: string
  readableScope: 'space' | 'selected'
  writableScope: 'space' | 'selected'
  collaboratorIds: string[]
  avatar: TeamMember['avatar']
}

/**
 * Edit one real member with retained drafts and serialized automatic saves.
 * @param props - authorized member facts, shared draft actions, and Host settings callbacks.
 * @returns inline identity and permission editors, or the new-member form.
 */
export function MemberRole({ member, peers, screen, onCreated, onCancel, actions, t, loadModels, loadPermissionPresets,
  saveHumanResponsibility, navigate }:
Pick<SpaceInjected, 'actions' | 't' | 'loadModels' | 'loadPermissionPresets' | 'saveHumanResponsibility' | 'navigate'> & {
  member: TeamMember | null
  peers: readonly TeamMember[]
  screen: SpaceScreen
  onCreated?: () => void
  onCancel?: () => void
}) {
  const ai = member?.kind !== 'human'
  const actorId = screen.actorId ?? 'owner'
  const actorRole = screen.snapshot?.members.find(person => person.principalId === actorId)?.role
  const draftKey = JSON.stringify([screen.spaceId, actorId, member?.id])
  const retained = screen.memberDrafts[draftKey]
  const resuming = useRef((retained?.pending ?? 0) > 0)
  const awaitingPrevious = resuming.current && (retained?.pending ?? 0) > 0
  const original = screen.snapshot?.agents.find(agent => agent.id === member?.id)
  const canWriteAgent = original !== undefined && screen.snapshot?.creatableParentPageIds.includes(original.pageId) === true
  const canEdit = !awaitingPrevious && (member === null || (ai ? canWriteAgent
    : actorId === 'owner' || member.id === actorId || actorRole === 'owner' || actorRole === 'admin'))
  const authorized = useRef(canEdit)
  authorized.current = canEdit
  const [draft, setDraft] = useState<MemberDraft>(() => ({
    name: member?.name ?? '', duty: member?.responsibility ?? '',
    instructions: member?.kind === 'human' ? member.roleDescription : member?.instructions ?? '',
    modelId: member?.modelId ?? '', toolPreset: member?.permissions.toolPreset ?? '',
    readableScope: member?.permissions.readableScope ?? 'space', writableScope: member?.permissions.writableScope ?? 'space',
    collaboratorIds: [...(member?.collaboratorIds ?? [])], avatar: member?.avatar ?? { kind: 'monogram' },
    ...retained?.changes,
  }))
  const workSet = screen.snapshot?.workSets.filter(item => item.aiMemberId === member?.id
    && item.runId === null && item.sessionId === null && item.authorizedBy === actorId).sort((a, b) => b.revision - a.revision)[0]
  const [pageSelection, setPageSelection] = useState(() => ({
    readablePageIds: [...(retained?.changes.readablePageIds ?? workSet?.readablePageIds ?? [])],
    writablePageIds: [...(retained?.changes.writablePageIds ?? workSet?.writablePageIds ?? [])],
  }))
  const pageSelectionRef = useRef(pageSelection)
  const acknowledged = useRef({ ...draft, name: retained?.expectedName ?? member?.name ?? '',
    duty: retained?.responsibility ?? member?.responsibility ?? '' })
  if (resuming.current && !awaitingPrevious) {
    acknowledged.current = { ...acknowledged.current, name: retained?.expectedName ?? draft.name,
      duty: retained?.responsibility ?? draft.duty }
    resuming.current = false
  }
  const writes = useRef(Promise.resolve(true))
  const mounted = useRef(true)
  const [pending, setPending] = useState(0)
  const [error, setError] = useState<string | null>(retained?.error ?? null)
  const failed = useRef<Partial<MemberDraft> | null>(retained?.error == null ? null : retained.changes)
  const avatarUpload = useRef<HTMLInputElement>(null)
  const [iconOpen, setIconOpen] = useState(false)
  const [models, setModels] = useState<Awaited<ReturnType<SpaceInjected['loadModels']>> | null>(null)
  const [modelLoading, setModelLoading] = useState(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    if (member?.kind === 'human') return
    let active = true
    setModelLoading(true)
    void Promise.all([loadModels(), loadPermissionPresets()]).then(([catalog, permissions]) => {
      if (!active) return
      setModels(catalog)
      if (member === null) setDraft(current => ({ ...current, toolPreset: permissions.defaultPreset }))
    }, (failure: unknown) => { if (active) setError(failure instanceof Error ? failure.message : String(failure)) })
      .finally(() => { if (active) setModelLoading(false) })
    return () => { active = false }
  }, [loadModels, loadPermissionPresets, member?.id])
  const reloadModels = async (): Promise<void> => {
    setModelLoading(true)
    try { setModels(await loadModels()) } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { setModelLoading(false) }
  }
  const savePatch = (patch: Partial<MemberDraft>): Promise<boolean> => {
    if (member === null) return Promise.resolve(true)
    actions.editMemberDraft(draftKey, patch, { name: acknowledged.current.name, duty: acknowledged.current.duty })
    actions.beginMemberDraft(draftKey)
    setPending(current => current + 1)
    const scope = { spaceId: screen.spaceId, actorId }
    const write = writes.current.then(async () => {
      try {
        if (!authorized.current) throw new Error(t('teams.editDenied'))
        if (member.kind === 'human') await saveHumanResponsibility(member.id, patch.duty ?? acknowledged.current.duty, {
          ...(patch.name === undefined ? {} : { displayName: patch.name }),
          ...(patch.instructions === undefined ? {} : { roleDescription: patch.instructions }),
          ...(patch.avatar === undefined ? {} : { avatar: patch.avatar }),
          ...(patch.collaboratorIds === undefined ? {} : { collaboratorIds: patch.collaboratorIds }),
        }, scope)
        else if (!await actions.saveAgent({ agentId: member.id, ...patch,
          ...(patch.collaboratorIds === undefined ? {} : { collaboratorIds: [...patch.collaboratorIds] }),
          ...(patch.name === undefined ? {} : { expectedName: acknowledged.current.name }) }, scope)) throw new Error(t('teams.saveFailed'))
        actions.finishMemberDraft(draftKey, patch, null)
        acknowledged.current = { ...acknowledged.current, ...patch }
        if (mounted.current) {
          failed.current = Object.fromEntries(Object.entries(failed.current ?? {}).filter(([key]) => !Object.hasOwn(patch, key)))
          if (Object.keys(failed.current).length === 0) { failed.current = null; setError(null) }
        }
        return true
      } catch (failure) {
        actions.finishMemberDraft(draftKey, patch, failure instanceof Error ? failure.message : String(failure))
        if (mounted.current) {
          failed.current = { ...failed.current, ...patch }
          setError(failure instanceof Error ? failure.message : String(failure))
        }
        return false
      } finally { if (mounted.current) setPending(current => current - 1) }
    })
    writes.current = write
    return write
  }
  const change = <K extends keyof MemberDraft,>(key: K, value: MemberDraft[K], immediate = true): Promise<boolean> => {
    const patch = { [key]: value }
    setDraft(current => ({ ...current, ...patch }))
    if (member !== null) actions.editMemberDraft(draftKey, patch, { name: acknowledged.current.name, duty: acknowledged.current.duty })
    return immediate ? savePatch(patch) : Promise.resolve(true)
  }
  const create = async (): Promise<void> => {
    setPending(current => current + 1); setError(null)
    try {
      if (!await actions.saveAgent({ ...draft, collaboratorIds: [...draft.collaboratorIds] })) {
        setError(t('teams.saveFailed')); return
      }
      onCreated?.()
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { if (mounted.current) setPending(current => current - 1) }
  }
  const savePages = (key: 'readablePageIds' | 'writablePageIds', ids: string[]): void => {
    if (member === null) return
    const next = { ...pageSelectionRef.current, [key]: ids }
    pageSelectionRef.current = next
    setPageSelection(next)
    actions.editMemberDraft(draftKey, next, { name: acknowledged.current.name, duty: acknowledged.current.duty })
    actions.beginMemberDraft(draftKey)
    setPending(current => current + 1)
    const scope = { spaceId: screen.spaceId, actorId }
    writes.current = writes.current.then(async () => {
      try {
        if (!authorized.current) throw new Error(t('teams.editDenied'))
        const success = await actions.saveWorkSet({
          executionRootPageId: workSet?.executionRootPageId ?? null, ...next,
          searchRootIds: workSet?.searchRootIds ?? [], includeChildren: workSet?.includeChildren ?? true,
          followReferences: workSet?.followReferences ?? false, toolPreset: acknowledged.current.toolPreset,
          maxTokens: workSet?.maxTokens ?? null, instruction: workSet?.instruction ?? null,
        }, member.id, scope)
        if (!success) throw new Error(t('teams.saveFailed'))
        actions.finishMemberDraft(draftKey, next, null)
        if (mounted.current) setError(null)
        return true
      } catch (failure) {
        actions.finishMemberDraft(draftKey, next, failure instanceof Error ? failure.message : String(failure))
        if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure))
        return false
      } finally { if (mounted.current) setPending(current => current - 1) }
    })
  }
  const textField = (key: 'name' | 'duty' | 'instructions', label: string, multiline = false) => member === null
    ? multiline ? <textarea aria-label={label} placeholder={label} value={draft[key]} maxLength={4000}
      onChange={(event) => { void change(key, event.target.value, false) }} />
      : <Input aria-label={label} placeholder={label} value={draft[key]} maxLength={key === 'duty' ? 80 : undefined}
        onChange={(event) => { void change(key, event.target.value, false) }} />
    : <InlineMemberText label={label} value={draft[key]} editable={canEdit} multiline={multiline}
      maxLength={key === 'duty' ? 80 : multiline ? 4000 : undefined} required={key === 'name'} placeholder={t('teams.notSet')}
      onChange={(value) => { void change(key, value, false) }} onSave={value => savePatch({ [key]: value })} />
  return <section className={css.role} aria-label={t('teams.role')}>
    <div className={css.roleHeader}>
      <Menu portal compact dense open={iconOpen} onClose={() => { setIconOpen(false) }}
        anchor={<Tooltip label={t('page.icon')} portal><button type="button" className={css.avatarButton} disabled={!canEdit}
          aria-label={t('page.icon')} onClick={() => { setIconOpen(value => !value) }}>
          <Avatar avatar={draft.avatar} name={draft.name}
            src={draft.avatar.kind === 'image' ? screen.avatars[draft.avatar.blobId] : undefined} /></button></Tooltip>}>
        <SpaceIconPicker t={t} value={draft.avatar.kind === 'emoji' ? draft.avatar.value : null}
          onChange={(value) => { void change('avatar', value === null ? { kind: 'monogram' } : { kind: 'emoji', value }); setIconOpen(false) }}
          onUpload={() => { avatarUpload.current?.click() }} />
      </Menu>
      <div className={css.identity}>{textField('name', t(ai ? 'agent.createName' : 'teams.name'))}
        {ai ? <fieldset disabled={!canEdit}><AgentModelPicker models={models} error={null} loading={modelLoading}
          value={draft.modelId} t={t} unavailableLabel={teamModelName(draft.modelId, models, t)}
          onChange={(value) => { void change('modelId', value) }} onRetry={reloadModels} /></fieldset> : <span>{t('teams.human')}</span>}</div>
      {member !== null ? null : <><Button size="sm" variant="ghost" disabled={pending > 0} onClick={onCancel}>{t('confirm.cancel')}</Button>
        <Button size="sm" variant="primary" disabled={pending > 0 || draft.name.trim() === '' || draft.modelId === ''}
          onClick={() => { void create() }}>{t('create.action')}</Button></>}
      {pending === 0 && (retained?.pending ?? 0) === 0 ? null : <span role="status" className={css.saving}>{t('editor.saving')}</span>}
    </div>
    <input ref={avatarUpload} type="file" accept="image/*" hidden onChange={(event) => {
      const file = event.target.files?.[0]
      if (file === undefined) return
      void file.arrayBuffer().then(async (bytes) => {
        let binary = ''
        for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte)
        const blobId = await actions.uploadAvatar(file.type, btoa(binary))
        if (blobId !== null) { void change('avatar', { kind: 'image', blobId }); setIconOpen(false) }
      }).catch((failure: unknown) => { setError(failure instanceof Error ? failure.message : String(failure)) })
      event.target.value = ''
    }} />
    {error === null && retained?.error == null ? null : <p className={css.notice} role="alert">{error ?? retained?.error}
      <Button size="sm" variant="ghost" onClick={() => {
        const unsaved = failed.current ?? retained?.changes
        if (unsaved === undefined) return
        const keys = ['name', 'duty', 'instructions', 'modelId', 'toolPreset', 'readableScope', 'writableScope', 'collaboratorIds', 'avatar'] as const
        const fields = Object.fromEntries(keys.filter(key => unsaved[key] !== undefined).map(key => [key, draft[key]]))
        if (Object.keys(fields).length > 0) void savePatch(fields)
        if (retained?.changes.readablePageIds !== undefined || retained?.changes.writablePageIds !== undefined)
          savePages('readablePageIds', pageSelectionRef.current.readablePageIds)
      }}>{t('editor.retry')}</Button></p>}
    <div className={css.roleFields}>
      <div><span>{t('agent.duty')}</span>{textField('duty', t('agent.duty'))}</div>
      <div><span>{t(ai ? 'agent.instructions' : 'teams.humanRole')}</span>{textField('instructions', t(ai ? 'agent.instructions' : 'teams.humanRole'), true)}</div>
      {ai ? <><div><span>{t('teams.readable')}</span><div className={css.fieldValue}><select value={draft.readableScope} aria-label={t('teams.readable')} disabled={!canEdit}
        onChange={(event) => { if (event.target.value === 'space' || event.target.value === 'selected') void change('readableScope', event.target.value) }}>
        <option value="space">{t('teams.global')}</option><option value="selected">{t('teams.selected')}</option></select>
      {draft.readableScope !== 'selected' || member === null ? null : <fieldset disabled={!canEdit}>
        <PageSetPicker label={t('work.readable')} value={pageSelection.readablePageIds} pages={screen.snapshot?.pages ?? []} t={t}
          onChange={(ids) => { savePages('readablePageIds', ids) }} /></fieldset>}</div></div>
      <div><span>{t('teams.writable')}</span><div className={css.fieldValue}><select value={draft.writableScope} aria-label={t('teams.writable')} disabled={!canEdit}
        onChange={(event) => { if (event.target.value === 'space' || event.target.value === 'selected') void change('writableScope', event.target.value) }}>
        <option value="space">{t('teams.global')}</option><option value="selected">{t('teams.selected')}</option></select>
      {draft.writableScope !== 'selected' || member === null ? null : <fieldset disabled={!canEdit}>
        <PageSetPicker label={t('work.writable')} value={pageSelection.writablePageIds}
          pages={screen.snapshot?.pages.filter(page => screen.snapshot?.creatableParentPageIds.includes(page.id)) ?? []} t={t}
          onChange={(ids) => { savePages('writablePageIds', ids) }} /></fieldset>}</div></div>
      <div><span>{t('teams.tools')}</span><p className={css.fieldValue}>{t('teams.allTools')}</p></div>
      <div><span>{t('agent.preset')}</span><fieldset disabled={!canEdit}><AgentPresetPicker value={draft.toolPreset} t={t} load={loadPermissionPresets}
        onChange={(value) => { void change('toolPreset', value) }} /></fieldset></div>
      </> : <div><span>{t('teams.permissions')}</span><div className={css.fieldValue}>
        <p>{member.permissions.role === null ? t('teams.notSet') : t(`role.${member.permissions.role}`)}</p>
        <Button size="sm" variant="ghost" onClick={() => { navigate('members') }}>{t('teams.managePermissions')}</Button></div></div>}
      <div><span>{t('teams.collaborators')}</span><div className={css.collaborators}>
        {peers.filter(peer => peer.id !== member?.id).map(peer => <label key={peer.id}><input type="checkbox" disabled={!canEdit}
          checked={draft.collaboratorIds.includes(peer.id)} onChange={(event) => { void change('collaboratorIds', event.target.checked
            ? [...draft.collaboratorIds, peer.id] : draft.collaboratorIds.filter(id => id !== peer.id)) }} />{peer.name}</label>)}
      </div></div>
    </div>
  </section>
}

function InlineMemberText({ value, label, placeholder, editable, multiline, maxLength, required, onChange, onSave }: {
  value: string
  label: string
  placeholder: string
  editable: boolean
  required: boolean
  multiline: boolean
  maxLength: number | undefined
  onChange: (value: string) => void
  onSave: (value: string) => Promise<boolean>
}) {
  const root = useRef<HTMLDivElement>(null)
  const [editing, setEditing] = useState(false)
  const active = useRef(false)
  const composing = useRef(false)
  const deferred = useRef(false)
  const current = useRef(value)
  current.current = value
  const changed = useRef(false)
  const finish = (): void => {
    if (!active.current) return
    if (composing.current) { deferred.current = true; return }
    if (required && current.current.trim() === '') return
    active.current = false; setEditing(false)
    const submitted = current.current
    if (!changed.current) return
    changed.current = false
    void onSave(submitted).then((success) => {
      if (!success && current.current === submitted) changed.current = true
    })
  }
  useDismissOnOutsidePointer(root, editing, finish)
  const inputProps = { value, 'aria-label': label, maxLength, required, autoFocus: true,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      changed.current = true; current.current = event.target.value; onChange(event.target.value)
    },
    onCompositionStart: () => { composing.current = true },
    onCompositionEnd: (event: CompositionEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      changed.current = true; current.current = event.currentTarget.value; onChange(event.currentTarget.value); composing.current = false
      if (deferred.current) { deferred.current = false; finish() }
    },
  }
  return <div ref={root} className={css.inlineField} onBlur={(event) => {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) finish()
  }}>{editing ? multiline ? <textarea {...inputProps} /> : <Input {...inputProps} />
      : <button type="button" className={css.fieldValue} aria-label={label} disabled={!editable}
        onClick={() => { active.current = true; setEditing(true) }}>{value || placeholder}</button>}</div>
}

function TaskGroup({ useResource, spaceId, actorId, group, memberId, query, count, selectedTaskId, screen, members, t, onOpen, onRetry }:
ResourceReader & { spaceId: string
  actorId: string
  group: TeamTaskGroup | 'history'
  memberId: string | undefined
  query: string
  count: number | undefined
  selectedTaskId: string | null
  screen: SpaceScreen
  members: readonly TeamMember[]
  t: SpaceTranslate
  onRetry: () => void
  onOpen: (task: TeamTask, trigger: HTMLButtonElement) => void }) {
  const options = { group, query, ...(memberId === undefined ? {} : { memberId }) }
  const [expanded, setExpanded] = useState(group !== 'recentComplete' && count !== 0)
  const nextAddress = (cursor: string): string => teamAddress(spaceId, actorId, group === 'history' ? 'history' : 'tasks', { ...options, cursor })
  return <div className={css.taskGroup}>
    <h3><button type="button" className={css.groupToggle} aria-expanded={expanded} onClick={() => { setExpanded(value => !value) }}>
      <IconChevronRightOutlineRegular size={14} /><span>{t(`teams.group.${group}`)}</span>
      {count === undefined ? null : <span className={css.groupCount}>{count}</span>}</button></h3>
    {!expanded ? null : <TaskPage useResource={useResource}
      address={teamAddress(spaceId, actorId, group === 'history' ? 'history' : 'tasks', options)}
      screen={screen} members={members} t={t} onOpen={onOpen} onRetry={onRetry} seen={[]} nextAddress={nextAddress}
      selectedTaskId={selectedTaskId} />}
  </div>
}

function TaskPage({ useResource, address, screen, members, t, onOpen, onRetry, seen, nextAddress, selectedTaskId }: ResourceReader & {
  address: string
  screen: SpaceScreen
  selectedTaskId: string | null
  members: readonly TeamMember[]
  t: SpaceTranslate
  seen: readonly string[]
  nextAddress: (cursor: string) => string
  onOpen: (task: TeamTask, trigger: HTMLButtonElement) => void
  onRetry: () => void
}) {
  const resource = useResource<'team'>(address)
  const page = !teamResourceDenied(resource) && resource.value?.kind === 'tasks' ? resource.value.value : undefined
  const [visible, setVisible] = useState(5)
  const [expanded, setExpanded] = useState(false)
  const failure = resource.status === 'failed' ? <p className={css.notice} role="alert">{resource.failure?.message ?? t('teams.loadFailed')}
    <Button size="sm" variant="ghost" onClick={onRetry}>{t('editor.retry')}</Button></p> : null
  if (page === undefined) return failure ?? <div className={css.rowLoading}><StateDot state="ongoing" /></div>
  return <>
    {failure}
    {page.items.length === 0 ? <p className={css.emptyLine}>{t('teams.noTasks')}</p> : page.items.slice(0, visible).filter(task => !seen.includes(task.id)).map((task) => {
      const time = task.acceptedAt ?? task.attentionAt ?? task.startedAt ?? task.createdAt
      const pending = task.group === 'needsAttention'
      return <button key={task.id} type="button" className={css.taskRow} data-attention={pending}
        aria-haspopup="dialog" aria-expanded={selectedTaskId === task.id}
        onClick={(event) => { onOpen(task, event.currentTarget) }}>
        <StateDot size={10}
          state={pending ? 'warning' : task.group === 'inProgress' ? 'ongoing' : task.status === 'done' ? 'done' : 'idle'} />
        <span className={css.taskMain}><strong>{task.title}</strong>
          <span className={css.taskDetails}><span>{teamTaskLabel(task, t)}</span>
            <span className={css.secondary}>{spacePagePath(screen.snapshot?.pages ?? [], task.id)}</span></span></span>
        {task.assigneeId === null ? null : <span className={css.taskMember}>
          {members.find(member => member.id === task.assigneeId)?.name}</span>}
        <time dateTime={time}>{new Date(time).toLocaleDateString()}</time><IconChevronRightOutlineRegular size={14} />
      </button>
    })}
    {expanded || (visible >= page.items.length && page.nextCursor === null) ? null : <Button size="sm" variant="ghost"
      onClick={() => { if (visible < page.items.length) setVisible(value => value + 5)
      else setExpanded(true)
      }}>
      {t('teams.more')}</Button>}
    {!expanded || page.nextCursor === null ? null : <TaskPage key={page.nextCursor} useResource={useResource}
      address={nextAddress(page.nextCursor)} nextAddress={nextAddress} seen={[...seen, ...page.items.map(task => task.id)]}
      screen={screen} members={members} t={t} onOpen={onOpen} onRetry={onRetry} selectedTaskId={selectedTaskId} />}
  </>
}


/**
 * Render the Teams global-navigation glyph.
 * @param props - size selected by the sidebar.
 * @returns the existing people icon.
 */
export function TeamsIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconUsersOutlineRegular size={size} />
}
