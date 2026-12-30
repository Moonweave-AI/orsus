/** `cua` operations of one Agent over the environment desktop. @module */

import { Buffer } from 'node:buffer'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { NativeError } from '@moonweaveai/orsus-cua/native-client'
import type { CuaOperation } from '@moonweaveai/orsus-cua/api'
import {
  assignStableShortIds,
  computeTreeStateHash,
  renderCompressedTree,
  type CompressedUiNode,
  type UiBounds,
} from '@moonweaveai/orsus-cua'
import { sleep } from '@moonweaveai/orsus-experimental-browser-use-env'
import type { EnvironmentId, EnvironmentOwner } from '@moonweaveai/orsus-experimental-environment'
import { AppsReply, ElementReply, TreeReply, ATSPI_SOURCE, renderTree, type Element } from './atspi.ts'
import type { ResolvedConfig } from './config.ts'
import type { EnvironmentDesktop, SupervisedBrowserAccess } from './desktop.ts'
import { ComputerEnvironmentError } from './errors.ts'
import { InputCommands, type PointerButton, type Modifier } from './input.ts'

/** Canonical desktop selectors that refer to Chromium/browser and must attach to the supervised browser when present. */
const BROWSER_SELECTORS = new Set([
  'chromium',
  'chromium-browser',
  'chromium.desktop',
  'chromium-browser.desktop',
  'google-chrome',
  'google-chrome.desktop',
  'chrome',
  'browser',
  'org.chromium.chromium',
])

/**
 * Test whether a desktop application selector targets Chromium or the environment browser.
 * @param selector - application name or desktop entry id passed to `getApp`.
 * @returns `true` when `selector` names Chromium or a browser alias.
 */
export function isBrowserSelector(selector: string): boolean {
  return BROWSER_SELECTORS.has(selector.trim().toLowerCase())
}

/** Resolves the environment's supervised browser context for {@link AgentOperations}. */
export interface SupervisedBrowserResolver {
  /** Target environment and optional owner/resident scope. */
  readonly placement: () => { readonly environmentId: EnvironmentId; readonly owner?: EnvironmentOwner | undefined }
  /** Lookup/ensure handle for the environment's supervised Chromium instance. */
  readonly access: SupervisedBrowserAccess
}

/** A desktop entry id `gtk-launch` can start; a bare number is a pid or window id, never an entry id. */
const DESKTOP_ENTRY_ID = /^(?!\d+$)[A-Za-z0-9][A-Za-z0-9._-]*$/u

/** Methods every display stack supports; window activation needs an X display. */
const METHODS = [
  'getCapabilities', 'listApps', 'findApps', 'getApp', 'listWindows', 'getState', 'hover', 'click', 'setValue',
  'performSecondaryAction', 'typeText', 'paste', 'pressKey', 'scroll', 'drag', 'screenshot', 'annotate',
] as const

type WindowInfo = {
  readonly windowId: number
  readonly pid: number
  readonly appName: string
  readonly title: string
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly isOnScreen: true
  readonly onCurrentSpace: true
}

interface Snapshot {
  readonly pid: number
  readonly windowId: number | undefined
  readonly root: string
  readonly elements: readonly Element[]
  readonly compressed: readonly CompressedUiNode[]
}

type ScreenRect = readonly [x: number, y: number, width: number, height: number]
type AccessibilityScope = { title: string; bounds: readonly ScreenRect[] } | { singleWindow: true } | null

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * Pixel dimensions of a PNG image.
 * @param png - encoded image.
 * @returns width and height from its header.
 * @throws ComputerEnvironmentError `COMPUTER_ENV_COMMAND` when the bytes are not a PNG.
 */
export function pngSize(png: Buffer): { width: number; height: number } {
  if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new ComputerEnvironmentError('The screenshot command did not produce a PNG image.', 'COMPUTER_ENV_COMMAND')
  }
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

/** One Agent's application selections and accessibility snapshots on the environment desktop. */
export class AgentOperations {
  private readonly names = new Map<number, string>()
  private readonly snapshots = new Map<string, Snapshot>()
  private readonly latestSnapshotByHandle = new Map<string, string>()
  private sequence = 0
  private readonly input: InputCommands
  /** Display point of the latest pointer input, for the viewer's cursor; cleared with the selections. */
  private pointer: { readonly x: number; readonly y: number } | undefined

  /**
   * @param config - resolved settings.
   * @param clock - clock owning launch polling and command timeouts.
   * @param supervisedBrowser - optional resolver for attaching to the environment's supervised Chromium instance.
   */
  constructor(
    private readonly config: ResolvedConfig,
    private readonly clock: Clock,
    private readonly supervisedBrowser?: SupervisedBrowserResolver,
  ) {
    this.input = new InputCommands(config)
  }

