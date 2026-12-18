/** Validated settings of the environment desktop runtime and their resolution. @module */

import z from '@moonweaveai/schemastery'

/** Deployment configuration of the environment desktop runtime. */
export interface Config {
  /** Display stack: Xvfb with XFCE (`x11`) or a headless Wayland compositor (`wayland`). */
  display: 'x11' | 'wayland'
  /**
   * X display name (`:99`) or Wayland socket name; both live only inside the environment.
   * An X display name must equal the display of the image's on-demand `display` service when it has one.
   */
  displayName: string
  /** Desktop width in pixels; ignored when the environment's own display serves the desktop. */
  width: number
  /** Desktop height in pixels; ignored when the environment's own display serves the desktop. */
  height: number
  /** Environment loopback port of the VNC server that exposes the desktop to takeover; unused when the environment serves VNC. */
  vncPort: number
  /** Directory inside the environment holding the session bus and Wayland sockets. */
  runtimeDir: string
  /** Input backend; absent selects `xdotool` for `x11` and `ydotool` for `wayland`. */
  inputBackend?: 'xdotool' | 'ydotool' | undefined
  /** Milliseconds without a desktop operation after which the display stack stops; the next operation starts it again. */
  idleStopMs: number
  /** Milliseconds for the display, window manager, and provider-owned VNC server to become ready. */
  startTimeoutMs: number
  /** Milliseconds between readiness probes. */
  pollIntervalMs: number
  /** Milliseconds allowed to confirm process exit after requesting termination. */
  stopGraceMs: number
  /** Milliseconds one command (capture, input, accessibility read) may run. */
  commandTimeoutMs: number
  /** Milliseconds `getApp` waits for a launched application to appear in the accessibility tree. */
  launchTimeoutMs: number
  /** Maximum accessibility nodes returned by one `getState`. */
  maxElements: number
  /** Maximum accessibility depth traversed by one `getState`. */
  maxDepth: number
  /** Largest command output accepted, in bytes; larger output fails the command. */
  maxOutputBytes: number
  /** Delay between typed characters, in milliseconds. */
  typeDelayMs: number
  /**
   * Milliseconds an `xdotool` pointer movement takes to glide from the last read-back pointer position to its target,
   * and a drag from its start to its end; `0` moves in one jump. The `ydotool` backend always jumps.
   */
  pointerGlideMs: number
  /** Milliseconds between the intermediate pointer positions of one glide. */
  pointerGlideStepMs: number
  /** Xvfb executable. */
  xvfbCommand: string
  /** Session bus executable. */
  dbusCommand: string
  /** Desktop session executable started on the X display. */
  sessionCommand: string
  /** VNC server executable for the X display. */
  vncCommand: string
  /** Screenshot executable for the X display (ImageMagick `import`). */
  captureCommand: string
  /** X input executable. */
  xdotoolCommand: string
  /** X11 client geometry executable. */
  xwininfoCommand: string
  /** X11 window properties executable. */
  xpropCommand: string
  /** Wayland compositor executable. */
  compositorCommand: string
  /** VNC server executable for the Wayland output. */
  waylandVncCommand: string
  /** Wayland screenshot executable. */
  grimCommand: string
  /** Wayland input executable. */
  ydotoolCommand: string
  /** Wayland input daemon executable. */
  ydotooldCommand: string
  /** Executable that launches a desktop entry by id. */
  launchCommand: string
  /** Python executable with the AT-SPI introspection bindings. */
  pythonCommand: string
  /** Keep one persistent Python AT-SPI2 + window-metadata JSON-RPC daemon per container desktop session. */
  persistentDaemon: boolean
  /** Default width in pixels for on-demand Desktop Strip thumbnails. */
  thumbnailWidth: number
  /** Default height in pixels for on-demand Desktop Strip thumbnails. */
  thumbnailHeight: number
  /** Default JPEG quality (1-100) for on-demand Desktop Strip thumbnails. */
  thumbnailQuality: number
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

const positiveInt = (): z<number, number> => z.number().step(1).min(1)
const command = (value: string): z<string, string> => z.string().pattern(/\S/u).default(value)

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  display: z.union([z.const('x11'), z.const('wayland')]).default('x11'),
  displayName: z.string().default(':99'),
  width: positiveInt().max(7680).default(1280),
  height: positiveInt().max(4320).default(800),
  vncPort: positiveInt().max(65535).default(5900),
  runtimeDir: z.string().default('/tmp/orsus-desktop'),
  inputBackend: z.union([z.const(undefined), z.const('xdotool'), z.const('ydotool')]),
  idleStopMs: positiveInt().default(600_000),
  startTimeoutMs: positiveInt().default(60_000),
  pollIntervalMs: positiveInt().default(250),
  stopGraceMs: positiveInt().default(3000),
  commandTimeoutMs: positiveInt().default(15_000),
  launchTimeoutMs: positiveInt().default(30_000),
  maxElements: positiveInt().max(10_000).default(2000),
  maxDepth: positiveInt().max(100).default(25),
  maxOutputBytes: positiveInt().default(32 * 1024 * 1024),
  typeDelayMs: z.number().step(1).min(0).max(1000).default(8),
  pointerGlideMs: z.number().step(1).min(0).max(2000).default(160),
  pointerGlideStepMs: z.number().step(1).min(4).max(100).default(16),
  xvfbCommand: command('Xvfb'),
  dbusCommand: command('dbus-daemon'),
  sessionCommand: command('startxfce4'),
  vncCommand: command('x11vnc'),
  captureCommand: command('import'),
  xdotoolCommand: command('xdotool'),
  xwininfoCommand: command('xwininfo'),
  xpropCommand: command('xprop'),
  compositorCommand: command('sway'),
  waylandVncCommand: command('wayvnc'),
  grimCommand: command('grim'),
  ydotoolCommand: command('ydotool'),
  ydotooldCommand: command('ydotoold'),
  launchCommand: command('gtk-launch'),
  pythonCommand: command('/usr/bin/python3'),
  persistentDaemon: z.boolean().default(true),
  thumbnailWidth: positiveInt().max(1024).default(152),
  thumbnailHeight: positiveInt().max(1024).default(95),
  thumbnailQuality: positiveInt().max(100).default(70),
})

