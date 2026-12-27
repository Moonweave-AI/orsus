/** Main-process ownership and fixed isolation policy for Sidebar webview guests. */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, parse } from 'node:path'
import { app, session, shell, type BrowserWindow, type DownloadItem, type Input, type Session, type WebContents } from 'electron'
import type {
  DesktopBrowserCommand, DesktopBrowserEvent, DesktopBrowserLeaseId, DesktopBrowserOpenRequest, DesktopBrowserPermission,
  DesktopBrowserReservation,
} from '@moonweaveai/orsus-client-ui-sidebar-browser/types'
import { DESKTOP_IPC } from './ipc.ts'
import { isLoopbackHost } from '@moonweaveai/orsus-http-proxy'

interface GuestLease {
  readonly owner: WebContents
  readonly partition: string
  attached: boolean
  guest?: WebContents
  releaseInput?: () => void
}

/** An agent stays marked as working this long after its last command. */
export const AGENT_IDLE_MS = 4_000

const PRIMARY_KEYS: Readonly<Record<string, DesktopBrowserCommand>> = {
  KeyL: 'address', KeyF: 'find', KeyR: 'reload', Equal: 'zoom-in', Minus: 'zoom-out', Digit0: 'zoom-reset',
  NumpadAdd: 'zoom-in', NumpadSubtract: 'zoom-out', Numpad0: 'zoom-reset', BracketLeft: 'back', BracketRight: 'forward',
}

/**
 * The browser key a guest keystroke stands for: Cmd on macOS, Ctrl elsewhere.
 * @param input - native keystroke.
 * @param platform - running platform.
 * @returns the command, or undefined for keys the page keeps.
 */
export function guestKeyCommand(input: Pick<Input, 'type' | 'code' | 'control' | 'meta' | 'alt' | 'shift'>,
  platform: NodeJS.Platform): DesktopBrowserCommand | undefined {
  if (input.type !== 'keyDown') return undefined
  const primary = platform === 'darwin' ? input.meta : input.control
  if (platform !== 'darwin' && input.alt && !input.control) {
    return input.code === 'ArrowLeft' ? 'back' : input.code === 'ArrowRight' ? 'forward' : undefined
  }
  return primary && !input.alt ? PRIMARY_KEYS[input.code] : undefined
}

/**
 * A download file name that is valid on Windows, macOS and Linux and does not overwrite a file.
 * @param folder - download folder.
 * @param suggested - name offered by the server.
 * @param taken - whether a path is already in use.
 * @returns the full path to save to.
 */
export function downloadPath(folder: string, suggested: string, taken: (path: string) => boolean): string {
  // Windows file names contain no control characters.
  let name = suggested.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_').replace(/[. ]+$/u, '').slice(-200)
  // macOS and Linux limit a name to 255 bytes, which non-Latin names reach long before 255 characters.
  while (Buffer.byteLength(name) > 230) name = Array.from(name).slice(1).join('')
  name = name.replace(/[. ]+$/u, '')
  if (name === '' || name.startsWith('.')) name = `download${name}`
  if (/^(?:con|prn|aux|nul|com[\d\u00b9\u00b2\u00b3]|lpt[\d\u00b9\u00b2\u00b3])(?=[. ]|$)/iu.test(name)) name = `_${name}`
  const { name: stem, ext } = parse(name)
  let path = join(folder, name)
  for (let index = 1; taken(path); index++) path = join(folder, `${stem} (${String(index)})${ext}`)
  return path
}

function askablePermissions(permission: string, mediaTypes: readonly string[] | undefined): DesktopBrowserPermission | undefined {
  switch (permission) {
    case 'media':
      if (mediaTypes?.length === 1) return mediaTypes[0] === 'video' ? 'camera' : 'microphone'
      return 'media'
    case 'geolocation': case 'notifications': case 'clipboard-read': case 'clipboard-sanitized-write': case 'fullscreen':
      return permission
    default: return undefined
  }
}

