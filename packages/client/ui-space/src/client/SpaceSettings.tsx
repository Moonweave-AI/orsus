/** Space identity, folder connections, and lifecycle actions. */
import { useId, useState, type ReactNode } from 'react'
import { Button, IconFolderOpenOutlineRegular, IconTrashOutlineRegular, IconWarningOutlineRegular,
  Input, Modal, SegmentedTabs, Switch, Toast, EmptyState } from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceActions, SpaceScreen } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import { SpaceIconValue } from './SpaceIconPicker.tsx'
import { SpaceIdentityInputs, type SpaceAccent } from './SpaceIdentityInputs.tsx'
import css from './SpacePage.module.css'
import settingsCss from './SpaceSettings.module.css'

type Space = NonNullable<SpaceScreen['snapshot']>['space']
type Tab = 'general' | 'folders' | 'danger'
type Intent = 'archive' | 'delete'
type Outcome = 'restored' | 'saved' | 'failure'

/**
 * Render a Space icon and accent wherever the Space is named.
 * @param props - stored icon, accent palette, and optional display size.
 * @returns the visual identity with a folder glyph for legacy Spaces.
 */
export function SpaceIdentityTile({ icon, accent = 'indigo', size = 18 }: {
  readonly icon: string | null | undefined
  readonly accent?: SpaceAccent | undefined
  readonly size?: number
}) {
  return <span className={css.spaceIdentityTile} data-accent={accent} aria-hidden="true">
    {icon == null ? <IconFolderOpenOutlineRegular size={size} /> : <SpaceIconValue value={icon} size={size} />}
  </span>
}

/**
 * Present protected Space settings and retain a short undo action for successful archive and delete operations.
 * @param props - current Space, its management commands and directory panel.
 * @returns the active settings tab or the unavailable state.
 */