  /** Forget every selection and snapshot, after the display stack restarted or the Agent was rebound. */
  reset(): void {
    this.names.clear()
    this.snapshots.clear()
    this.latestSnapshotByHandle.clear()
    this.pointer = undefined
  }

  /**
   * Read the display point of the latest pointer input.
   * @returns the point in display pixels, or `undefined` before any pointer input.
   */
  lastPointer(): { readonly x: number; readonly y: number } | undefined {
    return this.pointer
  }

  /** Whether display-scoped operations (whole-display screenshots and display coordinates) are available. */
  get fullDisplay(): boolean {
    return this.config.display === 'x11'
  }

  /**
   * Refuse a handle from another display generation before its coordinates are mapped.
   * @param desktop - running display stack.
   * @param handle - application handle from the request.
   * @throws NativeError `STALE_APP` when the handle belongs to another desktop run or is malformed.
   */
  assertCurrentHandle(desktop: EnvironmentDesktop, handle: string): void {
    this.pid(new Run(desktop, AbortSignal.abort()), handle)
  }

  /**
   * Look up the latest observed compressed node and center point for an action's element target.
   * @param appHandle - selected application handle.
   * @param params - raw request parameter object.
   * @returns matched compressed node and screen-space bounds when available.
   */
  lookupActivityTarget(
    appHandle: string,
    params: Readonly<Record<string, unknown>>,
  ): { readonly node?: CompressedUiNode | undefined; readonly bounds?: UiBounds | undefined } {
    const snapId = typeof params.snapshotId === 'string' && params.snapshotId.length > 0
      ? params.snapshotId
      : this.latestSnapshotByHandle.get(appHandle)
    const snapshot = snapId === undefined ? undefined : this.snapshots.get(snapId)
    if (snapshot === undefined) return {}
    const node = typeof params.targetId === 'string'
      ? snapshot.compressed.find(candidate => candidate.shortId === params.targetId)
      : typeof params.elementIndex === 'number'
        ? snapshot.compressed.find(candidate => candidate.elementIndex === params.elementIndex)
        : undefined
    return { node, bounds: node?.bounds }
  }

  /**
   * Read the latest compressed accessibility nodes cached for `appHandle`.
   * @param appHandle - selected application handle.
   * @returns cached compressed UI nodes, or an empty array when unobserved.
   */
  latestCompressedNodes(appHandle: string): readonly CompressedUiNode[] {
    const snapId = this.latestSnapshotByHandle.get(appHandle)
    return snapId === undefined ? [] : (this.snapshots.get(snapId)?.compressed ?? [])
  }

  /**
   * Execute one operation.
   * @param desktop - running display stack.
   * @param request - validated model request.
   * @param native - request parameters after screenshot-pixel coordinates became window points.
   * @param signal - cancels the operation.
   * @returns the JSON result; `screenshot` returns the native PNG result.
   * @throws NativeError for refusals the model can act on, ComputerEnvironmentError for runtime failures.
   */
  async dispatch(
    desktop: EnvironmentDesktop, request: CuaOperation, native: Record<string, JsonValue>, signal: AbortSignal,
  ): Promise<JsonValue> {
    const run = new Run(desktop, signal)
    switch (request.method) {
      case 'getCapabilities':
        return { platform: 'linux', permissions: { accessibility: true, screenRecording: true }, sessionLocked: null,
          methods: [...METHODS, ...this.config.display === 'x11' ? ['activate', 'show'] : []], coordinateSpace: 'screenshot-pixels', browser: false, fullDisplay: this.fullDisplay }
      case 'annotate':
        return { marks: request.params.marks.map(mark => ({ ...mark })) }
      case 'listApps': return (await this.apps(run)).map(({ pid, name }) => ({ pid, name }))
      case 'findApps': return this.findApps(run, request.params.query)
      case 'getApp': return this.getApp(run, request.params.selector)
      case 'activate': return this.activate(run, request.params.appHandle)
      case 'show': return { ...await this.activate(run, request.params.appHandle, request.params.windowId), windowId: request.params.windowId ?? null, foregroundChanged: null }
      case 'listWindows': return this.windows(run, this.pid(run, request.params.appHandle))
      case 'getState': return this.state(run, request.params.appHandle, request.params.windowId, request.params.details === true, request.params.compressed === true)
      case 'hover': return this.hover(run, request.params, native)
      case 'click': return this.click(run, request.params, native)
      case 'setValue': {
        const target = this.resolveElementRef(request.params.appHandle, request.params)
        return this.edit(run, request.params.appHandle, target.snapshotId, target.elementIndex, 'set-value', request.params.value)
      }
      case 'performSecondaryAction': {
        const target = this.resolveElementRef(request.params.appHandle, request.params)
        return this.edit(run, request.params.appHandle, target.snapshotId, target.elementIndex, 'do-action', request.params.action)
      }
      case 'selectText': throw new NativeError('UNSUPPORTED', 'selectText is not available on the environment desktop; use setValue or keyboard selection')
      case 'typeText':
        if (!('appHandle' in request.params)) {
          this.requireFullDisplay('typeText')
          await this.sequenceOf(run, this.input.type(request.params.text))
          return { dispatched: true, verified: false }
        }
        return this.dispatched(run, this.input.type(request.params.text), request.params.appHandle)
      case 'paste':
        if (request.params.format === 'html') throw new NativeError('UNSUPPORTED', 'HTML paste is not available on the environment desktop; paste text')
        return this.dispatched(run, this.input.type(request.params.text), request.params.appHandle)
      case 'pressKey':
        if (!('appHandle' in request.params)) {
          this.requireFullDisplay('pressKey')
          await this.sequenceOf(run, this.input.key(request.params.key, request.params.modifiers ?? []))
          return { dispatched: true, verified: false }
        }
        return this.dispatched(run, this.input.key(request.params.key, request.params.modifiers ?? []), request.params.appHandle)
      case 'scroll': return this.scroll(run, request.params, native)
      case 'drag': return this.drag(run, request.params, native)
      case 'screenshot':
        if (!('appHandle' in request.params)) {
          this.requireFullDisplay('screenshot')
          return this.displayScreenshot(run)
        }
        return this.screenshot(run, request.params.appHandle, request.params.windowId)
    }
  }