interface SharedLease {
  takenOver: boolean
  agent: string | undefined
  timer?: ReturnType<typeof setTimeout>
}

/** What a sharing choice changed, for the agent tabs. */
export interface ShareChange {
  /** A tab became available to agents. */
  readonly added: boolean
  /** Sessions running a turn, as the application reported them. */
  readonly busy: readonly string[]
}

/** Owns workspace storage partitions independently from individual tab guests. */
export class DesktopBrowserGuests {
  private readonly partitions = new Map<string, string>()
  private readonly leases = new Map<DesktopBrowserLeaseId, GuestLease>()

  // Insertion order is sharing order.
  private readonly shared = new Map<DesktopBrowserLeaseId, SharedLease>()
  private readonly shareListeners = new Set<(change: ShareChange) => void>()
  private readonly idleListeners = new Set<(sessionId: string) => void>()
  private readonly questions = new Map<string, { owner: WebContents; lease: DesktopBrowserLeaseId; answer: (allow: boolean) => void }>()
  private readonly downloads = new Map<string, { item: DownloadItem; path: string }>()

  /** @param hostUrl - current authenticated Orsus Host, which guests cannot request. */
  constructor(private readonly hostUrl: () => string | undefined) {}

  /**
   * Reserve one guest in a workspace's process-lifetime partition.
   * @param owner - authenticated primary application WebContents.
   * @param workspace - workspace identity received over IPC.
   * @returns opaque lease and the partition approved for it.
   */
  acquire(owner: WebContents, workspace: unknown): DesktopBrowserReservation {
    if (typeof workspace !== 'string' || workspace.length === 0 || workspace.length > 4096) {
      throw new Error('desktop browser: a workspace storage identity is required')
    }
    let partition = this.partitions.get(workspace)
    if (partition === undefined) {
      partition = `orsus-sidebar-browser-${randomUUID()}`
      this.configureSession(session.fromPartition(partition))
      this.partitions.set(workspace, partition)
    }
    const lease = randomUUID() as DesktopBrowserLeaseId
    this.leases.set(lease, { owner, partition, attached: false })
    return { lease, partition }
  }

  /**
   * Release only a lease issued to this application window; workspace storage survives.
   * @param owner - authenticated IPC sender.
   * @param id - lease received over IPC.
   */
  async release(owner: WebContents, id: unknown): Promise<void> {
    if (typeof id !== 'string') throw new Error('desktop browser: invalid guest lease')
    const key = id as DesktopBrowserLeaseId
    const lease = this.leases.get(key)
    if (lease === undefined) return
    if (lease.owner !== owner) throw new Error('desktop browser: guest belongs to another window')
    lease.releaseInput?.()
    this.closeQuestions(key)
    this.unshare(owner, key)
    this.leases.delete(key)
    const guest = lease.guest
    if (guest !== undefined && !guest.isDestroyed()) {
      const destroyed = new Promise<void>((resolve) => { guest.once('destroyed', resolve) })
      guest.close({ waitForBeforeUnload: false })
      await destroyed
    }
  }

