/**
 * Floating 390 px bar + `<= 360 px` attached sheet UI (`CU-8`, `CU-14`, `CU-15`).
 * Renders every full-screen session state (`ready`, `teaching`, `working`, `paused`, `review`,
 * `finished`), collapsed orb mode, first-use live permissions sheet, 3-position transform snap,
 * 30 Hz audio waveform, and strict non-stealing focus discipline.
 * @module @moonweaveai/orsus-client-ui-screen-bar/client/ScreenBar
 */

import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from 'react'
import {
  CircleAlert, ArrowUp, Check, ChevronDown, Cloud, HelpCircle, Lightbulb, Mic, MicOff, Pause, Play,
  ExternalLink, Hand, Square, X,
} from 'lucide-react'
import { ActivityGlyph, StepList, StepPicture, type AgentActivityKind } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  ResolvedScreenBarConfig,
  ScreenBarFailureKind,
  ScreenBarInputMode,
  ScreenBarLiveActivity,
  ScreenBarOperation,
  ScreenBarPermissionKind,
  ScreenBarPermissionsReport,
  ScreenBarQuestionItemAnswer,
  ScreenBarReply,
  ScreenBarReviewCardData,
  ScreenBarReviewScope,
  ScreenBarSnapPosition,
  ScreenBarSpeechProviderMeta,
  ScreenBarState,
  ScreenBarSuggestion,
} from '../types.ts'
import { AnswerCard } from './AnswerCard.tsx'
import { FirstUseSheet, hasRequiredScreenPermissions } from './FirstUseSheet.tsx'
import type { ScreenBarKey, ScreenBarTranslate } from './locales.ts'
import { ReviewCard } from './ReviewCard.tsx'
import { VoiceWaveform } from './VoiceWaveform.tsx'
import css from './ScreenBar.module.css'

const ORSUS_LUNAR_MARK_PATH = 'M520.4 52.0C533.7 51.3 549.2 51.1 562.0 51.6C574.8 52.0 588.0 53.7 597.0 54.7C606.0 55.7 609.8 56.6 616.0 57.8C622.2 59.0 625.8 59.6 634.0 61.7C642.2 63.9 654.7 67.2 665.0 70.7C675.3 74.2 687.3 79.0 696.0 82.7C704.7 86.3 711.0 89.6 717.0 92.7C723.0 95.7 727.0 97.9 732.0 100.8C737.0 103.6 741.0 105.9 747.0 109.7C753.0 113.6 760.8 118.6 768.0 123.8C775.2 129.0 785.9 137.5 790.0 140.7C794.1 143.9 791.7 142.2 792.5 143.0C792.4 143.3 802.9 128.3 792.3 144.0C781.7 159.7 750.1 206.2 729.0 237.2C717.3 235.4 705.3 233.1 694.0 231.7C682.7 230.3 672.0 229.4 661.0 228.8C650.0 228.1 638.7 227.8 628.0 227.8C617.3 227.9 607.5 228.2 597.0 228.9C586.5 229.5 576.7 230.3 565.0 231.8C553.3 233.3 539.2 235.4 527.0 237.7C514.8 240.0 503.7 242.6 492.0 245.6C480.3 248.6 468.2 252.1 457.0 255.8C445.8 259.4 435.3 263.5 425.0 267.7C414.7 271.9 405.5 275.8 395.0 280.8C384.5 285.8 372.3 292.0 362.0 297.6C351.7 303.3 343.3 308.1 333.0 314.6C322.7 321.2 309.3 330.2 300.0 336.8C290.7 343.5 284.5 348.5 277.0 354.6C269.5 360.7 262.7 366.5 255.0 373.7C247.3 380.8 238.4 389.6 231.0 397.5C223.6 405.4 216.5 413.7 210.7 421.0C204.8 428.3 200.3 434.5 195.8 441.0C191.3 447.5 187.8 453.0 183.7 460.0C179.7 467.0 175.0 476.0 171.6 483.0C168.3 490.0 166.1 495.2 163.6 502.0C161.1 508.8 158.6 516.2 156.6 524.0C154.7 531.8 152.8 541.7 151.7 549.0C150.7 556.3 150.5 560.8 150.3 568.0C150.2 575.2 150.1 584.3 150.7 592.0C151.2 599.7 152.4 607.0 153.7 614.0C155.0 621.0 156.4 626.8 158.6 634.0C160.8 641.2 163.4 649.0 166.7 657.0C170.1 665.0 174.4 674.2 178.6 682.0C182.8 689.8 187.0 696.8 191.7 704.0C196.4 711.2 201.3 718.0 206.8 725.0C212.3 732.0 217.7 738.6 224.6 746.0C231.5 753.4 240.1 762.0 248.0 769.3C255.9 776.5 263.5 782.8 272.0 789.3C280.5 795.8 289.7 802.3 299.0 808.3C308.3 814.3 318.5 820.1 328.0 825.1C337.5 830.1 346.3 834.3 356.0 838.3C365.7 842.3 375.8 846.1 386.0 849.3C396.2 852.5 409.2 855.5 417.0 857.4C424.8 859.2 427.5 859.4 433.0 860.2C438.5 861.1 444.3 861.8 450.0 862.3C455.7 862.8 461.8 863.2 467.0 863.4C472.2 863.6 473.8 863.8 481.0 863.4C488.2 863.1 500.5 862.5 510.0 861.3C519.5 860.1 528.7 858.5 538.0 856.4C547.3 854.2 557.3 851.3 566.0 848.4C574.7 845.6 581.3 843.1 590.0 839.2C598.7 835.4 608.8 830.5 618.0 825.3C627.2 820.2 636.2 814.5 645.0 808.3C653.8 802.1 663.1 794.8 671.0 788.1C678.9 781.4 685.6 775.0 692.5 768.0C699.3 761.0 706.0 753.7 712.3 746.0C718.6 738.3 724.6 730.5 730.4 722.0C736.2 713.5 742.5 703.3 747.3 695.0C752.1 686.7 755.2 680.7 759.1 672.0C763.1 663.3 767.6 652.8 771.1 643.0C774.7 633.2 777.9 622.7 780.4 613.0C782.9 603.3 785.0 592.0 786.3 585.0C787.6 578.0 787.6 577.0 788.3 571.0C788.9 565.0 789.8 557.0 790.1 549.0C790.5 541.0 790.6 531.7 790.3 523.0C790.0 514.3 789.5 506.2 788.3 497.0C787.1 487.8 785.5 477.7 783.3 468.0C781.1 458.3 778.0 447.7 775.2 439.0C772.3 430.3 769.3 423.2 766.2 416.0C763.0 408.8 760.4 403.3 756.3 396.0C752.2 388.7 743.9 376.2 741.4 372.0C739.0 367.8 741.4 371.3 741.4 371.0C779.5 318.3 836.2 239.9 855.8 213.0C875.4 186.1 857.9 210.6 859.0 209.4C862.8 214.3 866.3 218.4 870.3 224.0C874.4 229.6 879.3 236.8 883.3 243.0C887.3 249.2 890.7 254.7 894.3 261.0C898.0 267.3 900.7 271.8 905.2 281.0C909.7 290.2 916.3 303.8 921.4 316.0C926.4 328.2 931.2 341.2 935.4 354.0C939.5 366.8 943.2 379.8 946.3 393.0C949.5 406.2 952.4 422.5 954.3 433.0C956.1 443.5 956.5 448.2 957.3 456.0C958.1 463.8 958.9 469.8 959.3 480.0C959.7 490.2 959.9 506.2 959.7 517.0C959.6 527.8 958.9 537.0 958.4 545.0C957.8 553.0 957.2 558.2 956.4 565.0C955.5 571.8 954.7 578.2 953.3 586.0C951.9 593.8 949.9 604.3 948.2 612.0C946.5 619.7 945.3 624.7 943.3 632.0C941.3 639.3 938.6 648.3 936.2 656.0C933.7 663.7 931.1 671.0 928.4 678.0C925.8 685.0 923.4 691.0 920.4 698.0C917.3 705.0 913.8 712.8 910.3 720.0C906.8 727.2 903.0 734.3 899.3 741.0C895.7 747.7 892.0 754.0 888.3 760.0C884.7 766.0 881.6 770.8 877.4 777.0C873.2 783.2 868.0 790.7 863.3 797.0C858.6 803.3 853.7 809.5 849.2 815.0C844.7 820.5 841.2 824.7 836.4 830.0C831.6 835.3 827.0 840.5 820.4 847.0C813.8 853.5 803.1 863.7 797.0 869.3C790.9 874.8 789.3 876.0 784.0 880.3C778.7 884.7 771.0 890.7 765.0 895.2C759.0 899.7 756.3 901.8 748.0 907.2C739.7 912.5 724.3 922.0 715.0 927.3C705.7 932.7 699.2 935.7 692.0 939.2C684.8 942.7 678.3 945.5 672.0 948.2C665.7 950.8 660.5 952.9 654.0 955.3C647.5 957.6 640.0 960.2 633.0 962.3C626.0 964.5 619.2 966.4 612.0 968.3C604.8 970.1 597.8 971.7 590.0 973.2C582.2 974.7 572.0 976.3 565.0 977.3C558.0 978.4 553.5 978.8 548.0 979.3C542.5 979.8 539.3 980.1 532.0 980.5C524.7 980.8 512.5 981.2 504.0 981.2C495.5 981.1 488.5 980.8 481.0 980.3C473.5 979.9 466.3 979.2 459.0 978.4C451.7 977.5 444.2 976.5 437.0 975.3C429.8 974.2 423.0 972.9 416.0 971.4C409.0 969.9 401.8 968.1 395.0 966.3C388.2 964.5 382.2 962.7 375.0 960.4C367.8 958.1 359.5 955.2 352.0 952.3C344.5 949.5 337.8 946.8 330.0 943.2C322.2 939.7 312.2 934.8 305.0 931.2C297.8 927.5 293.5 925.1 287.0 921.3C280.5 917.4 272.2 912.3 266.0 908.3C259.8 904.3 255.5 901.2 250.0 897.3C244.5 893.3 238.7 888.9 233.0 884.4C227.3 879.9 221.3 874.9 216.0 870.2C210.7 865.6 206.2 861.5 201.0 856.5C195.8 851.4 190.2 845.9 184.6 840.0C179.1 834.1 172.6 826.8 167.7 821.0C162.7 815.2 158.7 810.2 154.7 805.0C150.7 799.8 147.6 795.7 143.6 790.0C139.6 784.3 135.0 777.5 130.8 771.0C126.7 764.5 122.4 757.2 118.8 751.0C115.3 744.8 113.0 740.7 109.6 734.0C106.3 727.3 101.8 718.0 98.7 711.0C95.6 704.0 93.2 698.0 90.8 692.0C88.5 686.0 86.8 681.5 84.6 675.0C82.4 668.5 79.8 660.5 77.6 653.0C75.5 645.5 73.4 637.2 71.8 630.0C70.1 622.8 69.0 617.7 67.6 610.0C66.3 602.3 64.8 591.8 63.8 584.0C62.8 576.2 62.3 569.8 61.8 563.0C61.3 556.2 60.9 550.2 60.8 543.0C60.6 535.8 60.6 527.2 60.8 520.0C60.9 512.8 61.3 506.8 61.8 500.0C62.3 493.2 62.9 486.0 63.8 479.0C64.6 472.0 65.6 465.0 66.7 458.0C67.9 451.0 69.1 444.5 70.7 437.0C72.4 429.5 74.6 420.3 76.6 413.0C78.6 405.7 80.2 400.2 82.6 393.0C84.9 385.8 87.8 377.5 90.6 370.0C93.5 362.5 95.3 357.5 99.6 348.0C104.0 338.5 112.4 321.5 116.8 313.0C121.1 304.5 122.1 303.2 125.8 297.0C129.5 290.8 134.4 282.8 138.9 276.0C143.4 269.2 148.2 262.2 152.7 256.0C157.2 249.8 160.9 245.0 165.7 239.0C170.6 233.0 176.4 226.0 181.7 220.0C187.0 214.0 191.9 208.7 197.5 203.0C203.0 197.3 208.9 191.4 215.0 185.6C221.1 179.9 228.2 173.7 234.0 168.7C239.8 163.7 244.0 160.2 250.0 155.6C256.0 150.9 263.2 145.5 270.0 140.7C276.8 135.9 284.5 130.8 291.0 126.6C297.5 122.5 302.7 119.4 309.0 115.7C315.3 112.1 322.2 108.3 329.0 104.8C335.8 101.3 342.7 97.9 350.0 94.6C357.3 91.2 366.0 87.5 373.0 84.7C380.0 81.9 384.7 80.1 392.0 77.6C399.3 75.1 409.2 71.9 417.0 69.6C424.8 67.3 431.3 65.6 439.0 63.8C446.7 62.0 455.8 60.1 463.0 58.7C470.2 57.4 472.4 56.8 482.0 55.7C491.6 54.6 507.0 52.7 520.4 52.0Z'

