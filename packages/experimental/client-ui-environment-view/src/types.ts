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

/** The Agent's browser tab, this computer, or the Agent's own computer. */
export type ComputerUsePlace = 'tab' | 'mine' | 'own'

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
  /** The agent stopped at a sign-in page and the person signs in through the view. */
  readonly signin?: true
}

/** Environment facts the empty state and the surface picker need. */
export interface ViewEnvironment {
  /** Only isolated Docker desktops with an active network policy may request a temporary grant. */
  readonly supportsTakeoverBrowsing?: true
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
  /** Present only for a native Agent tab that supports private sign-in. */
  readonly agentTab?: DeskSignInState | undefined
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
  /** Memory-backed routines require human review before replay. */
  readonly pendingReview?: boolean | undefined
  /** Refreshed CUA telemetry snapshot when available. */
  readonly telemetry?: CuaTelemetrySummary | undefined
}

/** Category of an execution target selectable in the Environment Control Plane. */
export type ExecutionTargetKind = 'host' | 'container' | 'ssh'

/** Live health indicator for an execution target. */
export type ExecutionTargetHealth = 'healthy' | 'degraded' | 'offline'

/** Summary of one selectable execution target: this computer, an agent computer, or an SSH host. */
export interface ExecutionTargetSummary {
  /** Target identifier (`'host'`, environment id, or SSH target id). */
  readonly id: string
  /** Target family shown in the switcher. */
  readonly kind: ExecutionTargetKind
  /** Readable name; empty for an agent computer without one, which the Client names itself. */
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
  /** Mesh/overlay VPN provider when this SSH target is reached via Tailscale or NetBird. */
  readonly overlayProvider?: 'tailscale' | 'netbird' | undefined
  /** The step an SSH connection being opened is at, with the share of a download or transfer done. */
  readonly setup?: { readonly stage: 'connect' | 'examine' | 'download' | 'send' | 'start'; readonly percent?: number | undefined } | undefined
  /** Why an SSH host is connected for files only. */
  readonly limit?: {
    readonly reason: 'no-node' | 'unsupported-system' | 'musl' | 'old-glibc' | 'old-macos' | 'no-space' | 'noexec'
      | 'home-unwritable' | 'no-tools' | 'cannot-run'
    readonly detail?: string | undefined
  } | undefined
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
  /** Set when `switchTarget` selected an SSH host with no known default or recent folder, prompting the UI to open the folder picker. */
  readonly chooseFolder?: true | undefined
  /** Target SSH location whose folder must be chosen when `chooseFolder` is `true`. */
  readonly chooseFolderLocation?: {
    readonly kind: 'ssh'
    readonly profileId: string
    readonly hostLabel?: string | undefined
  } | undefined
}

/** Scope of state updated behind `controlPlane` or `listDesks`. */
export type EnvironmentStateChangeScope = 'controlPlane' | 'desks'

/** Stream frame emitted by `environmentView.followState` when background probes or device states change. */
export type EnvironmentStateChangeFrame =
  | { readonly kind: 'ready' }
  | { readonly kind: 'changed'; readonly scopes: readonly EnvironmentStateChangeScope[] }

/** Why a view stream ended or could not start. */
export type ViewClosedReason = 'unbound' | 'browser-mode' | 'unavailable' | 'ended' | 'failed'

/** Structured availability codes emitted by the Host desktop preview stream. */
export type HostDesktopStatusCode =
  | 'HOST_SCREEN_READY'
  | 'HOST_SCREEN_UNAVAILABLE'
  | 'HOST_SCREEN_PERMISSION_REQUIRED'
  | 'HOST_SCREEN_LOCKED'
  | 'HOST_SCREEN_LOCK_UNKNOWN'
  | 'HOST_SCREEN_NO_DISPLAY'
  | 'HOST_SCREEN_UNSUPPORTED'
  | 'HOST_SCREEN_SHARING_DECLINED'
  | 'HOST_SCREEN_HELPER_UNAVAILABLE'
  | 'HOST_SCREEN_HELPER_TIMEOUT'