  private pid(run: Run, handle: string): number {
    const match = /^app:(\d+):(\d+)$/u.exec(handle)
    if (match === null || Number(match[1]) !== run.desktop.generation) {
      throw new NativeError('STALE_APP', `The handle "${handle}" is unknown or from an earlier desktop run; call listApps, then getApp again`)
    }
    return Number(match[2])
  }

  private requireFullDisplay(method: string): void {
    if (!this.fullDisplay) {
      throw new NativeError('FULL_DISPLAY_UNSUPPORTED', `${method} without an appHandle needs an X display; select an application with getApp and pass its appHandle and windowId`)
    }
  }

  private handle(run: Run, pid: number): string {
    return `app:${run.desktop.generation}:${pid}`
  }

  private async python(run: Run, args: readonly string[]): Promise<unknown> {
    const command = args[0]
    if (command === 'apps') {
      const reply = await run.desktop.callDaemon('apps', {}, run.signal)
      if (reply !== undefined) return reply
    } else if (command === 'tree' && args.length >= 5) {
      const reply = await run.desktop.callDaemon('tree', {
        pid: Number(args[1]),
        maxElements: Number(args[2]),
        maxDepth: Number(args[3]),
        scope: JSON.parse(args[4] ?? 'null') as JsonValue,
      }, run.signal)
      if (reply !== undefined) return reply
    } else if ((command === 'inspect' || command === 'set-value' || command === 'do-action') && args.length >= 7) {
      const reply = await run.desktop.callDaemon(command, {
        pid: Number(args[1]),
        maxElements: Number(args[2]),
        maxDepth: Number(args[3]),
        scope: JSON.parse(args[4] ?? 'null') as JsonValue,
        rootReference: args[5] ?? '',
        elementReference: args[6] ?? '',
        ...(args[7] === undefined ? {} : { arg: args[7] }),
      }, run.signal)
      if (reply !== undefined) return reply
    }
    const output = await run.desktop.execChecked([this.config.pythonCommand, '-c', ATSPI_SOURCE, ...args], run.signal)
    try {
      return JSON.parse(output.stdout.toString('utf8'))
    } catch (error) {
      throw new NativeError('NATIVE_PROTOCOL', 'The desktop accessibility service returned an invalid reply', { cause: error })
    }
  }

  private async apps(run: Run): Promise<{ pid: number; name: string }[]> {
    const { apps } = AppsReply.parse(await this.python(run, ['apps']))
    for (const app of apps) this.names.set(app.pid, app.name)
    return apps
  }

  private async findApps(run: Run, query: string): Promise<JsonValue> {
    const needle = query.toLowerCase()
    return (await this.apps(run)).filter(app => app.name.toLowerCase().includes(needle)).slice(0, this.config.maxElements)
      .map(app => ({ id: app.name, displayName: app.name, path: `/proc/${app.pid}`, isRunning: true, pid: app.pid }))
  }

