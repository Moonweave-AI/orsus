/**
 * In-place automated live-sync guide banner rendered above `LiveViews` on connected WeChat and QQ pages.
 * Automatically starts the silent QQ bridge when stock QQ is not running, silently polls while waiting for
 * macOS Full Disk Access or QQ bridge login, and triggers a `LiveViews` refresh the instant live sync activates.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { CircleCheck, RefreshCw } from 'lucide-react'
import { Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import { callRemote } from '../app-views/live-remote.ts'
import type { CustomizeT } from '../locales.ts'
import type { AppsCommands } from './source.ts'
import css from './directory.module.css'

/** Props of {@link LiveSyncGuide}. */
export interface LiveSyncGuideProps {
  readonly t: CustomizeT
  readonly appId: 'wechat' | 'qq'
  readonly connection: ConnectionView
  readonly commands: AppsCommands
  /** Invoked when live sync transitions from an actionable state into an active real-time state. */
  readonly onSynced: () => void
}

interface LiveSyncSnapshot {
  readonly liveSync: string
  readonly platform?: string | undefined
  readonly hostAppName?: string | undefined
  readonly hostAppPath?: string | undefined
  readonly stockQqRunning?: boolean | undefined
}

const ACTIONABLE_STATES = new Set([
  'stock-qq-conflict',
  'bridge-ready-to-start',
  'bridge-waiting-login',
  'onebot-needed',
  'waiting-notifications',
  'reader-starting',
  'desktop-preview',
])

const ACTIVE_STATES = new Set(['active', 'active-bridge', 'active-onebot', 'active-qqauto'])
const POLL_INTERVAL_MS = 3000

/**
 * Distinguish an idle notification subscription from a source with real previews.
 * @param data - local account status returned by the host.
 * @returns the status notice, if a complete local reader is unavailable.
 */
export function desktopReadNotice(data: unknown):
  'liveSync.waitingNotifications' | 'liveSync.desktopPreview' | 'liveSync.readerStarting' | 'liveSync.historyOnly' | undefined {
  const snapshot = parseSnapshot(data)
  const status = snapshot?.liveSync
  if (status === 'reader-starting') return 'liveSync.readerStarting'
  if (status === 'history-only' && snapshot?.platform === 'win32') return 'liveSync.historyOnly'
  if (status === 'waiting-notifications') return 'liveSync.waitingNotifications'
  if (status === 'desktop-preview') return 'liveSync.desktopPreview'
  return undefined
}

function parseSnapshot(data: unknown): LiveSyncSnapshot | undefined {
  const raw: unknown = Array.isArray(data) ? (data as readonly unknown[])[0] : data
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const rec = raw as Readonly<Record<string, unknown>>
  const liveSync = typeof rec['liveSync'] === 'string' ? rec['liveSync'] : ''
  if (liveSync === '') return undefined
  const platform = typeof rec['platform'] === 'string' && rec['platform'] !== '' ? rec['platform'] : undefined
  const hostAppName = typeof rec['hostAppName'] === 'string' && rec['hostAppName'] !== '' ? rec['hostAppName'] : undefined
  const hostAppPath = typeof rec['hostAppPath'] === 'string' && rec['hostAppPath'] !== '' ? rec['hostAppPath'] : undefined
  const stockQqRunning = typeof rec['stockQqRunning'] === 'boolean' ? rec['stockQqRunning'] : undefined
  return {
    liveSync,
    ...(platform === undefined ? {} : { platform }),
    ...(hostAppName === undefined ? {} : { hostAppName }),
    ...(hostAppPath === undefined ? {} : { hostAppPath }),
    ...(stockQqRunning === undefined ? {} : { stockQqRunning }),
  }
}

/**
 * Render an automatic, non-intrusive live-sync status and one-click guidance card for connected WeChat / QQ accounts.
 * @param props - localized translator, app id (`wechat` or `qq`), active connection, integration commands, and sync hook.
 * @returns guided status card when action is needed or just activated; `null` when already live or non-local.
 */
