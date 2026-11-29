/** Two-tab agent profile: configuration, and roles with work sessions. */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  Avatar, Button, IconEllipsisOutlineRegular, Menu, MenuItemButton, Modal, PageFrame, SettingsDialog, Tabs, Tag,
  type AgentAvatarState,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { ResidentProfileView } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { AllowancePort, ModelChoices, ResidentProfilePort, ResidentRolePort } from '../client/port.ts'
import type { ResidentProfileOwnerProps } from '../client/slots.ts'
import {
  AgentConfigSummary, ModelPromptFields, PluginPermissionFields,
} from '../agent/AgentConfigEditor.tsx'
import { isDirty, type AgentDrafts } from '../agent/drafts.ts'
import { modelName, type ResolveText } from '../agent/names.ts'
import { useChoices } from '../agent/use-choices.ts'
import { useRead } from '../agent/use-read.ts'
import { EMPTY_VALUES } from '../agent/values.ts'
import { Allowances } from './Allowances.tsx'
import { Failure } from './Failure.tsx'
import { RolesAndSessions } from './RolesAndSessions.tsx'
import { failureMessage, TRANSPORT_FAILURE, type FailureMessage, type ProfileTranslate } from './model.ts'
import css from './ResidentProfile.module.css'

/** Services supplied by the registration owner. */
export interface ResidentProfileInjected {
  /** The `residentProfile` Remote namespace. */
  readonly port: ResidentProfilePort
  /** Organization chart calls; without them roles are listed but not changed. */
  readonly roles?: ResidentRolePort | undefined
  /** Allowance calls; without them the allowance list is not shown. */
  readonly allowances?: AllowancePort | undefined
  /** Unsaved edits that outlive this view. */
  readonly drafts: AgentDrafts
  /** Read the Host model catalog. Must be stable across renders. */
  readonly loadModels: () => Promise<ModelChoices>
  /** Resolve plugin display titles in the current language. Must be stable across renders. */
  readonly resolveText: ResolveText
  /** Show the model provider settings; absent when the frame has no settings pages. */
  readonly openModelSettings?: (() => void) | undefined
  /** Open a native Session when the owner supplies no `openSession`. */
  readonly workspaceSession?: ((id: string) => void) | undefined
}

/** Props of the profile: the owner props, the injected services, and the translator. */
export interface ResidentProfileProps extends ResidentProfileOwnerProps, ResidentProfileInjected {
  /** Space access lifetime of a surface that this package gates itself. */
  readonly accessSignal?: AbortSignal | undefined
  /** Name the agent in the surrounding heading once it has been read. */
  readonly onName?: ((name: string) => void) | undefined
  /** Translate in the resident profile namespace. */
  readonly t: ProfileTranslate
}

/**
 * Show one agent and let the organization owner configure, pause, archive, and restore it.
 * @param props - agent id, services, and translator.
 * @returns the profile, or an in-place loading or failure notice.
 */
export function ResidentProfile(props: ResidentProfileProps): ReactNode {
  return <Profile key={props.residentId} {...props} />
}

function Profile(props: ResidentProfileProps): ReactNode {
  const { residentId, port, drafts, accessSignal, onName, t } = props
  const read = useCallback(async (signal: AbortSignal) => {
    const result = await port.getProfile({ residentId }, signal)
    // The draft owner takes the read before the page draws it, so the editor never pairs it with an older base.
    if (!signal.aborted && result.ok && result.value.canManage) {
      drafts.adopt(residentId, result.value.config, result.value.revision)
    }
    return result
  }, [port, residentId, drafts])
  const profile = useRead(read, accessSignal)
  const { reload, value } = profile
  useEffect(() => drafts.subscribe(reload), [drafts, reload])
  const name = value?.name
  useEffect(() => { if (name !== undefined) onName?.(name) }, [name, onName])
  if (value === undefined) {
    if (profile.failure === undefined) return <p className={css.status} role="status">{t('profile.loading')}</p>
    return (
      <div className={css.status}>
        <Failure t={t} message={profile.failure} />
        <Button size="sm" variant="outline" onClick={reload}>{t('profile.retry')}</Button>
      </div>
    )
  }
  return <Loaded {...props} profile={value} readFailure={profile.failure} reload={reload} />
}