  private async getApp(run: Run, selector: string): Promise<JsonValue> {
    const needle = selector.toLowerCase()
    const match = (apps: readonly { pid: number; name: string }[]): { pid: number; name: string } | undefined =>
      apps.find(app => String(app.pid) === selector || app.name.toLowerCase() === needle)
        ?? apps.find(app => app.name.toLowerCase().includes(needle))
    const matchBrowserApp = (apps: readonly { pid: number; name: string }[]): { pid: number; name: string } | undefined =>
      apps.find(app => /chrom(?:ium|e)/iu.test(app.name))
    const before = await this.apps(run)
    let found = match(before)
    if (found === undefined && isBrowserSelector(selector)) {
      found = matchBrowserApp(before)
      const shared = await this.attachSupervisedBrowser(run, found)
      if (shared !== undefined) return shared
    }
    if (found === undefined) {
      if (!DESKTOP_ENTRY_ID.test(selector)) {
        throw new NativeError('APP_NOT_FOUND', `No running application matches "${selector}". Call listApps for running applications (select by name or pid), or pass a desktop entry id such as "org.xfce.mousepad" to launch one`)
      }
      const launched = await run.desktop.exec([this.config.launchCommand, selector], run.signal)
      if (launched.exitCode !== 0) {
        throw new NativeError('APP_NOT_FOUND', `No running application matches "${selector}" and no desktop entry "${selector}" could be launched. Call listApps for running applications, or findApps to search by name`)
      }
      const known = new Set(before.map(app => app.pid))
      const deadline = this.clock.now().getTime() + this.config.launchTimeoutMs
      for (;;) {
        const apps = await this.apps(run)
        // A desktop entry id (`org.xfce.mousepad`) rarely equals the accessible name, so the one new application also counts.
        const fresh = apps.filter(app => !known.has(app.pid))
        found = match(apps) ?? (fresh.length === 1 ? fresh[0] : undefined)
        if (found !== undefined) break
        if (this.clock.now().getTime() >= deadline) {
          throw new NativeError('APP_NOT_FOUND', `No application matching "${selector}" appeared within ${this.config.launchTimeoutMs} ms`)
        }
        await run.pause(this.clock, this.config.pollIntervalMs)
      }
    }
    return { appHandle: this.handle(run, found.pid), pid: found.pid, name: found.name }
  }

  /** Reuse or start the environment's supervised Chromium instance rather than launching a second competing browser. */
  private async attachSupervisedBrowser(
    run: Run,
    existingApp: { pid: number; name: string } | undefined,
  ): Promise<JsonValue | undefined> {
    if (this.supervisedBrowser === undefined) return undefined
    const { environmentId, owner } = this.supervisedBrowser.placement()
    let supervised = this.supervisedBrowser.access.get(environmentId, owner)
    if (supervised === undefined && this.supervisedBrowser.access.ensure !== undefined) {
      supervised = await this.supervisedBrowser.access.ensure(run.signal)
    }
    if (supervised === undefined || !supervised.alive) return undefined
    const app = existingApp ?? (await this.apps(run)).find(candidate => /chrom(?:ium|e)/iu.test(candidate.name))
    const pid = app?.pid ?? 0
    const name = app?.name ?? 'Chromium'
    return {
      appHandle: this.handle(run, pid),
      pid,
      name,
      supervisedBrowser: {
        profileDir: supervised.profileDir,
        cdpPort: supervised.cdpPort,
        wsPath: supervised.wsPath,
        display: supervised.display ?? null,
      },
    }
  }

  private async windows(run: Run, pid: number): Promise<WindowInfo[]> {
    const appName = this.names.get(pid) ?? String(pid)
    if (this.config.display === 'wayland') {
      const bounds = { x: 0, y: 0, width: this.config.width, height: this.config.height }
      return [{ windowId: 1, pid, appName, title: appName, bounds, isOnScreen: true, onCurrentSpace: true }]
    }
    const daemonReply = await run.desktop.callDaemon('windows', {
      pid,
      xdotoolCommand: this.config.xdotoolCommand,
      width: this.config.width,
      height: this.config.height,
    }, run.signal)
    if (typeof daemonReply === 'object' && daemonReply !== null && !Array.isArray(daemonReply) && Array.isArray(daemonReply.windows)) {
      return (daemonReply.windows as Array<{ windowId: number; pid: number; title: string; bounds: WindowInfo['bounds'] }>)
        .filter(win => win.bounds.width > 0 && win.bounds.height > 0)
        .map(win => ({
          windowId: win.windowId,
          pid: win.pid,
          appName,
          title: win.title,
          bounds: win.bounds,
          isOnScreen: true,
          onCurrentSpace: true,
        }))
    }
    const tool = this.config.xdotoolCommand
    const found = await run.desktop.exec([tool, 'search', '--onlyvisible', '--pid', String(pid)], run.signal)
    const ids = found.exitCode === 0 ? found.stdout.toString('utf8').split('\n').filter(line => /^\d+$/u.test(line)).map(Number) : []
    const windows: WindowInfo[] = []
    for (const windowId of ids) {
      const bounds = await this.geometry(run, windowId)
      if (bounds.width <= 0 || bounds.height <= 0) continue
      const title = await run.desktop.exec([tool, 'getwindowname', String(windowId)], run.signal)
      windows.push({ windowId, pid, appName, title: title.stdout.toString('utf8').replace(/\n$/u, ''), bounds, isOnScreen: true, onCurrentSpace: true })
    }
    return windows
  }

