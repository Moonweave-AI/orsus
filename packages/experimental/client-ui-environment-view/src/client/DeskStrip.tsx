/**
 * Accessible ARIA `role="tablist"` Desktop Strip (`DK-2`) with `152×95` thumbnails polled every 2 s
 * ONLY while visible and uncollapsed (`0%` hidden/collapsed CPU), desk `⋯` lifecycle menu,
 * and `"+"` Give-a-computer dialog (`DK-3` with `DK-4` runtime check and managed first launch).
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/DeskStrip
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Globe, Laptop, Monitor, Plus, RefreshCw } from 'lucide-react'
import { ActivityGlyph, ErrorBar, Button, Dialog, Input, Select } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  ComputerDockSize,
  DeskItem,
  DeskLifecycleRequest,
  DeskListSnapshot,
  DeskSizePreset,
  DeskThumbnailFrame,
} from '../types.ts'
import { DeskLifecycleMenu } from './DeskLifecycleMenu.tsx'
import { deskTitle } from './desk-title.ts'
import { canCreateComputer, ComputerSetup, deskSizeOptions, RuntimeOptions } from './DeskOptions.tsx'
import type { EnvironmentViewKey } from './locales.ts'
import type { EnvironmentTranslate } from './SshProfileModal.tsx'
import css from './environment-view.module.css'

/** Props of {@link DeskStrip}. */
export interface DeskStripProps {
  /** Current Desktop Strip snapshot from the Host. */
  readonly snapshot: DeskListSnapshot
  /** Currently selected desk identifier. */
  readonly activeDeskId: string
  /** Current dock posture (`'chip'` halts all thumbnail polling immediately). */
  readonly dockSize: ComputerDockSize
  /** The strip also selects the local browser and desktop surfaces. */
  readonly unified?: boolean
  /** An active takeover or sign-in must end before a different desk can receive input. */
  readonly switchingLocked?: boolean
  /** Whether the strip itself is visible in the layout. */
  readonly visible: boolean
  /** Encoded `152×95` thumbnails keyed by desk id. */
  readonly thumbnails: Readonly<Record<string, DeskThumbnailFrame>>
  /** Whether a lifecycle or probe request is currently running. */
  readonly busy: boolean
  /** Optional lifecycle error message to display inline. */
  readonly error?: string | undefined
  /** Clears `error` when the member dismisses the inline error bar. */
  readonly onDismissError?: (() => void) | undefined
  /** Selects a desk tab. */
  readonly onSelectDesk: (deskId: string) => void
  /** Polls thumbnails for the visible desk ids. */
  readonly onPollThumbnails: (deskIds: readonly string[]) => Promise<void>
  /** Dispatches a DK-3 lifecycle action (`start-runtime`, `give`, `wake`, `sleep`, `restart`, `reset`, `remove`). */
  readonly onLifecycleAction: (request: DeskLifecycleRequest) => Promise<boolean>
  /** Forces a live `DK-4` container runtime re-probe. */
  readonly onReprobeRuntime: () => Promise<void>
  /** Localized translator bound to the `environmentView` namespace. */
  readonly t: EnvironmentTranslate
}

/**
 * Words for one computer's run state.
 * @param runState - state reported for the desk.
 * @returns locale key naming the state.
 */
export function deskStateKey(runState: DeskItem['runState']): EnvironmentViewKey {
  switch (runState) {
    case 'working': return 'strip.state.working'
    case 'asking': return 'strip.state.asking'
    case 'paused': return 'strip.state.paused'
    case 'signin': return 'strip.state.signin'
    case 'asleep': return 'strip.state.asleep'
    case 'unavailable': return 'strip.state.unavailable'
    default: return 'strip.state.idle'
  }
}

function DeskPlaceIcon({ place }: { readonly place: DeskItem['place'] }): ReactNode {
  if (place === 'mine') return <Laptop size={12} aria-hidden="true" />
  if (place === 'tab') return <Globe size={12} aria-hidden="true" />
  return <Monitor size={12} aria-hidden="true" />
}