/** Three-size Computer Dock posture (`chip` collapsed, `docked` side panel, `expanded` wide view). */
export type ComputerDockSize = 'chip' | 'docked' | 'expanded'

/** Category of desk listed in the Desktop Strip (`This computer`, active browser tab, or agent VM). */
export type DeskPlace = 'mine' | 'tab' | 'own'

/** Visual status badge for a desk in the Desktop Strip. */
export type DeskRunState = 'working' | 'asking' | 'paused' | 'signin' | 'idle' | 'asleep' | 'unavailable'

/** Provisioning size preset for an agent's virtual computer (`DK-3` / `DK-4`). */
export type DeskSizePreset = 'small' | 'medium' | 'large'

/** Compute source selectable when giving an agent a virtual computer (Q3). */
export type DeskProviderSource = 'local-docker' | 'remote-ssh' | 'cloud'

/** Saved defaults for a new agent computer. */
export interface AgentComputerDefaults {
  /** CPU and memory preset. */
  readonly sizePreset: DeskSizePreset
  /** Where the computer runs. */
  readonly source: DeskProviderSource
  /** Registry that container images are pulled from; blank uses each image's own. */
  readonly registryMirror: string
}

/** Logical viewport bounds rectangle passed when reparenting an Electron agent tab into the dock. */
export interface DockBoundsRect {
  /** Left offset in logical DIPs. */
  readonly x: number
  /** Top offset in logical DIPs. */
  readonly y: number
  /** Positive width in logical DIPs. */
  readonly width: number
  /** Positive height in logical DIPs. */
  readonly height: number
}

/** Authentication surface category reported during BT-2 sign-in handoff. */
export type BrowserSignInKind = 'password' | 'otp' | 'webauthn' | 'sso'

/** Live BT-2 browser-tab sign-in handoff state rendered by the Computer Dock. */
export interface DeskSignInState {
  /** Whether human sign-in handoff is active and agent CDP input is locked out. */
  readonly active: boolean
  /** Logical Electron tab identifier when known. */
  readonly tabId?: string | undefined
  /** Detected authentication kind when known. */
  readonly kind?: BrowserSignInKind | undefined
  /** Origin prompting sign-in (never includes credentials or query tokens). */
  readonly siteOrigin?: string | undefined
  /** Non-sensitive structural cue (`input[type=password]`, `webauthn`, etc.). */
  readonly cue?: string | undefined
  /** Epoch milliseconds when sign-in pause started. */
  readonly startedAt?: number | undefined
  /** Whether the live Electron `WebContentsView` is currently reparented into the primary dock window. */
  readonly reparentedToDock: boolean
}

/** One encoded `152×95` Desktop Strip preview thumbnail. */
export interface DeskThumbnailFrame {
  /** Desk id this frame belongs to. */
  readonly deskId: string
  /** Image MIME type (`image/jpeg` or `image/png`). */
  readonly mimeType: string
  /** Base64-encoded image bytes. */
  readonly data: string
  /** Pixel width of the thumbnail. */
  readonly width: number
  /** Pixel height of the thumbnail. */
  readonly height: number
  /** Epoch milliseconds when the thumbnail was captured. */
  readonly capturedAt: number
  /** `true` when showing the last cached frame of a sleeping/suspended computer. */
  readonly stale?: boolean | undefined
}