  private async geometry(run: Run, windowId: number): Promise<WindowInfo['bounds']> {
    if (this.config.display === 'wayland') return { x: 0, y: 0, width: this.config.width, height: this.config.height }
    const output = await run.desktop.execChecked([this.config.xdotoolCommand, 'getwindowgeometry', '--shell', String(windowId)], run.signal)
    const fields = new Map(output.stdout.toString('utf8').split('\n').map(line => line.split('=') as [string, string]))
    return { x: Number(fields.get('X')), y: Number(fields.get('Y')), width: Number(fields.get('WIDTH')), height: Number(fields.get('HEIGHT')) }
  }

  private async origin(run: Run, windowId: number): Promise<readonly [number, number]> {
    const { x, y } = await this.geometry(run, windowId)
    return [x, y]
  }

  private async state(
    run: Run,
    handle: string,
    windowId: number | undefined,
    details: boolean,
    compressedOnly = false,
  ): Promise<JsonValue> {
    const pid = this.pid(run, handle)
    const windows = await this.windows(run, pid)
    const scope = await this.scopeOf(run, windows, windowId)
    const tree = TreeReply.parse(await this.python(run, ['tree', ...this.treeArgs(pid, scope)]))
    if (tree.status === 'stale-scope') {
      if (windowId === undefined) throw new NativeError('STALE_APP', 'The application is no longer available; select it again with getApp')
      throw new NativeError('STALE_WINDOW', 'The accessibility tree could not be matched to this window; list windows again')
    }
    const active = this.config.display === 'x11' ? await run.desktop.exec([this.config.xdotoolCommand, 'getactivewindow'], run.signal) : undefined
    const focused = Number(active?.stdout.toString('utf8').trim() ?? windows[0]?.windowId)
    const snapshotId = `snapshot-${++this.sequence}`
    const compressed = assignStableShortIds(tree.elements.map(element => ({
      index: element.index,
      depth: element.depth,
      role: element.role,
      name: element.name,
      text: element.text,
      states: element.states,
      actions: element.actions,
      bounds: element.bounds,
    })))
    this.snapshots.set(snapshotId, { pid, windowId, root: tree.elements[0].reference, elements: tree.elements, compressed })
    this.latestSnapshotByHandle.set(handle, snapshotId)
    const compressedTree = compressed.length > 0 ? renderCompressedTree(compressed) : undefined
    const stateHash = compressed.length > 0 ? computeTreeStateHash(compressed) : undefined
    const rawTree = renderTree(tree.elements, details)
    return {
      appHandle: handle, pid, windowId: windowId ?? null,
      focusedWindowId: windows.some(window => window.windowId === focused) ? focused : null,
      snapshotId,
      tree: compressedOnly && compressedTree !== undefined ? compressedTree : rawTree,
      ...(compressedTree === undefined ? {} : { compressedTree }),
      ...(stateHash === undefined ? {} : { stateHash }),
      windows, truncated: tree.truncated,
    }
  }

  private async scopeOf(run: Run, windows: readonly WindowInfo[], windowId: number | undefined): Promise<AccessibilityScope> {
    if (windowId === undefined) return null
    const target = windows.find(window => window.windowId === windowId)
    if (target === undefined) throw new NativeError('STALE_WINDOW', 'The window no longer exists; list windows again')
    if (this.config.display === 'wayland') return { singleWindow: true }
    const { title } = target
    if (title === '') throw new NativeError('STALE_WINDOW', 'The window has no accessible title match; list windows again')
    const bounds = await this.xAccessibilityBounds(run, windowId)
    for (const sibling of windows) {
      if (sibling === target || sibling.title !== title) continue
      const siblingBounds = await this.xAccessibilityBounds(run, sibling.windowId)
      if (bounds.some(rect => siblingBounds.some(other => rect.every((value, index) => value === other[index])))) {
        throw new NativeError('STALE_WINDOW', 'Several windows match the same title and bounds; distinguish the windows and read state again')
      }
    }
    return { title, bounds }
  }

