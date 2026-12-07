/**
 * SSH Profile Manager modal for listing, creating, editing, testing, deleting,
 * and one-click importing `~/.ssh/config` execution targets.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/SshProfileModal
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Button, Input, Modal } from '@moonweaveai/orsus-client-ui-primitives'
import type { EnvironmentViewKey } from './locales.ts'
import type { SshProfileInput, SshProfileItem, SshProfilesRemote } from './ssh-profiles.ts'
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
  /** Localized translator function. */
  readonly t: EnvironmentTranslate
}

interface DraftForm {
  readonly id?: string | undefined
  readonly name: string
  readonly host: string
  readonly port: string
  readonly username: string
  readonly identityFile: string
  readonly proxyJump: string
  readonly workspace: string
}

const EMPTY_DRAFT: DraftForm = {
  name: '',
  host: '',
  port: '22',
  username: '',
  identityFile: '',
  proxyJump: '',
  workspace: '',
}

function toDraft(profile: SshProfileItem): DraftForm {
  return {
    id: profile.id,
    name: profile.name,
    host: profile.host,
    port: String(profile.port),
    username: profile.username,
    identityFile: profile.identityFile ?? '',
    proxyJump: profile.proxyJump ?? '',
    workspace: profile.workspace ?? '',
  }
}

/**
 * Render the SSH Profile Manager dialog with CRUD actions, connectivity testing,
 * and one-click `~/.ssh/config` import.
 * @param props - open state, remote adapter, change callback, and translator.
 * @returns Modal dialog element.
 */
export function SshProfileModal({ open, onClose, sshProfiles, onChanged, t }: SshProfileModalProps): ReactNode {
  const [profiles, setProfiles] = useState<readonly SshProfileItem[]>([])
  const [editing, setEditing] = useState<DraftForm | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [importing, setImporting] = useState(false)
  const [testingId, setTestingId] = useState<string | undefined>(undefined)
  const [testMessages, setTestMessages] = useState<Readonly<Record<string, string>>>({})
  const [feedback, setFeedback] = useState<string | undefined>(undefined)

  const refresh = useCallback(async () => {
    if (sshProfiles === undefined) return
    setBusy(true)
    try {
      const items = await sshProfiles.list()
      setProfiles(items)
    } catch (_loadFailed) {
      setFeedback(t('ssh.unavailable'))
    } finally {
      setBusy(false)
    }
  }, [sshProfiles, t])

  useEffect(() => {
    if (!open) return
    setFeedback(undefined)
    setEditing(undefined)
    void refresh()
  }, [open, refresh])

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

  const handleSave = async (): Promise<void> => {
    if (sshProfiles === undefined || editing === undefined || busy) return
    const name = editing.name.trim()
    const host = editing.host.trim()
    const username = editing.username.trim()
    if (name === '' || host === '' || username === '') {
      setFeedback(t('ssh.validationRequired'))
      return
    }
    const parsedPort = Number(editing.port.trim())
    const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 22
    const input: SshProfileInput = {
      ...(editing.id === undefined ? {} : { id: editing.id }),
      name,
      host,
      port,
      username,
      ...(editing.identityFile.trim() === '' ? {} : { identityFile: editing.identityFile.trim() }),
      ...(editing.proxyJump.trim() === '' ? {} : { proxyJump: editing.proxyJump.trim() }),
      ...(editing.workspace.trim() === '' ? {} : { workspace: editing.workspace.trim() }),
    }
    setBusy(true)
    setFeedback(undefined)
    try {
      await sshProfiles.save(input)
      setEditing(undefined)
      await refresh()
      onChanged?.()
    } catch (_saveFailed) {
      setFeedback(t('ssh.saveFailed'))
    } finally {
      setBusy(false)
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
      setTestMessages(prev => ({
        ...prev,
        [id]: outcome.ok ? t('ssh.testOk', { latency: outcome.latencyMs ?? 1 }) : t('ssh.testFailed'),
      }))
    } catch (_testFailed) {
      setTestMessages(prev => ({ ...prev, [id]: t('ssh.testFailed') }))
    } finally {
      setTestingId(undefined)
    }
  }

  const updateDraft = (patch: Partial<DraftForm>): void => {
    setEditing(prev => prev === undefined ? undefined : { ...prev, ...patch })
  }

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
                <Button size="sm" variant="primary" disabled={busy} onClick={() => { setEditing(EMPTY_DRAFT) }}>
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
              <span>{t('ssh.field.identityFile')}</span>
              <Input value={editing.identityFile} onChange={(e) => { updateDraft({ identityFile: e.target.value }) }} />
            </label>
            <label className={css.sshField}>
              <span>{t('ssh.field.proxyJump')}</span>
              <Input value={editing.proxyJump} onChange={(e) => { updateDraft({ proxyJump: e.target.value }) }} />
            </label>
            <label className={css.sshField}>
              <span>{t('ssh.field.workspace')}</span>
              <Input value={editing.workspace} onChange={(e) => { updateDraft({ workspace: e.target.value }) }} />
            </label>
            <div className={css.sshFormActions}>
              <Button size="sm" variant="primary" disabled={busy} onClick={() => { void handleSave() }}>{t('ssh.save')}</Button>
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
                  {testMessages[profile.id] !== undefined && (
                    <span className={css.sshRowTest}>{testMessages[profile.id]}</span>
                  )}
                </div>
                <div className={css.sshRowActions}>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={testingId === profile.id}
                    onClick={() => { void handleTest(profile.id) }}
                  >
                    {t(testingId === profile.id ? 'ssh.testing' : 'ssh.test')}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setEditing(toDraft(profile)) }}>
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
