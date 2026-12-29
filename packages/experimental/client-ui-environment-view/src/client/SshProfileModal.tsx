/**
 * SSH Profile Manager modal for listing, creating, editing, testing, deleting,
 * and one-click importing `~/.ssh/config` execution targets.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/SshProfileModal
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Folder, FolderUp } from 'lucide-react'
import { Button, Checkbox, EmptyState, ErrorState, Input, Modal, SegmentedControl, isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import type { ExecutionTargetSummary } from '../types.ts'
import type { EnvironmentViewKey } from './locales.ts'
import { parseSshCommandString, SshConnectError, SshInUseError, SshNameError,
  type SshAuthMethod,
  type SshBrowseDirectoriesResult,
  type SshDraftConnection,
  type SshHostKey,
  type SshProfileInput,
  type SshProfileItem,
  type SshProfileTestResult,
  type SshProfilesRemote,
  type SshStrictHostKeyChecking,
} from './ssh-profiles.ts'
import css from './environment-view.module.css'

/** How often the step of a connection being opened is read. */
const SETUP_POLL_MS = 400

/**
 * The localized reason a connection failed; an unrecognized failure keeps the client's last line.
 * @param t - environment view translator.
 * @param result - failed test outcome.
 * @returns one sentence the person can act on.
 */
export function sshProblemText(t: EnvironmentTranslate, result: Pick<SshProfileTestResult, 'problem' | 'error'>): string {
  const said = result.error?.trim().split('\n').map(line => line.trim()).filter(line => line !== '').slice(-3).join(' ') ?? ''
  if (result.problem === undefined || result.problem === 'other') return said || t('ssh.testFailed')
  const problem = t(`ssh.problem.${result.problem}`)
  return said === '' ? problem : t('ssh.problemSaid', { problem, said })
}

/**
 * The step an SSH connection is at, or why the connected host serves files only.
 * @param props - target name and state, translator, and the cancel action of a connection being opened.
 * @returns one status line; nothing when the host has neither.
 */
export function SshHostStatus({ target, t, className, onCancel }: {
  readonly target: Pick<ExecutionTargetSummary, 'label' | 'setup' | 'limit'>
  readonly t: EnvironmentTranslate
  readonly className?: string | undefined
  readonly onCancel?: (() => void) | undefined
}): ReactNode {
  const { setup, limit, label: host } = target
  if (setup !== undefined) {
    const step = t(`ssh.setup.${setup.stage}`)
    return (
      <div className={className} data-ssh-setup={setup.stage}>
        <small role="status">
          {host}: {setup.percent === undefined ? step : t('ssh.setup.percent', { step, percent: setup.percent })}
        </small>
        {onCancel !== undefined && <Button type="button" variant="secondary" size="sm" onClick={onCancel}>{t('ssh.setup.cancel')}</Button>}
      </div>
    )
  }
  if (limit === undefined) return null
  const reason = t(`ssh.limit.${limit.reason}`)
  return (
    <div className={className} data-ssh-limit={limit.reason}>
      <small role="status">
        {t('ssh.filesOnly', { host, reason: limit.detail === undefined ? reason : `${reason} (${limit.detail})` })}
      </small>
    </div>
  )
}

function testOkText(t: EnvironmentTranslate, outcome: SshProfileTestResult): string {
  const connected = outcome.latencyMs !== undefined
    ? t('ssh.testOk', { latency: Math.round(outcome.latencyMs) })
    : t('ssh.testOkNoLatency')
  return outcome.hasNode === false && outcome.hasHelper !== true ? `${connected} ${t('ssh.testNoNode')}` : connected
}

/** A failure and the form field it is about, if it is about one. */
export interface SshFailure {
  /** Field the message is shown under; absent for the whole dialog. */
  readonly field?: SshField | undefined
  /** Localized sentence. */
  readonly text: string
}

type SshField = 'host' | 'port' | 'secret' | 'identityFile' | 'workspace'

/**
 * Localize a failed connection from the `orsus-ssh:` lines the Host adds and the client's own words. Only a
 * line that starts with U+001E is the Host's: OpenSSH escapes that character in a server's text.
 * @param t - environment view translator.
 * @param result - failed test outcome.
 * @param authMethod - sign-in the person chose.
 * @returns the sentence and the field to show it under.
 */
