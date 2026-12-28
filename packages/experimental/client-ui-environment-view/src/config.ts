/** Validated settings of the environment view and takeover plugin. @module */

import type { Volatile } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {
  BrowserModeSetting,
  BrowserSitePolicyModeSetting,
  DeskProviderSource,
  DeskSizePreset,
  FullScreenSpeedSetting,
  IdleSleepTimeoutSetting,
} from './types.ts'

/** A person's choices in Settings › Computer use, saved with the profile entry. */
export interface ComputerUseChoices {
  /** Browser of Host Agents; absent keeps the browser service's own mode. */
  browserMode?: BrowserModeSetting | undefined
  /** Which sites Agents may open; absent keeps the tab service's configured policy. */
  sitePolicyMode?: BrowserSitePolicyModeSetting | undefined
  /** Sites Agents may open when only listed sites are allowed. */
  allowedOrigins: string[]
  /** Sites Agents may never open. */
  blockedOrigins: string[]
  /** Whether full-screen sessions may open on this computer. */
  fullScreenEnabled: boolean
  /** Global shortcut of the full-screen bar, as an Electron accelerator. */
  shortcut: string
  /** Speed preset of full-screen sessions. */
  speed: FullScreenSpeedSetting
  /** Size of a new Agent computer. */
  defaultSizePreset: DeskSizePreset
  /** Where a new Agent computer runs. */
  defaultSource: DeskProviderSource
  /** Registry that container images are pulled from; blank uses each image's own. */
  registryMirror: string
  /** How long an Agent computer may stay unused before it sleeps. */
  idleSleep: IdleSleepTimeoutSetting
}