  /**
   * Apply one choice the person made in the browser chrome.
   * @param owner - authenticated IPC sender.
   * @param request - choice received over IPC.
   */
  control(owner: WebContents, request: unknown): void {
    if (typeof request !== 'object' || request === null || !('type' in request)) {
      throw new Error('desktop browser: invalid request')
    }
    const field = (name: string): unknown => (request as Record<string, unknown>)[name]
    const id = field('id')
    switch (request.type) {
      case 'share': {
        const key = field('lease') as DesktopBrowserLeaseId
        if (this.leases.get(key)?.owner !== owner) throw new Error('desktop browser: guest belongs to another window')
        const busy = field('busy')
        if (field('shared') !== true) this.unshare(owner, key)
        else if (!this.shared.has(key)) {
          this.shared.set(key, { takenOver: false, agent: undefined })
          this.sharingChanged(owner, { added: true,
            busy: Array.isArray(busy) ? busy.filter((value): value is string => typeof value === 'string') : [] })
        }
        return
      }
      case 'take-over': {
        const key = field('lease') as DesktopBrowserLeaseId
        const tab = this.leases.get(key)?.owner === owner ? this.shared.get(key) : undefined
        if (tab === undefined) return
        tab.takenOver = field('taken') === true
        this.publishAgents(owner)
        return
      }
      case 'agent-idle': {
        const sessionId = field('session')
        if (typeof sessionId !== 'string') throw new Error('desktop browser: invalid Session')
        for (const listener of [...this.idleListeners]) listener(sessionId)
        return
      }
      case 'permission': {
        const question = typeof id === 'string' ? this.questions.get(id) : undefined
        if (question === undefined || question.owner !== owner) return
        this.questions.delete(id as string)
        question.answer(field('allow') === true)
        this.send(owner, { type: 'permission-closed', id: id as string })
        return
      }
      case 'cancel-download':
        if (typeof id === 'string') this.downloads.get(id)?.item.cancel()
        return
      case 'show-download': {
        const download = typeof id === 'string' ? this.downloads.get(id) : undefined
        if (download !== undefined) shell.showItemInFolder(download.path)
        return
      }
      default: throw new Error('desktop browser: unknown request')
    }
  }

  /**
   * The tabs the person lets agents use.
   * @returns each guest and whether the person holds it, newest shared first.
   */
  sharedTabs(): readonly { readonly contents: WebContents; readonly takenOver: boolean }[] {
    return [...this.shared].reverse().flatMap(([lease, tab]) => {
      const contents = this.leases.get(lease)?.guest
      return contents === undefined || contents.isDestroyed() ? [] : [{ contents, takenOver: tab.takenOver }]
    })
  }

  /**
   * @param listener - called after a tab is shared or stops being shared.
   * @returns unsubscribe callback.
   */
  onShareChanged(listener: (change: ShareChange) => void): () => void {
    this.shareListeners.add(listener)
    return () => { this.shareListeners.delete(listener) }
  }

  /**
   * @param listener - called when a Session finishes its turn.
   * @returns unsubscribe callback.
   */
  onAgentIdle(listener: (sessionId: string) => void): () => void {
    this.idleListeners.add(listener)
    return () => { this.idleListeners.delete(listener) }
  }

  /**
   * Mark an agent as working on one shared tab.
   * @param sessionId - the acting agent's Session.
   * @param contentsId - `WebContents.id` of the tab it drives.
   */
  agentActivity(sessionId: string, contentsId: number): void {
    for (const [id, tab] of this.shared) {
      const lease = this.leases.get(id)
      if (lease?.guest?.id !== contentsId) continue
      clearTimeout(tab.timer)
      tab.timer = setTimeout(() => { tab.agent = undefined; this.publishAgents(lease.owner) }, AGENT_IDLE_MS)
      if (tab.agent === sessionId) continue
      tab.agent = sessionId
      this.publishAgents(lease.owner)
    }
  }

  private unshare(owner: WebContents, lease: DesktopBrowserLeaseId): void {
    const tab = this.shared.get(lease)
    if (tab === undefined) return
    clearTimeout(tab.timer)
    this.shared.delete(lease)
    this.sharingChanged(owner, { added: false, busy: [] })
  }

  private sharingChanged(owner: WebContents, change: ShareChange): void {
    this.publishAgents(owner)
    for (const listener of [...this.shareListeners]) listener(change)
  }

  private publishAgents(owner: WebContents): void {
    const tabs = [...this.shared].flatMap(([lease, { takenOver, agent }]) =>
      this.leases.get(lease)?.owner === owner ? [{ lease, takenOver, agent }] : [])
    this.send(owner, { type: 'agents', tabs })
  }

  private send(owner: WebContents, event: DesktopBrowserEvent): void {
    if (!owner.isDestroyed()) owner.send(DESKTOP_IPC.browserEvent, event)
  }