  private async xAccessibilityBounds(run: Run, windowId: number): Promise<readonly ScreenRect[]> {
    const id = String(windowId)
    const geometry = await run.desktop.execChecked([this.config.xwininfoCommand, '-id', id], run.signal)
    const report = geometry.stdout.toString('utf8')
    const field = (label: string): number => Number(new RegExp(`^  ${label}: +(-?\\d+)$`, 'mu').exec(report)?.[1])
    const x = field('Absolute upper-left X')
    const y = field('Absolute upper-left Y')
    const width = field('Width')
    const height = field('Height')
    const border = field('Border width')
    if (![x, y, width, height, border].every(Number.isSafeInteger) || width <= 0 || height <= 0 || border < 0) {
      throw new ComputerEnvironmentError('The X11 window geometry is invalid. Check the desktop window geometry command.', 'COMPUTER_ENV_COMMAND')
    }
    const client: ScreenRect = [x + border, y + border, width, height]

    // GTK reports the window manager frame as its top-level AT-SPI bounds.
    const property = await run.desktop.execChecked([this.config.xpropCommand, '-id', id, '_NET_FRAME_EXTENTS'], run.signal)
    const extents = property.stdout.toString('utf8').trim()
    if (/^_NET_FRAME_EXTENTS:\s+(?:not found|no such atom on any window)\.$/u.test(extents)) return [client]
    const match = /^_NET_FRAME_EXTENTS\(CARDINAL\) = (\d+), (\d+), (\d+), (\d+)$/u.exec(extents)
    const left = Number(match?.[1])
    const right = Number(match?.[2])
    const top = Number(match?.[3])
    const bottom = Number(match?.[4])
    if (![left, right, top, bottom].every(value => value <= 0xffff_ffff)) {
      throw new ComputerEnvironmentError('The X11 window frame extents are invalid. Check the desktop window manager.', 'COMPUTER_ENV_COMMAND')
    }
    return [client, [client[0] - left, client[1] - top, width + left + right, height + top + bottom]]
  }

  private treeArgs(pid: number, scope: AccessibilityScope): string[] {
    return [String(pid), String(this.config.maxElements), String(this.config.maxDepth), JSON.stringify(scope)]
  }

  private async element(
    run: Run, handle: string, snapshotId: string, index: number,
    command: 'inspect' | 'set-value' | 'do-action', args: readonly string[],
  ): Promise<Extract<ReturnType<typeof ElementReply.parse>, { status: 'element' | 'action' }>> {
    const pid = this.pid(run, handle)
    const snapshot = this.snapshots.get(snapshotId)
    const element = snapshot?.elements.find(candidate => candidate.index === index)
    const stale = (): NativeError => new NativeError('STALE_SNAPSHOT', 'Read fresh application state before using element indices')
    if (snapshot?.pid !== pid || element === undefined) throw stale()
    if (command === 'inspect') this.center(element)
    const windows = snapshot.windowId === undefined ? [] : await this.windows(run, pid)
    const scope = await this.scopeOf(run, windows, snapshot.windowId)
    const argv = [command, ...this.treeArgs(pid, scope), snapshot.root, element.reference, ...args]
    const reply = ElementReply.parse(await this.python(run, argv))
    if (reply.status === 'stale-element' || reply.status === 'stale-scope') throw stale()
    return reply
  }

  private center(element: Element): readonly [number, number] {
    if (!element.states.includes('showing') || element.bounds === null || element.bounds[2] <= 0 || element.bounds[3] <= 0) {
      throw new NativeError('ELEMENT_NOT_VISIBLE', 'The element has no on-screen bounds; scroll it into view or use another element')
    }
    return [element.bounds[0] + element.bounds[2] / 2, element.bounds[1] + element.bounds[3] / 2]
  }

  private resolveElementRef(
    appHandle: string,
    params: {
      readonly snapshotId?: string | undefined
      readonly elementIndex?: number | undefined
      readonly targetId?: string | undefined
    },
  ): { readonly snapshotId: string; readonly elementIndex: number } {
    if (params.elementIndex !== undefined && params.snapshotId !== undefined) {
      return { snapshotId: params.snapshotId, elementIndex: params.elementIndex }
    }
    if (params.targetId !== undefined) {
      const snapId = params.snapshotId ?? this.latestSnapshotByHandle.get(appHandle)
      const snapshot = snapId === undefined ? undefined : this.snapshots.get(snapId)
      const matched = snapshot?.compressed.find(node => node.shortId === params.targetId)
      if (snapId === undefined || matched === undefined || matched.elementIndex === undefined) {
        throw new NativeError('STALE_SNAPSHOT', `Unknown or stale short ID "${params.targetId}"; read fresh application state first`)
      }
      return { snapshotId: snapId, elementIndex: matched.elementIndex }
    }
    throw new NativeError('STALE_SNAPSHOT', 'Read fresh application state before using element indices')
  }

