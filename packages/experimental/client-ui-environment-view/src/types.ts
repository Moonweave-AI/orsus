/**
 * Wire vocabulary of the environment view: surfaces, takeover state, the frames the Host streams, and the input the
 * Client sends back. Types only, so the Client program can import it.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/types
 */

import type { Branded } from '@moonweaveai/orsus-brand'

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

/** High-level CUA action state displayed alongside the web/container synthetic cursor. */
export type VirtualCursorActionStatus = 'thinking' | 'clicking' | 'typing' | 'scrolling' | 'dragging' | 'hovering' | 'idle'

/** Target bounding box highlighted on the live stream surface in viewport coordinates. */
export interface VirtualCursorBounds {
  /** Left coordinate in viewport pixels. */
  readonly x: number
  /** Top coordinate in viewport pixels. */
  readonly y: number
  /** Positive width in viewport pixels. */
  readonly width: number
  /** Positive height in viewport pixels. */
  readonly height: number
}

/** Live synthetic cursor state driven by `cua/activity` events over browser or desktop streams. */
export interface VirtualCursorState {
  /** Display name of the acting Agent rendered in the cursor pill. */
  readonly agentName: string
  /** Current action status localized by the Client UI. */
  readonly status: VirtualCursorActionStatus
  /** Cursor X coordinate in viewport pixels (or normalized 0..1 when viewport dimensions are omitted). */
  readonly x: number
  /** Cursor Y coordinate in viewport pixels (or normalized 0..1 when viewport dimensions are omitted). */
  readonly y: number
  /** Previous cursor X coordinate used to render predictive motion trajectories. */
  readonly prevX?: number | undefined
  /** Previous cursor Y coordinate used to render predictive motion trajectories. */
  readonly prevY?: number | undefined
  /** Reference viewport width in pixels for scaling onto the rendered surface. */
  readonly viewportWidth?: number | undefined
  /** Reference viewport height in pixels for scaling onto the rendered surface. */
  readonly viewportHeight?: number | undefined
  /** Optional target element bounding box highlighted beneath the cursor. */
  readonly targetBounds?: VirtualCursorBounds | undefined
  /** Optional accessible label of the hovered or acted-upon target element. */
  readonly targetLabel?: string | undefined
  /** Optional accessible role of the hovered or acted-upon target element. */
  readonly targetRole?: string | undefined
  /** Optional human step-in verification reason associated with this activity. */
  readonly stepInReason?: string | undefined
  /** Monotonic click counter used to trigger fresh ripple animations. */
  readonly clickSeq: number
  /** Optional CUA escalation tier (`L0`, `L1`, or `L2`). */
  readonly tier?: 'L0' | 'L1' | 'L2' | undefined
  /** Epoch milliseconds when this cursor update was emitted. */
  readonly updatedAt: number
}

/** Summary of one open browser page tab reported over CDP. */
export interface BrowserTabMeta {
  /** CDP page target identifier. */
  readonly targetId: string
  /** Current document title of the tab. */
  readonly title: string
  /** Current URL of the tab. */
  readonly url: string
  /** Whether this tab is the currently followed page. */
  readonly active: boolean
}

/** Browser navigation bar metadata streamed alongside the screencast. */
export interface BrowserMetaState {
  /** Active page URL. */
  readonly url: string
  /** Active page document title. */
  readonly title: string
  /** Whether the active page can navigate back in session history. */
  readonly canGoBack: boolean
  /** Whether the active page can navigate forward in session history. */
  readonly canGoForward: boolean
  /** All open page targets in the browser context. */
  readonly tabs: readonly BrowserTabMeta[]
}

/** Live step-in verification prompt state when the Agent requests human assistance. */
export interface StepInState {
  /** Whether human step-in verification is currently active. */
  readonly active: boolean
  /** Optional localized or model-provided explanation of the requested verification. */
  readonly reason?: string | undefined
}

/** Outcome of compiling the active Session's recorded CUA trajectory into a deterministic zero-token routine. */
export interface CompileRoutineResult {
  /** Compiled skill name, or an empty string when no steps were recorded. */
  readonly skillName: string
  /** Number of compiled steps; `0` when no recorded trajectory steps exist. */
  readonly stepCount: number
  /** Refreshed CUA telemetry snapshot when available. */
  readonly telemetry?: CuaTelemetrySummary | undefined
}

/** Category of an execution target selectable in the Environment Control Plane. */
export type ExecutionTargetKind = 'host' | 'container' | 'ssh'

/** Live health indicator for an execution target. */
export type ExecutionTargetHealth = 'healthy' | 'degraded' | 'offline'