/** Live voice indicators passed into {@link ScreenBar}. */
export interface ScreenBarVoiceStatus {
  /** True while microphone capture is active. */
  readonly listening: boolean
  /** Latest measured RMS amplitude `[0, 1]` updated at 30 Hz. */
  readonly level: number
  /** Current interim partial transcript displayed live in the bar. */
  readonly interimText: string
  /** Pending speculative task text triggered after 600 ms stability, when active. */
  readonly speculativeText?: string
  /** Active streaming speech provider metadata (`location === 'cloud'` shows the cloud badge). */
  readonly provider?: ScreenBarSpeechProviderMeta
  /** Latest localized/structured capture or recognition error message, when any. */
  readonly errorMessage?: string
}

/** One step kept in the renderer for the running or just finished task; `at` is epoch milliseconds. */
export type ProgressStep = { readonly id: number; readonly at: number } & (
  | { readonly text: string }
  | { readonly operation: ScreenBarOperation['kind']; readonly target?: string; readonly picture?: string }
  | { readonly takeover: 'mouse' | 'keyboard' | 'manual'; readonly seconds: number }
)

/** Detail and single action of a named reason why computer use or voice did not do what was asked. */
export interface ScreenBarCommandNotice {
  /** The reason passes by itself. */
  readonly waiting: boolean
  /** Technical text, hidden until the person asks for it. */
  readonly detail?: { readonly label: string; readonly text: string } | undefined
  readonly action?: { readonly label: string; readonly run: () => void } | undefined
}

/** One selectable audio input device shown in the inline microphone chooser. */
export interface ScreenBarAudioDeviceChoice {
  readonly deviceId: string
  readonly label: string
}

/** Single-sentence + single-button microphone status notice shown beneath the pill when voice cannot start. */
export interface ScreenBarMicNoticeView {
  readonly reason: string
  readonly message: string
  readonly waiting: boolean
  readonly action?: { readonly label: string; readonly run: () => void }
}