/** Settings after resolution: the input backend is always known. */
export type ResolvedConfig = Readonly<Config> & { readonly inputBackend: 'xdotool' | 'ydotool' }

const ABSOLUTE_POSIX = /^\/(?:[^\0/]+\/?)*$/u
const X_DISPLAY = /^:\d+$/u
const SOCKET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u

/**
 * Check settings that the schema cannot express, before anything starts.
 * @param config - schema-validated settings.
 * @returns the same settings, frozen, with the input backend chosen.
 * @throws Error naming the first invalid field.
 */
export function resolveConfig(config: Config): ResolvedConfig {
  if (!ABSOLUTE_POSIX.test(config.runtimeDir) || config.runtimeDir === '/') {
    throw new Error('computer-use-env: runtimeDir must be an absolute POSIX path inside the environment other than "/"')
  }
  if (config.display === 'x11' && !X_DISPLAY.test(config.displayName)) {
    throw new Error('computer-use-env: displayName must look like ":99" when display is "x11"')
  }
  if (config.display === 'wayland' && !SOCKET_NAME.test(config.displayName)) {
    throw new Error('computer-use-env: displayName must be a plain socket name when display is "wayland"')
  }
  const inputBackend = config.inputBackend ?? (config.display === 'x11' ? 'xdotool' : 'ydotool')
  if (config.display === 'wayland' && inputBackend === 'xdotool') {
    throw new Error('computer-use-env: inputBackend "xdotool" cannot drive a Wayland display; use "ydotool"')
  }
  return Object.freeze(Object.assign({}, config, { inputBackend }))
}