  private async point(
    run: Run,
    params: {
      appHandle: string
      snapshotId?: string | undefined
      elementIndex?: number | undefined
      targetId?: string | undefined
    },
    native: Record<string, JsonValue>,
  ): Promise<readonly [number, number]> {
    if (params.elementIndex !== undefined || params.targetId !== undefined) {
      const resolved = this.resolveElementRef(params.appHandle, params)
      const reply = await this.element(run, params.appHandle, resolved.snapshotId, resolved.elementIndex, 'inspect', [])
      if (reply.status !== 'element') throw new NativeError('NATIVE_PROTOCOL', 'The desktop accessibility service did not return element geometry')
      return this.center(reply.element)
    }
    this.pid(run, params.appHandle)
    const [x, y] = await this.origin(run, native.windowId as number)
    return [x + (native.x as number), y + (native.y as number)]
  }

  /** Display point of a coordinate request: a window-scoped request adds the window origin; a display-scoped one is a display point. */
  private async target(
    run: Run,
    method: string,
    params: {
      appHandle?: string
      snapshotId?: string | undefined
      elementIndex?: number | undefined
      targetId?: string | undefined
      x?: number | undefined
    },
    native: Record<string, JsonValue>,
  ): Promise<readonly [number, number]> {
    if (params.appHandle === undefined) {
      this.requireFullDisplay(method)
      return [native.x as number, native.y as number]
    }
    return this.point(run, { ...params, appHandle: params.appHandle }, native)
  }

  /**
   * Read the X pointer back after pointer input; `undefined` on a backend without readback. The read-back position,
   * or the target without readback, becomes the start of the next glide.
   */
  private async pointerAt(run: Run, x: number, y: number): Promise<boolean | undefined> {
    this.pointer = { x: Math.round(x), y: Math.round(y) }
    if (this.config.inputBackend !== 'xdotool') return undefined
    const output = await run.desktop.exec([this.config.xdotoolCommand, 'getmouselocation', '--shell'], run.signal)
    if (output.exitCode !== 0) return false
    const fields = new Map(output.stdout.toString('utf8').split('\n').map(line => line.split('=') as [string, string]))
    const readX = Number(fields.get('X'))
    const readY = Number(fields.get('Y'))
    if (Number.isFinite(readX) && Number.isFinite(readY)) this.pointer = { x: readX, y: readY }
    return Math.abs(readX - x) <= 1 && Math.abs(readY - y) <= 1
  }

  /** Start point of the next pointer glide; `undefined` before any pointer input. */
  private glideStart(): readonly [number, number] | undefined {
    return this.pointer === undefined ? undefined : [this.pointer.x, this.pointer.y]
  }

  private pointerResult(atTarget: boolean | undefined, extra: Record<string, JsonValue> = {}): JsonValue {
    return { dispatched: true, verified: false, ...extra, ...atTarget === undefined ? {} : { pointerAtTarget: atTarget } }
  }

  private async sequenceOf(run: Run, commands: readonly (readonly string[])[]): Promise<void> {
    for (const argv of commands) {
      await run.desktop.execChecked(argv, run.signal)
    }
  }

  private async dispatched(run: Run, commands: readonly (readonly string[])[], handle: string): Promise<JsonValue> {
    this.pid(run, handle)
    await this.sequenceOf(run, commands)
    return { dispatched: true, verified: false }
  }

  private async scroll(run: Run, params: Extract<CuaOperation, { method: 'scroll' }>['params'], native: Record<string, JsonValue>): Promise<JsonValue> {
    const deltaLinesX = params.deltaLinesX ?? 0
    const deltaLinesY = params.deltaLinesY ?? (params.deltaLinesX === undefined ? -3 : 0)
    let x: number
    let y: number
    if ('elementIndex' in params || 'targetId' in params || ('x' in params && typeof native.x === 'number' && typeof native.y === 'number')) {
      ;[x, y] = await this.target(run, 'scroll', params, native)
    } else if ('appHandle' in params && 'windowId' in params) {
      this.pid(run, params.appHandle)
      const bounds = await this.geometry(run, params.windowId)
      x = Math.round(bounds.x + bounds.width / 2)
      y = Math.round(bounds.y + bounds.height / 2)
    } else {
      this.requireFullDisplay('scroll')
      x = Math.round(this.config.width / 2)
      y = Math.round(this.config.height / 2)
    }
    await this.sequenceOf(run, this.input.scroll(x, y, deltaLinesX, deltaLinesY, this.glideStart()))
    return this.pointerResult(await this.pointerAt(run, x, y))
  }

