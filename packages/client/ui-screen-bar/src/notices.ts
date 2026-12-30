/**
 * The one table of reasons the screen bar gives a person when computer use does not do what they asked: a code, the
 * failure codes that lead to it, and the single action offered. Each code has its own sentence in the locale
 * dictionaries. Safe to import from the browser.
 * @module @moonweaveai/orsus-client-ui-screen-bar/notices
 */

/** What the one button under a notice does. */
export type ScreenBarNoticeAction =
  | 'retry'
  | 'open-conversation'
  | 'allow-screen-recording'
  | 'continue-now'
  | 'ask-again'

/** One reason, with the failure codes of the host-screen driver and the screen session that lead to it. */
interface NoticeRow {
  readonly from: readonly string[]
  readonly action?: ScreenBarNoticeAction
  /** The reason passes by itself; the bar waits instead of reporting a failure. */
  readonly waiting?: boolean
}

/** Every reason, keyed by the code carried in a `screen.voice` error event. */
export const SCREEN_BAR_NOTICES = {
  preparing: { from: [], waiting: true },
  'host-starting': { from: [], waiting: true },
  busy: { from: ['SCREEN_SESSION_ALREADY_OPEN'], action: 'open-conversation' },
  'switched-off': { from: ['SCREEN_SESSION_DISABLED'], action: 'open-conversation' },
  'work-missing': { from: ['SCREEN_SESSION_NOT_FOUND', 'SCREEN_SESSION_CLOSED'], action: 'retry' },
  'not-started': { from: ['HOST_SCREEN_DRIVER_UNIMPLEMENTED'], action: 'retry' },
  'component-blocked': { from: ['HELPER_UNAVAILABLE', 'HELPER_CRASHED', 'HELPER_RESTART_EXHAUSTED'], action: 'retry' },
  'no-display': {
    from: ['DISPLAY_UNAVAILABLE', 'DISPLAY_NOT_FOUND', 'SCREEN_DISPLAY_UNAVAILABLE', 'SCREEN_DISPLAY_NOT_FOUND'],
    action: 'retry',
  },
  locked: { from: ['SCREEN_LOCKED'], action: 'retry' },
  'sign-in': { from: ['LOCK_STATE_UNKNOWN'], action: 'retry' },
  'system-too-old': { from: ['CAPTURE_UNSUPPORTED'] },
  /** Only macOS raises this code: the other systems have nothing to grant. */
  permission: { from: ['PERMISSION_DENIED'], action: 'allow-screen-recording' },
  'model-no-image': { from: ['SCREEN_MODEL_NO_IMAGE_INPUT'], action: 'open-conversation' },
  'agent-slow': { from: ['AGENT_NOT_READY'], action: 'retry' },
  'host-missing': { from: [], action: 'retry' },
  'open-failed': { from: [], action: 'retry' },
  'stop-failed': { from: [], action: 'open-conversation' },
  'paused-after-approval': { from: [], action: 'continue-now' },
  'target-changed': {
    from: ['ACTION_TARGET_CHANGED', 'TARGET_CHANGED', 'WINDOW_CHANGED', 'STALE_SNAPSHOT'],
    action: 'ask-again',
  },
  'dispatch-failed': { from: [], action: 'retry' },
} as const satisfies Readonly<Record<string, NoticeRow>>

/** Code of one reason in {@link SCREEN_BAR_NOTICES}. */
export type ScreenBarNoticeCode = keyof typeof SCREEN_BAR_NOTICES

/**
 * Whether an error code from the Host names a reason in the table.
 * @param code - Code of a `screen.voice` error event.
 * @returns True for a table code.
 */
export function isScreenBarNoticeCode(code: string): code is ScreenBarNoticeCode {
  return Object.hasOwn(SCREEN_BAR_NOTICES, code)
}

/**
 * Read the row of a reason.
 * @param code - Reason code.
 * @returns Its action and whether it passes by itself.
 */
export function screenBarNotice(code: ScreenBarNoticeCode): NoticeRow {
  return SCREEN_BAR_NOTICES[code]
}

/**
 * Find the reason a failure stands for.
 * @param failure - A thrown error or a driver problem; its `code` field decides.
 * @returns The reason, `open-failed` for an unlisted code, and the technical text kept behind "details".
 */
export function screenBarNoticeOf(failure: unknown): { readonly code: ScreenBarNoticeCode; readonly detail?: string } {
  const record = typeof failure === 'object' && failure !== null ? failure : {}
  const raw = 'code' in record ? record.code : undefined
  const message = 'message' in record && typeof record.message === 'string' ? record.message : undefined
  const code = Object.keys(SCREEN_BAR_NOTICES).filter(isScreenBarNoticeCode)
    .find(candidate => screenBarNotice(candidate).from.some(from => from === raw))
  return { code: code ?? 'open-failed', ...message === undefined ? {} : { detail: message } }
}