/** Props accepted by {@link ScreenBar}. */
export interface ScreenBarProps {
  /** Earlier public progress, newest first. */
  readonly earlier?: readonly ProgressStep[]
  /** Changes when a new task starts in the same bar. */
  readonly taskEpoch?: number
  /** True when the newest progress is a thought, so the icon shows thinking instead of the last operation. */
  readonly thinking?: boolean
  /** Localized command failure, visible across task states. */
  readonly commandError?: string | undefined
  /** What goes with {@link commandError} when it is a named reason. */
  readonly commandNotice?: ScreenBarCommandNotice | undefined
  /** Optional single-sentence + single-button microphone fix notice. */
  readonly micNotice?: ScreenBarMicNoticeView | undefined
  /** Optional localized spoken-pause status (`Paused: heard “停”`). */
  readonly stopWordNotice?: string | undefined
  /** True when the inline microphone device chooser is open. */
  readonly devicePickerOpen?: boolean | undefined
  /** Available audio input devices when the chooser is open. */
  readonly audioDevices?: readonly ScreenBarAudioDeviceChoice[] | undefined
  /** Currently selected audio input device id (`undefined` = system default). */
  readonly selectedAudioDeviceId?: string | undefined
  /** Select a microphone device from the chooser (`undefined` = system default). */
  readonly onSelectAudioDevice?: ((deviceId: string | undefined) => void) | undefined
  /** Dismiss the inline microphone device chooser. */
  readonly onCloseDevicePicker?: (() => void) | undefined
  /** Refresh the audio device list inside the chooser. */
  readonly onRefreshAudioDevices?: (() => void) | undefined
  /** An instruction that did not reach the agent; it returns to the text field once the bar shows one. */
  readonly undelivered?: string | undefined
  /** The text field took {@link undelivered} back. */
  readonly onUndeliveredRestored?: (() => void) | undefined
  /** Current full-screen session state. */
  readonly state: ScreenBarState
  /** Latest task, thought, and operation, shown under the pill while the agent works or is paused. */
  readonly live?: ScreenBarLiveActivity | undefined
  /** Remembered horizontal snap position (`left`, `center`, or `right`). */
  readonly snapPosition: ScreenBarSnapPosition
  /** Agent display name shown in avatar and localized copy. */
  readonly agentName: string
  /** Localized translator bound to the `screen-bar` dictionary. */
  readonly t: ScreenBarTranslate
  /** Validated timing and framerate configuration. */
  readonly config: ResolvedScreenBarConfig
  /** True when the bar rests as its dock icon, collapsed explicitly or because the pointer is elsewhere. */
  readonly orbMode?: boolean
  /** True when the single-Escape stop chord hint is active. */
  readonly stopHint?: boolean
  /** Active global toggle shortcut label shown in tooltips (defaults to localized `⌃⌥Space`). */
  readonly shortcutLabel?: string
  /** Active input mode (`'voice'` or `'text'`). */
  readonly inputMode: ScreenBarInputMode
  /** Live voice streaming status, RMS level, interim transcript, and provider metadata. */
  readonly voice: ScreenBarVoiceStatus
  /** True when the bar should explicitly focus its text input on entering `ready` / `teaching`. */
  readonly focusInput?: boolean
  /** True to display the first-use onboarding and live permissions sheet. */
  readonly showFirstUse?: boolean
  /** Latest live OS permissions report pushed by `apps/desktop/src/screen-permissions.ts`. */
  readonly permissionsReport?: ScreenBarPermissionsReport
  /** Optional explicit override for reduced motion (defaults to `window.matchMedia`). */
  readonly reducedMotion?: boolean
  /** Injectable clock for deterministic countdown ring tests; defaults to `Date.now`. */
  readonly now?: () => number
  /** Submit a prompt (from `ready`, `teaching`, or mid-run steering). */
  readonly onSubmit: (text: string) => void
  /** Dismiss teaching annotations (`"Got it"`). */
  readonly onDismissTeaching?: () => void
  /** Toggle voice vs typing mode (`⌘D` or mic button). */
  readonly onToggleInputMode: (next: ScreenBarInputMode) => void
  /** Pin (`true` = `"Stay paused"`) or unpin/resume (`false` = `"Resume"`) a paused session. */
  readonly onPin: (pinned: boolean) => void
  /** Tells `TypingHold` when the person starts or finishes typing in the bar, so agent input can wait. */
  readonly onTypingActivity?: ((phase: 'typing' | 'done' | 'keep-paused') => void) | undefined
  /** Stop the active session. */
  readonly onStop: () => void
  /** Close/dismiss the bar from `ready` or `finished`. */
  readonly onClose: () => void
  /** Collapse the bar to the floating orb. */
  readonly onCollapseOrb: () => void
  /** Expand from the dock icon back to the full bar. */
  readonly onExpandOrb: () => void
  /** Report whether a draft, focused input, drag, or interim speech must keep the open bar from docking. */
  readonly onHoldChange?: (held: boolean) => void
  /** Open the backing conversation in the main Orsus window. */
  readonly onOpenConversation: () => void
  /** Start a fresh task from `finished`. */
  readonly onNewTask: () => void
  /** Persist a new 3-position horizontal snap choice. */
  readonly onSnapPosition: (position: ScreenBarSnapPosition) => void
  /** Optional native top-rail drag move callback in screen coordinates (Electron bar window). */
  readonly onDragMoveScreen?: (screenX: number, grabOffsetX: number) => void
  /** Optional native top-rail drag release callback in screen coordinates (Electron bar window). */
  readonly onDragEndScreen?: (screenX: number, grabOffsetX: number) => void
  /** Approve a pending sensitive-step review (`⌘↵`) with optional grant scope. */
  readonly onApprove: (approvalId: string, scope?: ScreenBarReviewScope) => void
  /** Deny a pending sensitive-step review (`D`). */
  readonly onDeny: (approvalId: string) => void
  /** Answer a pending user question in the review card. */
  readonly onAnswerQuestion?: (questionId: string, answers: readonly ScreenBarQuestionItemAnswer[]) => void
  /** Hand control back to the person paused from a review card (`"I'll do it"`). */
  readonly onIllDoIt: (approvalId: string) => void
  /** Invoked when the person clicks the microphone button (retries or diagnoses even if `inputMode` is already `'voice'`). */
  readonly onMicClick?: (() => void) | undefined
  /** Open OS System Settings for one permission kind. */
  readonly onOpenPermissionSettings: (kind: ScreenBarPermissionKind) => void
  /** Trigger native OS prompt for Accessibility or Microphone. */
  readonly onPromptPermission: (kind: ScreenBarPermissionKind) => void
  /** Trigger an immediate live permission re-check. */
  readonly onRefreshPermissions: () => void
  /** Show the running Orsus app in Finder (macOS permission setup). */
  readonly onRevealApp?: () => void
  /** Quit and reopen Orsus after the person asks (macOS Screen Recording takes effect on relaunch). */
  readonly onRelaunchApp?: () => void
  /** Inform main process whether live permission polling should run. */
  readonly onPermissionsPollingChange?: (active: boolean) => void
  /** Complete first-use onboarding (`"Start"`). */
  readonly onCompleteFirstUse: () => void
  /** Dismiss first-use sheet temporarily (`"Not now"`). */
  readonly onDismissFirstUse: () => void
  /** Re-open the first-use onboarding and permissions sheet (`"Show again"`). */
  readonly onShowFirstUseAgain: () => void
  /** What the agent says in the current turn; it stays after the turn ended. */
  readonly reply?: ScreenBarReply | undefined
  /** Copy an answer to the system clipboard. */
  readonly onCopyAnswer?: ((text: string) => Promise<void>) | undefined
  /** Open an address from an answer outside Orsus. */
  readonly onOpenLink?: ((url: string) => void) | undefined
  /** Screenshot of the operation shown in the live row. */
  readonly picture?: string | undefined
  /** The person folded the step list; it stays folded for later tasks. */
  readonly stepsFolded?: boolean | undefined
  /** Remember whether the step list is folded. */
  readonly onStepsFoldedChange?: ((folded: boolean) => void) | undefined
  /** Report attached sheet height changes (`<= 360 px`) so the Electron window resizes cleanly. */
  readonly onSheetHeightChange?: (height: number) => void
}

/** Pointer travel that turns a grip press into a move. */
const DRAG_SLOP_PX = 3

const ACTIVITIES = {
  thinking: 'thinking', click: 'click', type: 'type', key: 'type', scroll: 'scroll', move: 'move', drag: 'drag',
  open: 'open', focus: 'read', capture: 'screenshot', look: 'read', select: 'select', other: 'move',
  wait: 'waiting', command: 'command', page: 'open', ask: 'needsYou',
} satisfies Record<ScreenBarOperation['kind'] | 'thinking', AgentActivityKind>

const SNAP_ORDER: readonly ScreenBarSnapPosition[] = ['left', 'center', 'right']

/**
 * Name one computer operation in the bar's language.
 * @param operation - Latest operation, or `undefined` before the first one.
 * @param t - Bar translator.
 * @returns Localized operation line.
 */
export function describeScreenBarOperation(operation: ScreenBarOperation | undefined, t: ScreenBarTranslate): string {
  if (operation === undefined) return t('bar.liveNoOperation')
  return operation.target === undefined ? t(`bar.op.${operation.kind}`)
    : t(`bar.opOn.${operation.kind}`, { target: operation.target })
}

/** Plain words for what this system does not allow; the rest of the bar works as usual. */
function platformLimits(report: ScreenBarPermissionsReport | undefined, t: ScreenBarTranslate): readonly string[] {
  if (report?.platform === 'win32') return report.elevation?.uipiBlocked === true ? [t('bar.limit.elevated')] : []
  if (report?.platform !== 'linux') return []
  const wayland = report.sessionType === 'wayland'
  return [
    ...(wayland ? [t('bar.limit.wayland')] : []),
    ...(wayland && !report.portals.globalShortcuts ? [t('bar.limit.shortcut')] : []),
    t('bar.limit.capture'),
  ]
}

function assertNeverState(value: never): never {
  throw new Error(`screen-bar: unexpected state ${String(value)}`)
}

/** Space above the bar that the desktop window leaves free, in CSS pixels. */
const SCREEN_EDGE_ROOM = 16
/** Room for one answer or question under the bar; the Desktop window allows the same height. */
const MAX_SHEET_HEIGHT = 480
/** Window growth while an answer is being written: a resize for each new line makes the window flicker on Windows. */
const STREAMING_HEIGHT_STEP = 64

const FAILURE_COPY: Record<ScreenBarFailureKind, ScreenBarKey> = {
  error: 'bar.failureError',
  'step-cap': 'bar.failureStepCap',
  'max-tokens': 'bar.failureMaxTokens',
  blocked: 'bar.failureBlocked',
  interrupted: 'bar.failureInterrupted',
}

/** Height the bar can take on this screen; 0 when the browser reports no screen. */
function readRoomHeight(): number {
  if (typeof window === 'undefined') return 0
  return Math.max(0, Math.floor(window.screen.availHeight) - SCREEN_EDGE_ROOM)
}

function detectReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function snapFromClientX(clientX: number, viewportWidth: number): ScreenBarSnapPosition {
  const width = Math.max(1, viewportWidth)
  const ratio = clientX / width
  if (ratio < 1 / 3) return 'left'
  if (ratio > 2 / 3) return 'right'
  return 'center'
}

function nextSnapForKey(current: ScreenBarSnapPosition, direction: -1 | 1): ScreenBarSnapPosition {
  const idx = SNAP_ORDER.indexOf(current)
  const next = Math.max(0, Math.min(SNAP_ORDER.length - 1, idx + direction))
  return SNAP_ORDER[next] ?? 'center'
}