/** Summary of one selectable execution target (`Host`, `Agent Container`, or `SSH Remote`). */
export interface ExecutionTargetSummary {
  /** Target identifier (`'host'`, environment id, or SSH target id). */
  readonly id: string
  /** Target family shown in the switcher. */
  readonly kind: ExecutionTargetKind
  /** Short readable target label. */
  readonly label: string
  /** Backing environment provider kind (`host`, `docker`, `apple-container`, `ssh`). */
  readonly provider: string
  /** Whether this target is currently bound to the active Session. */
  readonly active: boolean
  /** Provider lifecycle state (`running`, `stopped`, `suspended`, `unavailable`). */
  readonly state: string
  /** Live health level. */
  readonly health: ExecutionTargetHealth
  /** Measured round-trip latency in milliseconds when available. */
  readonly latencyMs?: number | undefined
  /** Recent CPU utilization percentage when available. */
  readonly cpuPercent?: number | undefined
  /** Recent memory usage in MiB when available. */
  readonly memoryMiB?: number | undefined
  /** Operating system family when known. */
  readonly os?: string | undefined
}

/** Container lifecycle operation supported by the Environment Control Plane. */
export type ContainerActionKind = 'start' | 'stop' | 'snapshot' | 'restore' | 'reset'

/** Snapshot summary displayed in the container snapshot/restore bar. */
export interface ContainerSnapshotSummary {
  /** Durable snapshot identifier. */
  readonly id: string
  /** Human-assigned snapshot label. */
  readonly label: string
  /** Creation epoch milliseconds. */
  readonly createdAt: number
}

/** Live CUA L0/L1/L2 escalation and compiled-skill telemetry displayed in the Environment toolbar. */
export interface CuaTelemetrySummary {
  /** Actions resolved directly at L0 (protocol/CDP/IPC). */
  readonly l0Hits: number
  /** Actions resolved at L1 (compressed A11y short-ID tree). */
  readonly l1Hits: number
  /** Actions escalated to L2 (visual/SoM fallback). */
  readonly l2Fallbacks: number
  /** Mean action latency in milliseconds. */
  readonly avgLatencyMs: number
  /** Fraction of actions resolved at zero reasoning tokens. */
  readonly zeroTokenRatio: number
  /** Number of compiled deterministic CUA skills registered. */
  readonly compiledSkillsCount: number
}

/** Unified Control Plane snapshot for target switching, container lifecycle, pause state, and CUA telemetry. */
export interface EnvironmentControlPlane {
  /** Selectable execution targets for this Session. */
  readonly targets: readonly ExecutionTargetSummary[]
  /** Snapshots owned by the active container environment, newest last. */
  readonly snapshots: readonly ContainerSnapshotSummary[]
  /** Whether the Agent is currently paused independently of interactive takeover. */
  readonly paused: boolean
  /** Whether a container runtime (Docker or Apple Container) is currently reachable. */
  readonly dockerRunning: boolean
  /** Identifier of the active target, when bound. */
  readonly activeTargetId?: string | undefined
  /** Live CUA router and skill-compiler telemetry when `ctx.cuaRouter` is mounted. */
  readonly cuaTelemetry?: CuaTelemetrySummary | undefined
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
    /** Live synthetic cursor update driven by `cua/activity`. */
    readonly type: 'cursor'
    /** Current cursor coordinates, action status, and target bounds. */
    readonly cursor: VirtualCursorState
  }
  | {
    /** Standalone Agent pause state changed. */
    readonly type: 'pause'
    /** `true` while the Agent is paused. */
    readonly paused: boolean
  }
  | {
    /** Browser omnibox URL, title, history navigation state, and open tabs updated. */
    readonly type: 'browser-meta'
    /** Active page URL. */
    readonly url: string
    /** Active page document title. */
    readonly title: string
    /** Whether back navigation is available. */
    readonly canGoBack: boolean
    /** Whether forward navigation is available. */
    readonly canGoForward: boolean
    /** Open browser tabs. */
    readonly tabs: readonly BrowserTabMeta[]
  }
  | {
    /** Agent requested or cleared human step-in verification. */
    readonly type: 'step-in'
    /** Whether step-in verification is active. */
    readonly active: boolean
    /** Optional explanation shown in the step-in verification card. */
    readonly reason?: string | undefined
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
  | {
    /** Navigate the active browser page to a URL entered in the omnibox. */
    readonly type: 'navigate'
    /** Raw URL or host entered by the human. */
    readonly url: string
  }
  | {
    /** Browser history, reload, or new-tab action triggered from the omnibox toolbar. */
    readonly type: 'browser-nav'
    /** Navigation action to execute. */
    readonly action: 'back' | 'forward' | 'reload' | 'new-tab'
  }
  | {
    /** Switch the followed browser tab to another open page target. */
    readonly type: 'select-tab'
    /** CDP page target identifier. */
    readonly targetId: string
  }

declare module '@moonweaveai/orsus-typert-protocol' {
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