  private closeQuestions(lease: DesktopBrowserLeaseId): void {
    for (const [id, question] of this.questions) {
      if (question.lease !== lease) continue
      this.questions.delete(id)
      question.answer(false)
      this.send(question.owner, { type: 'permission-closed', id })
    }
  }

  private leaseOf(contents: WebContents | null): [DesktopBrowserLeaseId, GuestLease] | undefined {
    return contents === null ? undefined : [...this.leases].find(([, lease]) => lease.guest === contents)
  }

  private saveDownload(item: DownloadItem, contents: WebContents): void {
    const owner = this.leaseOf(contents)?.[1].owner
    if (owner === undefined) { item.cancel(); return }
    const id = randomUUID()
    const busy = new Set([...this.downloads.values()].map(download => download.path))
    const path = downloadPath(app.getPath('downloads'), item.getFilename(), candidate => busy.has(candidate) || existsSync(candidate))
    item.setSavePath(path)
    this.downloads.set(id, { item, path })
    const report = (state: 'progressing' | 'completed' | 'cancelled' | 'failed'): void => {
      this.send(owner, { type: 'download', download: {
        id, name: parse(path).base, received: item.getReceivedBytes(), total: item.getTotalBytes(), state,
      } })
    }
    report('progressing')
    item.on('updated', () => { report('progressing') })
    item.once('done', (_event, state) => { report(state === 'interrupted' ? 'failed' : state) })
  }