/** Status line and corner badge of the dock icon. */
interface DockStatus {
  readonly status: string
  readonly badge?: 'paused' | 'done' | 'stopped' | 'failed'
}

function describeDockStatus(state: ScreenBarState, agent: string, t: ScreenBarTranslate): DockStatus {
  switch (state.kind) {
    case 'working':
      return { status: t('bar.dockWorking', { agent }) }
    case 'paused':
      return { status: t('bar.dockPaused'), badge: 'paused' }
    case 'teaching':
      return { status: t('bar.dockTeaching', { agent }) }
    case 'finished':
      if (state.outcome === 'done') return { status: t('bar.finishedDone'), badge: 'done' }
      if (state.outcome === 'stopped') return { status: t('bar.finishedStopped'), badge: 'stopped' }
      return { status: t('bar.finishedFailed'), badge: 'failed' }
    default:
      return { status: agent }
  }
}

/**
 * Pure presentation and interaction controller for the floating full-screen control bar.
 * Never steals keyboard focus during `working`, `paused`, `finished`, or `idle`, and never lets
 * `Escape` approve or deny a review decision.
 * @param props - Session state, live voice indicators, permissions report, and command callbacks.
 * @returns Floating bar, attached sheet, first-use sheet, or collapsed orb.
 */
export function ScreenBar({
  state,
  live,
  earlier = [],
  taskEpoch,
  thinking = false,
  snapPosition,
  agentName,
  t,
  config,
  orbMode = false,
  stopHint = false,
  shortcutLabel,
  inputMode,
  voice,
  focusInput = false,
  showFirstUse = false,
  permissionsReport,
  commandError,
  commandNotice,
  micNotice,
  stopWordNotice,
  devicePickerOpen = false,
  audioDevices = [],
  selectedAudioDeviceId,
  onSelectAudioDevice,
  onCloseDevicePicker,
  onRefreshAudioDevices,
  undelivered = '',
  onUndeliveredRestored,
  reducedMotion,
  now = () => Date.now(),
  onSubmit,
  onDismissTeaching,
  onToggleInputMode,
  onPin,
  onTypingActivity,
  onStop,
  onClose,
  onCollapseOrb,
  onExpandOrb,
  onOpenConversation,
  onNewTask,
  onSnapPosition,
  onDragMoveScreen,
  onDragEndScreen,
  onApprove,
  onDeny,
  onAnswerQuestion,
  onIllDoIt,
  onMicClick,
  onOpenPermissionSettings,
  onPromptPermission,
  onRefreshPermissions,
  onRevealApp,
  onRelaunchApp,
  onPermissionsPollingChange,
  onCompleteFirstUse,
  onDismissFirstUse,
  onShowFirstUseAgain,
  onSheetHeightChange,
  onHoldChange,
  stepsFolded = true,
  onStepsFoldedChange,
  picture,
  reply,
  onCopyAnswer,
  onOpenLink,
}: ScreenBarProps) {
  const isReduced = reducedMotion ?? detectReducedMotion()
  const resolvedShortcut = shortcutLabel ?? t('bar.shortcutToggleDefault')
  const [draft, setDraft] = useState('')
  const [dragDx, setDragDx] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [inputFocused, setInputFocused] = useState(false)
  const [localEscHint, setLocalEscHint] = useState(false)
  const [roomHeight, setRoomHeight] = useState(readRoomHeight)
  const [pauseProgress, setPauseProgress] = useState(0)
  const [pauseRemainingSec, setPauseRemainingSec] = useState(() => Math.ceil(config.pauseResumeMs / 1000))

  // Progress starts expanded. Ready suggestions stay opt-in.
  const [detailsChoice, setDetailsChoice] = useState<boolean | undefined>(undefined)
  const [hiddenReview, setHiddenReview] = useState<string | undefined>(undefined)
  const draggedRef = useRef(false)
  const panelKind = state.kind === 'paused' || state.kind === 'review' ? 'working' : state.kind
  useEffect(() => { setDetailsChoice(undefined) }, [panelKind, taskEpoch])

  const inputRef = useRef<HTMLInputElement | null>(null)
  const sheetHostRef = useRef<HTMLDivElement | null>(null)
  const dragOriginX = useRef<number | null>(null)
  const dragGrabOffsetX = useRef<number | null>(null)
  const lastEscAt = useRef<number>(0)
  const escTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const missingRequiredPermissions = !hasRequiredScreenPermissions(permissionsReport)
  const onboardingVisible = showFirstUse || (missingRequiredPermissions && (state.kind === 'ready' || state.kind === 'idle'))

  // Strict focus discipline: focus prompt ONLY on explicit ready/teaching text focus, NEVER during working/paused/finished/idle.
  useEffect(() => {
    if (orbMode || onboardingVisible) return
    if ((state.kind === 'ready' || state.kind === 'teaching') && (focusInput || inputMode === 'text')) {
      inputRef.current?.focus({ preventScroll: true })
    }
  }, [focusInput, inputMode, onboardingVisible, orbMode, state.kind])

  // The text field unmounts while the bar rests as its icon, so it no longer holds focus.
  useEffect(() => {
    if (orbMode) setInputFocused(false)
  }, [orbMode])

  const showsSteps = state.kind === 'working' || state.kind === 'paused'
  const detailsOpen = showsSteps ? !(detailsChoice === undefined ? stepsFolded : !detailsChoice) : detailsChoice ?? false
  const asking = state.kind === 'working' && live?.operation?.kind === 'ask'
  const held = !orbMode && (
    state.kind === 'finished'
    || asking
    || detailsOpen
    || devicePickerOpen
    || micNotice !== undefined
    || draft.trim().length > 0
    || inputFocused
    || dragging
    || voice.interimText.trim().length > 0
    || state.kind === 'review'
  )
  useEffect(() => {
    onHoldChange?.(held)
  }, [held, onHoldChange])

  // The draft as last restored from an undelivered instruction.
  const restoredRef = useRef('')

  // Clear stale draft when transitioning to finished or idle. An unedited restored instruction was never
  // delivered, so it stays for the next task.
  useEffect(() => {
    if (state.kind === 'finished' || state.kind === 'idle') {
      setDraft(current => current === restoredRef.current ? current : '')
    }
  }, [state.kind])

  // Declared after the clear above, so a restored instruction outlasts the state change that brings the field back.
  // A finished task has no field; the sheet shows the text until the person starts a new task.
  useEffect(() => {
    if (undelivered === '' || state.kind === 'finished') return
    setDraft((current) => {
      restoredRef.current = current === '' ? undelivered : `${undelivered} ${current}`
      return restoredRef.current
    })
    onUndeliveredRestored?.()
  }, [onUndeliveredRestored, state.kind, undelivered])

  // Paused 2.5 s stillness countdown ring + screen-reader remaining seconds.
  useEffect(() => {
    if (state.kind !== 'paused') {
      setPauseProgress(0)
      return
    }
    const resumeAfterMs = state.resumeAfterMs ?? config.pauseResumeMs
    if (state.pinned) {
      setPauseProgress(0)
      setPauseRemainingSec(Math.ceil(resumeAfterMs / 1000))
      return
    }
    const update = (): void => {
      const elapsed = Math.max(0, now() - state.since)
      const ratio = Math.min(1, elapsed / resumeAfterMs)
      setPauseProgress(ratio)
      setPauseRemainingSec(Math.max(0, Math.ceil((resumeAfterMs - elapsed) / 1000)))
      if (ratio >= 1) window.clearInterval(timer)
    }
    // Reduced motion shows whole seconds only, so it needs no frame-rate timer.
    const timer = window.setInterval(update, isReduced ? 500 : 50)
    update()
    return () => { window.clearInterval(timer) }
  }, [config.pauseResumeMs, isReduced, now, state])

  const answerStreaming = reply?.streaming === true
  // Report attached sheet height changes to the Electron bar window.
  useEffect(() => {
    if (onSheetHeightChange === undefined) return
    const host = sheetHostRef.current
    // The icon layout ignores the sheet; keeping the last height lets the bar reopen at its full size at once.
    if (orbMode || host === null) return
    const emitHeight = (): void => {
      setRoomHeight(readRoomHeight())
      const rawHeight = Math.ceil(host.getBoundingClientRect().height)
      const needed = rawHeight > 0 ? rawHeight + 16 : 0
      const stepped = answerStreaming ? Math.ceil(needed / STREAMING_HEIGHT_STEP) * STREAMING_HEIGHT_STEP : needed
      const measured = Math.min(MAX_SHEET_HEIGHT, stepped)
      onSheetHeightChange(measured)
    }
    emitHeight()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(emitHeight)
    observer.observe(host)
    return () => { observer.disconnect() }
  }, [answerStreaming, commandError, devicePickerOpen, micNotice, onSheetHeightChange, onboardingVisible, orbMode, state, stopWordNotice])

  // Cleanup double-Esc hint timer on unmount.
  useEffect(() => () => {
    if (escTimerRef.current !== undefined) clearTimeout(escTimerRef.current)
  }, [])

  // Local double-Esc handling inside the bar window; strictly inert during `review`.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      // oxlint-disable-next-line typescript/no-deprecated -- Some IMEs report composition only through keyCode 229.
      if (event.isComposing || event.keyCode === 229) return
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // A held key repeats; the stop chord takes two presses.
      if (event.repeat) return
      if (devicePickerOpen) {
        event.preventDefault()
        onCloseDevicePicker?.()
        return
      }
      // Safety invariant: Esc NEVER approves, denies, or cancels a pending review.
      if (state.kind === 'review') {
        event.preventDefault()
        return
      }
      if (onboardingVisible) {
        event.preventDefault()
        onDismissFirstUse()
        return
      }
      if (state.kind === 'idle' || state.kind === 'finished') return
      const timestamp = now()
      if (timestamp - lastEscAt.current <= config.stopChordMs) {
        lastEscAt.current = 0
        setLocalEscHint(false)
        if (escTimerRef.current !== undefined) clearTimeout(escTimerRef.current)
        if (state.kind === 'ready') {
          onClose()
        } else {
          onStop()
        }
        return
      }
      lastEscAt.current = timestamp
      setLocalEscHint(true)
      if (escTimerRef.current !== undefined) clearTimeout(escTimerRef.current)
      escTimerRef.current = setTimeout(() => {
        setLocalEscHint(false)
        lastEscAt.current = 0
      }, config.stopChordMs)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [config.stopChordMs, now, onClose, onDismissFirstUse, onStop, onboardingVisible, state.kind])

  const submitPrompt = (raw: string): void => {
    if (onboardingVisible) return
    const trimmed = raw.trim()
    if (trimmed.length === 0) return
    if (state.kind === 'review' && state.review?.kind === 'question' && state.review.allowCustom !== false && onAnswerQuestion !== undefined) {
      const questionStepId = state.review.questions?.[0]?.id ?? state.review.questionItemId ?? 'q1'
      setDraft('')
      onTypingActivity?.('done')
      onAnswerQuestion(state.review.id || state.approval, [{ id: questionStepId, selected: [], custom: trimmed }])
      return
    }
    setDraft('')
    onTypingActivity?.('done')
    onSubmit(trimmed)
  }

  const handleGripPointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    dragOriginX.current = event.clientX
    draggedRef.current = false
    if (onDragMoveScreen !== undefined && onDragEndScreen !== undefined) {
      const winLeft = typeof window.screenX === 'number' && Number.isFinite(window.screenX) ? window.screenX : 0
      const rawOffset = event.screenX - winLeft
      const maxOffset = typeof window.outerWidth === 'number' && window.outerWidth > 0 ? window.outerWidth : 560
      dragGrabOffsetX.current = Math.max(0, Math.min(maxOffset, rawOffset))
    } else {
      dragGrabOffsetX.current = null
    }
    setDragging(true)
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      try { event.currentTarget.setPointerCapture(event.pointerId) } catch (_error) {
        // Synthetic test pointer events without an active pointer id safely skip capture.
      }
    }
  }

  const handleGripPointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (dragOriginX.current === null) return
    if (Math.abs(event.clientX - dragOriginX.current) > DRAG_SLOP_PX) draggedRef.current = true
    if (!draggedRef.current) return
    if (dragGrabOffsetX.current !== null && onDragMoveScreen !== undefined) {
      onDragMoveScreen(event.screenX, dragGrabOffsetX.current)
      return
    }
    setDragDx(event.clientX - dragOriginX.current)
  }

  const handleGripPointerUp = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (dragOriginX.current === null) return
    if (Math.abs(event.clientX - dragOriginX.current) > DRAG_SLOP_PX) draggedRef.current = true
    const grabOffset = dragGrabOffsetX.current
    dragOriginX.current = null
    dragGrabOffsetX.current = null
    setDragging(false)
    setDragDx(0)
    if (!draggedRef.current) return
    if (grabOffset !== null && onDragEndScreen !== undefined) {
      onDragEndScreen(event.screenX, grabOffset)
      return
    }
    const nextPos = snapFromClientX(event.clientX, window.innerWidth)
    onSnapPosition(nextPos)
  }

  const handleGripKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      onSnapPosition(nextSnapForKey(snapPosition, -1))
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      onSnapPosition(nextSnapForKey(snapPosition, 1))
    }
  }

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    // Enter and Escape that act on an input-method candidate belong to the input method.
    // oxlint-disable-next-line typescript/no-deprecated -- Some IMEs report composition only through keyCode 229.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter') {
      event.preventDefault()
      submitPrompt(draft.length > 0 ? draft : voice.interimText)
      return
    }
    if (event.key === 'Escape' && draft.length > 0) {
      // Esc in a non-empty field clears the text first without stopping or closing.
      event.preventDefault()
      event.stopPropagation()
      setDraft('')
      if (!inputFocused) onTypingActivity?.('done')
    }
  }

  const trimmedAgentName = agentName.trim()
  const useBrandGlyph = trimmedAgentName.length === 0 || trimmedAgentName.toLowerCase() === 'orsus'
  const avatarGlyph = useBrandGlyph ? (
    <svg width={14} height={14} viewBox="0 0 1024 1024" fill="none" aria-hidden="true" data-orsus-mark="true">
      <path fill="currentColor" d={ORSUS_LUNAR_MARK_PATH} />
    </svg>
  ) : trimmedAgentName.slice(0, 1).toUpperCase()
  const activeEscHint = stopHint || localEscHint
  const cloudProvider = voice.provider?.location === 'cloud' ? voice.provider : undefined
  const effectiveInputValue = draft.length > 0 ? draft : voice.interimText
  const canSendText = effectiveInputValue.trim().length > 0

  const limits = platformLimits(permissionsReport, t)
  const limitNotes = limits.map(text => <p key={text} className={css.hint} data-screen-bar-limit="true">{text}</p>)
  // A waiting question outranks newer text: the run cannot go on without the answer.
  const activity = ACTIVITIES[live?.operation?.kind === 'ask' ? 'ask' : thinking ? 'thinking' : live?.operation?.kind ?? 'thinking']
  const stateActivity: AgentActivityKind | undefined = state.kind === 'working' ? activity
    : state.kind === 'paused' ? 'paused' : state.kind === 'review' ? 'needsYou'
      : state.kind === 'finished' && state.outcome === 'done' ? 'done' : undefined
  const activityGlyph = stateActivity === undefined ? avatarGlyph
    : <ActivityGlyph kind={stateActivity} size={15} still={isReduced} />
  const pictureLabels = { show: t('bar.stepPicture'), hide: t('bar.stepPictureClose') }
  const stepList = (
    <StepList label={t('bar.earlier')} pictureLabels={pictureLabels} steps={earlier.map(step => ({
      id: step.id,
      at: step.at,
      kind: 'text' in step ? 'thinking' : 'takeover' in step ? 'paused' : ACTIVITIES[step.operation],
      text: 'text' in step ? step.text
        : 'takeover' in step ? t(step.takeover === 'mouse' ? 'bar.stepTakeoverMouse'
          : step.takeover === 'keyboard' ? 'bar.stepTakeoverKeyboard' : 'bar.stepTakeover', { seconds: step.seconds })
          : describeScreenBarOperation({ kind: step.operation, ...(step.target === undefined ? {} : { target: step.target }) }, t),
      ...('picture' in step ? { picture: step.picture } : {}),
    }))} />
  )
  const copyAnswer = async (text: string): Promise<void> => { await onCopyAnswer?.(text) }
  const openLink = (url: string): void => { onOpenLink?.(url) }
  const answerShown = showsSteps && reply !== undefined && reply.text !== '' ? reply : undefined
  const liveSheet = (
    <div className={css.sheet} data-kind="live" role="group" aria-label={t('bar.liveLabel')}>
      {answerShown === undefined && (
        <div className={css.liveRow} data-live="thought">
          <span className={css.liveTag}><ActivityGlyph kind="thinking" size={13} still />{t('bar.liveThought')}</span>
          <span className={css.liveThought}>{live?.thought ?? t('bar.liveThinking')}</span>
        </div>
      )}
      <div className={css.liveRow} data-live="operation">
        <span className={css.liveTag}><ActivityGlyph kind={activity} size={13} still={isReduced || state.kind === 'paused'} />{t('bar.liveOperation')}</span>
        <span className={css.liveOperation}>{describeScreenBarOperation(live?.operation, t)}</span>
      </div>
      {picture !== undefined && <StepPicture src={picture} labels={pictureLabels} />}
      {asking && (
        <button type="button" className={css.actionButton} data-variant="primary" onClick={onOpenConversation}>
          {t('bar.answer')}
        </button>
      )}
      {earlier.length > 0 && (
        <div className={css.earlier}>
          <span className={css.liveTag}>{t('bar.earlier')}</span>
          {stepList}
        </div>
      )}
      {limitNotes}
    </div>
  )

  const defaultSuggestions: readonly ScreenBarSuggestion[] = [
    { id: 'teach', kind: 'teach', prompt: t('bar.suggestionTeach') },
    { id: 'do', kind: 'do', prompt: t('bar.suggestionDo') },
  ]

  const gripProgress = state.kind === 'paused' && !state.pinned ? pauseProgress : 0
  const gripControl = (
    <button
      type="button"
      className={css.grip}
      aria-label={t('bar.gripLabel')}
      title={t('bar.gripHint')}
      data-screen-bar-grip="true"
      data-working={state.kind === 'working' ? 'true' : undefined}
      data-tone={state.kind === 'paused' ? 'person' : state.kind === 'review' || asking ? 'review' : undefined}
      style={{ '--screen-bar-progress': `${gripProgress * 360}deg` } as CSSProperties}
      onClick={() => {
        if (!draggedRef.current) onCollapseOrb()
        draggedRef.current = false
      }}
      onPointerDown={handleGripPointerDown}
      onPointerMove={handleGripPointerMove}
      onPointerUp={handleGripPointerUp}
      onPointerCancel={handleGripPointerUp}
      onKeyDown={handleGripKeyDown}
    >
      <span className={css.avatar} aria-hidden="true">{activityGlyph}</span>
    </button>
  )

  const cloudSpeechBadge = cloudProvider !== undefined ? (
    <span
      className={css.cloudBadge}
      title={t('bar.cloudSpeechTitle', { provider: cloudProvider.name })}
      aria-label={t('bar.cloudSpeechTitle', { provider: cloudProvider.name })}
      data-cloud-speech="true"
    >
      <Cloud size={12} aria-hidden="true" />
      <span>{t('bar.cloudSpeechBadge')}</span>
    </span>
  ) : null

  const micLabel = voice.listening ? t('bar.micListening')
    : cloudProvider === undefined ? t('bar.micMuted') : t('bar.micMutedCloud')
  const micToggleControl = (
    <button
      type="button"
      className={css.iconButton}
      aria-pressed={voice.listening}
      aria-label={micLabel}
      title={micNotice?.message ?? micLabel}
      data-screen-bar-mic="true"
      data-mic-blocked={micNotice !== undefined && !voice.listening ? 'true' : undefined}
      onClick={() => {
        if (onMicClick !== undefined) {
          onMicClick()
          return
        }
        onToggleInputMode(voice.listening ? 'text' : 'voice')
      }}
    >
      {/* The icon shows the state: coloured while it listens, crossed out while something keeps it off. */}
      {micNotice !== undefined && !voice.listening
        ? <MicOff size={16} aria-hidden="true" />
        : <Mic size={16} aria-hidden="true" />}
    </button>
  )

  const waveform = voice.listening ? (
    <VoiceWaveform level={voice.level} active={voice.listening} fps={config.waveformFps} reducedMotion={isReduced} />
  ) : null

  /** One icon button of the bar. */
  const barButton = (label: string, onClick: (() => void) | undefined, icon: ReactElement, data?: { readonly tone?: 'primary'; readonly disabled?: boolean; readonly reason?: string }) => (
    <button
      type="button"
      className={css.iconButton}
      data-tone={data?.tone}
      disabled={data?.disabled}
      aria-label={label}
      title={data?.reason ?? label}
      onClick={onClick}
    >
      {icon}
    </button>
  )
  const stopControl = barButton(t('bar.stop'), onStop, <Square size={14} fill="currentColor" aria-hidden="true" />)
  const returnControl = barButton(t('bar.showInOrsus'), onOpenConversation, <ExternalLink size={16} aria-hidden="true" />)
  const closeControl = barButton(t('bar.close'), onClose, <X size={16} aria-hidden="true" />)
  const pauseControl = barButton(
    t('bar.pause'),
    () => {
      onTypingActivity?.('keep-paused')
      onPin(true)
    },
    <Hand size={16} aria-hidden="true" />,
  )
  /** The Host pauses only a working session, so the button states why it is unavailable elsewhere. */
  const unavailablePause = (reason: string) => barButton(
    t('bar.pause'), undefined, <Hand size={16} aria-hidden="true" />, { disabled: true, reason },
  )
  const sendControl = (value: string) => barButton(
    t('bar.send'),
    () => { submitPrompt(value) },
    <ArrowUp size={16} aria-hidden="true" />,
    { tone: 'primary', disabled: value.trim().length === 0 },
  )

  /** The instruction field every state but `finished` keeps in the bar. */
  const instructionField = (value: string, placeholder: string, ref?: typeof inputRef) => (
    <input
      ref={ref}
      type="text"
      autoComplete="off"
      className={css.input}
      value={value}
      placeholder={placeholder}
      aria-label={t('bar.inputLabel')}
      title={placeholder}
      onChange={(event) => {
        const nextVal = event.target.value
        setDraft(nextVal)
        if (nextVal.length > 0) onTypingActivity?.('typing')
      }}
      onKeyDown={handleInputKeyDown}
      onFocus={() => {
        setInputFocused(true)
        onTypingActivity?.('typing')
      }}
      onBlur={() => {
        setInputFocused(false)
        if (draft.trim().length === 0) onTypingActivity?.('done')
      }}
    />
  )

  /** Disclosure between the field and the buttons. */
  const statusControl = (label: string, expanded: boolean, onToggle: () => void, summary?: string, progress?: string) => (
    <button type="button" className={css.status} aria-expanded={expanded} aria-label={label} title={label} onClick={onToggle}>
      {summary !== undefined && <span className={css.statusSummary} role="status">{summary}</span>}
      {progress !== undefined && (
        <span className={css.meter} role="progressbar" aria-label={t('bar.progress')} aria-valuetext={progress} />
      )}
      <ChevronDown size={14} aria-hidden="true" />
    </button>
  )
  /** Title line with the quiet status line under it, so neither shortens the other. */
  const titled = (field: ReactElement, status: ReactElement): ReactElement => <div className={css.titled}>{field}{status}</div>
  const detailsControl = (summary?: string, progress?: string) => statusControl(
    detailsOpen ? t('bar.detailsHide') : t('bar.detailsShow'),
    detailsOpen,
    () => {
      setDetailsChoice(!detailsOpen)
      if (showsSteps) onStepsFoldedChange?.(detailsOpen)
    },
    summary,
    progress,
  )

  if (orbMode && state.kind !== 'review' && !onboardingVisible) {
    const dock = describeDockStatus(state, trimmedAgentName.length > 0 ? trimmedAgentName : config.defaultAgentName, t)
    const detail = (state.kind === 'working' || state.kind === 'paused') && live?.operation !== undefined
      ? describeScreenBarOperation(live.operation, t)
      : undefined
    const dockLabel = detail === undefined
      ? t('bar.dockLabel', { status: dock.status, shortcut: resolvedShortcut })
      : t('bar.dockLabelDetail', { status: dock.status, detail, shortcut: resolvedShortcut })
    const stoppable = state.kind === 'working' || state.kind === 'paused' || state.kind === 'teaching'
    // On the focused icon one Esc stops; the two-press chord is for the open bar.
    const stopOnEscape = (event: ReactKeyboardEvent): void => {
      // oxlint-disable-next-line typescript/no-deprecated -- Some IMEs report composition only through keyCode 229.
      if (!stoppable || event.key !== 'Escape' || event.repeat || event.nativeEvent.isComposing || event.keyCode === 229) return
      event.preventDefault()
      onStop()
    }
    return (
      <div className={css.stage}>
        <div
          className={css.container}
          data-pos={snapPosition}
          data-state={state.kind}
          style={{ '--screen-bar-dx': '0px' } as CSSProperties}
        >
          <button
            type="button"
            className={css.dockTile}
            data-screen-bar-orb="true"
            data-orb-listening={voice.listening ? 'true' : undefined}
            data-dock-status={dock.badge ?? state.kind}
            aria-label={dockLabel}
            title={dockLabel}
            onClick={onExpandOrb}
            onKeyDown={stopOnEscape}
          >
            <span className={css.dockGlyph} aria-hidden="true">{activityGlyph}</span>
            {dock.badge !== undefined && (
              <span className={css.dockBadge} data-badge={dock.badge} aria-hidden="true">
                {dock.badge === 'paused' && <Pause size={12} strokeWidth={2.5} />}
                {dock.badge === 'done' && <Check size={12} strokeWidth={2.75} />}
                {dock.badge === 'stopped' && <Square size={7} strokeWidth={2.75} />}
                {dock.badge === 'failed' && <CircleAlert size={12} strokeWidth={2.5} />}
              </span>
            )}
            {(state.kind === 'working' || voice.listening) && (
              <span className={css.dockDot} data-listening={voice.listening ? 'true' : undefined} aria-hidden="true" />
            )}
          </button>
          {stoppable && (
            <button type="button" className={css.dockStop} data-screen-bar-orb-stop="true" aria-label={t('bar.stop')}
              title={t('bar.stop')} onClick={onStop} onKeyDown={stopOnEscape}>
              <Square size={9} fill="currentColor" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    )
  }

  let pillTone: 'default' | 'review' | 'paused' = 'default'
  let pillContent: ReactElement
  let sheetContent: ReactElement | null = null
  let heard: { readonly speaker: 'user' | 'agent'; readonly text: string } | undefined

  switch (state.kind) {
    case 'idle':
    case 'ready': {
      const placeholder = inputMode === 'voice' && voice.listening
        ? t('bar.placeholderListening', { agent: agentName })
        : t('bar.placeholderTyping', { agent: agentName })
      const suggestions = state.kind === 'ready' && state.suggestions !== undefined && state.suggestions.length > 0
        ? state.suggestions
        : defaultSuggestions
      pillContent = (
        <>
          {gripControl}
          {instructionField(effectiveInputValue, placeholder, inputRef)}
          {voice.speculativeText !== undefined && (
            <span className={css.speculativeBadge} data-speculative-active="true">
              {t('bar.speculativeBadge')}
            </span>
          )}
          {waveform}
          {cloudSpeechBadge}
          {detailsControl()}
          {micToggleControl}
          {sendControl(effectiveInputValue)}
          {closeControl}
        </>
      )
      sheetContent = state.kind === 'ready' && detailsOpen ? (
        <div className={css.sheet} data-kind="suggestions">
          {suggestions.map(item => (
            <button
              key={item.id}
              type="button"
              className={css.suggestionButton}
              onClick={() => { submitPrompt(item.prompt) }}
            >
              {item.kind === 'teach'
                ? <Lightbulb size={14} className={css.suggestionIcon} aria-hidden="true" />
                : <Play size={14} className={css.suggestionIcon} aria-hidden="true" />}
              <span>{item.prompt}</span>
            </button>
          ))}
          <button type="button" className={css.suggestionButton} onClick={onShowFirstUseAgain}>
            <HelpCircle size={14} className={css.suggestionIcon} aria-hidden="true" />
            <span>{t('bar.howItWorksButton')}</span>
          </button>
          <span className={css.hint}>{t('bar.readyHint')}</span>
          {limitNotes}
        </div>
      ) : null
      break
    }

    case 'teaching': {
      const placeholder = inputMode === 'voice' && voice.listening
        ? t('bar.placeholderListening', { agent: agentName })
        : t('bar.placeholderTyping', { agent: agentName })
      const followUp = state.followUpPrompt ?? t('bar.teachingDoItPrompt')
      pillContent = (
        <>
          {gripControl}
          {instructionField(effectiveInputValue, placeholder, inputRef)}
          {waveform}
          {cloudSpeechBadge}
          {stopControl}
          {micToggleControl}
          {canSendText ? sendControl(effectiveInputValue) : unavailablePause(t('bar.pauseUnavailableTeaching'))}
          {returnControl}
        </>
      )
      sheetContent = (
        <div className={css.sheet} data-kind="teaching">
          {state.question !== undefined && state.question.length > 0 && (
            <div className={css.teachQuestion}>
              <span className={css.speakerTag}>{t('bar.speakerYou')}</span>
              <span>{state.question}</span>
            </div>
          )}
          {state.answer !== undefined && state.answer.length > 0 && (
            <p className={css.teachAnswer}>{state.answer}</p>
          )}
          {state.marks.length > 0 && (
            <ol className={css.teachList} aria-label={t('bar.teachingHeader')}>
              {state.marks.map(mark => (
                <li key={`${mark.n}-${mark.label}`} className={css.teachStep}>
                  <span
                    className={css.teachIndex}
                    aria-label={t('bar.teachingStepNumber', { n: mark.n })}
                  >
                    {mark.n}
                  </span>
                  <span>{mark.label}</span>
                </li>
              ))}
            </ol>
          )}
          <div className={css.actionRow}>
            <button
              type="button"
              className={css.actionButton}
              data-variant="primary"
              onClick={() => { submitPrompt(followUp) }}
            >
              <Play size={14} aria-hidden="true" />
              <span>{state.followUpPrompt ?? t('bar.teachingDoIt')}</span>
            </button>
            <button
              type="button"
              className={css.actionButton}
              data-variant="ghost"
              onClick={() => { onDismissTeaching?.() }}
            >
              {t('bar.teachingGotIt')}
            </button>
          </div>
        </div>
      )
      break
    }

    case 'working': {
      const stepCount = state.stepCount ?? state.step?.stepIndex
      const step = stepCount !== undefined && stepCount > 0 ? t('bar.stepCount', { count: stepCount }) : undefined
      const activity = live?.task ?? state.step?.label ?? t('bar.starting')
      if (voice.interimText.length > 0) heard = { speaker: 'user', text: voice.interimText }
      else if (state.heardEcho !== undefined) heard = state.heardEcho
      pillContent = (
        <>
          {gripControl}
          {titled(instructionField(draft, activity), detailsControl(step, step ?? activity))}
          {waveform}
          {cloudSpeechBadge}
          {stopControl}
          {micToggleControl}
          {draft.trim().length > 0 ? sendControl(draft) : pauseControl}
          {returnControl}
        </>
      )
      // A question opens the sheet even when steps are folded.
      sheetContent = detailsOpen || asking ? liveSheet : null
      break
    }

    case 'paused': {
      pillTone = 'paused'
      const countdownLabel = t('bar.pausedCountdown', { seconds: pauseRemainingSec })
      if (voice.interimText.length > 0) heard = { speaker: 'user', text: voice.interimText }
      pillContent = (
        <>
          {gripControl}
          {titled(
            instructionField(effectiveInputValue, t('bar.paused')),
            detailsControl(state.pinned ? t('bar.pausedByYou') : countdownLabel),
          )}
          {waveform}
          {cloudSpeechBadge}
          {stopControl}
          {micToggleControl}
          {effectiveInputValue.trim().length > 0 ? sendControl(effectiveInputValue)
            : barButton(t('bar.resume'), () => { onPin(false) }, <Play size={14} fill="currentColor" aria-hidden="true" />)}
          {returnControl}
        </>
      )
      sheetContent = detailsOpen ? (
        <>
          <div className={css.sheet} data-kind="paused">
            <span role="status" aria-live="assertive">
              {state.pinned ? t('bar.pausedPinned', { agent: agentName }) : t('bar.pausedControl', { agent: agentName })}
            </span>
            {!state.pinned && (
              <span
                className={css.meter}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(pauseProgress * 100)}
                aria-valuetext={countdownLabel}
                data-countdown-ring="true"
              />
            )}
            {!state.pinned && (
              <button
                type="button"
                className={css.actionButton}
                data-variant="secondary"
                onClick={() => {
                  onTypingActivity?.('keep-paused')
                  onPin(true)
                }}
              >
                {t('bar.stayPaused')}
              </button>
            )}
          </div>
          {liveSheet}
        </>
      ) : null
      break
    }

    case 'review': {
      pillTone = 'review'
      const reviewMatches = state.review !== undefined
        && (state.review.id === state.approval || state.review.approvalId === state.approval)
      const fallbackReview: ScreenBarReviewCardData = reviewMatches
        ? state.review
        : {
          id: state.approval,
          kind: 'approval',
          title: t('bar.reviewBarTitle'),
          scopes: ['once'],
          queue: { index: 1, total: 1 },
          canDecide: false,
        }
      const reviewTitle = fallbackReview.title || fallbackReview.question || t('bar.reviewBarTitle')
      const reviewOpen = hiddenReview !== state.approval
      if (voice.interimText.length > 0) heard = { speaker: 'user', text: voice.interimText }
      pillContent = (
        <>
          {gripControl}
          {titled(instructionField(effectiveInputValue, t('bar.reviewBarTitle')), statusControl(
            reviewOpen ? t('bar.reviewHide') : t('bar.reviewShow'),
            reviewOpen,
            () => { setHiddenReview(reviewOpen ? state.approval : undefined) },
            t('bar.reviewPending'),
            reviewTitle,
          ))}
          {waveform}
          {cloudSpeechBadge}
          {stopControl}
          {micToggleControl}
          {effectiveInputValue.trim().length > 0 ? sendControl(effectiveInputValue) : unavailablePause(t('bar.pauseUnavailableReview'))}
          {returnControl}
        </>
      )
      sheetContent = (
        <ReviewCard
          collapsed={!reviewOpen}
          pendingDetails={!reviewMatches}
          approvalId={state.approval}
          review={fallbackReview}
          agentName={agentName}
          customDraft={draft}
          onConsumeCustomDraft={() => { setDraft('') }}
          t={t}
          onApprove={onApprove}
          onDeny={onDeny}
          {...(onAnswerQuestion === undefined ? {} : { onAnswerQuestion })}
          onIllDoIt={onIllDoIt}
          onDetails={onOpenConversation}
        />
      )
      break
    }

    case 'finished': {
      const outcomeLabel = state.outcome === 'done'
        ? t('bar.finishedDone')
        : state.outcome === 'stopped' ? t('bar.finishedStopped') : t('bar.finishedFailed')
      const answer = reply ?? (state.summary === undefined || state.summary === '' ? undefined : { text: state.summary, streaming: false })
      pillContent = (
        <>
          {gripControl}
          {instructionField(effectiveInputValue, t('bar.placeholderReply', { agent: agentName }))}
          {waveform}
          {cloudSpeechBadge}
          {micToggleControl}
          {sendControl(effectiveInputValue)}
          {closeControl}
        </>
      )
      sheetContent = (
        <AnswerCard
          reply={answer}
          agentName={agentName}
          t={t}
          outcome={{ kind: state.outcome, label: outcomeLabel }}
          onCopy={copyAnswer}
          onOpenLink={openLink}
          actions={(
            <div className={css.actionRow}>
              <button type="button" className={css.actionButton} data-variant="primary" onClick={onNewTask}>
                {t('bar.continue')}
              </button>
              {earlier.length > 0 && (
                <button type="button" className={css.actionButton} aria-expanded={detailsOpen}
                  onClick={() => { setDetailsChoice(!detailsOpen) }}>
                  {t('bar.reviewSteps')}
                </button>
              )}
              <button type="button" className={css.actionButton} data-variant="ghost" onClick={onOpenConversation}>
                {t('bar.openConversation')}
              </button>
            </div>
          )}
        >
          {state.failure !== undefined && (
            <div className={css.failure}>
              <p>{t(FAILURE_COPY[state.failure.kind])}</p>
              {state.failure.detail !== undefined && (
                <details>
                  <summary>{t('bar.failureDetails')}</summary>
                  <span>{state.failure.detail}</span>
                </details>
              )}
            </div>
          )}
          {state.unverifiedInputNotice !== undefined && state.unverifiedInputNotice.length > 0 && (
            <p className={css.unverifiedNotice} role="status">{state.unverifiedInputNotice}</p>
          )}
          {state.checks !== undefined && state.checks.length > 0 && (
            <ul className={css.checksList}>
              {state.checks.map(check => (
                <li key={check.id} className={css.checkItem}>
                  <Check size={14} className={css.checkIcon} aria-hidden="true" />
                  <span>{check.text}</span>
                </li>
              ))}
            </ul>
          )}
          {undelivered !== '' && <p className={css.unverifiedNotice}>{undelivered}</p>}
          {detailsOpen && earlier.length > 0 && <div className={css.finishedSteps}>{stepList}</div>}
        </AnswerCard>
      )
      break
    }

    default:
      assertNeverState(state)
  }

  const holdsFocusRole = onboardingVisible
    || state.kind === 'ready'
    || state.kind === 'teaching'
    || state.kind === 'review'

  // During a review the bar moves away from the marked target so that it stays unobstructed.
  const reviewCenterX = state.kind === 'review' ? state.review?.targetCenterRatioX : undefined
  const effectiveSnapPosition: ScreenBarSnapPosition = reviewCenterX !== undefined && reviewCenterX > 0.6
    ? 'left'
    : reviewCenterX !== undefined && reviewCenterX < 0.4
      ? 'right'
      : snapPosition

  return (
    <div
      className={css.stage}
      role={holdsFocusRole ? 'dialog' : 'region'}
      aria-label={state.kind === 'ready' || state.kind === 'idle'
        ? t('bar.dialogReady')
        : t('bar.dialogActive', { agent: agentName })}
      data-screen-bar-state={state.kind}
      style={roomHeight > 0 ? { '--screen-bar-room': `${roomHeight}px` } as CSSProperties : undefined}
    >
      <div
        className={css.container}
        data-pos={effectiveSnapPosition}
        data-dragging={dragging ? 'true' : undefined}
        style={{ '--screen-bar-dx': `${dragDx}px` } as CSSProperties}
      >
        <div
          className={css.pill}
          role="toolbar"
          aria-label={t('bar.toolbar')}
          data-tone={pillTone}
        >
          {pillContent}
        </div>
        <div ref={sheetHostRef} className={css.sheetHost}>
          {commandError && (
            <div role={commandNotice?.waiting ? 'status' : 'alert'} className={css.untrustedNotice}>
              <div className={css.noticeBody}>
                <span>{commandError}</span>
                {commandNotice?.detail && (
                  <details>
                    <summary>{commandNotice.detail.label}</summary>
                    <span>{commandNotice.detail.text}</span>
                  </details>
                )}
              </div>
              {commandNotice?.action && (
                <button type="button" className={css.noticeAction} onClick={commandNotice.action.run}>
                  {commandNotice.action.label}
                </button>
              )}
            </div>
          )}
          {!onboardingVisible && activeEscHint && (
            <div className={css.feedback} role="status" aria-live="assertive">{t('bar.escOnceHint')}</div>
          )}
          {!onboardingVisible && !activeEscHint && stopWordNotice !== undefined && (
            <div className={css.feedback} role="status" aria-live="polite" data-stop-word-notice="true">
              {stopWordNotice}
            </div>
          )}
          {!onboardingVisible && !activeEscHint && heard !== undefined && (
            <div className={css.feedback} role="status" aria-live="polite">
              <span className={css.speakerTag}>{heard.speaker === 'user' ? t('bar.speakerYou') : agentName}</span>
              <span>{heard.text}</span>
            </div>
          )}
          {!onboardingVisible && micNotice !== undefined && (
            <div
              role={micNotice.waiting ? 'status' : 'alert'}
              className={css.micNotice}
              data-screen-bar-mic-notice={micNotice.reason}
            >
              <span className={css.micNoticeText}>{micNotice.message}</span>
              {micNotice.action !== undefined && (
                <button
                  type="button"
                  className={css.noticeAction}
                  onClick={micNotice.action.run}
                >
                  {micNotice.action.label}
                </button>
              )}
            </div>
          )}
          {!onboardingVisible && devicePickerOpen && (
            <div
              className={css.devicePicker}
              role="radiogroup"
              aria-label={t('bar.mic.devicePickerLabel')}
              data-screen-bar-device-picker="true"
            >
              <div className={css.devicePickerHeader}>
                <span>{t('bar.mic.devicePickerLabel')}</span>
                {onRefreshAudioDevices !== undefined && (
                  <button type="button" className={css.reviewInlineToggle} onClick={onRefreshAudioDevices}>
                    {t('bar.mic.deviceRefresh')}
                  </button>
                )}
              </div>
              <button
                type="button"
                role="radio"
                aria-checked={selectedAudioDeviceId === undefined}
                className={css.devicePickerItem}
                onClick={() => { onSelectAudioDevice?.(undefined) }}
              >
                <span>{t('bar.mic.deviceDefault')}</span>
                {selectedAudioDeviceId === undefined && <Check size={14} aria-hidden="true" />}
              </button>
              {audioDevices.length === 0 ? (
                <span className={css.devicePickerEmpty}>{t('bar.mic.deviceNone')}</span>
              ) : (
                audioDevices.map(device => (
                  <button
                    key={device.deviceId}
                    type="button"
                    role="radio"
                    aria-checked={selectedAudioDeviceId === device.deviceId}
                    className={css.devicePickerItem}
                    onClick={() => { onSelectAudioDevice?.(device.deviceId) }}
                  >
                    <span>{device.label}</span>
                    {selectedAudioDeviceId === device.deviceId && <Check size={14} aria-hidden="true" />}
                  </button>
                ))
              )}
            </div>
          )}
          {!onboardingVisible && micNotice === undefined && voice.errorMessage !== undefined && (
            <div className={css.voiceError} role="alert">{t('bar.voiceError', { message: voice.errorMessage })}</div>
          )}
          {onboardingVisible ? (
            <FirstUseSheet
              agentName={agentName}
              permissionsReport={permissionsReport}
              t={t}
              onOpenPermissionSettings={onOpenPermissionSettings}
              onPromptPermission={onPromptPermission}
              onRefreshPermissions={onRefreshPermissions}
              {...(onRevealApp === undefined ? {} : { onRevealApp })}
              {...(onRelaunchApp === undefined ? {} : { onRelaunchApp })}
              onCancel={onStop}
              {...(onPermissionsPollingChange === undefined ? {} : { onPollingActiveChange: onPermissionsPollingChange })}
              onNotNow={onDismissFirstUse}
              onStart={onCompleteFirstUse}
            />
          ) : (
            <>
              {answerShown !== undefined && (
                <AnswerCard reply={answerShown} agentName={agentName} t={t} onCopy={copyAnswer} onOpenLink={openLink} />
              )}
              {sheetContent}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