type Tab = 'config' | 'roles'

/** Ring of an agent's avatar: paused waits, an unfinished lifecycle step is in progress, archived has none. */
function avatarState(profile: ResidentProfileView): Extract<AgentAvatarState, 'idle' | 'waiting' | 'working'> | undefined {
  if (profile.status === 'archived') return undefined
  if (profile.status !== 'active') return 'working'
  return profile.paused === true ? 'waiting' : 'idle'
}

type Action = 'pause' | 'resume' | 'open' | 'archive' | 'restore'

function Loaded({
  profile, readFailure, reload, port, roles, allowances, drafts, loadModels, accessSignal, goBack, openSession, workspaceSession,
  showInOrganization, extraActions, resolveText, openModelSettings, t,
}: ResidentProfileProps & {
  readonly profile: ResidentProfileView
  readonly readFailure: FailureMessage | undefined
  readonly reload: () => void
}): ReactNode {
  const { residentId, status, canManage } = profile
  // The header and the configuration tab name ids from the same two Host lists.
  const choices = useChoices(port, loadModels, accessSignal)
  const models = choices.models.value
  const catalog = choices.catalog.value
  const [tab, setTab] = useState<Tab>('config')
  const [menu, setMenu] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState<Action>()
  const [failure, setFailure] = useState<FailureMessage>()
  const running = useRef(false)
  const alive = useRef(new AbortController())
  useEffect(() => {
    const controller = new AbortController()
    alive.current = controller
    return () => { controller.abort() }
  }, [])
  const show = openSession ?? workspaceSession
  const run = async <T,>(
    action: Action, call: () => Promise<RemoteResult<T>>, done?: (value: T) => void,
  ): Promise<void> => {
    if (running.current) return
    running.current = true
    const lifetime = alive.current.signal
    setBusy(action)
    setFailure(undefined)
    try {
      const result = await call()
      if (lifetime.aborted) return
      if (result.ok) done?.(result.value)
      else setFailure(failureMessage(result.error))
    } catch (_error: unknown) {
      // The outcome is unknown; the reread below shows what the Host stored.
      if (!lifetime.aborted) setFailure(TRANSPORT_FAILURE)
    } finally {
      running.current = false
      if (!lifetime.aborted) setBusy(undefined)
      // A failed call can have stored part of its work, so every outcome rereads.
      if (action !== 'open') drafts.changed()
    }
  }
  const open = profile.threads.find(thread => thread.kind === 'main' && thread.state === 'open')
  const startSession = show === undefined || status !== 'active' ? undefined : (): void => {
    if (open !== undefined) { show(open.sessionId); return }
    void run('open', () => port.openThread({ residentId }, alive.current.signal), (result) => { show(result.sessionId) })
  }
  const togglePause = (): void => {
    const paused = profile.paused !== true
    void run(paused ? 'pause' : 'resume', () => port.setPaused({ residentId, paused }), (result) => {
      if (!paused && result.paused) setFailure({ key: 'error.pauseStillActive' })
    })
  }
  const archive = (): void => {
    setConfirming(false)
    void run('archive', () => port.archiveAgent({ residentId }))
  }
  const restore = (): void => { void run('restore', () => port.restoreAgent({ residentId })) }
  const canArchive = canManage && (status === 'active' || status === 'creating')
  const subtitle = profile.roles.length > 0
    ? profile.roles.map(role => `${role.circle} · ${role.role}`).join(' / ')
    : t(canManage ? 'profile.standalone' : 'roles.noneVisible')
  const stateLabel = status === 'active' && profile.paused === true ? t('profile.paused') : t(`status.${status}`)
  const ring = avatarState(profile)
  return (
    <article aria-label={t('profile.label')}>
      <PageFrame title={profile.name} subtitle={subtitle} width="content"
        tabs={<Tabs ariaLabel={t('profile.label')} value={tab} onChange={(value) => { setTab(value as Tab) }}
          tabs={[{ id: 'config', label: t('tab.config') }, { id: 'roles', label: t('tab.roles') }]} />}
        breadcrumb={goBack !== undefined && <nav className={css.breadcrumb} aria-label={t('profile.breadcrumb')}>
          <Button size="sm" variant="ghost" onClick={goBack}>{t('profile.organization')}</Button>
          <span aria-hidden="true">›</span>
          <span aria-current="page">{profile.name}</span>
        </nav>}
        actions={<>
          {extraActions}
          {profile.canSetPaused === true && status === 'active' && <Button variant="outline" disabled={busy !== undefined}
            onClick={togglePause}>{t(profile.paused === true ? 'profile.resume' : 'profile.pause')}</Button>}
          {startSession !== undefined && <Button variant="accent" disabled={busy !== undefined} onClick={startSession}>
            {t(busy === 'open' ? 'sessions.opening' : 'profile.openSession')}
          </Button>}
          {(canArchive || showInOrganization !== undefined) && <Menu open={menu} portal autoFocus
            onClose={() => { setMenu(false) }} anchor={
              <Button variant="outline" icon={<IconEllipsisOutlineRegular />} aria-label={t('profile.actions')}
                aria-haspopup="menu" aria-expanded={menu} onClick={() => { setMenu(value => !value) }} />
            }>
            {showInOrganization !== undefined && <MenuItemButton onSelect={() => { setMenu(false); showInOrganization() }}>
              {t('profile.inOrganization')}
            </MenuItemButton>}
            {canArchive && <MenuItemButton danger disabled={busy !== undefined} onSelect={() => { setMenu(false); setConfirming(true) }}>
              {t('archive.action')}
            </MenuItemButton>}
          </Menu>}
        </>}
      >
        {readFailure !== undefined && <div className={css.failureRow}>
          <Failure t={t} message={readFailure} />
          <Button size="sm" variant="outline" onClick={reload}>{t('profile.retry')}</Button>
        </div>}
        {failure !== undefined && <Failure t={t} message={failure} />}
        {status !== 'active' && <div className={css.notice}>
          <p role="status">{t(`notice.${status}`)}</p>
          {canManage && (status === 'archived' || status === 'restoring') && <Button size="sm" variant="outline"
            disabled={busy !== undefined} onClick={restore}>
            {t(status === 'archived' ? 'restore.action' : 'restore.finish')}
          </Button>}
          {canManage && status === 'archiving' && <Button size="sm" variant="outline" disabled={busy !== undefined}
            onClick={() => { void run('archive', () => port.archiveAgent({ residentId })) }}>{t('archive.finish')}</Button>}
        </div>}
        <div className={css.identity}>
          <Avatar kind="agent" size={56} name={profile.name} {...ring === undefined ? {} : { state: ring, stateLabel: t(`state.${ring}`) }} />
          <div className={css.chips}>
            <Tag tone={status === 'active' && profile.paused !== true ? 'success' : 'neutral'}>{stateLabel}</Tag>
            {profile.config !== undefined && (models !== undefined || choices.models.failed === true)
              && <Tag>{modelName(profile.config.model, models)}</Tag>}
          </div>
        </div>
        <div role="tabpanel" aria-label={t('tab.config')} hidden={tab !== 'config'}>
          {canManage
            ? <ConfigTab profile={profile} port={port} allowances={allowances} drafts={drafts} choices={choices}
              resolveText={resolveText} accessSignal={accessSignal} openModelSettings={openModelSettings} reload={reload} t={t} />
            : profile.config === undefined
              ? <p className={css.empty}>{t('config.none')}</p>
              : <AgentConfigSummary value={profile.config} models={models} catalog={catalog}
                resolveText={resolveText} t={t} />}
        </div>
        <div role="tabpanel" aria-label={t('tab.roles')} hidden={tab !== 'roles'}>
          {tab === 'roles' && <RolesAndSessions profile={profile} roles={roles} accessSignal={accessSignal}
            openSession={show} startSession={startSession} starting={busy !== undefined}
            onChanged={() => { drafts.changed() }} t={t} />}
        </div>
      </PageFrame>
      <Modal open={confirming} onClose={() => { setConfirming(false) }} title={t('archive.title', { name: profile.name })}
        description={t('archive.consequences')} closeLabel={t('archive.cancel')} footer={<>
          <Button variant="outline" onClick={() => { setConfirming(false) }}>{t('archive.cancel')}</Button>
          <Button variant="primary" disabled={busy !== undefined} onClick={archive}>{t('archive.action')}</Button>
        </>} />
    </article>
  )
}