/**
 * Render the accessible `role="tablist"` Desktop Strip with visible-only `152×95` thumbnail polling
 * (`2000 ms` default, `0%` background polling when hidden or collapsed to `'chip'`).
 * @param props - Strip snapshot, active desk, visibility/size posture, thumbnails, callbacks, and translator.
 * @returns Desktop Strip tablist and `"Give a computer"` creation dialog.
 */
export function DeskStrip(props: DeskStripProps): ReactNode {
  const {
    snapshot,
    activeDeskId,
    unified = false,
    switchingLocked = false,
    dockSize,
    visible,
    thumbnails,
    busy,
    error,
    onDismissError,
    onSelectDesk,
    onPollThumbnails,
    onLifecycleAction,
    onReprobeRuntime,
    t,
  } = props

  const [giveOpen, setGiveOpen] = useState(false)
  const [selectedResidentId, setSelectedResidentId] = useState('')
  const [sizePreset, setSizePreset] = useState<DeskSizePreset>(snapshot.newComputer.sizePreset)
  const [registryMirror, setRegistryMirror] = useState(snapshot.newComputer.registryMirror)
  const tabRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const pollRef = useRef(onPollThumbnails)
  pollRef.current = onPollThumbnails

  const deskIdsKey = useMemo(() => snapshot.desks.map(d => d.id).join('\u0000'), [snapshot.desks])
  const deskIds = useMemo(() => snapshot.desks.map(d => d.id), [deskIdsKey])

  useEffect(() => {
    const first = snapshot.agentsWithoutComputer[0]
    if (first !== undefined && !snapshot.agentsWithoutComputer.some(a => a.residentId === selectedResidentId)) {
      setSelectedResidentId(first.residentId)
    }
  }, [snapshot.agentsWithoutComputer, selectedResidentId])

  // Strict visible-only thumbnail polling: 0% CPU and zero timers when collapsed ('chip'), hidden, or document hidden.
  useEffect(() => {
    // The docked strip shows icon-sized tiles; a picture of every computer is taken only where it is large enough to read.
    if (!visible || dockSize === 'chip' || (unified && dockSize === 'docked') || deskIds.length === 0) return undefined
    let timer: ReturnType<typeof setInterval> | undefined
    const intervalMs = Math.max(250, snapshot.thumbnailIntervalMs)

    const isDocumentVisible = (): boolean =>
      typeof document === 'undefined' || document.visibilityState !== 'hidden'

    const stopPolling = (): void => {
      if (timer !== undefined) {
        clearInterval(timer)
        timer = undefined
      }
    }

    const sample = (): void => {
      const visibleIds = deskIds.filter((id) => {
        const tile = tabRefs.current.get(id)
        const list = tile?.closest('[role="tablist"]')
        if (!tile || !list) return false
        const clip = list.getBoundingClientRect()
        const rect = tile.getBoundingClientRect()
        return clip.width === 0 || (rect.right > clip.left && rect.left < clip.right)
      })
      if (visibleIds.length > 0) void pollRef.current(visibleIds)
    }

    const startPolling = (): void => {
      if (!isDocumentVisible() || timer !== undefined) return
      sample()
      timer = setInterval(() => {
        if (!isDocumentVisible()) {
          stopPolling()
          return
        }
        sample()
      }, intervalMs)
    }

    const onVisibilityChange = (): void => {
      if (isDocumentVisible()) startPolling()
      else stopPolling()
    }

    if (isDocumentVisible()) startPolling()
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    return () => {
      stopPolling()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    }
  }, [visible, dockSize, unified, deskIds, snapshot.thumbnailIntervalMs])

  if (!visible || dockSize === 'chip') return null
  const compact = (unified && dockSize === 'docked') || snapshot.desks.every(desk => (thumbnails[desk.id] ?? desk.thumbnail) === undefined)

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const count = snapshot.desks.length
    if (count < 2 || switchingLocked) return
    let targetIndex: number | undefined
    if (event.key === 'ArrowRight') targetIndex = (index + 1) % count
    else if (event.key === 'ArrowLeft') targetIndex = (index - 1 + count) % count
    else if (event.key === 'Home') targetIndex = 0
    else if (event.key === 'End') targetIndex = count - 1
    if (targetIndex === undefined) return
    event.preventDefault()
    const target = snapshot.desks[targetIndex]
    if (target === undefined) return
    onSelectDesk(target.id)
    tabRefs.current.get(target.id)?.focus()
  }

  const runtime = snapshot.containerRuntime
  const localDockerBlocked = !canCreateComputer(runtime)
  const canSubmitGive = !busy
    && snapshot.agentsWithoutComputer.length > 0
    && selectedResidentId !== ''
    && !localDockerBlocked

  const handleGiveSubmit = async (): Promise<void> => {
    if (!canSubmitGive) return
    const ok = await onLifecycleAction({
      action: 'give',
      residentId: selectedResidentId,
      sizePreset,
      source: 'local-docker',
      ...(registryMirror.trim() !== snapshot.newComputer.registryMirror ? { registryMirror: registryMirror.trim() } : {}),
    })
    if (ok) setGiveOpen(false)
  }

  return (
    <div className={css.deskStripShell} data-desk-strip="">
      <div
        className={css.deskStripList}
        data-compact={compact || undefined}
        role="tablist"
        aria-label={t('strip.aria')}
        aria-orientation="horizontal"
      >
        {snapshot.desks.map((desk, index) => {
          const selected = desk.id === activeDeskId
          const thumb = thumbnails[desk.id] ?? desk.thumbnail
          const title = deskTitle(desk, t)
          const caption = !unified ? title
            : desk.place === 'mine' ? t('strip.hostDesktop')
              : desk.place === 'tab' && !desk.title?.trim() ? t('surface.browser') : title
          const asleep = desk.status === 'suspended' || desk.runState === 'asleep'
          return (
            <div
              key={desk.id}
              className={css.deskTileWrap}
              data-desk-id={desk.id}
              data-desk-place={desk.place}
              data-selected={selected ? '' : undefined}
              data-asleep={asleep ? '' : undefined}
            >
              <button
                ref={(node) => {
                  if (node === null) tabRefs.current.delete(desk.id)
                  else tabRefs.current.set(desk.id, node)
                }}
                type="button"
                role="tab"
                aria-selected={selected}
                disabled={!selected && switchingLocked}
                title={`${title} · ${t(deskStateKey(desk.runState))}`}
                tabIndex={selected ? 0 : -1}
                className={css.deskTile}
                onClick={() => { onSelectDesk(desk.id) }}
                onKeyDown={(event) => { handleTabKeyDown(event, index) }}
              >
                <span
                  className={css.deskThumb}
                  style={compact ? undefined : { width: snapshot.thumbnailWidth, height: snapshot.thumbnailHeight }}
                  data-desk-thumb={desk.id}
                >
                  {thumb !== undefined ? (
                    <img
                      className={css.deskThumbImg}
                      src={`data:${thumb.mimeType};base64,${thumb.data}`}
                      width={snapshot.thumbnailWidth}
                      height={snapshot.thumbnailHeight}
                      alt=""
                      draggable={false}
                    />
                  ) : (
                    <span className={css.deskThumbEmpty} aria-hidden="true">
                      <DeskPlaceIcon place={desk.place} />
                    </span>
                  )}
                  <span
                    className={css.deskStateDot}
                    data-run-state={desk.runState}
                    aria-hidden="true"
                  />
                </span>
                <span className={css.deskCaption}>
                  <span className={css.deskLabel}>{caption}</span>
                  <span className={css.deskMeta}>
                    {desk.runState === 'working' && <ActivityGlyph kind="thinking" size={11} />}
                    {(desk.runState === 'asking' || desk.runState === 'signin') && <ActivityGlyph kind="needsYou" size={11} />}
                    {desk.runState === 'paused' && <ActivityGlyph kind="paused" size={11} still />}
                    {t(deskStateKey(desk.runState))}
                  </span>
                </span>
              </button>
              {desk.place === 'own' && (
                <DeskLifecycleMenu
                  desk={desk}
                  busy={busy}
                  onAction={onLifecycleAction}
                  t={t}
                />
              )}
            </div>
          )
        })}
        <button
          type="button"
          className={css.deskAddBtn}
          aria-label={t('strip.addComputer')}
          title={t('strip.addComputer')}
          data-give-computer-trigger=""
          onClick={() => { setGiveOpen(true) }}
        >
          <Plus size={16} aria-hidden="true" />
          <span className={css.deskAddLabel}>{t('strip.addComputer')}</span>
        </button>
      </div>
      {error !== undefined && !giveOpen && (
        <ErrorBar data-desk-error="" onDismiss={onDismissError}>
          {error}
        </ErrorBar>
      )}
      {giveOpen && (
        <Dialog
          title={t('lifecycle.giveTitle')}
          description={t('lifecycle.giveDesc')}
          size="md"
          closeLabel={t('lifecycle.close')}
          onClose={() => { setGiveOpen(false) }}
          onSubmit={() => { void handleGiveSubmit() }}
          footer={(
            <>
              <Button size="sm" variant="ghost" onClick={() => { setGiveOpen(false) }}>
                {t('lifecycle.cancel')}
              </Button>
              <Button
                size="sm"
                disabled={!canSubmitGive}
                data-give-computer-submit=""
                onClick={() => { void handleGiveSubmit() }}
              >
                {t(busy ? 'lifecycle.giving' : 'lifecycle.giveAction')}
              </Button>
            </>
          )}
        >
          <div className={css.giveForm} data-give-computer-dialog="">
            {snapshot.agentsWithoutComputer.length === 0 ? (
              <p className={css.giveEmpty}>{t('lifecycle.noAgentsAvailable')}</p>
            ) : (
              <div className={css.giveField}>
                <span className={css.giveFieldLabel}>{t('lifecycle.selectAgent')}</span>
                <span className={css.giveSelect} data-give-agent-select="">
                  <Select
                    ariaLabel={t('lifecycle.selectAgent')}
                    placeholder={t('lifecycle.selectAgent')}
                    value={selectedResidentId}
                    options={snapshot.agentsWithoutComputer.map(agent => ({ id: agent.residentId, label: agent.name }))}
                    onChange={(value) => {
                      setSelectedResidentId(value)
                    }}
                  />
                </span>
              </div>
            )}

            <div className={css.giveField}>
              <span className={css.giveFieldLabel}>{t('lifecycle.sizeLabel')}</span>
              <span className={css.giveSelect} data-give-size-select="">
                <Select
                  ariaLabel={t('lifecycle.sizeLabel')}
                  placeholder={t('lifecycle.sizeLabel')}
                  value={sizePreset}
                  options={deskSizeOptions(t)}
                  onChange={(value) => {
                    setSizePreset(value as DeskSizePreset)
                  }}
                />
              </span>
            </div>

            <ComputerSetup runtime={runtime} busy={busy} onLifecycle={(request) => { void onLifecycleAction(request) }} t={t} />
            {error !== undefined && <ErrorBar onDismiss={onDismissError}>{error}</ErrorBar>}
            {localDockerBlocked && (
              <div className={css.runtimeOnboarding} role="status" data-runtime-onboarding="">
                <div className={css.runtimeOnboardingHead}>
                  <span className={css.runtimeOnboardingTitle}>{t('lifecycle.runtimeMissingTitle')}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    data-runtime-reprobe=""
                    onClick={() => { void onReprobeRuntime() }}
                  >
                    <RefreshCw size={12} aria-hidden="true" />
                    <span>{t('lifecycle.runtimeReprobe')}</span>
                  </Button>
                </div>
                <p className={css.runtimeOnboardingBody}>{t('lifecycle.runtimeMissingBody')}</p>
                <RuntimeOptions runtime={runtime} busy={busy} onStart={(request) => { void onLifecycleAction(request) }} t={t} />
              </div>
            )}

            {runtime.canProvisionLocalContainer && (
              <p className={css.runtimeReadyNote} data-runtime-ready="">
                {t('lifecycle.runtimeReady', { runtime: runtime.runtime ?? 'Docker' })}
              </p>
            )}

            <label className={css.giveField}>
              <span className={css.giveFieldLabel}>{t('lifecycle.registryMirrorLabel')}</span>
              <Input
                value={registryMirror}
                placeholder={t('lifecycle.registryMirrorPlaceholder')}
                onChange={(event) => { setRegistryMirror(event.target.value) }}
              />
            </label>
          </div>
        </Dialog>
      )}
    </div>
  )
}
