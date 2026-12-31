/** The desktop surface: a noVNC viewer over the model's VNC byte pipe, view-only until the human takes over. @module */

import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import type { RfbChannel } from '@novnc/novnc/lib/rfb.js'
import type { VirtualCursorState } from '../types.ts'
import type { ViewScreen, VncPipe } from './model.ts'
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

type RfbConstructor = typeof import('@novnc/novnc/lib/rfb.js').default

/** The packaged client wraps noVNC's CommonJS default export in an ESM namespace. */
function viewerConstructor(value: RfbConstructor | { default: RfbConstructor }): RfbConstructor {
  return typeof value === 'function' ? value : value.default
}

/**
 * Load noVNC on first use and start a scaled viewer.
 * @param target - element the viewer draws into.
 * @param channel - raw byte channel to the VNC server.
 * @param onReady - reports completion of the RFB handshake.
 * @param onFailed - reports a viewer protocol failure.
 * @returns the running viewer, view-only.
 */
export const loadNoVnc: VncViewerFactory = async (target, channel, onReady, onFailed) => {
  const RFB = viewerConstructor((await import('@novnc/novnc/lib/rfb.js')).default)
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
  /** Receive the last picture of a viewer that ends, as JPEG. */
  readonly onLastPicture?: ((picture: ViewScreen) => void) | undefined
  /** Report a press on the desktop while the human only watches. */
  readonly onPress?: (() => void) | undefined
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
  onLastPicture,
  onPress,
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
  const lastPicture = useRef(onLastPicture)
  lastPicture.current = onLastPicture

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
      const picture = pictureOf(element)
      if (picture !== undefined) lastPicture.current?.(picture)
      viewer.current?.disconnect()
      viewer.current = undefined
      channel.close()
    }
  }, [pipe, createViewer])

  useEffect(() => {
    if (viewer.current !== undefined) viewer.current.viewOnly = !controlling
  }, [controlling])

  const host = useRef<HTMLDivElement>(null)
  const frame = useCanvasFrame(host, target, cursor !== undefined)

  return (
    <div ref={host} className={css.vncHost} onPointerDown={controlling ? undefined : onPress}>
      <div ref={target} className={css.vnc} role="application" aria-label={label} data-controlling={controlling ? '' : undefined} />
      {cursor !== undefined && cursorLabels !== undefined && (
        <div className={css.cursorFrame} style={frame} data-cursor-frame="">
          <VirtualCursorOverlay cursor={cursor} labels={cursorLabels} />
        </div>
      )}
    </div>
  )
}

/** The picture that the viewer's canvas shows now, or `undefined` before the first one. */
function pictureOf(element: HTMLElement): ViewScreen | undefined {
  const canvas = element.querySelector('canvas')
  if (canvas === null || canvas.width === 0 || canvas.height === 0) return undefined
  const [, data = ''] = canvas.toDataURL('image/jpeg', 0.7).split(',')
  return data === '' ? undefined : { data, width: canvas.width, height: canvas.height }
}

/**
 * Track the rectangle of the scaled remote screen inside the host, so overlays drawn in remote-display pixels line up with
 * it: the viewer keeps the display's aspect ratio and centers it, leaving bars on two sides.
 * @param host - positioned element the overlay is placed in.
 * @param target - element the viewer draws its canvas into.
 * @param active - whether an overlay needs the rectangle.
 * @returns absolute placement of the canvas within the host; the whole host until a canvas exists.
 */
function useCanvasFrame(
  host: RefObject<HTMLDivElement | null>, target: RefObject<HTMLDivElement | null>, active: boolean,
): CSSProperties {
  const [frame, setFrame] = useState<CSSProperties>({ inset: 0 })
  useEffect(() => {
    const hostElement = host.current
    const targetElement = target.current
    if (!active || hostElement === null || targetElement === null || typeof ResizeObserver === 'undefined') return
    const measure = (): HTMLCanvasElement | null => {
      const canvas = targetElement.querySelector('canvas')
      if (canvas === null) {
        setFrame({ inset: 0 })
        return null
      }
      const outer = hostElement.getBoundingClientRect()
      const inner = canvas.getBoundingClientRect()
      setFrame((previous) => {
        const next = { left: inner.left - outer.left, top: inner.top - outer.top, width: inner.width, height: inner.height }
        const same = previous.left === next.left && previous.top === next.top
          && previous.width === next.width && previous.height === next.height
        return same ? previous : next
      })
      return canvas
    }
    const resize = new ResizeObserver(() => { measure() })
    resize.observe(hostElement)
    let observed = measure()
    if (observed !== null) resize.observe(observed)
    // The viewer replaces or restyles its canvas on connect and on remote resolution changes.
    const mutation = new MutationObserver(() => {
      const canvas = measure()
      if (canvas === observed) return
      if (observed !== null) resize.unobserve(observed)
      if (canvas !== null) resize.observe(canvas)
      observed = canvas
    })
    mutation.observe(targetElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'width', 'height'] })
    return () => {
      resize.disconnect()
      mutation.disconnect()
    }
  }, [host, target, active])
  return frame
}