  /**
   * Install attachment checks before the application document can create a webview.
   * @param window - primary application window.
   * @param attachInput - attaches native input after guest ownership is verified and returns its disposer.
   */
  bind(window: BrowserWindow, attachInput: (guest: WebContents, name: DesktopBrowserLeaseId) => () => void): void {
    const owner = window.webContents
    owner.on('will-attach-webview', (event, preferences, params) => {
      const id = typeof params.src === 'string' && params.src.startsWith('about:blank#')
        ? params.src.slice('about:blank#'.length) : ''
      const lease = this.leases.get(id as DesktopBrowserLeaseId)
      if (lease === undefined || lease.owner !== owner || lease.attached || params.partition !== lease.partition) {
        event.preventDefault()
        return
      }
      lease.attached = true
      // Keep Electron's allowpopups dispatch flag; the guest handler still denies native windows.
      for (const key of Object.keys(preferences)) {
        if (key !== 'disablePopups') Reflect.deleteProperty(preferences, key)
      }
      Object.assign(preferences, {
        partition: lease.partition,
        nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
        contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false,
        webviewTag: false, plugins: false, navigateOnDragDrop: false, disableDialogs: true,
        devTools: !app.isPackaged,
      })
      params.httpreferrer = ''
    })
    owner.on('did-attach-webview', (_event, guest) => {
      let attachedLease: DesktopBrowserLeaseId | undefined
      // The first document is an inert about:blank carrying the approved lease.
      // Bind on the main-process event before the renderer can navigate the ready guest.
      guest.once('dom-ready', () => {
        const url = guest.getURL()
        const id = (url.startsWith('about:blank#') ? url.slice('about:blank#'.length) : '') as DesktopBrowserLeaseId
        const lease = this.leases.get(id)
        if (lease === undefined || lease.owner !== owner || lease.guest !== undefined) {
          guest.close({ waitForBeforeUnload: false })
          return
        }
        lease.guest = guest
        attachedLease = id
        const releaseShortcuts = attachInput(guest, id)
        const pageKeys = (event: { readonly defaultPrevented?: boolean; preventDefault(): void }, input: Input): void => {
          const command = guestKeyCommand(input, process.platform)
          if (command === undefined || event.defaultPrevented === true) return
          event.preventDefault()
          this.send(owner, { type: 'command', lease: id, command })
        }
        guest.on('before-input-event', pageKeys)
        lease.releaseInput = () => {
          guest.removeListener('before-input-event', pageKeys)
          releaseShortcuts()
        }
        guest.once('destroyed', () => {
          lease.releaseInput?.()
          this.closeQuestions(id)
          this.unshare(owner, id)
          this.leases.delete(id)
        })
      })
      guest.setWindowOpenHandler(({ url, postBody }) => {
        const lease = attachedLease === undefined ? undefined : this.leases.get(attachedLease)
        if (attachedLease !== undefined && lease?.guest === guest && lease.owner === owner && !owner.isDestroyed()
          && postBody === undefined) {
          // Mail links have no page to show; the system mail program takes them.
          if (/^mailto:/iu.test(url)) {
            void shell.openExternal(url).catch((error: unknown) => { console.error(error) })
          } else if (this.allowedNavigation(url)) {
            const request: DesktopBrowserOpenRequest = { lease: attachedLease, url: new URL(url).href }
            owner.send(DESKTOP_IPC.browserOpenRequested, request)
          }
        }
        return { action: 'deny' }
      })
      guest.on('will-frame-navigate', (event) => {
        if (event.isMainFrame && !this.allowedNavigation(event.url)) event.preventDefault()
      })
      guest.on('will-redirect', (event, url, _inPlace, mainFrame) => {
        if (mainFrame && !this.allowedNavigation(url)) event.preventDefault()
      })
      guest.on('will-attach-webview', (event) => { event.preventDefault() })
      guest.on('login', (event, _details, _authInfo, callback) => { event.preventDefault(); callback() })
    })
    const releaseAll = (): void => {
      for (const [id, lease] of this.leases) {
        if (lease.owner === owner) void this.release(owner, id).catch((error: unknown) => { console.error(error) })
      }
    }
    owner.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) releaseAll()
    })
    owner.on('render-process-gone', releaseAll)
    owner.once('destroyed', releaseAll)
  }

  private configureSession(browserSession: Session): void {
    const granted = new Set<string>()
    const originOf = (url: string): string => URL.canParse(url) ? new URL(url).origin : url
    browserSession.setPermissionRequestHandler((contents, permission, callback, details) => {
      const found = this.leaseOf(contents)
      const asked = askablePermissions(permission, (details as { mediaTypes?: string[] } | undefined)?.mediaTypes)
      if (found === undefined || asked === undefined) { callback(false); return }
      const [lease, { owner }] = found
      const origin = originOf(details.requestingUrl)
      // A page asks for these on every copy or video toggle, so one answer lasts for the run.
      if ((asked === 'fullscreen' || asked === 'clipboard-sanitized-write') && granted.has(`${origin} ${permission}`)) {
        callback(true)
        return
      }
      const id = randomUUID()
      this.questions.set(id, { owner, lease, answer: (allow) => {
        if (allow) granted.add(`${origin} ${permission}`)
        callback(allow)
      } })
      this.send(owner, { type: 'permission', lease, id, permission: asked, origin })
    })
    browserSession.setPermissionCheckHandler((_contents, permission, origin) => granted.has(`${originOf(origin)} ${permission}`))
    browserSession.on('will-download', (_event, item, contents) => { this.saveDownload(item, contents) })
    browserSession.setDevicePermissionHandler(() => false)
    browserSession.setDisplayMediaRequestHandler((_request, callback) => { callback({}) })
    browserSession.webRequest.onBeforeRequest((details, callback) => {
      const url = new URL(details.url)
      const network = ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)
      callback({ cancel: network
        ? url.username !== '' || url.password !== '' || this.isApplicationHost(url)
        : !['about:', 'data:', 'blob:'].includes(url.protocol) })
    })
  }

  private allowedNavigation(value: string): boolean {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && url.username === '' && url.password === ''
      && !this.isApplicationHost(url)
  }

  private isApplicationHost(url: URL): boolean {
    const value = this.hostUrl()
    if (value === undefined) return false
    const host = new URL(value)
    const portOf = (target: URL): string => target.port !== ''
      ? target.port
      : (target.protocol === 'https:' || target.protocol === 'wss:' ? '443' : '80')
    const hostname = url.hostname.toLowerCase()
    return portOf(url) === portOf(host) && (hostname === host.hostname.toLowerCase() || isLoopbackHost(hostname))
  }
}