export function SpaceSettings({ space, actions, t, canManage, folders, folderCount, initialTab = 'general', onExit, onLifecycleStart, onOpenMembers, onBrowseFiles }: {
  readonly space: Space | undefined
  readonly actions: SpaceActions
  readonly t: SpaceTranslate
  readonly canManage: boolean
  readonly folders: ReactNode
  readonly initialTab?: Tab
  readonly folderCount?: number
  readonly onExit: (undo: () => Promise<boolean>, message: string) => void
  /** An archive, restore or delete started by the person; an earlier Undo offer no longer applies. */
  readonly onLifecycleStart?: (() => void) | undefined
  /** Open the Space member directory, where invitations, roles and sign-in are managed. */
  readonly onOpenMembers: () => void
  /** Open the linked project files. */
  readonly onBrowseFiles: () => void
}) {
  const id = useId()
  const [tab, setTab] = useState<Tab>(initialTab)
  const [nameDraft, setNameDraft] = useState<string>()
  const [iconDraft, setIconDraft] = useState<string | null>()
  const [accentDraft, setAccentDraft] = useState<SpaceAccent>()
  const [purposeDraft, setPurposeDraft] = useState<string>()
  const [intent, setIntent] = useState<Intent>()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>()
  const [lifecycleFailed, setLifecycleFailed] = useState(false)
  // Sign-in stays reachable while no authorized Space data is loaded.
  const members = <section className={settingsCss.lifecycle} aria-label={t('space.membersEntry')}>
    <div><h2>{t('space.membersEntry')}</h2><p>{t('space.membersEntryHelp')}</p></div>
    <Button size="sm" variant="secondary" onClick={onOpenMembers}>{t('space.membersEntryAction')}</Button>
  </section>
  if (space === undefined) return <>
    <EmptyState compact illustration="locked" title={t('space.unavailableTitle')} body={t('space.unavailableBody')} />
    {members}
  </>
  const settings = space.settings
  const name = nameDraft ?? space.title
  const savedIcon = settings.icon ?? null
  const savedAccent = settings.accent ?? 'indigo'
  const savedPurpose = settings.purpose ?? ''
  const icon = iconDraft === undefined ? savedIcon : iconDraft
  const accent = accentDraft ?? savedAccent
  const purpose = purposeDraft ?? savedPurpose
  const nameChanged = name.trim() !== space.title
  const appearanceChanged = icon !== savedIcon || accent !== savedAccent || purpose.trim() !== savedPurpose
  const clearDraft = (): void => {
    setNameDraft(undefined)
    setIconDraft(undefined)
    setAccentDraft(undefined)
    setPurposeDraft(undefined)
  }
  const save = async (): Promise<void> => {
    setBusy(true)
    try {
      if (nameChanged && !await actions.renameSpace(name.trim())) {
        setOutcome('failure')
        return
      }
      setNameDraft(undefined)
      const saved = !appearanceChanged || await actions.saveSettings({ icon, accent, purpose: purpose.trim() })
      setOutcome(saved ? 'saved' : 'failure')
      if (saved) clearDraft()
    } catch {
      setOutcome('failure')
    } finally {
      setBusy(false)
    }
  }
  const savePolicy = async (patch: Parameters<SpaceActions['saveSettings']>[0]): Promise<void> => {
    setBusy(true)
    try {
      if (!await actions.saveSettings(patch)) setOutcome('failure')
    } catch {
      setOutcome('failure')
    } finally {
      setBusy(false)
    }
  }
  const changeLifecycle = async (next: Intent): Promise<void> => {
    onLifecycleStart?.()
    setBusy(true)
    setLifecycleFailed(false)
    const reportFailure = (): void => { if (intent === undefined) setOutcome('failure'); else setLifecycleFailed(true) }
    try {
      const archived = !space.archived
      const saved = next === 'delete' ? await actions.deleteSpace(space.id) : await actions.setArchived(space.id, archived)
      if (!saved) { reportFailure(); return }
      setIntent(undefined)
      setTyped('')
      if (next === 'delete' || archived) {
        const undo = () => next === 'delete' ? actions.restoreDeletedSpace(space.id) : actions.setArchived(space.id, false)
        onExit(undo, t(next === 'delete' ? 'space.deleted' : 'space.archived', { name: space.title }))
      } else setOutcome('restored')
    } catch {
      reportFailure()
    } finally {
      setBusy(false)
    }
  }
  const tabItem = (value: Tab) => ({ value, label: value === 'folders' && folderCount !== undefined ? t('space.folderCount', { count: folderCount }) : t(`space.${value}`), id: `${id}-${value}`, panelId: `${id}-${value}-panel` })
  const close = (): void => {
    if (busy) return
    setIntent(undefined)
    setTyped('')
    setLifecycleFailed(false)
  }
  const disabled = busy || !canManage
  const nameMismatch = intent === 'delete' && typed !== '' && typed !== space.title
  return <>
    <div className={settingsCss.tabs}><SegmentedTabs label={t('settings.heading')} appearance="line" items={[tabItem('general'), tabItem('folders'), tabItem('danger')]}
      value={tab} onChange={setTab} /></div>
    {!canManage && <p className={settingsCss.readOnly}>{t('space.readOnly')}</p>}
    <div role="tabpanel" id={`${id}-${tab}-panel`} aria-labelledby={`${id}-${tab}`}>
      {tab === 'general' && <div className={settingsCss.stack}>
        <section className={settingsCss.card} aria-label={t('space.identity')}>
          <h2>{t('space.identity')}</h2>
          <form className={settingsCss.form} onSubmit={(event) => {
            event.preventDefault()
            if (!disabled && name.trim() !== '' && (nameChanged || appearanceChanged)) void save()
          }}>
            <label htmlFor={`${id}-name`}>{t('space.name')}</label>
            <Input id={`${id}-name`} value={name} maxLength={200} disabled={disabled} required
              onChange={(event) => { setNameDraft(event.target.value) }} />
            <SpaceIdentityInputs icon={icon} accent={accent} setIcon={setIconDraft} setAccent={setAccentDraft} disabled={disabled} t={t} />
            <label htmlFor={`${id}-purpose`}>{t('space.purpose')}</label>
            <textarea id={`${id}-purpose`} className={settingsCss.purpose} value={purpose} maxLength={200} rows={3} disabled={disabled}
              onChange={(event) => { setPurposeDraft(event.target.value) }} />
            <div className={settingsCss.actions}>
              <Button type="submit" size="sm" variant="primary"
                disabled={disabled || name.trim() === '' || !(nameChanged || appearanceChanged)}>{t('space.save')}</Button>
              {(nameChanged || appearanceChanged) && <Button size="sm" variant="ghost" disabled={disabled} onClick={clearDraft}>{t('space.discard')}</Button>}
            </div>
          </form>
        </section>
        {members}
        <section className={settingsCss.lifecycle} aria-label={t('space.archiveHeading')}>
          <div><h2>{t('space.archiveHeading')}</h2><p>{t('space.archiveBody')}</p></div>
          <Button size="sm" variant="secondary" disabled={disabled} onClick={() => {
            if (space.archived) void changeLifecycle('archive')
            else setIntent('archive')
          }}>{t(space.archived ? 'space.restoreAction' : 'space.archiveAction')}</Button>
        </section>
        <details className={settingsCss.policies}>
          <summary>{t('space.policies')}</summary>
          {([
            ['memberCanReadInherited', 'settings.read'], ['memberCanWriteOwn', 'settings.own'],
            ['agentMayStartRuns', 'settings.agentRuns'], ['auditEnabled', 'settings.audit'],
          ] as const).map(([key, label]) => <div className={settingsCss.policyRow} key={key}>
            <span>{t(label)}</span>
            <Switch label={t(label)} checked={settings[key]} disabled={disabled}
              onChange={(checked) => { void savePolicy({ [key]: checked }) }} />
          </div>)}
          <div className={settingsCss.policyRow}><span>{t('settings.org')}</span>
            <Switch label={t('settings.org')} checked={settings.orgStructureMinRole === 'owner'} disabled={disabled}
              onChange={(checked) => { void savePolicy({ orgStructureMinRole: checked ? 'owner' : 'admin' }) }} />
          </div>
          {([['purge', 'settings.purge'], ['share', 'settings.share'], ['crossSpace', 'settings.cross']] as const).map(([key, label]) =>
            <div className={settingsCss.policyRow} key={key}><span>{t(label)}</span>
              <Switch label={t(label)} checked={settings.confirm[key] === 'confirm'} disabled={disabled}
                onChange={(checked) => { void savePolicy({ confirm: { ...settings.confirm, [key]: checked ? 'confirm' : 'auto' } }) }} />
            </div>)}
        </details>
      </div>}
      {tab === 'folders' && <div className={settingsCss.stack}><section className={settingsCss.card} aria-label={t('space.linkedFolders')}>
        <h2>{t('space.linkedFolders')}</h2><p className={settingsCss.cardDesc}>{t('space.linkedFoldersHelp')}</p>{folders}
        {(folderCount ?? 0) === 0 ? null
          : <Button size="sm" variant="ghost" icon={<IconFolderOpenOutlineRegular size={16} />} onClick={onBrowseFiles}>{t('space.browseFiles')}</Button>}
      </section></div>}
      {tab === 'danger' && <section className={settingsCss.dangerZone} aria-label={t('space.deleteHeading')}>
        <h2>{t('space.deleteHeading')}</h2>
        <div className={settingsCss.dangerRow}><p>{t('space.deleteBody')}</p>
          <Button size="sm" variant="danger" icon={<IconTrashOutlineRegular size={16} />} disabled={disabled}
            onClick={() => { setIntent('delete') }}>{t('space.deleteAction')}</Button>
        </div>
      </section>}
    </div>
    {intent !== undefined && <Modal open onClose={close} title={t(intent === 'delete' ? 'space.deleteConfirm' : 'space.archiveConfirm', { name: space.title })}
      closeLabel={t('confirm.cancel')} description={t(intent === 'delete' ? 'space.deleteConfirmBody' : 'space.archiveBody')}
      footer={<><Button variant="ghost" disabled={busy} onClick={close}>{t('confirm.cancel')}</Button>
        <Button variant={intent === 'delete' ? 'danger-solid' : 'primary'}
          type="submit" form={`${id}-confirm`} disabled={disabled || intent === 'delete' && typed !== space.title}>
          {t(intent === 'delete' ? 'space.deleteAction' : 'space.archiveAction')}</Button></>}>
      <form id={`${id}-confirm`} className={css.spaceSettingForm} onSubmit={(event) => {
        event.preventDefault()
        if (!disabled && (intent !== 'delete' || typed === space.title)) void changeLifecycle(intent)
      }}>
        {intent === 'delete' && <>
          <div id={`${id}-warning`} className={settingsCss.dangerNotice}>
            <IconWarningOutlineRegular aria-hidden="true" size={16} />
            <div><strong>{t('space.deleteWarningTitle')}</strong><p>{t('space.deleteWarningBody')}</p></div>
          </div>
          <label htmlFor={`${id}-typed`}>{t('space.deleteName', { name: space.title })}</label>
          <Input id={`${id}-typed`} autoComplete="off" data-modal-autofocus value={typed} disabled={disabled}
            aria-invalid={nameMismatch} aria-describedby={nameMismatch ? `${id}-warning ${id}-mismatch` : `${id}-warning`}
            onChange={(event) => { setTyped(event.target.value) }} />
          {nameMismatch && <p id={`${id}-mismatch`} className={settingsCss.error} role="status">{t('space.deleteNameMismatch')}</p>}
        </>}
        {lifecycleFailed && <p className={settingsCss.error} role="alert">{t('space.actionError')}</p>}
      </form>
    </Modal>}
    {outcome !== undefined && intent === undefined && <Toast
      text={t(outcome === 'failure' ? 'space.actionError' : `space.${outcome}`, { name: space.title })}
      {...outcome === 'failure' ? {} : { tone: 'success' }} onDone={() => { setOutcome(undefined) }} />}
  </>
}