function ConfigTab({ profile, port, allowances, drafts, choices, resolveText, accessSignal, openModelSettings, reload, t }: {
  readonly profile: ResidentProfileView
  readonly port: ResidentProfilePort
  readonly allowances: AllowancePort | undefined
  readonly accessSignal: AbortSignal | undefined
  readonly drafts: AgentDrafts
  readonly choices: ReturnType<typeof useChoices>
  readonly resolveText: ResolveText
  readonly openModelSettings: (() => void) | undefined
  readonly reload: () => void
  readonly t: ProfileTranslate
}): ReactNode {
  const { residentId } = profile
  const source = drafts.edit(residentId)
  const subscribe = useCallback((listener: () => void) => source.subscribe(listener), [source])
  const edit = useSyncExternalStore(subscribe, () => source.getSnapshot())
  const { models, catalog } = choices
  const [configuring, setConfiguring] = useState(false)
  const [section, setSection] = useState<'model' | 'permissions'>('model')
  if (edit === null) return null
  const editable = profile.status === 'active'
  const dirty = isDirty(edit)
  const footer = (
    <div className={css.footer}>
      {edit.conflict !== undefined && <div className={css.notice} role="alert">
        <p>{t('error.conflict', { revision: edit.conflict })}</p>
        <div className={css.actions}>
          <Button size="sm" variant="outline" onClick={() => { drafts.discard(residentId); reload() }}>{t('conflict.discard')}</Button>
          <Button size="sm" variant="primary" onClick={reload}>{t('conflict.keep')}</Button>
        </div>
      </div>}
      {edit.conflict === undefined && edit.failure !== undefined && <Failure t={t} message={edit.failure} />}
      {edit.rebased && dirty && <p className={css.warning} role="status">{t('conflict.rebased', { revision: edit.revision })}</p>}
      {edit.saved && <p className={css.secondary} role="status">{t('config.saved')}</p>}
      <div className={css.actions}>
        {dirty && <span className={css.secondary}>{t('config.unsaved')}</span>}
        {dirty && <Button variant="ghost" disabled={edit.saving} onClick={() => { drafts.discard(residentId) }}>
          {t('config.discard')}
        </Button>}
        <Button variant="primary" disabled={!editable || !dirty || edit.saving || edit.draft.model === ''}
          onClick={() => { void drafts.save(port, residentId) }}>{t(edit.saving ? 'config.saving' : 'config.save')}</Button>
      </div>
    </div>
  )
  return (
    <>
      {edit.base === undefined && <p className={css.notice} role="status">{t('config.incomplete')}</p>}
      {!editable && <p className={css.secondary}>{t('config.lockedByStatus')}</p>}
      <AgentConfigSummary value={edit.draft} models={models.value} catalog={catalog.value} resolveText={resolveText}
        t={t} editable />
      <div className={css.actions}>
        {dirty && <span className={css.secondary}>{t('config.unsaved')}</span>}
        <Button variant="primary" disabled={!editable} onClick={() => { setConfiguring(true) }}>{t('config.configure')}</Button>
      </div>
      {configuring && <SettingsDialog title={t('config.configureTitle', { name: profile.name })} size="lg"
        closeLabel={t('config.close')} onClose={() => { setConfiguring(false) }}
        tabs={{
          label: t('config.sections'), value: section, onChange: (id) => { setSection(id as 'model' | 'permissions') },
          items: [{ id: 'model', label: t('config.section.model') }, { id: 'permissions', label: t('config.section.permissions') }],
        }}
        footer={footer}>
        {section === 'model'
          ? <ModelPromptFields heading={false} value={edit.draft} disabled={!editable || edit.saving} models={models}
            agentName={profile.name} openModelSettings={openModelSettings} t={t}
            onChange={(draft) => { drafts.change(residentId, draft) }} />
          : <PluginPermissionFields heading={false} value={edit.draft} held={edit.base?.pluginPermissions ?? EMPTY_VALUES.pluginPermissions}
            disabled={!editable || edit.saving} catalog={catalog} resolveText={resolveText} t={t}
            onChange={(draft) => { drafts.change(residentId, draft) }} />}
      </SettingsDialog>}
      {allowances !== undefined && <Allowances residentId={residentId} port={allowances} accessSignal={accessSignal} t={t} />}
    </>
  )
}