/** One desk tile rendered in the Desktop Strip (`This computer`, active browser tab, or agent computer). */
export interface DeskItem {
  /** Stable desk identifier (`'mine'`, `'tab'`, or `'vm:<id>'`). */
  readonly id: string
  /** Desk category. */
  readonly place: DeskPlace
  /** SSH host behind the desk; empty for an agent computer, which the Client names itself. */
  readonly label: string
  /** Tells apart computers that have no agent or host name: 1, 2, … in list order. */
  readonly ordinal?: number | undefined
  /** Owning agent display name when `place` is `'tab'` or `'own'`. */
  readonly agentName?: string | undefined
  /** Owning resident id when backed by a resident charter. */
  readonly residentId?: string | undefined
  /** Backing environment id when `place === 'own'`. */
  readonly environmentId?: string | undefined
  /** Active Session id currently working on this desk, if any. */
  readonly activeSessionId?: string | undefined
  /** Backing compute provider (`host`, `electron-tab`, `docker`, `apple-container`, `ssh`, `cloud`). */
  readonly provider?: string | undefined
  /** Provisioned size preset for agent computers. */
  readonly sizePreset?: DeskSizePreset | undefined
  /** Compact human-readable spec string (for example `'4 vCPU · 8 GiB'`). */
  readonly specSummary?: string | undefined
  /** Lifecycle status of the backing computer. */
  readonly status: 'running' | 'suspended' | 'provisioning' | 'unavailable'
  /** Live run state badge. */
  readonly runState: DeskRunState
  /** Short status subtitle shown on the desk header. */
  readonly statusLine?: string | undefined
  /** Active URL when `place === 'tab'`. */
  readonly url?: string | undefined
  /** Active page title when `place === 'tab'`. */
  readonly title?: string | undefined
  /** Live BT-2 sign-in handoff state when `place === 'tab'`. */
  readonly signIn?: DeskSignInState | undefined
  /** Most recent cached `152×95` thumbnail, if available. */
  readonly thumbnail?: DeskThumbnailFrame | undefined
}

/** Agent resident that does not yet have its own virtual computer. */
export interface AgentWithoutComputer {
  /** Resident identifier. */
  readonly residentId: string
  /** Resident display name. */
  readonly name: string
  /** Optional short role label. */
  readonly role?: string | undefined
}

/** One recommended local container runtime install option shown in DK-3/DK-7 onboarding. */
export interface ContainerRuntimeInstallOption {
  /** The Desktop Host found an installed runtime it can start on explicit request. */
  readonly canStart?: boolean
  /** Stable runtime id (`docker-desktop`, `orbstack`, `colima`, `podman`, `docker-engine`). */
  readonly id: string
  /** Display name of the container runtime. */
  readonly label: string
  /** Optional CLI install command for developers. */
  readonly command?: string | undefined
  /** Optional official install documentation URL. */
  readonly url?: string | undefined
  /** Whether this option is recommended for the current platform. */
  readonly recommended?: boolean | undefined
}

/** How agent computers reach the internet, as `ctx.egress.networkStatus()` reports it. */
export interface ComputerNetwork {
  /** `direct` follows this PC's routes; `vpn` does so through a tunnel; `none` has no route. */
  readonly route: 'direct' | 'proxy' | 'vpn' | 'none'
  /** Present exactly when `route` is `none`. */
  readonly cause?: 'vpn-consent' | 'proxy-dns-consent' | 'proxy-unreachable' | 'proxy-refused' | 'proxy-unsupported' | 'pac-unsupported'
    | 'settings-unreadable' | 'offline' | undefined
  /** Whether the person allowed computers to use a VPN's stand-in addresses. */
  readonly vpnConsent: boolean
}

