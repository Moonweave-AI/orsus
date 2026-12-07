/** The desktop surface: a noVNC viewer over the model's VNC byte pipe, view-only until the human takes over. @module */

import { useEffect, useRef, type ReactNode } from 'react'
import type { RfbChannel } from '@novnc/novnc/lib/rfb.js'
import type { VirtualCursorState } from '../types.ts'
import type { VncPipe } from './model.ts'
import { PipeChannel } from './vnc-channel.ts'
import { VirtualCursorOverlay, type VirtualCursorLabels } from './VirtualCursorOverlay.tsx'
import css from './environment-view.module.css'

/** The parts of a noVNC session the surface drives. */
export interface VncViewer {
  /** Ignore the local mouse and keyboard. */
  viewOnly: boolean
  /** End the session and remove the screen. */
  disconnect(): void
}

/**
 * Start a viewer over a channel.
 * @param target - element the viewer draws into.
 * @param channel - raw byte channel to the VNC server.
 * @param onReady - reports completion of the RFB handshake.
 * @param onFailed - reports a viewer protocol failure.
 * @returns the running viewer.
 */
export type VncViewerFactory = (
  target: HTMLElement, channel: RfbChannel, onReady: () => void, onFailed: () => void,
) => Promise<VncViewer>

/**
 * Load noVNC on first use and start a scaled viewer.
 * @param target - element the viewer draws into.
 * @param channel - raw byte channel to the VNC server.
 * @param onReady - reports completion of the RFB handshake.
 * @param onFailed - reports a viewer protocol failure.
 * @returns the running viewer, view-only.
 */
export const loadNoVnc: VncViewerFactory = async (target, channel, onReady, onFailed) => {
  const { default: RFB } = await import('@novnc/novnc/lib/rfb.js')
  const viewer = new RFB(target, channel)
  viewer.scaleViewport = true
  viewer.focusOnClick = true
  viewer.viewOnly = true
  viewer.addEventListener('connect', onReady)
  viewer.addEventListener('disconnect', onFailed)
  viewer.addEventListener('securityfailure', onFailed)
  viewer.addEventListener('credentialsrequired', onFailed)
  return viewer
}

/** Props of {@link VncSurface}. */
export interface VncSurfaceProps {
  /** Byte pipe to the desktop's VNC server. */
  readonly pipe: VncPipe
  /** Accessible name of the screen. */
  readonly label: string
  /** Whether the human controls the desktop. */
  readonly controlling: boolean
  /** Starts the viewer; tests pass a fake. */
  readonly createViewer?: VncViewerFactory | undefined
  /** Report that the viewer completed the RFB handshake. */
  readonly onReady?: (() => void) | undefined
  /** Report that the viewer failed to start or disconnected. */
  readonly onFailed: () => void
  /** Optional live synthetic Agent cursor rendered above the VNC surface. */
  readonly cursor?: VirtualCursorState | undefined
  /** Localized labels for the synthetic cursor overlay. */
  readonly cursorLabels?: VirtualCursorLabels | undefined
}

/**
 * Show the desktop through noVNC.
 * @param props - pipe, label, control state, and the viewer factory.
 * @returns the viewer container.
 */
export function VncSurface({
  pipe,
  label,
  controlling,
  createViewer = loadNoVnc,
  onReady,
  onFailed,
  cursor,
  cursorLabels,
}: VncSurfaceProps): ReactNode {
  const target = useRef<HTMLDivElement>(null)
  const viewer = useRef<VncViewer | undefined>(undefined)
  const wantControl = useRef(controlling)
  wantControl.current = controlling
  // Callers pass a new closure each render; the viewer restarts only for a new pipe or factory.
  const ready = useRef(onReady)
  ready.current = onReady
  const failed = useRef(onFailed)
  failed.current = onFailed

  useEffect(() => {
    const element = target.current
    /* v8 ignore next -- the ref is attached to the always-rendered container before any effect runs. */
    if (element === null) return
    const channel = new PipeChannel(pipe)
    let stopped = false
    const reportReady = (): void => { if (!stopped) ready.current?.() }
    const reportFailed = (): void => { if (!stopped) failed.current() }
    createViewer(element, channel, reportReady, reportFailed).then((started) => {
      if (stopped) { started.disconnect(); return }
      started.viewOnly = !wantControl.current
      viewer.current = started
    }, reportFailed)
    return () => {
      stopped = true
      viewer.current?.disconnect()
      viewer.current = undefined
      channel.close()
    }
  }, [pipe, createViewer])

  useEffect(() => {
    if (viewer.current !== undefined) viewer.current.viewOnly = !controlling
  }, [controlling])

  return (
    <div className={css.vncHost}>
      <div ref={target} className={css.vnc} role="application" aria-label={label} data-controlling={controlling ? '' : undefined} />
      {cursor !== undefined && cursorLabels !== undefined && (
        <VirtualCursorOverlay cursor={cursor} labels={cursorLabels} />
      )}
    </div>
  )
}
