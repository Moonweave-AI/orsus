/**
 * SSH Profile Manager modal for listing, creating, editing, testing, deleting,
 * and one-click importing `~/.ssh/config` execution targets.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/SshProfileModal
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Folder, FolderUp } from 'lucide-react'
import { Button, Input, Modal } from '@moonweaveai/orsus-client-ui-primitives'
import type { EnvironmentViewKey } from './locales.ts'
import {
  parseSshCommandString,
  type SshAuthMethod,
  type SshBrowseDirectoriesResult,
  type SshProfileInput,
  type SshProfileItem,
  type SshProfileTestResult,
  type SshProfilesRemote,
  type SshStrictHostKeyChecking,
} from './ssh-profiles.ts'
import css from './environment-view.module.css'

/** Translator function bound to the `environmentView` locale dictionary. */
export type EnvironmentTranslate = (key: EnvironmentViewKey, params?: Readonly<Record<string, string | number>>) => string

/** Props of {@link SshProfileModal}. */
export interface SshProfileModalProps {
  /** Whether the modal dialog is open. */
  readonly open: boolean
  /** Close handler invoked on dismiss. */
  readonly onClose: () => void
  /** Optional `sshProfiles` Remote adapter; absent shows an explicit unavailable notice. */
  readonly sshProfiles: SshProfilesRemote | undefined
  /** Callback fired after profiles mutate so the target switcher refreshes. */
  readonly onChanged?: (() => void) | undefined
  /** Optional callback invoked when the user clicks Save & Connect or Connect on a profile. */
  readonly onConnectProfile?: ((profileId: string) => void | Promise<void>) | undefined
  /** Localized translator function. */
  readonly t: EnvironmentTranslate
}

interface DraftForm {
  readonly id?: string | undefined
  readonly name: string
  readonly host: string
  readonly port: string
  readonly username: string
  readonly authMethod: SshAuthMethod
  readonly secret: string
  readonly hasSecret: boolean
  readonly identityFile: string
  readonly proxyJump: string
  readonly workspace: string
  readonly forwardAgent: boolean
  readonly strictHostKeyChecking: SshStrictHostKeyChecking
}

const EMPTY_DRAFT: DraftForm = {
  name: '',
  host: '',
  port: '22',
  username: '',
  authMethod: 'key',
  secret: '',
  hasSecret: false,
  identityFile: '',
  proxyJump: '',
  workspace: '',
  forwardAgent: false,
  strictHostKeyChecking: 'accept-new',
}

function toDraft(profile: SshProfileItem): DraftForm {
  return {
    id: profile.id,
    name: profile.name,
    host: profile.host,
    port: String(profile.port),
    username: profile.username,
    authMethod: profile.authMethod ?? (profile.identityFile ? 'key' : 'agent'),
    secret: '',
    hasSecret: profile.hasSecret === true,
    identityFile: profile.identityFile ?? '',
    proxyJump: profile.proxyJump ?? '',
    workspace: profile.workspace ?? '',
    forwardAgent: profile.forwardAgent === true,
    strictHostKeyChecking: profile.strictHostKeyChecking ?? 'accept-new',
  }
}

/**
 * Render the SSH Profile Manager dialog with CRUD actions, connectivity testing,
 * and one-click `~/.ssh/config` import.
 * @param props - open state, remote adapter, change callback, and translator.
 * @returns Modal dialog element.
 */