export function sshFailureOf(
  t: EnvironmentTranslate,
  result: Pick<SshProfileTestResult, 'problem' | 'error'>,
  authMethod: SshAuthMethod | undefined,
): SshFailure {
  const error = result.error ?? ''
  const marker = (name: string): string | undefined =>
    new RegExp(`^\\u001eorsus-ssh:${name}(?: (.*?))?\r?$`, 'mu').exec(error)?.slice(1).join('')
  const fault = /^\u001eorsus-ssh:key-(missing|unreadable|public|ppk|not-a-key) (.*?)\r?$/mu.exec(error)
  if (fault !== null) {
    return { field: 'identityFile', text: t(`ssh.key.${fault[1] as 'missing'}`, { path: fault[2] ?? '' }) }
  }
  if (/UNPROTECTED PRIVATE KEY|bad permissions/iu.test(error)) return { field: 'identityFile', text: t('ssh.key.open') }
  const question = marker('unsupported-question')
  if (question !== undefined) return { text: t('ssh.unsupportedQuestion', { question }) }
  if (marker('passphrase-needed') !== undefined) return { field: 'secret', text: t('ssh.passphraseNeeded') }
  if (marker('wrong-passphrase') !== undefined || /incorrect passphrase/iu.test(error)) {
    return { field: 'secret', text: t('ssh.wrongPassphrase') }
  }
  if (marker('password-needed') !== undefined) return { field: 'secret', text: t('ssh.passwordNeeded') }
  if (marker('old-client-jump') !== undefined) return { field: 'secret', text: t('ssh.olderClientJump') }
  const printed = marker('no-start-marker')
  if (printed !== undefined) return { text: t(printed === '' ? 'ssh.noStartSilent' : 'ssh.noStart', { printed }) }
  if (authMethod === 'password' && result.problem === 'auth') {
    // A server that names keyboard-interactive and no password was never given the password by an older client.
    const offered = /Permission denied \(([a-z0-9@.,-]+)\)/u.exec(error)?.[1]?.split(',') ?? []
    const unasked = marker('older-client') !== undefined
      && offered.includes('keyboard-interactive') && !offered.includes('password')
    return { field: 'secret', text: t(unasked ? 'ssh.olderClient' : 'ssh.wrongPassword') }
  }
  const server = marker('other-server')
  if (server !== undefined) return { text: t('ssh.otherServer', { server }) }
  const field: SshField | undefined = result.problem === 'key-file' || (result.problem === 'auth' && authMethod === 'key')
    ? 'identityFile' : result.problem === 'unknown-host' ? 'host' : result.problem === 'refused' ? 'port' : undefined
  return { ...(field === undefined ? {} : { field }), text: sshProblemText(t, result) }
}

/** Fields an address line names besides the host: `user@host:port`, an `ssh://` URI, or a pasted `ssh` command. */
function readAddress(draft: DraftForm): DraftForm {
  const line = draft.host.trim()
  // A bare IPv6 address has several colons and no port.
  if (!/[@\s]|^ssh:\/\/|^[^:]+:\d+$|^\[/iu.test(line)) return draft
  const parsed = parseSshCommandString(line)
  if (parsed === undefined) return draft
  return {
    ...draft,
    host: parsed.host,
    ...(parsed.port === undefined ? {} : { port: String(parsed.port) }),
    ...(parsed.username === undefined ? {} : { username: parsed.username }),
    ...(parsed.identityFile === undefined ? {} : { identityFile: parsed.identityFile, authMethod: 'key' as const }),
    ...(parsed.proxyJump === undefined ? {} : { proxyJump: parsed.proxyJump }),
    ...(parsed.workspace === undefined ? {} : { workspace: parsed.workspace }),
    ...(parsed.forwardAgent === true ? { forwardAgent: true } : {}),
  }
}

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
  /** Open on the empty "add a host" form instead of the saved list. */
  readonly startAdding?: boolean | undefined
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
  readonly remember: boolean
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
  authMethod: 'ssh-config',
  secret: '',
  hasSecret: false,
  remember: false,
  identityFile: '',
  proxyJump: '',
  workspace: '',
  forwardAgent: false,
  strictHostKeyChecking: 'yes',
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
    remember: profile.remembered === true,
    identityFile: profile.identityFile ?? '',
    proxyJump: profile.proxyJump ?? '',
    workspace: profile.workspace ?? '',
    forwardAgent: profile.forwardAgent === true,
    strictHostKeyChecking: profile.strictHostKeyChecking ?? 'yes',
  }
}

/**
 * Render the SSH Profile Manager dialog with CRUD actions, connectivity testing,
 * and one-click `~/.ssh/config` import.
 * @param props - open state, remote adapter, change callback, and translator.
 * @returns Modal dialog element.
 */
