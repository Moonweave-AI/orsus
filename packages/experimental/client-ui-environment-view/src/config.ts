/** Validated settings of the environment view and takeover plugin. @module */

import z from '@moonweaveai/schemastery'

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
  relayCommand: z.string().pattern(/\S/u).default('node'),
  stopGraceMs: positiveInt().default(2000),
  maxInputTextChars: positiveInt().default(4096),
  maxVncChunkBytes: positiveInt().default(64 * 1024),
  allowHostBrowser: z.boolean().default(false),
  allowHostDesktop: z.boolean().default(false),
  hostDesktopCaptureIntervalMs: positiveInt().default(2000),
  hostDesktopCuaGraceMs: positiveInt().default(4000),
  deskThumbnailWidth: positiveInt().max(1024).default(152),
  deskThumbnailHeight: positiveInt().max(1024).default(95),
  deskThumbnailIntervalMs: positiveInt().default(2000),
  deskThumbnailQuality: positiveInt().max(100).default(70),
})