  private async hover(run: Run, params: Extract<CuaOperation, { method: 'hover' }>['params'], native: Record<string, JsonValue>): Promise<JsonValue> {
    const [x, y] = await this.target(run, 'hover', params, native)
    await this.sequenceOf(run, this.input.hover(x, y, this.glideStart()))
    const atTarget = await this.pointerAt(run, x, y)
    return this.pointerResult(atTarget, { hoverRoute: 'system-pointer', systemPointerMoved: atTarget !== false })
  }

  private async click(run: Run, params: Extract<CuaOperation, { method: 'click' }>['params'], native: Record<string, JsonValue>): Promise<JsonValue> {
    const [x, y] = await this.target(run, 'click', params, native)
    const button: PointerButton = params.mouseButton ?? 'left'
    const modifiers: readonly Modifier[] = params.modifiers ?? []
    await this.sequenceOf(run, this.input.click(x, y, button, params.clickCount ?? 1, modifiers, this.glideStart()))
    return this.pointerResult(await this.pointerAt(run, x, y))
  }

  private async drag(run: Run, params: Extract<CuaOperation, { method: 'drag' }>['params'], native: Record<string, JsonValue>): Promise<JsonValue> {
    let x = 0
    let y = 0
    if ('appHandle' in params) {
      this.pid(run, params.appHandle)
      ;[x, y] = await this.origin(run, params.windowId)
    } else {
      this.requireFullDisplay('drag')
    }
    const from: readonly [number, number] = [x + (native.fromX as number), y + (native.fromY as number)]
    const to: readonly [number, number] = [x + (native.toX as number), y + (native.toY as number)]
    await this.sequenceOf(run, this.input.drag(from, to,
      params.mouseButton ?? 'left', params.modifiers ?? [], this.glideStart()))
    return this.pointerResult(await this.pointerAt(run, to[0], to[1]))
  }

  private async edit(run: Run, handle: string, snapshotId: string, index: number, command: 'set-value' | 'do-action', argument: string): Promise<JsonValue> {
    const reply = await this.element(run, handle, snapshotId, index, command, [argument])
    if (reply.status !== 'action') throw new NativeError('NATIVE_PROTOCOL', 'The desktop accessibility service did not return the action outcome')
    if (!reply.ok) throw new NativeError('ACTION_REFUSED', `The element refused ${command === 'set-value' ? 'the new value' : `the action "${argument}"`}`)
    return { dispatched: true, verified: false }
  }

  private async activate(run: Run, handle: string, windowId?: number): Promise<{ dispatched: true; verified: false }> {
    if (this.config.display !== 'x11') throw new NativeError('UNSUPPORTED', 'Window activation needs an X display')
    const target = windowId ?? (await this.windows(run, this.pid(run, handle)))[0]?.windowId
    if (target === undefined) throw new NativeError('STALE_WINDOW', 'The application has no visible window')
    await run.desktop.execChecked([this.config.xdotoolCommand, 'windowactivate', '--sync', String(target)], run.signal)
    return { dispatched: true, verified: false }
  }

  private async displayScreenshot(run: Run): Promise<JsonValue> {
    const output = await run.desktop.execChecked([this.config.captureCommand, '-window', 'root', 'png:-'], run.signal)
    const size = pngSize(output.stdout)
    return {
      mimeType: 'image/png', data: output.stdout.toString('base64'), pixelWidth: size.width, pixelHeight: size.height,
      bounds: { x: 0, y: 0, width: size.width, height: size.height }, coordinateSpace: 'display-points',
    }
  }

  private async screenshot(run: Run, handle: string, windowId: number): Promise<JsonValue> {
    this.pid(run, handle)
    const bounds = await this.geometry(run, windowId)
    const argv = this.config.display === 'x11'
      ? [this.config.captureCommand, '-window', String(windowId), 'png:-']
      : [this.config.grimCommand, '-g', `${bounds.x},${bounds.y} ${bounds.width}x${bounds.height}`, '-']
    const output = await run.desktop.execChecked(argv, run.signal)
    const size = pngSize(output.stdout)
    return { mimeType: 'image/png', data: output.stdout.toString('base64'), pixelWidth: size.width, pixelHeight: size.height, windowId, bounds, coordinateSpace: 'window-points' }
  }
}

/** The display, signal, and helpers of one dispatched operation. */
class Run {
  constructor(readonly desktop: EnvironmentDesktop, readonly signal: AbortSignal) {}

  /**
   * Wait on the clock.
   * @param clock - clock owning the timer.
   * @param ms - milliseconds to wait.
   * @returns resolution after the wait; rejects when the operation is cancelled.
   */
  pause(clock: Clock, ms: number): Promise<void> {
    return sleep(clock, ms, this.signal)
  }
}