export function SshProfileModal({
  open, onClose, sshProfiles, onChanged, onConnectProfile, startAdding, t }: SshProfileModalProps): ReactNode {
  const [profiles, setProfiles] = useState<readonly SshProfileItem[]>([])
  const [configHosts, setConfigHosts] = useState<readonly string[]>([])
  const [query, setQuery] = useState('')
  // The row whose removal waits for a confirmation, and the row whose name is being edited.
  const [removing, setRemoving] = useState<string>()
  const [renaming, setRenaming] = useState<{ readonly id: string; readonly label: string }>()
  const [editing, setEditing] = useState<DraftForm | undefined>(undefined)
  // A server the client has no key for yet: connecting to it needs the person's confirmation.
  const [untrusted, setUntrusted] = useState<{
    readonly hostKey: SshHostKey
    readonly subject: { readonly profileId: string; readonly connect: boolean } | SshDraftConnection
  }>()
  const [busy, setBusy] = useState(false)
  const [importing, setImporting] = useState(false)
  const [testingId, setTestingId] = useState<string | undefined>(undefined)
  const generation = useRef(0)
  // The connection being opened, shown with its step until it ends or the person cancels it.
  const [connecting, setConnecting] = useState<Pick<SshProfileItem, 'id' | 'name' | 'setup'>>()
  const attempt = useRef<AbortController>(undefined)
  // The running connection test, which the person can stop.
  const testing = useRef<AbortController>(undefined)
  const [probingDraft, setProbingDraft] = useState(false)
  const [browseResult, setBrowseResult] = useState<SshBrowseDirectoriesResult | undefined>(undefined)
  const [browsingDirs, setBrowsingDirs] = useState(false)
  const [testResults, setTestResults] = useState<Readonly<Record<string, { readonly ok: boolean; readonly text: string }>>>({})
  const [feedback, setFeedback] = useState<string | undefined>(undefined)
  const [failure, setFailure] = useState<SshFailure | undefined>(undefined)
  const [loadFailed, setLoadFailed] = useState(false)

  const tRef = useRef(t)
  tRef.current = t

  const refresh = useCallback(async () => {
    if (sshProfiles === undefined) return
    setBusy(true)
    try {
      const items = await sshProfiles.list()
      setProfiles(items)
      setConfigHosts(await sshProfiles.configHosts?.() ?? [])
      setLoadFailed(false)
    } catch (_listFailed) {
      setLoadFailed(true)
    } finally {
      setBusy(false)
    }
  }, [sshProfiles])

  useEffect(() => {
    if (!open) return
    setFeedback(undefined)
    setFailure(undefined)
    setEditing(startAdding === true ? EMPTY_DRAFT : undefined)
    setUntrusted(undefined)
    setBrowseResult(undefined)
    setQuery('')
    setRemoving(undefined)
    setRenaming(undefined)
    void refresh()
    return () => {
      generation.current++
      testing.current?.abort()
    }
  }, [open, refresh, startAdding])

  const startEditing = (draft: DraftForm): void => {
    setEditing(draft)
    setUntrusted(undefined)
    setBrowseResult(undefined)
    setFeedback(undefined)
    setFailure(undefined)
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

  /** Fields of the form as input, or a message when a needed one is empty. A connection needs only the host. */
  const buildProfileInput = (typed: DraftForm, need: 'profile' | 'host' = 'profile'): SshProfileInput | undefined => {
    const draft = readAddress(typed)
    setFailure(undefined)
    const invalid = (field: SshField, key: EnvironmentViewKey): undefined => {
      setFailure({ field, text: t(key) })
      return undefined
    }
    const host = draft.host.trim()
    const name = draft.name.trim() || host
    const username = draft.username.trim()
    if (host === '' || (need === 'profile' && username === '' && draft.authMethod !== 'ssh-config')) {
      invalid('host', 'ssh.validationRequired'); return
    }
    const port = Number(draft.port.trim())
    if (!/^\d+$/u.test(draft.port.trim()) || port < 1 || port > 65535) {
      invalid('port', 'ssh.badPort'); return
    }
    if (draft.workspace.trim() !== '' && !draft.workspace.trim().startsWith('/')) {
      invalid('workspace', 'ssh.badWorkspace'); return
    }
    if (draft.authMethod === 'password' && !draft.hasSecret && draft.secret === '') {
      invalid('secret', 'ssh.passwordRequired'); return
    }
    // An emptied field of a saved profile is sent as `null`, so the Host removes its value.
    const optional = (field: string): string | null | undefined =>
      field.trim() !== '' ? field.trim() : draft.id === undefined ? undefined : null
    const identityFile = optional(draft.identityFile)
    const proxyJump = optional(draft.proxyJump)
    const workspace = optional(draft.workspace)
    return {
      ...(draft.id === undefined ? {} : { id: draft.id }),
      name,
      host,
      port,
      username,
      authMethod: draft.authMethod,
      // Without a new secret, `remember` still moves the saved one into or out of the vault.
      ...(draft.secret.length > 0 ? { secret: draft.secret, remember: draft.remember }
        : draft.id !== undefined && draft.hasSecret ? { remember: draft.remember } : {}),
      ...(identityFile === undefined ? {} : { identityFile }),
      ...(proxyJump === undefined ? {} : { proxyJump }),
      ...(workspace === undefined ? {} : { workspace }),
      forwardAgent: draft.forwardAgent,
      strictHostKeyChecking: draft.strictHostKeyChecking,
    }
  }

  /** Show a failed connection; a sign-in failure reopens the form so that the secret can be typed again. */
  const showFailure = (result: Pick<SshProfileTestResult, 'problem' | 'error'>, profile: SshProfileItem | undefined): void => {
    const shown = sshFailureOf(t, result, profile?.authMethod)
    if (profile !== undefined && shown.field !== undefined && shown.field !== 'host' && shown.field !== 'port') {
      setEditing(toDraft(profile))
    }
    setFailure(shown)
  }

  const connectProfile = async (profileId: string, saved?: SshProfileItem, trustFingerprint?: string): Promise<void> => {
    if (onConnectProfile === undefined || sshProfiles === undefined) return
    const profile = saved ?? profiles.find(item => item.id === profileId)
    setBusy(true)
    setFeedback(undefined)
    setFailure(undefined)
    const controller = new AbortController()
    attempt.current = controller
    const name = profile?.name ?? profileId
    setConnecting({ id: profileId, name })
    const watch = setInterval(() => {
      void sshProfiles.list(controller.signal).then((items) => {
        const setup = items.find(item => item.id === profileId)?.setup
        if (attempt.current === controller) setConnecting({ id: profileId, name, setup })
      }, (_listFailed: unknown) => { /* The next tick asks again; the connection itself reports its failure. */ })
    }, SETUP_POLL_MS)
    try {
      const current = generation.current
      const verification = await (trustFingerprint === undefined
        ? sshProfiles.test(profileId, controller.signal) : sshProfiles.test(profileId, controller.signal, trustFingerprint))
      if (generation.current !== current || controller.signal.aborted) return
      if (!verification.ok) {
        if (verification.hostKey !== undefined) {
          setUntrusted({ hostKey: verification.hostKey, subject: { profileId, connect: true } })
        } else showFailure(verification, profile)
        return
      }
      await onConnectProfile(profileId)
      if (generation.current === current && attempt.current === controller) onClose()
    } catch (connectFailed) {
      // A cancelled connection ends with a failure nobody needs to read.
      if (controller.signal.aborted) return
      if (connectFailed instanceof SshConnectError) showFailure(connectFailed, profile)
      else setFeedback(connectFailed instanceof Error ? connectFailed.message : t('ssh.testFailed'))
    } finally {
      clearInterval(watch)
      if (attempt.current === controller) {
        setConnecting(undefined)
        setBusy(false)
      }
    }
  }

  const cancelConnecting = (): void => {
    if (connecting === undefined) return
    attempt.current?.abort()
    attempt.current = undefined
    const { id } = connecting
    setConnecting(undefined)
    setBusy(false)
    void sshProfiles?.cancelConnect?.(id).catch((error: unknown) => {
      setFeedback(error instanceof Error ? error.message : t('ssh.testFailed'))
    })
  }

  /** Accept the shown key. OpenSSH stores it only if the server presents that fingerprint again. */
  const trustHost = async (): Promise<void> => {
    if (sshProfiles === undefined || untrusted === undefined) return
    const { hostKey, subject } = untrusted
    setUntrusted(undefined)
    if ('profileId' in subject) {
      if (subject.connect) await connectProfile(subject.profileId, undefined, hostKey.fingerprint)
      else await handleTest(subject.profileId, hostKey.fingerprint)
    } else await runDraftTest({ ...subject, trustFingerprint: hostKey.fingerprint })
  }

  const handleSave = async (andConnect = false): Promise<void> => {
    if (sshProfiles === undefined || editing === undefined || busy) return
    const input = buildProfileInput(editing)
    if (input === undefined) return
    setBusy(true)
    setFeedback(undefined)
    try {
      const current = generation.current
      const saved = await sshProfiles.save(input)
      if (generation.current !== current) return
      setEditing(undefined)
      await refresh()
      onChanged?.()
      if (andConnect && generation.current === current) await connectProfile(saved.id, saved)
    } catch (error) {
      if (error instanceof SshNameError) {
        setFeedback(error.reason === 'same-host' ? t('ssh.sameHost', { name: error.subject })
          : error.reason === 'code-host' ? t('ssh.codeHost', { host: error.subject })
            : t(error.reason === 'taken' ? 'ssh.nameTaken' : 'ssh.nameRule'))
      }
      else setFeedback(error instanceof Error ? error.message : t('ssh.saveFailed'))
    } finally {
      setBusy(false)
    }
  }

  /**
   * What a test or a folder listing connects to: the saved profile while the form shows its connection, otherwise the
   * fields on screen. Neither saves the form, so a cancelled edit leaves the profile as it was. Only the saved profile
   * carries a secret that was not stored.
   */
  const subjectOf = (draft: DraftForm, input: SshProfileInput): { readonly profileId: string } | SshDraftConnection => {
    const saved = profiles.find(profile => profile.id === draft.id)
    // Name, folder and "remember" change nothing about how the host is reached.
    if (saved !== undefined && JSON.stringify({ ...toDraft(saved), name: draft.name, workspace: draft.workspace,
      remember: draft.remember }) === JSON.stringify(draft)) return { profileId: saved.id }
    return {
      host: input.host,
      port: input.port,
      username: input.username,
      ...(input.identityFile ? { identityFile: input.identityFile } : {}),
      ...(input.proxyJump ? { proxyJump: input.proxyJump } : {}),
      forwardAgent: draft.forwardAgent,
      strictHostKeyChecking: draft.strictHostKeyChecking,
      authMethod: draft.authMethod,
      ...(input.secret !== undefined
        ? { secret: input.secret }
        : !draft.hasSecret || saved === undefined ? {} : { secretOf: saved.id }),
    }
  }

  const runDraftTest = async (subject: { readonly profileId: string } | SshDraftConnection): Promise<void> => {
    if (sshProfiles === undefined || probingDraft) return
    const current = generation.current
    setProbingDraft(true)
    setFeedback(undefined)
    setFailure(undefined)
    const controller = new AbortController()
    testing.current = controller
    try {
      const outcome = await ('profileId' in subject
        ? sshProfiles.test(subject.profileId, controller.signal) : sshProfiles.testDraft(subject, controller.signal))
      if (generation.current !== current || controller.signal.aborted) return
      if (outcome.hostKey !== undefined) {
        setUntrusted({ hostKey: outcome.hostKey,
          subject: 'profileId' in subject ? { profileId: subject.profileId, connect: false } : subject })
      } else if (outcome.ok) {
        setFeedback(testOkText(t, outcome))
      } else setFailure(sshFailureOf(t, outcome, editing?.authMethod))
    } catch (_probeFailed) {
      // A stopped test ends with a failure nobody needs to read.
      if (generation.current !== current || controller.signal.aborted) return
      setFeedback(t('ssh.testFailed'))
    } finally {
      setProbingDraft(false)
    }
  }

  const handleProbeDraft = async (): Promise<void> => {
    if (sshProfiles === undefined || editing === undefined) return
    const input = buildProfileInput(editing)
    if (input !== undefined) await runDraftTest(subjectOf(readAddress(editing), input))
  }

  const handleBrowseDirectories = async (path?: string): Promise<void> => {
    if (sshProfiles === undefined || editing === undefined || browsingDirs) return
    if (sshProfiles.browseDirectories === undefined) {
      setFeedback(t('ssh.browseUnavailable'))
      return
    }
    const input = buildProfileInput(editing, 'host')
    if (input === undefined) return
    setBrowsingDirs(true)
    setFeedback(undefined)
    try {
      const result = await sshProfiles.browseDirectories({
        ...subjectOf(readAddress(editing), input),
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
      setRemoving(undefined)
      await refresh()
      onChanged?.()
    } catch (deleteFailed) {
      setFeedback(t(deleteFailed instanceof SshInUseError ? 'ssh.inUse' : 'ssh.deleteFailed'))
    } finally {
      setBusy(false)
    }
  }

  const handleRename = async (): Promise<void> => {
    if (sshProfiles?.rename === undefined || renaming === undefined || busy) return
    setFeedback(undefined)
    try {
      await sshProfiles.rename(renaming.id, renaming.label)
      setRenaming(undefined)
      await refresh()
      onChanged?.()
    } catch (_renameFailed) {
      setFeedback(t('ssh.renameFailed'))
    }
  }

  const handleRestore = async (id: string): Promise<void> => {
    if (sshProfiles?.restore === undefined || busy) return
    try {
      await sshProfiles.restore(id)
      await refresh()
      onChanged?.()
    } catch (_restoreFailed) {
      setFeedback(t('ssh.loadFailed'))
    }
  }

  const handleTest = async (id: string, trustFingerprint?: string): Promise<void> => {
    if (sshProfiles === undefined || testingId !== undefined) return
    setTestingId(id)
    const controller = new AbortController()
    testing.current = controller
    try {
      const outcome = await (trustFingerprint === undefined
        ? sshProfiles.test(id, controller.signal) : sshProfiles.test(id, controller.signal, trustFingerprint))
      if (controller.signal.aborted) return
      if (outcome.hostKey !== undefined) setUntrusted({ hostKey: outcome.hostKey, subject: { profileId: id, connect: false } })
      setTestResults(prev => ({
        ...prev,
        [id]: {
          ok: outcome.ok,
          text: outcome.ok
            ? testOkText(t, outcome)
            : sshFailureOf(t, outcome, profiles.find(item => item.id === id)?.authMethod).text,
        },
      }))
    } catch (_testFailed) {
      if (controller.signal.aborted) return
      setTestResults(prev => ({ ...prev, [id]: { ok: false, text: t('ssh.testFailed') } }))
    } finally {
      setTestingId(undefined)
    }
  }

  const updateDraft = (patch: Partial<DraftForm>): void => {
    setFeedback(undefined)
    setFailure(undefined)
    setUntrusted(undefined)
    if (patch.workspace === undefined) {
      setBrowseResult(undefined)
    }
    const changedEndpoint = patch.host !== undefined || patch.port !== undefined
      || patch.username !== undefined || patch.authMethod !== undefined
      // A passphrase belongs to its key file.
      || patch.identityFile !== undefined
    setEditing(prev => prev === undefined ? undefined : {
      ...prev, ...patch, ...(changedEndpoint ? { hasSecret: false, secret: '' } : {}),
    })
  }

  const completed = editing === undefined ? undefined : readAddress(editing)
  const credentialsReady = completed !== undefined
    && completed.host.trim() !== ''
    && (completed.authMethod === 'ssh-config' || completed.username.trim() !== '')

  const errorUnder = (field: SshField): ReactNode => failure?.field === field
    ? <span className={css.sshFieldError} role="alert">{failure.text}</span>
    : null

  const chooseAuth = (value: SshAuthMethod): void => {
    updateDraft({ authMethod: value, secret: '', hasSecret: false,
      ...(value === 'password' || value === 'agent' ? { identityFile: '' } : {}) })
  }

  const shown = profiles.filter(profile => profile.hidden !== true)
  const removed = profiles.filter(profile => profile.hidden === true)
  const unsaved = configHosts.filter(name => !profiles.some(profile => profile.name === name))
  const needle = query.trim().toLowerCase()
  const matches = (...values: readonly (string | undefined)[]): boolean =>
    needle === '' || values.some(value => value?.toLowerCase().includes(needle) === true)
  const listed = shown.length + unsaved.length + removed.length

  const rowName = (id: string, name: string): ReactNode => renaming?.id === id
    ? <span className={css.sshFormActions}>
      <Input autoFocus aria-label={t('ssh.renameLabel', { name })} value={renaming.label}
        onChange={(event) => { setRenaming({ id, label: event.target.value }) }}
        onKeyDown={(event) => { if (event.key === 'Enter' && !isComposingKey(event)) void handleRename() }} />
      <Button size="sm" variant="primary" disabled={busy} onClick={() => { void handleRename() }}>{t('ssh.save')}</Button>
      <Button size="sm" variant="ghost" onClick={() => { setRenaming(undefined) }}>{t('ssh.cancel')}</Button>
    </span>
    : <span className={css.sshRowName}>{name}</span>

  const removal = (id: string, name: string, fromConfig: boolean): ReactNode => removing === id
    ? <>
      <span role="alert">{t(fromConfig ? 'ssh.removeConfigAsk' : 'ssh.removeAsk', { name })}</span>
      <Button size="sm" variant="primary" disabled={busy} data-ssh-remove-yes=""
        onClick={() => { void handleDelete(id) }}>{t('ssh.removeYes')}</Button>
      <Button size="sm" variant="ghost" onClick={() => { setRemoving(undefined) }}>{t('ssh.cancel')}</Button>
    </>
    : <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setRemoving(id) }}>{t('ssh.delete')}</Button>

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t(editing === undefined ? 'ssh.modalTitle' : editing.id === undefined ? 'ssh.addTitle' : 'ssh.editTitle')}
      closeLabel={t('ssh.close')}
      footer={
        <div className={css.sshModalFooter}>
          {sshProfiles !== undefined && editing !== undefined ? (
            <>
              <Button size="sm" variant="outline" disabled={busy || probingDraft || !credentialsReady}
                onClick={() => { void handleProbeDraft() }}>
                {t(probingDraft ? 'ssh.testing' : 'ssh.test')}
              </Button>
              {probingDraft && (
                <Button size="sm" variant="ghost" data-ssh-stop-test="" onClick={() => { testing.current?.abort() }}>
                  {t('ssh.stopTest')}
                </Button>
              )}
              <span className={css.sshFooterSpace} />
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => { testing.current?.abort(); setEditing(undefined) }}>{t('ssh.cancel')}</Button>
              <Button size="sm" variant={onConnectProfile === undefined ? 'primary' : 'outline'} disabled={busy || probingDraft}
                onClick={() => { void handleSave(false) }}>
                {t('ssh.save')}
              </Button>
              {onConnectProfile !== undefined && (
                <Button size="sm" variant="primary" disabled={busy || probingDraft} data-ssh-save-connect=""
                  onClick={() => { void handleSave(true) }}>
                  {t('ssh.saveAndConnect')}
                </Button>
              )}
            </>
          ) : (
            <>
              {sshProfiles !== undefined && (
                <>
                  <Button size="sm" variant="outline" disabled={importing || busy} onClick={() => { void handleImport() }}>
                    {t(importing ? 'ssh.importing' : 'ssh.importConfig')}
                  </Button>
                  {(listed > 0 || loadFailed) && (
                    <Button size="sm" variant="primary" disabled={busy} onClick={() => { startEditing(EMPTY_DRAFT) }}>
                      {t('ssh.addNew')}
                    </Button>
                  )}
                </>
              )}
              <Button size="sm" variant="ghost" onClick={onClose}>{t('ssh.close')}</Button>
            </>
          )}
        </div>
      }
    >
      <div className={css.sshModalBody} data-ssh-profile-modal="">
        {connecting !== undefined && <SshHostStatus
          target={{ label: connecting.name, setup: connecting.setup ?? { stage: 'connect' } }}
          t={t} className={css.sshProgress} onCancel={cancelConnecting} />}
        {feedback !== undefined && <p className={css.sshFeedback} role="status">{feedback}</p>}
        {failure !== undefined && (editing === undefined || failure.field === undefined)
          && <p className={css.sshFieldError} role="alert">{failure.text}</p>}
        {untrusted !== undefined && <div className={css.sshHostKey} role="group" aria-label={t('ssh.hostKey.title')}>
          <p>{t('ssh.hostKey.body', { host: untrusted.hostKey.host })}</p>
          <code>{`${untrusted.hostKey.keyType} ${untrusted.hostKey.fingerprint}`}</code>
          <div className={css.sshFormActions}>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setUntrusted(undefined) }}>{t('ssh.cancel')}</Button>
            <Button size="sm" variant="primary" disabled={busy || probingDraft} onClick={() => { void trustHost() }}>{t('ssh.trust')}</Button>
          </div>
        </div>}
        {loadFailed && profiles.length > 0 && <p className={css.sshFeedback} role="status">{t('ssh.loadFailed')}</p>}
        {sshProfiles === undefined ? (
          <EmptyState compact illustration="computer" title={t('ssh.unavailableTitle')} body={t('ssh.unavailable')} />
        ) : editing !== undefined ? (
          <fieldset className={css.sshForm} disabled={busy || probingDraft || browsingDirs}
            onKeyDown={(event) => {
              // Enter in a text field connects; buttons and choices keep their own Enter.
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement)
                || event.target.type === 'checkbox') return
              event.preventDefault()
              void handleSave(onConnectProfile !== undefined)
            }}>
            <div className={css.sshHostRow}>
              <div className={css.sshField}>
                <label className={css.sshField}>
                  <span>{t('ssh.field.host')}</span>
                  <Input value={editing.host} placeholder={t('ssh.field.hostHint')}
                    onChange={(e) => { updateDraft({ host: e.target.value }) }}
                    onBlur={() => { if (completed !== undefined && completed !== editing) updateDraft(completed) }} />
                </label>
                {errorUnder('host')}
              </div>
              <div className={css.sshField}>
                <label className={css.sshField}>
                  <span>{t('ssh.field.port')}</span>
                  <Input value={editing.port} onChange={(e) => { updateDraft({ port: e.target.value }) }} />
                </label>
                {errorUnder('port')}
              </div>
            </div>
            <label className={css.sshField}>
              <span>{t('ssh.field.username')}</span>
              <Input value={editing.username} onChange={(e) => { updateDraft({ username: e.target.value }) }} />
            </label>
            <div className={css.sshField}>
              <span>{t('ssh.field.authMethod')}</span>
              <SegmentedControl<SshAuthMethod>
                id="ssh-auth"
                label={t('ssh.field.authMethod')}
                value={editing.authMethod}
                options={[
                  { value: 'ssh-config', label: t('ssh.auth.config') },
                  { value: 'password', label: t('ssh.auth.password') },
                  { value: 'key', label: t('ssh.auth.key') },
                  ...(editing.authMethod === 'agent' ? [{ value: 'agent' as const, label: t('ssh.auth.agent') }] : []),
                ]}
                onChange={chooseAuth}
              />
            </div>
            <div id={`ssh-auth-${editing.authMethod}-panel`} role="tabpanel" aria-labelledby={`ssh-auth-${editing.authMethod}`}
              className={css.sshForm}>
              {editing.authMethod === 'key' && (
                <>
                  <label className={css.sshField}>
                    <span>{t('ssh.field.identityFile')}</span>
                    <Input value={editing.identityFile} onChange={(e) => { updateDraft({ identityFile: e.target.value }) }} />
                  </label>
                  {errorUnder('identityFile')}
                </>
              )}
              {(editing.authMethod === 'key' || editing.authMethod === 'password') && (
                <>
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
                  {errorUnder('secret')}
                  <Checkbox checked={editing.remember} label={t('ssh.field.remember')}
                    onChange={(remember) => { updateDraft({ remember }) }} />
                </>
              )}
            </div>
            <label className={css.sshField}>
              <span>{t('ssh.field.proxyJump')}</span>
              <Input value={editing.proxyJump} onChange={(e) => { updateDraft({ proxyJump: e.target.value }) }} />
            </label>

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
              {errorUnder('workspace')}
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
                          <FolderUp size={14} aria-hidden="true" />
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
                            <Folder size={14} aria-hidden="true" />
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
              <span>{t('ssh.field.name')}</span>
              <Input value={editing.name} onChange={(e) => { updateDraft({ name: e.target.value }) }} />
            </label>
          </fieldset>
        ) : loadFailed && profiles.length === 0 ? (
          <ErrorState
            compact illustration="computer" title={t('ssh.loadFailedTitle')} desc={t('ssh.loadFailed')} retryLabel={t('ssh.retry')}
            onRetry={() => { void refresh() }}
          />
        ) : listed === 0 ? (
          <EmptyState
            compact illustration="computer" title={t('ssh.empty')} body={t('ssh.emptyBody')}
            action={<Button size="sm" variant="primary" disabled={busy} onClick={() => { startEditing(EMPTY_DRAFT) }}>{t('ssh.addNew')}</Button>}
          />
        ) : (
          <>
            {listed > 8 && <Input type="search" aria-label={t('ssh.search')} placeholder={t('ssh.search')} value={query}
              onChange={(event) => { setQuery(event.target.value) }} />}
            {needle !== '' && ![...profiles].some(profile => matches(profile.label, profile.name, profile.host))
            && !unsaved.some(name => matches(name)) && <p className={css.sshEmpty}>{t('ssh.noMatch')}</p>}
            <ul className={css.sshList}>
              {shown.filter(profile => matches(profile.label, profile.name, profile.host)).map(profile => (
                <li key={profile.id} className={css.sshRow} data-ssh-profile={profile.id}>
                  <div className={css.sshRowInfo}>
                    {rowName(profile.id, profile.label ?? profile.name)}
                    <span className={css.sshRowEndpoint}>
                      {`${profile.username === '' ? '' : profile.username + '@'}${profile.host}:${profile.port}`}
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
                        onClick={() => { void connectProfile(profile.id) }}
                      >
                        {t('ssh.connect')}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy || testingId !== undefined}
                      onClick={() => { void handleTest(profile.id) }}
                    >
                      {t(testingId === profile.id ? 'ssh.testing' : 'ssh.test')}
                    </Button>
                    {testingId === profile.id && (
                      <Button size="sm" variant="ghost" data-ssh-stop-test="" onClick={() => { testing.current?.abort() }}>
                        {t('ssh.stopTest')}
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => { startEditing(toDraft(profile)) }}>
                      {t('ssh.edit')}
                    </Button>
                    {sshProfiles.rename !== undefined && (
                      <Button size="sm" variant="ghost" disabled={busy}
                        onClick={() => { setRenaming({ id: profile.id, label: profile.label ?? profile.name }) }}>
                        {t('ssh.rename')}
                      </Button>
                    )}
                    {removal(profile.id, profile.label ?? profile.name, unsaved.includes(profile.name))}
                  </div>
                </li>
              ))}
              {unsaved.filter(name => matches(name)).map(name => (
                <li key={`config:${name}`} className={css.sshRow} data-ssh-config-host={name}>
                  <div className={css.sshRowInfo}>
                    {rowName(name, name)}
                    <span className={css.sshRowEndpoint}>{t('ssh.fromConfig')}</span>
                  </div>
                  <div className={css.sshRowActions}>
                    {sshProfiles.rename !== undefined && (
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setRenaming({ id: name, label: name }) }}>
                        {t('ssh.rename')}
                      </Button>
                    )}
                    {removal(name, name, true)}
                  </div>
                </li>
              ))}
            </ul>
            {removed.length > 0 && <>
              <p className={css.sshFeedback}>{t('ssh.removed')}</p>
              <ul className={css.sshList}>
                {removed.filter(profile => matches(profile.label, profile.name, profile.host)).map(profile => (
                  <li key={profile.id} className={css.sshRow} data-ssh-removed={profile.name}>
                    <div className={css.sshRowInfo}><span className={css.sshRowName}>{profile.label ?? profile.name}</span></div>
                    <div className={css.sshRowActions}>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void handleRestore(profile.id) }}>
                        {t('ssh.showAgain')}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </>}
          </>
        )}
      </div>
    </Modal>
  )
}