/** Container runtime readiness snapshot surfaced from `DK-4` `ctx.containerRuntime`. */
export interface ContainerRuntimeReadiness {
  /** The desktop can start its managed engine on explicit creation. */
  readonly canBootstrapLocalContainer?: boolean
  /** How isolated computers reach the internet; absent without an egress service. */
  readonly network?: ComputerNetwork | undefined
  /** Step of setting up the engine Orsus manages itself (Windows), while it runs or after it failed. */
  readonly setup?: {
    readonly stage: 'check' | 'install-wsl' | 'restart-required' | 'enable-virtualization' | 'create-distribution'
      | 'install-engine' | 'install-linux-engine' | 'start-engine' | 'download-image' | 'import-image' | 'no-image'
    readonly failed?: boolean
    readonly percent?: number
    readonly problem?: 'wsl-missing' | 'wsl-declined' | 'wsl-install' | 'virtualization' | 'distribution-create'
      | 'distribution-broken' | 'proxy-unreachable' | 'engine-install' | 'engine-start' | 'image-download' | 'setup-stalled'
    /** What the failed program or check reported. */
    readonly detail?: string
  }
  /** Whether a local container runtime is reachable and ready. */
  readonly available: boolean
  /** Detected runtime name when available (`Docker Desktop`, `Colima`, `OrbStack`, `Podman`, etc.). */
  readonly runtime?: string | undefined
  /** Stable error code when no local container runtime is installed/running. */
  readonly errorCode?: 'ENVIRONMENT_PROVIDER_UNAVAILABLE' | undefined
  /** Host operating system platform. */
  readonly platform: 'macos' | 'windows' | 'linux'
  /** Concise English status message. */
  readonly message: string
  /** Ordered platform install options shown when unavailable. */
  readonly installOptions: readonly ContainerRuntimeInstallOption[]
  /** Whether local container provisioning can proceed right now. */
  readonly canProvisionLocalContainer: boolean
  /** Whether an alternative isolated provider (SSH / Cloud) is configured. */
  readonly hasAlternativeIsolatedProvider: boolean
  /** Names of other available providers (`ssh`, `cloud`, etc.). */
  readonly otherProviders: readonly string[]
  /** Default size preset recommended by the runtime service. */
  readonly defaultSizePreset: DeskSizePreset
  /** `true` while a background runtime or proxy probe is refreshing this last-known snapshot. */
  readonly refreshing?: boolean | undefined
}

/** Snapshot returned by `environmentView.listDesks`. */
export interface DeskListSnapshot {
  /** Ordered desks for the Desktop Strip. */
  readonly desks: readonly DeskItem[]
  /** Suggested active desk id for the current Session. */
  readonly activeDeskId: string
  /** Agents without a virtual computer that can be given one via `"+"`. */
  readonly agentsWithoutComputer: readonly AgentWithoutComputer[]
  /** Live `DK-4` local container runtime readiness and onboarding metadata. */
  readonly containerRuntime: ContainerRuntimeReadiness
  /** Choices offered first when a person gives an agent a computer. */
  readonly newComputer: AgentComputerDefaults
  /** Configured Desktop Strip visible-only thumbnail refresh interval in milliseconds. */
  readonly thumbnailIntervalMs: number
  /** Configured thumbnail width in pixels (`152`). */
  readonly thumbnailWidth: number
  /** Configured thumbnail height in pixels (`95`). */
  readonly thumbnailHeight: number
}

/** On-demand batch of `152×95` Desktop Strip thumbnails. */
export interface DeskThumbnailBatch {
  /** Map from desk id to latest encoded thumbnail frame. */
  readonly frames: Readonly<Record<string, DeskThumbnailFrame>>
}

/** Closed union of DK-3 agent computer lifecycle operations. */
export type DeskLifecycleRequest =
  | {
    /** The person allows or withdraws computers' use of a VPN's stand-in addresses on this PC. */
    readonly action: 'vpn-access'
    readonly allowed: boolean
  }
  | {
    readonly action: 'start-runtime'
    readonly runtimeId: string
  }
  | {
    readonly action: 'give'
    readonly residentId: string
    readonly sizePreset: DeskSizePreset
    readonly source: DeskProviderSource
    readonly sshProfileId?: string | undefined
    readonly registryMirror?: string | undefined
  }
  | {
    readonly action: 'wake'
    readonly environmentId: string
  }
  | {
    readonly action: 'sleep'
    readonly environmentId: string
  }
  | {
    readonly action: 'restart'
    readonly environmentId: string
  }
  | {
    readonly action: 'reset'
    readonly environmentId: string
    readonly confirmed: true
  }
  | {
    readonly action: 'remove'
    readonly residentId?: string | undefined
    readonly environmentId: string
    readonly confirmed: true
    readonly keepVolumes?: boolean | undefined
  }