export function SshProfileModal({ open, onClose, sshProfiles, onChanged, onConnectProfile, t }: SshProfileModalProps): ReactNode {
  const [profiles, setProfiles] = useState<readonly SshProfileItem[]>([])
  const [editing, setEditing] = useState<DraftForm | undefined>(undefined)
  const [quickCommand, setQuickCommand] = useState('')
  const [busy, setBusy] = useState(false)
  const [importing, setImporting] = useState(false)
  const [testingId, setTestingId] = useState<string | undefined>(undefined)
  const [draftProbe, setDraftProbe] = useState<SshProfileTestResult | undefined>(undefined)
  const [probingDraft, setProbingDraft] = useState(false)
  const [browseResult, setBrowseResult] = useState<SshBrowseDirectoriesResult | undefined>(undefined)
  const [browsingDirs, setBrowsingDirs] = useState(false)
  const [testResults, setTestResults] = useState<Readonly<Record<string, { readonly ok: boolean; readonly text: string }>>>({})
  const [feedback, setFeedback] = useState<string | undefined>(undefined)

  const tRef = useRef(t)
  tRef.current = t

  const refresh = useCallback(async () => {
    if (sshProfiles === undefined) return
    setBusy(true)
    try {
      const items = await sshProfiles.list()
      setProfiles(items)
    } catch (_loadFailed) {
      setFeedback(tRef.current('ssh.unavailable'))
    } finally {
      setBusy(false)
    }
  }, [sshProfiles])

  useEffect(() => {
    if (!open) return
    setFeedback(undefined)
    setEditing(undefined)
    setQuickCommand('')
    setDraftProbe(undefined)
    setBrowseResult(undefined)
    void refresh()
  }, [open, refresh])

  const startEditing = (draft: DraftForm): void => {
    setEditing(draft)
    setQuickCommand('')
    setDraftProbe(undefined)
    setBrowseResult(undefined)
    setFeedback(undefined)
  }

  const handleImport = async (): Promise<void> => {
    if (sshProfiles === undefined || importing) return
    setImporting(true)
    setFeedback(undefined)
    try {
      const result = await sshProfiles.importConfig()
      if (result.profiles !== undefined) setProfiles(result.profiles)
      else await refresh()
      setFeedback(t('ssh.importedCount', { count: result.imported }))
      onChanged?.()
    } catch (_importFailed) {
      setFeedback(t('ssh.importFailed'))
    } finally {
      setImporting(false)
    }
  }

  const buildProfileInput = (draft: DraftForm): SshProfileInput | undefined => {
    const name = draft.name.trim()
    const host = draft.host.trim()
    const username = draft.username.trim()
    if (name === '' || host === '' || username === '') {
      setFeedback(t('ssh.validationRequired'))
      return undefined
    }
    const parsedPort = Number(draft.port.trim())
    const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 22
    return {
      ...(draft.id === undefined ? {} : { id: draft.id }),
      name,
      host,
      port,
      username,
      authMethod: draft.authMethod,
      ...(draft.secret.length > 0 ? { secret: draft.secret } : {}),
      ...(draft.identityFile.trim() === '' ? {} : { identityFile: draft.identityFile.trim() }),
      ...(draft.proxyJump.trim() === '' ? {} : { proxyJump: draft.proxyJump.trim() }),
      ...(draft.workspace.trim() === '' ? {} : { workspace: draft.workspace.trim() }),
      forwardAgent: draft.forwardAgent,
      strictHostKeyChecking: draft.strictHostKeyChecking,
    }
  }

  const handleSave = async (andConnect = false): Promise<void> => {
    if (sshProfiles === undefined || editing === undefined || busy) return
    const input = buildProfileInput(editing)
    if (input === undefined) return
    setBusy(true)
    setFeedback(undefined)
    try {
      const saved = await sshProfiles.save(input)
      setEditing(undefined)
      await refresh()
      onChanged?.()
      if (andConnect && onConnectProfile !== undefined) {
        await onConnectProfile(saved.id)
        onClose()
      }
    } catch (_saveFailed) {
      setFeedback(t('ssh.saveFailed'))
    } finally {
      setBusy(false)
    }
  }

  const handleParseQuickCommand = (): void => {
    if (editing === undefined) return
    const parsed = parseSshCommandString(quickCommand)
    if (parsed === undefined) {
      setFeedback(t('ssh.quickPaste.invalid'))
      return
    }
    setEditing(prev => prev === undefined ? undefined : {
      ...prev,
      name: prev.name.trim() === '' ? parsed.alias : prev.name,
      host: parsed.host,
      port: parsed.port === undefined ? prev.port : String(parsed.port),
      username: parsed.username ?? prev.username,
      identityFile: parsed.identityFile ?? prev.identityFile,
      authMethod: parsed.identityFile !== undefined ? 'key' : prev.authMethod,
      proxyJump: parsed.proxyJump ?? prev.proxyJump,
      workspace: parsed.workspace ?? prev.workspace,
      forwardAgent: parsed.forwardAgent ?? prev.forwardAgent,
    })
    setFeedback(t('ssh.quickPaste.parsed'))
  }

  const handleQuickPasteKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault()
      handleParseQuickCommand()
    }
  }

  const handleProbeDraft = async (): Promise<void> => {
    if (sshProfiles === undefined || editing === undefined || probingDraft) return
    const input = buildProfileInput(editing)
    if (input === undefined) return
    setProbingDraft(true)
    setFeedback(undefined)
    try {
      let targetId = editing.id
      if (targetId === undefined) {
        const saved = await sshProfiles.save(input)
        targetId = saved.id
        setEditing(prev => prev === undefined ? undefined : { ...prev, id: saved.id })
        onChanged?.()
      }
      const outcome = await sshProfiles.test(targetId)
      setDraftProbe(outcome)
      setFeedback(outcome.ok ? t('ssh.testOk', { latency: outcome.latencyMs ?? 1 }) : (outcome.error ?? t('ssh.testFailed')))
    } catch (_probeFailed) {
      setDraftProbe({ ok: false })
      setFeedback(t('ssh.testFailed'))
    } finally {
      setProbingDraft(false)
    }
  }

  const handleBrowseDirectories = async (path?: string): Promise<void> => {
    if (sshProfiles === undefined || editing === undefined || browsingDirs) return
    if (sshProfiles.browseDirectories === undefined) {
      setFeedback(t('ssh.browseUnavailable'))
      return
    }
    const parsedPort = Number(editing.port.trim())
    const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 22
    setBrowsingDirs(true)
    setFeedback(undefined)
    try {
      const result = await sshProfiles.browseDirectories({
        ...(editing.id === undefined ? {} : { profileId: editing.id }),
        ...(editing.host.trim() === '' ? {} : { host: editing.host.trim() }),
        port,
        ...(editing.username.trim() === '' ? {} : { username: editing.username.trim() }),
        ...(editing.identityFile.trim() === '' ? {} : { identityFile: editing.identityFile.trim() }),
        ...(editing.proxyJump.trim() === '' ? {} : { proxyJump: editing.proxyJump.trim() }),
        ...(path === undefined || path.trim() === '' ? {} : { path }),
      })
      setBrowseResult(result)
    } catch (_browseFailed) {
      setFeedback(t('ssh.browseFailed'))
    } finally {
      setBrowsingDirs(false)
    }
  }

  const handleDelete = async (id: string): Promise<void> => {
    if (sshProfiles === undefined || busy) return
    setBusy(true)
    setFeedback(undefined)
    try {
      await sshProfiles.remove(id)
      await refresh()
      onChanged?.()
    } catch (_deleteFailed) {
      setFeedback(t('ssh.deleteFailed'))
    } finally {
      setBusy(false)
    }
  }

  const handleTest = async (id: string): Promise<void> => {
    if (sshProfiles === undefined || testingId !== undefined) return
    setTestingId(id)
    try {
      const outcome = await sshProfiles.test(id)
      setTestResults(prev => ({
        ...prev,
        [id]: {
          ok: outcome.ok,
          text: outcome.ok ? t('ssh.testOk', { latency: outcome.latencyMs ?? 1 }) : (outcome.error ?? t('ssh.testFailed')),
        },
      }))
    } catch (_testFailed) {
      setTestResults(prev => ({ ...prev, [id]: { ok: false, text: t('ssh.testFailed') } }))
    } finally {
      setTestingId(undefined)
    }
  }

  const updateDraft = (patch: Partial<DraftForm>): void => {
    setEditing(prev => prev === undefined ? undefined : { ...prev, ...patch })
  }

  const credentialsReady = editing !== undefined
    && editing.name.trim() !== ''
    && editing.host.trim() !== ''
    && editing.username.trim() !== ''
  const handshakeOk = draftProbe?.ok === true
  const daemonReady = draftProbe?.ok === true && (draftProbe.hasHelper === true || draftProbe.hasNode === true)
  const workspaceReady = editing !== undefined && editing.workspace.trim() !== ''

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('ssh.modalTitle')}
      description={t('ssh.modalDesc')}
      closeLabel={t('ssh.close')}
      footer={
        <div className={css.sshModalFooter}>
          {sshProfiles !== undefined && (
            <>
              <Button size="sm" variant="outline" disabled={importing || busy} onClick={() => { void handleImport() }}>
                {t(importing ? 'ssh.importing' : 'ssh.importConfig')}
              </Button>
              {editing === undefined && (
                <Button size="sm" variant="primary" disabled={busy} onClick={() => { startEditing(EMPTY_DRAFT) }}>
                  {t('ssh.addNew')}
                </Button>
              )}
            </>
          )}
          <Button size="sm" variant="ghost" onClick={onClose}>{t('ssh.close')}</Button>
        </div>
      }
    >
      <div className={css.sshModalBody} data-ssh-profile-modal="">
        {feedback !== undefined && <p className={css.sshFeedback} role="status">{feedback}</p>}
        {sshProfiles === undefined ? (
          <p className={css.sshEmpty}>{t('ssh.unavailable')}</p>
        ) : editing !== undefined ? (
          <div className={css.sshForm}>
            <div className={css.sshQuickPaste} data-ssh-quick-paste="">
              <label className={css.sshQuickPasteField}>
                <span>{t('ssh.quickPaste.label')}</span>
                <div className={css.sshQuickPasteRow}>
                  <Input
                    value={quickCommand}
                    placeholder={t('ssh.quickPaste.placeholder')}
                    onChange={(e) => { setQuickCommand(e.target.value) }}
                    onKeyDown={handleQuickPasteKeyDown}
                  />
                  <Button size="sm" variant="outline" onClick={handleParseQuickCommand}>
                    {t('ssh.quickPaste.apply')}
                  </Button>
                </div>
              </label>
            </div>

            <ol className={css.sshStepper} aria-label={t('ssh.stepper.aria')} data-ssh-stepper="">
              <li className={css.sshStep} data-step-state={credentialsReady ? 'done' : 'active'}>
                <span>{t('ssh.step.credentials')}</span>
              </li>
              <li className={css.sshStep} data-step-state={handshakeOk ? 'done' : credentialsReady ? 'active' : 'pending'}>
                <span>{t('ssh.step.handshake')}</span>
              </li>
              <li className={css.sshStep} data-step-state={daemonReady ? 'done' : handshakeOk ? 'active' : 'pending'}>
                <span>{t('ssh.step.daemon')}</span>
              </li>
              <li className={css.sshStep} data-step-state={workspaceReady ? 'done' : handshakeOk ? 'active' : 'pending'}>
                <span>{t('ssh.step.workspace')}</span>
              </li>
            </ol>

            <label className={css.sshField}>
              <span>{t('ssh.field.name')}</span>
              <Input value={editing.name} onChange={(e) => { updateDraft({ name: e.target.value }) }} />
            </label>
            <label className={css.sshField}>
              <span>{t('ssh.field.host')}</span>
              <Input value={editing.host} onChange={(e) => { updateDraft({ host: e.target.value }) }} />
            </label>
            <label className={css.sshField}>
              <span>{t('ssh.field.port')}</span>
              <Input value={editing.port} onChange={(e) => { updateDraft({ port: e.target.value }) }} />
            </label>
            <label className={css.sshField}>
              <span>{t('ssh.field.username')}</span>
              <Input value={editing.username} onChange={(e) => { updateDraft({ username: e.target.value }) }} />
            </label>
            <label className={css.sshField}>
              <span>{t('ssh.field.authMethod')}</span>
              <select
                className={css.snapshotSelect}
                value={editing.authMethod}
                onChange={(e) => { updateDraft({ authMethod: e.target.value as SshAuthMethod }) }}
              >
                <option value="key">{t('ssh.auth.key')}</option>
                <option value="password">{t('ssh.auth.password')}</option>
                <option value="agent">{t('ssh.auth.agent')}</option>
              </select>
            </label>
            {editing.authMethod !== 'password' && (
              <label className={css.sshField}>
                <span>{t('ssh.field.identityFile')}</span>
                <Input value={editing.identityFile} onChange={(e) => { updateDraft({ identityFile: e.target.value }) }} />
              </label>
            )}
            {editing.authMethod !== 'agent' && (
              <label className={css.sshField}>
                <span>{t(editing.authMethod === 'password' ? 'ssh.field.password' : 'ssh.field.passphrase')}</span>
                <Input
                  type="password"
                  autoComplete="new-password"
                  placeholder={editing.hasSecret ? t('ssh.field.secretSavedPlaceholder') : ''}
                  value={editing.secret}
                  onChange={(e) => { updateDraft({ secret: e.target.value }) }}
                />
              </label>
            )}
            <label className={css.sshField}>
              <span>{t('ssh.field.proxyJump')}</span>
              <Input value={editing.proxyJump} onChange={(e) => { updateDraft({ proxyJump: e.target.value }) }} />
            </label>

            <div className={css.sshProbeRow}>
              <Button
                size="sm"
                variant="outline"
                disabled={probingDraft || !credentialsReady}
                onClick={() => { void handleProbeDraft() }}
              >
                {t(probingDraft ? 'ssh.testing' : 'ssh.step.handshakeRun')}
              </Button>
              <span className={css.sshDaemonStatus}>
                {draftProbe?.ok === true
                  ? draftProbe.hasHelper === true
                    ? t('ssh.step.daemonReady')
                    : draftProbe.hasNode === true
                      ? t('ssh.step.daemonNodeOnly')
                      : t('ssh.testOk', { latency: draftProbe.latencyMs ?? 1 })
                  : t('ssh.step.daemonPending')}
              </span>
            </div>

            <div className={css.sshWorkspaceBlock}>
              <label className={css.sshField}>
                <span>{t('ssh.field.workspace')}</span>
                <div className={css.sshQuickPasteRow}>
                  <Input value={editing.workspace} onChange={(e) => { updateDraft({ workspace: e.target.value }) }} />
                  {sshProfiles.browseDirectories !== undefined && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={browsingDirs || editing.host.trim() === ''}
                      onClick={() => { void handleBrowseDirectories(editing.workspace.trim() || undefined) }}
                    >
                      {t(browsingDirs ? 'ssh.browsingDirs' : 'ssh.browseDirs')}
                    </Button>
                  )}
                </div>
              </label>
              {browseResult !== undefined && (
                <div className={css.sshFolderBrowser} data-ssh-folder-browser="">
                  <div className={css.sshFolderBar}>
                    <span className={css.sshFolderPath}>{browseResult.path}</span>
                    <div className={css.sshFolderBarActions}>
                      {browseResult.parentPath !== undefined && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={browsingDirs}
                          onClick={() => { void handleBrowseDirectories(browseResult.parentPath) }}
                        >
                          <FolderUp size={13} aria-hidden="true" />
                          <span>{t('ssh.browseParent')}</span>
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => { updateDraft({ workspace: browseResult.path }) }}
                      >
                        {t('ssh.useCurrentDir')}
                      </Button>
                    </div>
                  </div>
                  {browseResult.entries.length === 0 ? (
                    <p className={css.sshEmpty}>{t('ssh.browseEmpty')}</p>
                  ) : (
                    <ul className={css.sshFolderList}>
                      {browseResult.entries.map(entry => (
                        <li key={entry.path}>
                          <button
                            type="button"
                            className={css.sshFolderEntry}
                            disabled={browsingDirs}
                            onClick={() => { void handleBrowseDirectories(entry.path) }}
                          >
                            <Folder size={13} aria-hidden="true" />
                            <span>{entry.name}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            <label className={css.sshField}>
              <span>{t('ssh.field.strictHostKeyChecking')}</span>
              <select
                className={css.snapshotSelect}
                value={editing.strictHostKeyChecking}
                onChange={(e) => { updateDraft({ strictHostKeyChecking: e.target.value as SshStrictHostKeyChecking }) }}
              >
                <option value="accept-new">{t('ssh.hostKey.acceptNew')}</option>
                <option value="yes">{t('ssh.hostKey.strict')}</option>
              </select>
            </label>
            <label className={css.sshCheckboxField}>
              <input
                type="checkbox"
                checked={editing.forwardAgent}
                onChange={(e) => { updateDraft({ forwardAgent: e.target.checked }) }}
              />
              <span>{t('ssh.field.forwardAgent')}</span>
            </label>
            <div className={css.sshFormActions}>
              {onConnectProfile !== undefined && (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy}
                  data-ssh-save-connect=""
                  onClick={() => { void handleSave(true) }}
                >
                  {t('ssh.saveAndConnect')}
                </Button>
              )}
              <Button
                size="sm"
                variant={onConnectProfile === undefined ? 'primary' : 'outline'}
                disabled={busy}
                onClick={() => { void handleSave(false) }}
              >
                {t('ssh.save')}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setEditing(undefined) }}>{t('ssh.cancel')}</Button>
            </div>
          </div>
        ) : profiles.length === 0 ? (
          <p className={css.sshEmpty}>{t('ssh.empty')}</p>
        ) : (
          <ul className={css.sshList}>
            {profiles.map(profile => (
              <li key={profile.id} className={css.sshRow} data-ssh-profile={profile.id}>
                <div className={css.sshRowInfo}>
                  <span className={css.sshRowName}>{profile.name}</span>
                  <span className={css.sshRowEndpoint}>
                    {`${profile.username}@${profile.host}:${profile.port}`}
                  </span>
                  {testResults[profile.id] !== undefined && (
                    <span
                      className={css.sshRowTest}
                      data-health={testResults[profile.id]?.ok ? 'healthy' : 'offline'}
                      role="status"
                    >
                      {testResults[profile.id]?.text}
                    </span>
                  )}
                </div>
                <div className={css.sshRowActions}>
                  {onConnectProfile !== undefined && (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busy}
                      onClick={() => {
                        void Promise.resolve(onConnectProfile(profile.id)).then(() => { onClose() })
                      }}
                    >
                      {t('ssh.connect')}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={testingId === profile.id}
                    onClick={() => { void handleTest(profile.id) }}
                  >
                    {t(testingId === profile.id ? 'ssh.testing' : 'ssh.test')}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => { startEditing(toDraft(profile)) }}>
                    {t('ssh.edit')}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void handleDelete(profile.id) }}>
                    {t('ssh.delete')}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  )
}
