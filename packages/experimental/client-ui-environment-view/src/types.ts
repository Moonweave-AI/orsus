/**
 * Wire vocabulary of the environment view: surfaces, takeover state, the frames the Host streams, and the input the
 * Client sends back. Types only, so the Client program can import it.
 * @module @moonweaveai/cantilune-experimental-client-ui-environment-view/types
 */

import type { Branded } from '@moonweaveai/cantilune-brand'

/** What the view shows: the environment browser (CDP screencast) or its desktop (VNC). */
export const VIEW_SURFACES = ['browser', 'desktop'] as const

/** One surface of the environment view. */
export type ViewSurface = (typeof VIEW_SURFACES)[number]

/** Identifies one takeover from its start until its return. */
export type TakeoverId = Branded<'TakeoverId'>

/** Identifies one attached view stream until it ends. */
export type ViewId = Branded<'EnvironmentViewId'>

/** A takeover in progress, as the Client sees it. */
export interface TakeoverView {
  /** Identity of the takeover. */
  readonly id: TakeoverId
  /** Surface the human took over. */
  readonly surface: ViewSurface
  /** Epoch milliseconds when the takeover started. */
  readonly startedAt: number
  /** Present while an approved takeover awaits its first attached viewer. */
  readonly claimable?: true
}

/** Environment facts the empty state and the surface picker need. */
export interface ViewEnvironment {
  /** Provider kind that runs the environment. */
  readonly provider: string
  /** Operating system family of the environment. */
  readonly os: string
  /** Surfaces the environment can show; empty when it has no virtual display. */
  readonly surfaces: readonly ViewSurface[]
}

/** State of the Session's environment view. */
export interface EnvironmentViewStatus {
  /** The bound isolated environment; `null` when the Session runs in the ordinary Host world. */
  readonly environment: ViewEnvironment | null
  /** The takeover in progress; `null` when the agent has control. */
  readonly takeover: TakeoverView | null
}

/** Why a view stream ended or could not start. */
export type ViewClosedReason = 'unbound' | 'unavailable' | 'ended' | 'failed'

/** One item of the downlink of an attached view. */
export type ViewFrame =
  | {
    /** Stream opened; the surface is attached. */
    readonly type: 'ready'
    /** Surface the stream shows. */
    readonly surface: ViewSurface
    /** This attached stream's id, used to request control. */
    readonly viewId: ViewId | null
    /** Whether this stream is accepting human input. */
    readonly controlling: boolean
    /** Takeover in progress when the stream opened. */
    readonly takeover: TakeoverView | null
  }
  | {
    /** The takeover state changed. */
    readonly type: 'takeover'
    /** Whether this stream is accepting human input. */
    readonly controlling: boolean
    /** Takeover now in progress; `null` after the return. */
    readonly takeover: TakeoverView | null
  }
  | {
    /** The browser has no page yet. */
    readonly type: 'waiting'
  }
  | {
    /** One browser screencast frame. */
    readonly type: 'frame'
    /** Base64 JPEG image. */
    readonly data: string
    /** Width of the page viewport in CSS pixels; input coordinates use this space. */
    readonly width: number
    /** Height of the page viewport in CSS pixels. */
    readonly height: number
  }
  | {
    /** Bytes from the desktop's VNC server. */
    readonly type: 'vnc'
    /** Base64 bytes of the RFB stream. */
    readonly data: string
  }
  | {
    /** Input was not applied because the human has not taken over. */
    readonly type: 'refused'
  }
  | {
    /** The stream ends after this frame. */
    readonly type: 'closed'
    /** Why it ended. */
    readonly reason: ViewClosedReason
  }

/** Mouse button of a pointer input. */
export type ViewPointerButton = 'none' | 'left' | 'middle' | 'right'

/** One item of the uplink of an attached view. The Host applies it only while the human has taken over. */
export type ViewInput =
  | {
    /** Pointer move, press or release on the browser page. */
    readonly type: 'pointer'
    /** What the pointer did. */
    readonly action: 'move' | 'down' | 'up'
    /** Position in the viewport coordinates of the latest frame. */
    readonly x: number
    /** Position in the viewport coordinates of the latest frame. */
    readonly y: number
    /** Button involved. */
    readonly button: ViewPointerButton
    /** Click count of a press or release. */
    readonly clicks: number
    /** CDP modifier bit set: Alt 1, Ctrl 2, Meta 4, Shift 8. */
    readonly modifiers: number
  }
  | {
    /** Wheel scroll on the browser page. */
    readonly type: 'wheel'
    /** Position in the viewport coordinates of the latest frame. */
    readonly x: number
    /** Position in the viewport coordinates of the latest frame. */
    readonly y: number
    /** Horizontal scroll in CSS pixels. */
    readonly deltaX: number
    /** Vertical scroll in CSS pixels. */
    readonly deltaY: number
    /** CDP modifier bit set. */
    readonly modifiers: number
  }
  | {
    /** Key press or release on the browser page. */
    readonly type: 'key'
    /** Whether the key went down or up. */
    readonly action: 'down' | 'up'
    /** DOM `KeyboardEvent.key`. */
    readonly key: string
    /** DOM `KeyboardEvent.code`. */
    readonly code: string
    /** Text the key produces, when it produces any. */
    readonly text?: string
    /** CDP modifier bit set. */
    readonly modifiers: number
  }
  | {
    /** Text typed or pasted into the focused element of the browser page. */
    readonly type: 'text'
    /** The text. */
    readonly text: string
  }
  | {
    /** Bytes for the desktop's VNC server. */
    readonly type: 'vnc'
    /** Base64 bytes of the RFB stream. */
    readonly data: string
  }

declare module '@moonweaveai/cantilune-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The Session has no bound environment. */
    'environmentView/not-bound': Record<string, never>
    /** The Session runs in the Host world, which has nothing to show or take over. */
    'environmentView/unsupported': Record<string, never>
    /** A takeover is already in progress for the Session. */
    'environmentView/takeover-active': Record<string, never>
    /** No takeover is in progress for the Session. */
    'environmentView/no-takeover': Record<string, never>
    /** The Host already serves the most view streams it allows. */
    'environmentView/limit': { readonly limit: number }
    /** The view cannot be served now; the message says why without Host paths. */
    'environmentView/unavailable': Record<string, never>
    /** A takeover transition could not be saved to the Session. */
    'environmentView/log-failed': Record<string, never>
    /** The Host could not send the desktop pointer release and kept the takeover paused. */
    'environmentView/input-release-failed': Record<string, never>
    /** The Client sent input outside the accepted ranges. */
    'environmentView/invalid-input': Record<string, never>
  }
}