/** Outcome of opening full-screen mode from `"Expand"` on `This computer`. */
export interface OpenFullScreenResult {
  /** Whether full-screen mode opened or focused an active screen session. */
  readonly opened: boolean
  /** Opened or reused screen session id when available. */
  readonly screenSessionId?: string | undefined
  /** Current screen session state kind when available. */
  readonly state?: string | undefined
  /** Structured failure code when full-screen mode could not open. */
  readonly errorCode?: string | undefined
  /** Concise English diagnostic message when `opened === false`. */
  readonly message?: string | undefined
}

/** Default agent browser launch mode (`BT-3`). */
export type BrowserModeSetting = 'builtin-tab' | 'external-browser'

/** Site navigation confirmation posture (`BT-3`). */
export type BrowserSitePolicyModeSetting = 'any' | 'ask-new' | 'listed-only'

/** Full-screen computer use action speed preset (`CU-11`). */
export type FullScreenSpeedSetting = 'deliberate' | 'balanced' | 'fast'

/** Voice streaming privacy mode (`CU-11`). */
export type VoiceStreamingModeSetting = 'local' | 'cloud'

/** Idle sleep timeout for agent virtual computers (`DK-7`). */
export type IdleSleepTimeoutSetting = '5m' | '15m' | '1h' | 'never'

/** One step of the computer-use check in Settings. */
export interface ComputerUseCheckStep {
  /** Native parts loaded, displays listed, one picture taken, pointer read, input path ready. */
  readonly id: 'load' | 'displays' | 'picture' | 'pointer' | 'input'
  readonly ok: boolean
  /** What the failure means for the person, with the same codes as the desktop preview. */
  readonly screenState?: HostDesktopStatusCode | undefined
  /** Technical text of the failure, shown on request. */
  readonly detail?: string | undefined
}

/** Live OS permission status row in Settings › Computer use › Full screen. */
export interface ScreenPermissionItem {
  /** OS permission identifier. */
  readonly id: 'screen-recording' | 'accessibility' | 'microphone'
  /** Whether the OS permission is currently granted. */
  readonly granted: boolean
  /** Tri-state probe outcome; `'unknown'` when no host screen service could inspect OS permissions. */
  readonly status?: 'granted' | 'missing' | 'unknown' | undefined
  /** Whether this permission is required for core full-screen control. */
  readonly required: boolean
}

/** The program macOS holds responsible for Orsus's screen and accessibility permissions. */
export type ScreenGrantHolder =
  /** The running Orsus application bundle. */
  | { readonly kind: 'app'; readonly path: string }
  /** The program Orsus was started from, when it does not run from an application bundle. */
  | { readonly kind: 'terminal'; readonly name: string }

/** Browser subsection state (`BT-3`) in Settings › Computer use. */
export interface ComputerUseBrowserSettings {
  /** Default browser mode for agents (`builtin-tab` or `external-browser`). */
  readonly mode: BrowserModeSetting
  /** Browser modes this Host can carry out. */
  readonly modes: readonly BrowserModeSetting[]
  /** Site navigation access policy (`any`, `ask-new`, `listed-only`). */
  readonly sitePolicyMode: BrowserSitePolicyModeSetting
  /** Allowed host/origin patterns when `sitePolicyMode === 'listed-only'`. */
  readonly allowedOrigins: readonly string[]
  /** Blocked host/origin patterns across all modes. */
  readonly blockedOrigins: readonly string[]
  /** Display path of the workspace-confined downloads folder. */
  readonly downloadFolder: string
  /** Per-agent persistent browser partitions that can be cleared. */
  readonly partitions: readonly {
    readonly residentId: string
    readonly name: string
    readonly partitionKey: string
    readonly activeTab: boolean
  }[]
}