/** Deployment configuration of the environment view. */
export interface Config {
  /** Minutes after which a takeover returns control by itself; a human who walked away must not stall the Agent forever. */
  maxTakeoverMinutes: number
  /** Milliseconds allowed for baseline collection and, separately, for the return summary. */
  summaryTimeoutMs: number
  /** Milliseconds takeover waits for in-flight agent operations to drain before granting human input. */
  inputDrainTimeoutMs: number
  /** Tool names that keep running during a takeover (for example a tool that lets the Agent ask the human a question). */
  exemptTools: string[]
  /** Maximum simultaneously attached view streams on this Host. */
  maxViewers: number
  /** JPEG quality of browser screencast frames, 1 to 100. */
  screencastQuality: number
  /** Largest screencast frame width in pixels. */
  screencastMaxWidth: number
  /** Largest screencast frame height in pixels. */
  screencastMaxHeight: number
  /** Milliseconds the browser may take to answer one request of the screencast. */
  cdpTimeoutMs: number
  /** Search service for explicit queries in an isolated browser. URLs navigate directly inside that environment. */
  isolatedSearchOrigin: string
  /** Largest message accepted from the browser, in bytes. */
  cdpMaxMessageBytes: number
  /** VNC server port on the environment's loopback; it must match `vncPort` of `experimental-computer-use-env`. */
  vncPort: number
  /** Milliseconds the direct route to the VNC server may stay silent before the relay route is tried beside it. */
  vncFallbackMs: number
  /** Milliseconds between attempts while the VNC server is still starting. */
  vncRetryMs: number
  /** Milliseconds after which a VNC server that never answered is reported to the person. */
  vncAnswerTimeoutMs: number
  /** Executable inside the environment that runs the relay source (`node`). */
  relayCommand: string
  /** Milliseconds a relay process may take to exit after termination before it is abandoned. */
  stopGraceMs: number
  /** Largest text input accepted from the Client, in UTF-16 code units. */
  maxInputTextChars: number
  /** Largest VNC chunk accepted from the Client, in bytes before base64. */
  maxVncChunkBytes: number
  /**
   * When `true`, expose the supervised `browser` surface and Takeover even when the Session runs in Host mode.
   */
  allowHostBrowser: boolean
  /**
   * When `true`, expose the supervised `desktop` (CUA) surface even when the Session runs in Host mode.
   */
  allowHostDesktop: boolean
  /** Time allowed to launch a container runtime and verify its Engine. */
  runtimeStartTimeoutMs: number
  /** Time between live Engine checks during explicit startup. */
  runtimePollMs: number
  /** Milliseconds between Host desktop preview refreshes while a Host desktop view stream is open. */
  hostDesktopCaptureIntervalMs: number
  /** Milliseconds to yield to a fresh `cua/preview-frame` event before sampling `ctx.hostScreen`. */
  hostDesktopCuaGraceMs: number
  /** Target width in pixels for on-demand Desktop Strip thumbnails. */
  deskThumbnailWidth: number
  /** Target height in pixels for on-demand Desktop Strip thumbnails. */
  deskThumbnailHeight: number
  /** Refresh interval in milliseconds advertised to visible Desktop Strip clients. */
  deskThumbnailIntervalMs: number
  /** JPEG quality (1-100) for Desktop Strip thumbnails. */
  deskThumbnailQuality: number
  /** Choices a person makes in Settings › Computer use; they apply without remounting the plugin. */
  computerUse: Volatile<ComputerUseChoices>
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

const positiveInt = (): z<number, number> => z.number().step(1).min(1)

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  maxTakeoverMinutes: positiveInt().max(24 * 60).default(60),
  summaryTimeoutMs: positiveInt().default(5000),
  inputDrainTimeoutMs: positiveInt().default(10_000),
  exemptTools: z.array(z.string().pattern(/\S/u)).default([]),
  maxViewers: positiveInt().default(4),
  screencastQuality: positiveInt().max(100).default(70),
  screencastMaxWidth: positiveInt().default(1280),
  screencastMaxHeight: positiveInt().default(1024),
  isolatedSearchOrigin: z.string().pattern(/^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?\/?$/iu).default('https://duckduckgo.com'),
  cdpTimeoutMs: positiveInt().default(15_000),
  cdpMaxMessageBytes: positiveInt().default(32 * 1024 * 1024),
  vncPort: positiveInt().max(65535).default(5900),
  vncFallbackMs: positiveInt().default(2000),
  vncRetryMs: positiveInt().default(500),
  vncAnswerTimeoutMs: positiveInt().default(30_000),
  relayCommand: z.string().pattern(/\S/u).default('node'),
  stopGraceMs: positiveInt().default(2000),
  maxInputTextChars: positiveInt().default(4096),
  maxVncChunkBytes: positiveInt().default(64 * 1024),
  allowHostBrowser: z.boolean().default(false),
  allowHostDesktop: z.boolean().default(false),
  runtimeStartTimeoutMs: positiveInt().max(2_147_483_647).default(90_000),
  runtimePollMs: positiveInt().max(2_147_483_647).default(1500),
  hostDesktopCaptureIntervalMs: positiveInt().default(2000),
  hostDesktopCuaGraceMs: positiveInt().default(4000),
  deskThumbnailWidth: positiveInt().max(1024).default(152),
  deskThumbnailHeight: positiveInt().max(1024).default(95),
  deskThumbnailIntervalMs: positiveInt().default(2000),
  deskThumbnailQuality: positiveInt().max(100).default(70),
  computerUse: z.object({
    browserMode: z.union([z.const('builtin-tab'), z.const('external-browser')]),
    sitePolicyMode: z.union([z.const('any'), z.const('ask-new'), z.const('listed-only')]),
    allowedOrigins: z.array(z.string().pattern(/^\S+$/u)).default([]),
    blockedOrigins: z.array(z.string().pattern(/^\S+$/u)).default([]),
    fullScreenEnabled: z.boolean().default(true),
    shortcut: z.string().pattern(/\S/u).default('Control+Alt+Space'),
    speed: z.union([z.const('deliberate'), z.const('balanced'), z.const('fast')]).default('balanced'),
    defaultSizePreset: z.union([z.const('small'), z.const('medium'), z.const('large')]).default('medium'),
    defaultSource: z.union([z.const('local-docker'), z.const('remote-ssh'), z.const('cloud')]).default('local-docker'),
    registryMirror: z.string().default(''),
    idleSleep: z.union([z.const('5m'), z.const('15m'), z.const('1h'), z.const('never')]).default('15m'),
  }).default({}).volatile(),
})