export function LiveSyncGuide({ t, appId, connection, commands, onSynced }: LiveSyncGuideProps): ReactNode {
  const [snap, setSnap] = useState<LiveSyncSnapshot | undefined>(undefined)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [justActivated, setJustActivated] = useState(false)
  const [autoStartSettled, setAutoStartSettled] = useState(false)
  const hadActionableRef = useRef(false)
  const autoStartTriedRef = useRef(false)
  const commandsRef = useRef(commands)
  commandsRef.current = commands
  const onSyncedRef = useRef(onSynced)
  onSyncedRef.current = onSynced

  const applySnapshot = useCallback((next: LiveSyncSnapshot | undefined): void => {
    if (next === undefined) return
    setSnap(next)
    if (ACTIONABLE_STATES.has(next.liveSync)) {
      hadActionableRef.current = true
      setJustActivated(false)
    } else if (ACTIVE_STATES.has(next.liveSync) && hadActionableRef.current) {
      hadActionableRef.current = false
      setJustActivated(true)
      onSyncedRef.current()
    }
  }, [])

  const refreshStatus = useCallback(async (): Promise<void> => {
    const res = await commandsRef.current.read(connection.id, 'account.get', {})
    if (!res.ok) return
    applySnapshot(parseSnapshot(res.value.data))
  }, [applySnapshot, connection.id])

  const runLiveAction = useCallback(async (action: string): Promise<void> => {
    const prepareFn = commandsRef.current.live.prepare
    const runFn = commandsRef.current.live.run
    if (prepareFn === undefined || runFn === undefined) return
    setBusyAction(action)
    const controller = new AbortController()
    try {
      const prepared = await callRemote(() => prepareFn({
        id: connection.id,
        operation: 'live.sync',
        input: { action },
      }, controller.signal))
      if (!prepared.ok) {
        await refreshStatus()
        return
      }
      const outcome = await callRemote(() => runFn({
        id: connection.id,
        operation: 'live.sync',
        input: { action },
        digest: prepared.value.digest,
      }, controller.signal))
      if (outcome.ok) applySnapshot(parseSnapshot(outcome.value.data))
      else await refreshStatus()
    } finally {
      setBusyAction(null)
    }
  }, [applySnapshot, connection.id, refreshStatus])

  // Initial status fetch when connection changes.
  useEffect(() => {
    hadActionableRef.current = false
    autoStartTriedRef.current = false
    setAutoStartSettled(false)
    setJustActivated(false)
    if (appId !== 'qq' || connection.status !== 'ready') return
    void refreshStatus()
  }, [appId, connection.id, connection.status, refreshStatus])

  // Automatically start the silent QQ bridge in the background when stock QQ is not running (at most once per connection).
  useEffect(() => {
    if (appId !== 'qq' || snap?.liveSync !== 'bridge-ready-to-start' || autoStartTriedRef.current) return
    autoStartTriedRef.current = true
    void runLiveAction('start-qq-bridge').finally(() => { setAutoStartSettled(true) })
  }, [appId, runLiveAction, snap?.liveSync])

  // Refresh local reader status while this page is visible. The host owns background message reads.
  // Stop polling once a QQ auto-start attempt has settled or failed without advancing state.
  useEffect(() => {
    if (appId !== 'qq' || connection.status !== 'ready' || snap === undefined) return
    if (!ACTIONABLE_STATES.has(snap.liveSync) && !desktopReadNotice(snap)) return
    if (snap.liveSync === 'bridge-ready-to-start' && autoStartSettled) return
    let active = true
    let inflight = false
    const probe = (): void => {
      if (!active || inflight || document.visibilityState === 'hidden') return
      inflight = true
      void refreshStatus().finally(() => { inflight = false })
    }
    const timer = setInterval(probe, POLL_INTERVAL_MS)
    const onFocus = (): void => { probe() }
    const onVisible = (): void => { if (document.visibilityState === 'visible') probe() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      active = false
      clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [appId, autoStartSettled, connection.status, refreshStatus, snap])

  if (appId !== 'qq') return null

  const desktopNotice = desktopReadNotice(snap)
  if (desktopNotice) {
    return <div className={css.notice} role="status" data-live-sync={snap?.liveSync}>{t(desktopNotice)}</div>
  }

  if (justActivated) {
    return (
      <div className={css.notice} data-tone="success" role="status">
        <CircleCheck size={16} aria-hidden="true" />
        <span>{t('liveSync.nowActive')}</span>
      </div>
    )
  }

  if (snap === undefined || !ACTIONABLE_STATES.has(snap.liveSync)) return null

  const busy = busyAction !== null
  const recheckBtn = (variant: 'ghost' | 'secondary' = 'ghost'): ReactNode => (
    <Button
      size="xs"
      variant={variant}
      icon={<RefreshCw size={12} />}
      loading={busyAction === 'resync'}
      disabled={busy}
      onClick={() => { void runLiveAction('resync') }}
    >
      {t('liveSync.recheck')}
    </Button>
  )

  if (snap.liveSync === 'stock-qq-conflict') {
    return (
      <div className={css.guidedBox} role="status" data-live-sync="stock-qq-conflict">
        <span className={css.lineName}>{t('liveSync.qqConflictTitle')}</span>
        <span className={css.help}>{t('liveSync.qqConflictBody')}</span>
        <div className={css.guidedActions}>
          <Button
            size="xs"
            variant="primary"
            loading={busyAction === 'switch-qq-bridge'}
            disabled={busy}
            onClick={() => { void runLiveAction('switch-qq-bridge') }}
          >
            {busyAction === 'switch-qq-bridge' ? t('liveSync.qqSwitching') : t('liveSync.qqSwitchAction')}
          </Button>
          {recheckBtn('ghost')}
        </div>
      </div>
    )
  }

  if (snap.liveSync === 'bridge-ready-to-start') {
    return (
      <div className={css.guidedBox} role="status" data-live-sync="bridge-ready-to-start">
        <span className={css.lineText}>{t('liveSync.qqAutoStarting')}</span>
        {autoStartSettled && <div className={css.guidedActions}>{recheckBtn('secondary')}</div>}
      </div>
    )
  }

  if (snap.liveSync === 'bridge-waiting-login') {
    return (
      <div className={css.guidedBox} role="status" data-live-sync="bridge-waiting-login">
        <span className={css.lineName}>{t('liveSync.qqLoginTitle')}</span>
        <span className={css.help}>{t('liveSync.qqLoginBody')}</span>
        <div className={css.guidedActions}>
          <Button
            size="xs"
            variant="primary"
            loading={busyAction === 'focus-qq-login'}
            disabled={busy}
            onClick={() => { void runLiveAction('focus-qq-login') }}
          >
            {t('liveSync.qqFocusLogin')}
          </Button>
          {recheckBtn('ghost')}
        </div>
      </div>
    )
  }

  if (snap.liveSync === 'onebot-needed') {
    return (
      <div className={css.guidedBox} role="status" data-live-sync="onebot-needed">
        <span className={css.lineName}>{t('liveSync.qqOnebotNeededTitle')}</span>
        <span className={css.help}>{t('liveSync.qqOnebotNeededBody')}</span>
        <div className={css.guidedActions}>{recheckBtn('secondary')}</div>
      </div>
    )
  }

  return null
}