/** Full-screen subsection state (`CU-11`) in Settings › Computer use. */
export interface ComputerUseFullScreenSettings {
  /** Whether full-screen computer use on this machine is enabled. */
  readonly enabled: boolean
  /** Global accelerator string (default `'Control+Alt+Space'`). */
  readonly shortcut: string
  /** Optional conflict description if the shortcut could not be registered. */
  readonly shortcutConflict?: string | undefined
  /** OS permission rows; screen and accessibility rows exist only for macOS. The capturing frame checks microphone access separately. */
  readonly permissions: readonly ScreenPermissionItem[]
  /** Why this computer's screen or its control is not usable right now. */
  readonly screenState?: HostDesktopStatusCode | undefined
  /** The program macOS asks the person about, present while a permission is missing. */
  readonly grantHolder?: ScreenGrantHolder | undefined
  /** Action speed preset (`deliberate`, `balanced`, `fast`). */
  readonly speed: FullScreenSpeedSetting
  /** Natural-language preferences ("How you like things done") persisted for full-screen work. */
  readonly preferencesText: string
  /** The screen session could not read its memory slot. Editing is disabled until a successful refresh. */
  readonly preferencesUnavailable?: boolean | undefined
  /** Voice input streaming mode (`local` by default, `cloud` strictly opt-in). */
  readonly voiceMode: VoiceStreamingModeSetting
  /** Selectable streaming modes that support the configured recognition language. */
  readonly voiceModes: readonly VoiceStreamingModeSetting[]
  /** Preparation status of the streaming speech model in this mode. */
  readonly voiceModelStatus: 'ready' | 'selected' | 'standby' | 'preparing' | 'downloading' | 'not-installed' | 'unavailable'
  /** Registered streaming provider name, empty when no provider matches the selected mode. */
  readonly voiceModelLabel: string
}

/** Agents' computers subsection state (`DK-7`) in Settings › Computer use. */
export interface ComputerUseAgentsComputersSettings {
  /** Live `DK-4` local container runtime probe & install guidance. */
  readonly containerRuntime: ContainerRuntimeReadiness
  /** Default size preset for newly provisioned agent computers. */
  readonly defaultSizePreset: DeskSizePreset
  /** Default compute source (`local-docker`, `remote-ssh`, `cloud`). */
  readonly defaultSource: DeskProviderSource
  /** Registry that container images are pulled from; blank uses each image's own. */
  readonly registryMirror: string
  /** Idle sleep timeout for running agent computers. */
  readonly idleSleep: IdleSleepTimeoutSetting
  /** Per-agent virtual computer toggle rows. */
  readonly agents: readonly {
    readonly residentId: string
    readonly name: string
    readonly hasComputer: boolean
    readonly environmentId?: string | undefined
    readonly status?: 'running' | 'suspended' | 'provisioning' | 'unavailable' | undefined
    readonly sizePreset?: DeskSizePreset | undefined
    readonly source?: DeskProviderSource | undefined
  }[]
}

/** One saved "Always allow" decision. */
export interface AllowedApplication {
  readonly id: string
  readonly name: string
  /** Where the application's executable is. */
  readonly executablePath: string
  /** Epoch milliseconds of the decision; absent on decisions saved without it. */
  readonly grantedAt?: number
}

/** Complete Settings › Computer use snapshot (`CU-11` + `BT-3` + `DK-7`). */
export interface ComputerUseSettingsSnapshot {
  /** Applications a person allowed agents to control without asking again; absent reads as none. */
  readonly allowedApps?: readonly AllowedApplication[]
  /** Browser subsection (`BT-3`). */
  readonly browser: ComputerUseBrowserSettings
  /** Full-screen subsection (`CU-11`). */
  readonly fullScreen: ComputerUseFullScreenSettings
  /** Agents' computers subsection (`DK-7`). */
  readonly agentsComputers: ComputerUseAgentsComputersSettings
}

/** Partial update accepted by `environmentView.updateComputerUseSettings`. */
export interface ComputerUseSettingsPatch {
  /** Id of an application whose "Always allow" is taken back. Only the owner of this Host may send it. */
  readonly removeAllowedApp?: string | undefined
  readonly browser?: Partial<Pick<
    ComputerUseBrowserSettings,
    'mode' | 'sitePolicyMode' | 'allowedOrigins' | 'blockedOrigins'
  >> | undefined
  readonly fullScreen?: Partial<Pick<
    ComputerUseFullScreenSettings,
    'enabled' | 'shortcut' | 'speed' | 'preferencesText' | 'voiceMode'
  >> | undefined
  readonly agentsComputers?: Partial<Pick<
    ComputerUseAgentsComputersSettings,
    'defaultSizePreset' | 'defaultSource' | 'registryMirror' | 'idleSleep'
  >> | undefined
}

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
    /** A step of opening the computer's screen that is running now, sent before `ready`. */
    readonly type: 'progress'
    /** The computer and its screen services are starting, or the screen is being connected. */
    readonly step: 'computer' | 'screen'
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
    /** Present only for a native Agent tab that supports private sign-in. */
    readonly agentTab?: DeskSignInState | undefined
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
    /** Structured status of the Host desktop screen provider (ready, unavailable, or missing OS permission). */
    readonly type: 'host-status'
    /** Stable machine-readable status code localized by the Client UI. */
    readonly code: HostDesktopStatusCode
    /** Concise diagnostic message without Host filesystem paths. */
    readonly message: string
  }
  | {
    /** The stream ends after this frame. */
    readonly type: 'closed'
    /** Why it ended. */
    readonly reason: ViewClosedReason
    /** Startup phase that failed, without private paths or transport messages. */
    readonly failure?: 'runtime' | 'display' | 'screen'
  }

/** Mouse button of a pointer input. */
export type ViewPointerButton = 'none' | 'left' | 'middle' | 'right'

/** Maximum logical edge of a native page to bound compositor allocations. */
export const MAX_BROWSER_VIEWPORT_EDGE = 4096

/** Page layout follows a single visible viewer. Input actions require human control. */
export type ViewInput =
  | {
    /** Size of the embedded browser preview in logical pixels. */
    readonly type: 'viewport'
    /** Available page width. */
    readonly width: number
    /** Available page height. */
    readonly height: number
  }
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
    'environmentView/in-use': Record<string, never>
    /** No takeover is in progress for the Session. */
    'environmentView/no-takeover': Record<string, never>
    /** The Host already serves the most view streams it allows. */
    'environmentView/limit': { readonly limit: number }
    /** The view cannot be served now; the message says why without Host paths. */
    'environmentView/unavailable': { readonly reasonCode?: string | undefined; readonly reason?: string | undefined }
    /** A takeover transition could not be saved to the Session. */
    'environmentView/log-failed': Record<string, never>
    /** The Host could not send the desktop pointer release and kept the takeover paused. */
    'environmentView/input-release-failed': Record<string, never>
    /** The Client sent input outside the accepted ranges. */
    'environmentView/invalid-input': { readonly reasonCode?: string | undefined; readonly reason?: string | undefined }
    /** A requested container/computer provider is unavailable on this machine. */
    'environmentView/provider-unavailable': { readonly reasonCode?: string | undefined; readonly reason?: string | undefined }
  }
}

/** What one entry of the step list of a computer did. */
export type ComputerStepOperation = 'click' | 'type' | 'key' | 'scroll' | 'move' | 'drag' | 'open' | 'focus' | 'capture'
  | 'wait' | 'page' | 'look' | 'select' | 'takeover' | 'other'

/** One entry of the step list of a computer. */
export interface ComputerStep {
  readonly id: string
  /** Epoch milliseconds. */
  readonly at: number
  readonly operation: ComputerStepOperation
  /** Address of the page, when the operation opened one. */
  readonly target?: string | undefined
  /** How long the person held control, for a takeover step. */
  readonly seconds?: number | undefined
}
