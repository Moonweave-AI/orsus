/** Owns desktop platform logins and isolated read-only feed workers. */
import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { Worker } from 'node:worker_threads'
import { BrowserWindow, session, type BrowserWindowConstructorOptions, type WebContents, type Session } from 'electron'
import { buildEvaluateExpression } from '@jackwener/opencli/browser/utils'
import type { BrowserEvaluateFunction } from '@jackwener/opencli/types'
import { FeedCollection, type FeedCollectionSnapshot } from '@moonweaveai/cantilune-feed-collector/collection'
import { boundedFeedResponse } from '@moonweaveai/cantilune-feed-collector/bounded-fetch'
import { feedCatalog } from '@moonweaveai/cantilune-feed-collector/catalog'
import { hostMailboxSupersedesLegacy } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { FeedFlow, FeedItemRef, FeedItemResult, FeedSearchRequest, FeedSearchResult, ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import type { DesktopFeedConnection, DesktopFeedReadResult, DesktopFeedSource } from '@moonweaveai/cantilune-feed-collector/desktop-types'
import { attachFeedCdp } from './feed-cdp.ts'
import { commandsOf, openCliFeedDescriptors } from './feed-adapters.ts'
import { FeedAuthRequiredError, FeedUnavailableError, feedPageActorKey, type FeedActorVerifier, type FeedCommand, type FeedPageActor, type FeedPublicVerificationRoute, type OpenCliFeedDescriptor } from './feed-descriptor.ts'
import { prepareFeedActorStartup } from './feed-actor-startup.ts'
import { createSessionFetch } from './feed-session-fetch.ts'
import { fingerprintFeedStorage } from './feed-storage.ts'
import { feedInstanceOrigin } from './feed-instance-origin.ts'
import { openFeedInstanceNetwork, type FeedInstanceNetwork } from './feed-instance-network.ts'
import { appleMusicConsentPopup, appleMusicFeed } from './feed-sources/wave4/d19-apple-music.ts'

interface FeedPartition {
  source: DesktopFeedSource['id']
  instance?: string
  session: Session
  network?: { controller: AbortController; ready: Promise<FeedInstanceNetwork>; closing?: Promise<void> }
  anonymous?: { session: Session; release(): void }
  login?: { owner: WebContents; url: string; window: BrowserWindow; loaded: Promise<void> }
  verification?: { owner: WebContents; url: string; window: BrowserWindow; loaded: Promise<void> }
  read?: { owner: WebContents | undefined; controller: AbortController; done: Promise<DesktopFeedReadResult> }
  disconnect?: Promise<void>
  publicVerificationPage?: { url: string; owner?: WebContents }
  signedOut?: boolean
  clearFailed?: boolean
  generation: number
  probes: Map<string, { controller: AbortController; result: Promise<string | null> }>
  actorProbes: Map<FeedCommand | FeedPageActor, FeedActorProbe>
  pageActors: Map<FeedPageActor, string>
  rejected: Map<FeedOperation, string>
  verifiedStorage: Map<FeedOperation, string>
  release(): void
}

type FeedOperation = FeedFlow | 'search' | 'detail'

interface FeedActorProbe {
  controller: AbortController
  result: Promise<string | null>
  waiters: number
}

function operationCommand(source: OpenCliFeedDescriptor, operation: FeedOperation): FeedCommand | undefined {
  if (operation === 'search') return source.search?.command
  if (operation === 'detail') return source.detail?.command
  return source.commands[operation]
}

function anonymous(command: FeedCommand | undefined): boolean {
  return command?.authentication === 'anonymous' || command?.driver === 'local' && !command.browser
}

function matchingDetail(source: OpenCliFeedDescriptor, item: Pick<ParsedFeedItem, 'id' | 'url'>,
  result: DesktopFeedReadResult): ParsedFeedItem | undefined {
  if (result.status !== 'ok' || result.items.length !== 1) return undefined
  const detail = result.items[0]
  if (detail?.id === item.id) return detail
  if (detail && detail.id === source.detail?.legacyId?.(item)) return { ...detail, id: item.id }
}

function detailInput(detail: NonNullable<OpenCliFeedDescriptor['detail']>, item: Pick<ParsedFeedItem, 'id' | 'url'>): string | undefined {
  return detail.input === 'id' ? detail.legacyId?.(item) ?? item.id : item.url
}

function hasIdentity(command: FeedCommand): boolean {
  return command.authCookies !== undefined || command.authStorage !== undefined || command.instance !== undefined || command
    .authPage !== undefined
}

function canRetain(command: FeedCommand): boolean {
  return anonymous(command) || hasIdentity(command)
}

function canVerifyPublic(source: OpenCliFeedDescriptor): boolean {
  return Boolean(source.publicVerificationUrl || source.publicVerificationRoute)
    && Object.values(source.commands).some(command => command.driver === 'local' && command.browser && anonymous(command))
}

function canConnect(source: OpenCliFeedDescriptor): boolean {
  return source.loginUrl !== undefined || commandsOf(source).some(command => !anonymous(command))
}

function verificationPage(source: OpenCliFeedDescriptor, command: FeedCommand, operation: FeedOperation,
  input: string | undefined): string | undefined {
  if (!canVerifyPublic(source) || command.driver !== 'local' || !command.browser || !anonymous(command)) return undefined
  const target = source.publicVerificationRoute?.target(operation, input)
  if (!target) return source.publicVerificationUrl
  if (target.origin === new URL(source.origin).origin && !target.username && !target.password && !target.hash) return target.href
}

function discordGateway(details: Electron.OnBeforeRequestListenerDetails): boolean {
  if (details.resourceType !== 'webSocket' || details.method !== 'GET' || details.initiatorOrigin !== 'https://discord.com') return false
  const url = URL.parse(details.url)
  if (!url || url.origin !== 'wss://gateway.discord.gg' || url.pathname !== '/' || url.username || url.password || url.hash) return false
  const version = url.searchParams.get('v')
  const compression = url.searchParams.get('compress')
  return (version === '9' || version === '10') && url.searchParams.get('encoding') === 'json'
    && (compression === null || compression === 'zlib-stream') && url.searchParams.size === (compression === null ? 2 : 3)
}

function whatsappGateway(details: Electron.OnBeforeRequestListenerDetails): boolean {
  return details.method === 'GET' && details.initiatorOrigin === 'https://web.whatsapp.com'
    && details.url === 'wss://web.whatsapp.com/ws/chat'
}

function telegramGateway(details: Electron.OnBeforeRequestListenerDetails): boolean {
  return details.method === 'GET' && details.initiatorOrigin === 'https://web.telegram.org'
    && /^wss:\/\/kws[1-5]\.web\.telegram\.org\/apiws$/.test(details.url)
}

function actorVerifier(command: FeedCommand | undefined): FeedActorVerifier | undefined {
  return command?.instance?.verifyActor ?? command?.authCookies?.verifyActor
}

async function waitForProbe<T>(signal: AbortSignal, probe: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  let cancel: () => void = () => {}
  const stopped = new Promise<never>((_resolve, reject) => {
    cancel = () => {
      const reason: unknown = signal.reason
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve the caller's AbortSignal reason unchanged.
      reject(reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
  })
  try { return await Promise.race([probe(), stopped]) }
  finally { signal.removeEventListener('abort', cancel) }
}

function connectionTarget(source: OpenCliFeedDescriptor, input: unknown, flow?: unknown): {
  url: string
  instance?: string
  probe?: FeedPageActor
  command?: FeedCommand
} {
  const selected = flow === undefined ? undefined : flowOf(flow)
  const selectedCommand = selected && source.commands[selected]
  if (flow !== undefined && (!selected || !selectedCommand)) throw new Error('Unsupported feed sign-in flow')
  if (source.sourceName === 'Google Scholar') {
    const probe = (input === 'gmail' ? source.commands.F2 : input === undefined && flow === undefined ? source.commands.F6 : undefined)?.authPage
    if (probe) return { url: probe.url, probe }
  }
  if (selectedCommand) {
    if (anonymous(selectedCommand)) throw new Error('Feed flow uses anonymous reads')
    if (selectedCommand.authPage && input === undefined) {
      return { url: selectedCommand.authPage.url, probe: selectedCommand.authPage, command: selectedCommand }
    }
    if (!selectedCommand.instance && input === undefined) {
      return { url: source.loginUrl ?? source.origin, command: selectedCommand }
    }
  }
  const commands = commandsOf(source)
  if (input === undefined && (source.loginUrl || commands.some(command => !command.instance && !anonymous(command)))) {
    return { url: source.loginUrl ?? source.origin }
  }
  const command = selectedCommand ? selectedCommand.instance : commands.find(candidate => candidate.instance)?.instance
  const instance = feedInstanceOrigin(input)
  if (!command || !instance) throw new Error('Feed sign-in requires a supported HTTPS instance')
  return { url: new URL(command.loginPath, instance).href, instance, ...(selectedCommand && { command: selectedCommand }) }
}

function flowOf(value: unknown): FeedFlow | undefined {
  if (value === 'F1' || value === 'F2' || value === 'F3' || value === 'F4' || value === 'F5' || value === 'F6') return value
}

function supersededMailbox(id: unknown, flow: FeedFlow, resource?: unknown): boolean {
  const source = feedCatalog.find(item => item.id === id)
  return source !== undefined && hostMailboxSupersedesLegacy(source.name, flow, typeof resource === 'string' ? resource : undefined)
}

function queryOf(value: unknown): FeedSearchRequest | undefined {
  if (!value || typeof value !== 'object' || !('query' in value) || typeof value.query !== 'string' || value.query.length > 512
    || !('mode' in value) || (value.mode !== 'collected' && value.mode !== 'native' && value.mode !== 'all')) return
  if (value.mode !== 'all' && 'resource' in value && value.resource !== undefined) return
  if ('resource' in value && value.resource !== undefined && (typeof value.resource !== 'string' || value.resource.length > 2048)) return
  if ('live' in value && value.live !== undefined && typeof value.live !== 'boolean') return
  const flow = 'flow' in value ? flowOf(value.flow) : undefined
  if ('flow' in value && value.flow !== undefined && !flow) return
  const source = 'source' in value ? feedCatalog.find(item => item.id === value.source) : undefined
  if ('source' in value && value.source !== undefined && !source) return
  const limit = 'limit' in value ? value.limit : undefined
  if (limit !== undefined && (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)) return
  return { query: value.query, mode: value.mode, ...(flow && { flow }),
    ...(source && { source: source.id as DesktopFeedSource['id'] }), ...(limit && { limit }),
    ...('live' in value && value.live === true && { live: true }) }
}

function itemOf(value: unknown): ParsedFeedItem | undefined {
  if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string'
    || !('title' in value) || typeof value.title !== 'string') return
  const item: ParsedFeedItem = { id: value.id, title: value.title }
  if ('url' in value && value.url !== undefined) {
    if (typeof value.url !== 'string' || !URL.canParse(value.url)) return
    const url = new URL(value.url)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return
    item.url = value.url
  }
  if ('publishedAt' in value && value.publishedAt !== undefined) {
    if (typeof value.publishedAt !== 'string') return
    item.publishedAt = value.publishedAt
  }
  if ('summary' in value && value.summary !== undefined) {
    if (typeof value.summary !== 'string') return
    item.summary = value.summary
  }
  if ('content' in value && value.content !== undefined) {
    const content = value.content
    if (!content || typeof content !== 'object' || !('text' in content) || typeof content.text !== 'string'
      || !('format' in content) || (content.format !== 'html' && content.format !== 'text')) return
    item.content = { text: content.text, format: content.format, ...('truncated' in content && content.truncated === true && { truncated: true }) }
  }
  return item
}

/** Limits selected by the desktop deployment for browser-backed feed reads. */
export interface DesktopFeedLimits {
  timeoutMs: number
  maxItems: number
  maxBytes: number
  maxReads: number
}

/** Uses one persistent Chromium partition per source and a disposable guest per read. */
export class DesktopFeedBrowser {
  private readonly partitions = new Map<string, FeedPartition>()
  private readonly snapchatUserAgentSessions = new WeakSet<Session>()
  private readonly browserViewports = new WeakMap<Session, NonNullable<OpenCliFeedDescriptor['browserViewport']>>()
  private readonly collection: FeedCollection
  private releasing?: Promise<void>
  private disposed = false
  private reads = 0
  private pageProbes = 0

  /**
   * @param hostUrl - Private application server to exclude from guest requests.
   * @param limits - Read concurrency, deadline, and output limits.
   */
  constructor(private readonly hostUrl: () => string | undefined, private readonly limits: DesktopFeedLimits) {
    for (const value of Object.values(limits)) {
      if (!Number.isSafeInteger(value) || value < 1) throw new Error('Invalid desktop feed limit')
    }
    this.collection = new FeedCollection(limits.maxBytes)
  }

  /** @returns Supported desktop flows, selectors, and sign-in capabilities. */
  catalog(): readonly DesktopFeedSource[] {
    return openCliFeedDescriptors.map((source) => {
      const search = source.search && canRetain(source.search.command) ? source.search : undefined
      const detail = source.detail && canRetain(source.detail.command) ? source.detail : undefined
      const inputChoices = Object.entries(source.commands)
        .flatMap(([flow, command]) => command.inputChoices ? [[flow, command.inputChoices.values] as const] : [])
      const optionalInputFlows = (Object.entries(source.commands) as [FeedFlow, FeedCommand][])
        .filter(([, command]) => command.input?.optional).map(([flow]) => flow)
      return {
        id: source.id,
        flows: Object.keys(source.commands) as DesktopFeedSource['flows'],
        inputFlows: Object.fromEntries(Object.entries(source.commands)
          .flatMap(([flow, command]) => command.instance ? [[flow, 'site' as const]] : command.input ? [[flow, command.input.kind]] : [])),
        ...(optionalInputFlows.length > 0 && { optionalInputFlows }),
        ...(inputChoices.length > 0 && { inputChoices: Object.fromEntries(inputChoices) }),
        instanceFlows: (Object.entries(source.commands) as [FeedFlow, FeedCommand][])
          .filter(([, command]) => command.instance).map(([flow]) => flow),
        loginFlows: (Object.entries(source.commands) as [FeedFlow, FeedCommand][])
          .filter(([, command]) => command.authentication === 'required').map(([flow]) => flow),
        publicFlows: (Object.entries(source.commands) as [FeedFlow, FeedCommand][])
          .filter(([, command]) => anonymous(command)).map(([flow]) => flow),
        autoFlows: (Object.entries(source.commands) as [FeedFlow, FeedCommand][])
          .filter(([, command]) => canRetain(command)).map(([flow]) => flow),
        canConnect: canConnect(source),
        ...(canVerifyPublic(source) && { canVerifyPublic: true }),
        nativeSearch: search !== undefined,
        ...(search && { nativeSearchFlow: search.flow, nativeSearchPublic: anonymous(search.command) }),
        nativeDetail: detail !== undefined,
        ...(detail && { nativeDetailPublic: anonymous(detail.command) }),
      }
    })
  }

  /** Show the provider's sign-in page or its configured anonymous verification page.
   * @param owner - Authorized application document.
   * @param id - Allowlisted source identity received over IPC.
   * @param input - Instance origin or the fixed Gmail selection for Scholar alerts.
   * @param purpose - Explicit public verification action for the pending challenge.
   * @param flow - Selected sign-in flow; omission retains the source default.
   */
  async open(owner: WebContents, id: unknown, input?: unknown, purpose?: unknown, flow?: unknown): Promise<void> {
    const source = this.source(id)
    if (purpose !== undefined && purpose !== 'public-verification') throw new Error('Invalid feed browser action')
    if (purpose === 'public-verification' || !canConnect(source) && canVerifyPublic(source)) {
      if (flow !== undefined) throw new Error('Public feed verification does not accept a sign-in flow')
      if (!canVerifyPublic(source)) throw new Error('Feed source does not support public verification')
      if (input !== undefined) throw new Error(source.publicVerificationRoute
        ? 'Public feed verification uses the challenged resource' : 'Public feed verification has a fixed page')
      return this.openPublicVerification(owner, source)
    }
    if (!canConnect(source)) throw new Error('Feed source uses anonymous reads')
    const connection = connectionTarget(source, input, flow)
    const entry = this.partition(source, connection.instance)
    const disconnecting = () => entry.disconnect !== undefined
    this.assertOwner(entry, owner)
    if (entry.disconnect || entry.clearFailed) throw new Error('Feed sign-out must finish before signing in')
    const { url } = connection
    let login = entry.login
    if (login && login.url !== url) {
      delete entry.login
      login.window.destroy()
      login = undefined
    }
    if (!login) {
      entry.generation++
      if (!connection.probe) this.removeSnapshots(entry)
      const appleConsent = source.id === appleMusicFeed.id && url === appleMusicFeed.loginUrl
      const window = this.createWindow(entry.session, appleConsent ? new URL(url).origin : connection.instance)
      if (appleConsent) this.allowAppleMusicConsent(window, entry.session, url)
      const loaded = (async () => {
        if (entry.instance) await this.prepareInstanceNetwork(entry, entry.instance)
        if (window.isDestroyed()) throw new Error('Feed sign-in window closed')
        await window.loadURL(url)
      })()
      login = { owner, url, window, loaded }
      entry.login = login
      window.once('closed', () => {
        if (entry.login?.window === window) delete entry.login
        if (!entry.read && !entry.actorProbes.size) void this.stopInstanceNetwork(entry)
        if (!entry.disconnect) void this.flush(entry.session).catch(() => {
          console.warn('Could not flush the desktop feed sign-in partition')
        })
      })
    }
    login.window.show()
    login.window.focus()
    try {
      await login.loaded
      if (!disconnecting()) {
        // A manual reader can verify a new login even when its session has no credential probe.
        delete entry.signedOut
        await this.flush(entry.session)
      }
    } catch (error) {
      if (!login.window.isDestroyed()) login.window.destroy()
      throw error
    }
  }

  private async openPublicVerification(owner: WebContents, source: OpenCliFeedDescriptor): Promise<void> {
    const entry = this.partition(source)
    this.assertOwner(entry, owner)
    const pending = entry.publicVerificationPage
    if (!pending) throw new Error('The site has not requested browser verification')
    if (pending.owner && pending.owner !== owner) throw new Error('Feed page belongs to another document')
    if (entry.verification && entry.verification.url !== pending.url) entry.verification.window.destroy()
    let verification = entry.verification
    if (!verification) {
      const window = this.createWindow(this.anonymousSession(source, entry))
      this.limitPublicVerification(window, new URL(pending.url), source.publicVerificationRoute)
      const loaded = Promise.resolve().then(() => {
        if (window.isDestroyed()) throw new Error('Feed verification window closed')
        return window.loadURL(pending.url)
      })
      verification = { owner, url: pending.url, window, loaded }
      entry.verification = verification
      window.once('closed', () => {
        if (entry.verification?.window === window) delete entry.verification
      })
    }
    verification.window.show()
    verification.window.focus()
    try {
      await verification.loaded
    } catch (error) {
      if (!verification.window.isDestroyed()) verification.window.destroy()
      throw error
    }
  }

  /** Inspect saved credential evidence or verify the actor on the provider when required.
   * @param owner - Authorized application document.
   * @param id - Source identity received over IPC.
   * @param input - Instance origin or the fixed Gmail selection for Scholar alerts.
   * @param flow - Flow whose own identity must be verified; omission checks the source default.
   * @returns The local session state. Saved credentials can still be rejected by the provider.
   */
  async connection(owner: WebContents, id: unknown, input?: unknown, flow?: unknown): Promise<DesktopFeedConnection> {
    const source = this.source(id)
    const target = connectionTarget(source, input, flow)
    const entry = this.partition(source, target.instance)
    const blocked = () => entry.disconnect !== undefined || entry.clearFailed === true || this.disposed || this.releasing
    this.assertOwner(entry, owner)
    if (entry.disconnect || entry.clearFailed) return 'unverified'
    const probes = commandsOf(source).filter(command => hasIdentity(command) && Boolean(command.instance) === Boolean(target.instance)
      && (!target.probe || command.authPage === target.probe) && (!target.command || command === target.command))
    const checkedPages = new Set<FeedPageActor>()
    let unverified = false
    for (const command of probes) {
      if (command.authPage) {
        if (checkedPages.has(command.authPage)) continue
        checkedPages.add(command.authPage)
      }
      const key = await this.verifiedIdentityKey(entry, command).catch((error: unknown) => {
        if (!(error instanceof FeedAuthRequiredError)) unverified = true
        return null
      })
      if (blocked()) return 'unverified'
      if (!key || this.rejected(entry, key)) continue
      if (!command.authStorage || [...entry.verifiedStorage.values()].includes(key)) return 'saved-session'
      unverified = true
    }
    if (entry.login?.url === target.url) return 'signing-in'
    if (unverified) return 'unverified'
    return probes.length || entry.signedOut ? 'signed-out' : 'unverified'
  }

  /** Read one allowlisted flow and retain it for desktop search and item reads.
   * @param owner - Authorized application document.
   * @param id - Source identity received over IPC.
   * @param flow - Requested flow received over IPC.
   * @param input - Optional resource required by the command.
   * @returns A bounded snapshot or a classified failure.
   */
  async read(owner: WebContents, id: unknown, flow: unknown, input?: unknown): Promise<DesktopFeedReadResult> {
    const selected = flowOf(flow)
    if (!selected || supersededMailbox(id, selected, input)) return { status: 'unavailable' }
    const source = this.source(id)
    if (input !== undefined && (typeof input !== 'string' || input.length > 2048)) return { status: 'failed' }
    const command = source.commands[selected]
    const dynamic = command?.instance
    const instance = dynamic && feedInstanceOrigin(input)
    if (dynamic && !instance) return { status: 'failed' }
    const entry = this.partition(source, instance)
    this.assertOwner(entry, owner)
    const generation = entry.generation
    const key = await this.retentionKey(source, selected, instance, undefined, 'report-unavailable')
    if (key === undefined) return { status: 'unavailable' }
    if ((command?.authPage || actorVerifier(command)) && !key) return { status: 'auth-required' }
    const result = await this.execute(source, selected, instance ? undefined : input, owner, undefined, instance, key)
    if (result.status !== 'ok') return result
    if (key !== await this.retentionKey(source, selected, instance) || entry.generation !== generation
      || owner.isDestroyed() || this.releasing || this.disposed) return { status: 'failed' }
    if (!anonymous(command) && !key) return result
    return this.collection.retain(source.id, selected, instance ?? (typeof input === 'string' ? input : undefined), result, key ?? undefined)
  }

  /** Read an allowlisted flow for the authorized Host scheduler without opening a sign-in window.
   * @param id - Source identity received from the paired Host.
   * @param flow - Requested flow.
   * @param input - Optional resource required by the command.
   * @param signal - Cancels a refresh when the Host or subscription stops.
   * @param expectedAccountKey - Optional private account scope sampled by the Host before this read.
   * @returns A bounded result. Authenticated background collection requires an account fence.
   */
  async collectForHost(id: unknown, flow: unknown, input: unknown, signal: AbortSignal,
    expectedAccountKey?: string): Promise<DesktopFeedReadResult> {
    const selected = flowOf(flow)
    return selected && !supersededMailbox(id, selected, input)
      ? this.hostRead(this.source(id), selected, input, signal, expectedAccountKey) : { status: 'unavailable' }
  }

  /** Search one platform for the authorized Host without using renderer-owned snapshots.
   * @param id - Source identity received from the paired Host.
   * @param query - Search text validated against the static adapter.
   * @param signal - Cancels the operation when the Host stops.
   * @param expectedAccountKey - Account scope selected by the Host for private search.
   * @returns Raw bounded results for Host retention and authorization.
   */
  async searchForHost(id: unknown, query: unknown, signal: AbortSignal, expectedAccountKey?: string): Promise<DesktopFeedReadResult> {
    if (typeof query !== 'string' || !query.trim() || query.length > 512) return { status: 'failed' }
    if (this.disposed || this.releasing) return { status: 'unavailable' }
    const source = openCliFeedDescriptors.find(item => item.id === id)
    return source ? this.hostRead(source, 'search', query.trim(), signal, expectedAccountKey) : { status: 'unavailable' }
  }

  /** Read a native item selected by the paired Host from an authorized snapshot.
   * @param id - Source identity of the retained item.
   * @param flow - Flow of the retained item.
   * @param item - Identity and canonical link from the Host's retained item.
   * @param signal - Cancels the operation when the Host stops.
   * @param expectedAccountKey - Account scope of the retained item for private detail.
   * @returns Raw bounded detail or a classified failure.
   */
  async readDetailForHost(id: unknown, flow: unknown, item: { id: string; url?: string }, signal: AbortSignal,
    expectedAccountKey?: string): Promise<DesktopFeedReadResult> {
    const selected = flowOf(flow)
    if (!selected || supersededMailbox(id, selected)) return { status: 'unavailable' }
    const source = this.source(id)
    if (!source.detail || source.commands[selected]?.instance) return { status: 'unavailable' }
    const input = detailInput(source.detail, item)
    if (!input) return { status: 'unavailable' }
    const result = await this.hostRead(source, 'detail', input, signal, expectedAccountKey)
    if (result.status !== 'ok') return result
    const detail = matchingDetail(source, item, result)
    return detail ? { ...result, items: [detail] } : { status: 'unavailable' }
  }

  /** Derive a stable fence for private snapshots from provider-specific session evidence.
   * @param id - Source identity.
   * @param flow - Requested flow.
   * @param signal - Host operation cancellation.
   * @param scope - Native search or detail command, or the flow command when omitted.
   * @param resource - Selected instance origin for an instance flow.
   * @returns A digest for the currently saved credential, or null when its identity cannot be established.
   */
  async accountKey(id: unknown, flow: unknown, signal: AbortSignal, scope?: 'search' | 'detail', resource?: unknown): Promise<string | null> {
    signal.throwIfAborted()
    const selected = flowOf(flow)
    if (!selected || supersededMailbox(id, selected, resource)) return null
    const source = this.source(id)
    if (scope === 'search' && source.search?.flow !== selected) return null
    const operation = scope ?? selected
    const dynamic = operationCommand(source, operation)?.instance
    const instance = dynamic && feedInstanceOrigin(resource)
    if (dynamic && !instance) return null
    const key = await waitForProbe(signal, () => this.retentionKey(source, operation, instance, signal))
    signal.throwIfAborted()
    return key
  }

  /** Search retained desktop snapshots or run one explicit platform search.
   * @param owner - Authorized application document.
   * @param request - Search request received over IPC.
   * @returns The bounded hits or a classified failure.
   */
  async search(owner: WebContents, request: unknown): Promise<FeedSearchResult> {
    const stopped = () => this.releasing || this.disposed
    if (owner.isDestroyed() || this.disposed || this.releasing) return { status: 'unavailable' }
    const selected = queryOf(request)
    if (!selected) return { status: 'failed' }
    if (selected.mode === 'collected') return this.collection.search(selected, await this.visiblePrivateSnapshots(selected.source))
    if (selected.mode === 'all') {
      const limit = selected.limit ?? 50
      const collected = this.collection.search({ ...selected, mode: 'collected' }, await this.visiblePrivateSnapshots(selected.source))
      const collectedHits = collected.status === 'ok' ? collected.items : []
      let nativeHits: typeof collectedHits = []
      let truncated = collected.status === 'ok' && collected.truncated
      if (selected.source && selected.query.trim()) {
        const source = openCliFeedDescriptors.find(item => item.id === selected.source)
        if (source?.search && (!selected.flow || source.search.flow === selected.flow)) {
          try {
            const partition = this.partition(source)
            this.assertOwner(partition, owner)
            const generation = partition.generation
            const key = await this.retentionKey(source, 'search')
            if (anonymous(source.search.command) || key) {
              const result = await this.execute(source, 'search', selected.query.trim(), owner, undefined, undefined, key)
              if (result.status === 'ok' && key === await this.retentionKey(source, 'search')
                && partition.generation === generation && !owner.isDestroyed() && !stopped()) {
                const entry: FeedCollectionSnapshot = { source: source.id, flow: source.search.flow, nativeQuery: selected.query.trim(),
                  accountKey: key ?? undefined, snapshot: result }
                const retained = this.collection.retain(
                  entry.source, entry.flow, entry.resource, entry.snapshot, entry.accountKey, entry.nativeQuery,
                )
                const searched = this.collection.search({ ...selected, mode: 'native' }, retained.items.every(item => item.ref) ? [entry] : [])
                if (searched.status === 'ok') {
                  nativeHits = searched.items
                  truncated = truncated || searched.truncated
                }
              }
            }
          } catch (error) {
            // Unavailable or unauthorized desktop native search degrades cleanly to collected desktop hits.
            void error
          }
        }
      }
      const seen = new Set<string>()
      const merged: typeof collectedHits = []
      for (const hit of [...nativeHits, ...collectedHits]) {
        const key = hit.item.url ?? hit.ref
        if (seen.has(key)) continue
        seen.add(key)
        merged.push(hit)
      }
      return { status: 'ok', mode: 'all', items: merged.slice(0, limit), truncated: truncated || merged.length > limit }
    }
    if (!selected.source || !selected.query.trim()) return { status: 'failed' }
    const source = openCliFeedDescriptors.find(item => item.id === selected.source)
    if (!source?.search || selected.flow && source.search.flow !== selected.flow) return { status: 'unavailable' }
    const partition = this.partition(source)
    this.assertOwner(partition, owner)
    const generation = partition.generation
    const key = await this.retentionKey(source, 'search')
    if (!anonymous(source.search.command) && !key) return { status: 'unavailable' }
    const result = await this.execute(source, 'search', selected.query.trim(), owner, undefined, undefined, key)
    if (result.status !== 'ok') return { status: result.status === 'failed' ? 'failed' : 'unavailable' }
    if (key !== await this.retentionKey(source, 'search') || partition.generation !== generation
      || owner.isDestroyed() || stopped()) return { status: 'failed' }
    const entry: FeedCollectionSnapshot = { source: source.id, flow: source.search.flow, nativeQuery: selected.query.trim(),
      accountKey: key ?? undefined, snapshot: result }
    const retained = this.collection.retain(entry.source, entry.flow, entry.resource, entry.snapshot, entry.accountKey, entry.nativeQuery)
    return this.collection.search(selected, retained.items.every(item => item.ref) ? [entry] : [])
  }

  /** Read one retained desktop item and fetch an explicit provider body when declared.
   * @param owner - Authorized application document.
   * @param ref - Opaque item reference received over IPC.
   * @returns A full body, summary, or an unavailable outcome.
   */
  async readItem(owner: WebContents, ref: unknown): Promise<FeedItemResult> {
    if (owner.isDestroyed() || this.disposed || typeof ref !== 'string' || !/^[a-f0-9]{64}$/.test(ref)) return { status: 'unavailable' }
    const retained = this.collection.lookup(ref as FeedItemRef, await this.visiblePrivateSnapshots())
    if (!retained) return { status: 'unavailable' }
    const item = retained.result
    if (item.content.kind === 'full') return item
    const source = this.source(item.hit.source)
    if (item.hit.flow === undefined || source.commands[item.hit.flow]?.instance) return item
    const input = source.detail && detailInput(source.detail, item.hit.item)
    if (!input) return item
    const privateDetail = !anonymous(source.detail.command)
    const partition = this.partition(source)
    const generation = partition.generation
    const key = privateDetail ? await this.retentionKey(source, 'detail') : null
    if (privateDetail && (!key || key !== retained.entry.accountKey)) return item
    const result = await this.execute(source, 'detail', input, owner, undefined, undefined, key)
    const current = this.collection.readItem(ref as FeedItemRef, await this.visiblePrivateSnapshots(source.id))
    if (current.status !== 'ok') return current
    if (privateDetail && (key !== await this.retentionKey(source, 'detail') || generation !== partition.generation)) return current
    const detail = matchingDetail(source, item.hit.item, result)
    if (detail?.content) return { ...current, content: { kind: 'full', ...detail.content } }
    if (detail?.summary) return { ...current, content: { kind: 'summary', text: detail.summary, format: 'text' } }
    return current
  }

  /** Stop reads and delete the selected provider's persisted browser data.
   * @param owner - Authorized application document.
   * @param id - Source identity received over IPC.
   * @param input - Instance origin or the fixed Gmail selection for Scholar alerts.
   */
  async disconnect(owner: WebContents, id: unknown, input?: unknown): Promise<void> {
    const source = this.source(id)
    const target = connectionTarget(source, input)
    const entry = this.partition(source, target.instance)
    this.assertOwner(entry, owner)
    if (!entry.disconnect) entry.generation++
    const clearing = entry.disconnect ??= Promise.resolve().then(() => this.clearPartition(entry))
    try {
      await clearing
      delete entry.clearFailed
    } catch (error) {
      entry.clearFailed = true
      throw error
    }
    finally { if (entry.disconnect === clearing) delete entry.disconnect }
  }

  /** Destroy a document's login pages and stop its in-flight reads.
   * @param owner - Application document being released.
   */
  async releaseOwner(owner: WebContents): Promise<void> {
    const work: Promise<unknown>[] = []
    for (const entry of this.partitions.values()) {
      if (entry.login?.owner === owner) entry.login.window.destroy()
      if (entry.verification?.owner === owner) entry.verification.window.destroy()
      if (entry.publicVerificationPage?.owner === owner) delete entry.publicVerificationPage
      if (entry.read?.owner === owner) {
        entry.read.controller.abort()
        work.push(entry.read.done)
      }
      this.removeSnapshots(entry)
    }
    await Promise.allSettled(work)
  }

  /** @returns After all pages and reads stop and saved logins are flushed. */
  async releaseAll(): Promise<void> {
    const releasing = this.releasing ??= this.releasePartitions()
    try { await releasing }
    finally { if (this.releasing === releasing) delete this.releasing }
  }

  private async releasePartitions(): Promise<void> {
    const work: Promise<unknown>[] = []
    for (const entry of this.partitions.values()) {
      entry.login?.window.destroy()
      entry.verification?.window.destroy()
      delete entry.publicVerificationPage
      entry.read?.controller.abort()
      if (entry.read) work.push(entry.read.done)
      if (entry.disconnect) work.push(entry.disconnect)
      work.push(this.stopProbes(entry))
      work.push(this.stopInstanceNetwork(entry))
      this.removeSnapshots(entry)
    }
    await Promise.allSettled(work)
    await Promise.all([...this.partitions.values()].map(entry => this.flush(entry.session)))
  }

  /** @returns After guests, workers, and the browser request guards have stopped. */
  async dispose(): Promise<void> {
    this.disposed = true
    try { await this.releaseAll() }
    finally {
      for (const entry of this.partitions.values()) entry.release()
      this.partitions.clear()
    }
  }

  private source(value: unknown): OpenCliFeedDescriptor {
    const source = openCliFeedDescriptors.find(item => item.id === value)
    if (!source || this.disposed || this.releasing) throw new Error('Desktop feed is unavailable')
    return source
  }

  private assertOwner(entry: FeedPartition, owner: WebContents): void {
    if (owner.isDestroyed()) throw new Error('Feed document is unavailable')
    if (entry.login && entry.login.owner !== owner || entry.verification && entry.verification.owner !== owner
      || entry.read?.owner && entry.read.owner !== owner) {
      throw new Error('Feed page belongs to another document')
    }
  }

  private partition(source: OpenCliFeedDescriptor, instance?: string): FeedPartition {
    const id = instance ? `${source.id}-instance-${createHash('sha256').update(instance).digest('hex')}` : source.id
    const previous = this.partitions.get(id)
    if (previous) return previous
    const browserSession = session.fromPartition(`persist:dsh-feed-${id}`)
    const gateway = source.sourceName === 'Discord公开公告频道' ? discordGateway
      : source.sourceName === 'WhatsApp Channels' ? whatsappGateway
        : source.sourceName === 'Telegram公开频道' ? telegramGateway : undefined
    const unguard = this.guardSession(browserSession, instance, gateway, source.browserUserAgent, source.browserViewport)
    const sessionCookies = new Set(commandsOf(source).flatMap(command => instance
      ? command.instance?.authCookies.flat() ?? [] : command.authCookies?.names.flat() ?? []))
    const entry: FeedPartition = { source: source.id, ...(instance && { instance }), session: browserSession,
      generation: 0, probes: new Map(), actorProbes: new Map(), pageActors: new Map(), rejected: new Map(),
      verifiedStorage: new Map(), release: () => {
        unguard()
        entry.anonymous?.release()
        browserSession.cookies.removeListener('changed', changed)
      } }
    const hasPageActor = commandsOf(source).some(command => command.authPage)
    const changed = (_event: Electron.Event, cookie: Electron.Cookie, _cause: string, removed: boolean) => {
      if ((sessionCookies.size || hasPageActor) && !sessionCookies.has(cookie.name)) return
      if (sessionCookies.has(cookie.name)) entry.generation++
      this.removeSnapshots(entry)
      if (!removed && cookie.value) delete entry.signedOut
    }
    browserSession.cookies.on('changed', changed)
    this.partitions.set(id, entry)
    return entry
  }

  private removeSnapshots(entry: FeedPartition, probe?: FeedPageActor): void {
    if (entry.instance) this.collection.removeSource(entry.source, undefined, entry.instance)
    else {
      const source = openCliFeedDescriptors.find(candidate => candidate.id === entry.source)
      if (!source) throw new Error('Feed partition source is unavailable')
      const flows = (Object.entries(source.commands) as [FeedFlow, FeedCommand][])
        .filter(([, command]) => !command.instance && (!probe || command.authPage === probe)).map(([flow]) => flow)
      if (source.search && (!probe || source.search.command.authPage === probe)) flows.push(source.search.flow)
      this.collection.removeSource(entry.source, flows)
    }
  }

  private async prepareInstanceNetwork(entry: FeedPartition, instance: string): Promise<FeedInstanceNetwork> {
    if (entry.network?.closing) await entry.network.closing
    if (this.releasing || this.disposed || entry.disconnect) throw new Error('Feed instance is stopping')
    if (entry.network) return entry.network.ready
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.limits.timeoutMs)])
    const start = async () => {
      const network = await openFeedInstanceNetwork(instance, signal)
      try {
        signal.throwIfAborted()
        await entry.session.setProxy({ mode: 'fixed_servers', proxyRules: network.proxyRules, proxyBypassRules: '<-loopback>' })
        await entry.session.closeAllConnections()
        const configured = await entry.session.resolveProxy(instance)
        if (configured !== `PROXY ${new URL(network.proxyRules).host}`) throw new Error('Feed instance proxy policy is unavailable')
        signal.throwIfAborted()
        return network
      } catch (error) {
        await network.close()
        throw error
      }
    }
    const ready = start().catch((error: unknown) => {
      if (entry.network?.controller === controller) delete entry.network
      throw error
    })
    entry.network = { controller, ready }
    return ready
  }

  private async stopInstanceNetwork(entry: FeedPartition): Promise<void> {
    const active = entry.network
    if (!active) return
    active.closing ??= (async () => {
      active.controller.abort()
      try {
        const network = await active.ready
        await network.close()
      } catch (error) {
        // A cancelled or failed startup owns no listener.
        void error
      } finally {
        if (entry.network === active) delete entry.network
      }
    })()
    await active.closing
  }

  private async waitForInstanceNetwork(entry: FeedPartition, instance: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    let cancel: (() => void) | undefined
    const stopped = new Promise<never>((_resolve, reject) => {
      cancel = () => { reject(new Error('Feed instance read cancelled')) }
      signal.addEventListener('abort', cancel, { once: true })
    })
    try { await Promise.race([this.prepareInstanceNetwork(entry, instance), stopped]) }
    finally { if (cancel) signal.removeEventListener('abort', cancel) }
  }

  private anonymousSession(source: OpenCliFeedDescriptor, entry: FeedPartition): Session {
    if (entry.anonymous) return entry.anonymous.session
    const guest = session.fromPartition(`dsh-feed-anonymous-${source.id}`, { cache: false })
    entry.anonymous = { session: guest,
      release: this.guardSession(guest, undefined, undefined, source.browserUserAgent, source.browserViewport) }
    return guest
  }

  private guardSession(
    browserSession: Session, instance?: string, gateway?: (request: Electron.OnBeforeRequestListenerDetails) => boolean,
    userAgent?: OpenCliFeedDescriptor['browserUserAgent'],
    viewport?: OpenCliFeedDescriptor['browserViewport'],
  ): () => void {
    if (userAgent === 'snapchat-web') this.snapchatUserAgentSessions.add(browserSession)
    if (viewport) this.browserViewports.set(browserSession, viewport)
    browserSession.setPermissionRequestHandler((_contents, _permission, callback) => { callback(false) })
    browserSession.setPermissionCheckHandler(() => false)
    browserSession.setDevicePermissionHandler(() => false)
    browserSession.setDisplayMediaRequestHandler((_request, callback) => { callback({}) })
    const preventDownload = (event: Electron.Event) => { event.preventDefault() }
    browserSession.on('will-download', preventDownload)
    browserSession.webRequest.onBeforeRequest((details, callback) => {
      const allowed = details.resourceType === 'webSocket'
        ? gateway?.(details) === true
        : this.allowed(details.url, instance)
      callback({ cancel: !allowed })
    })
    return () => {
      browserSession.removeListener('will-download', preventDownload)
      browserSession.webRequest.onBeforeRequest(null)
      browserSession.setPermissionRequestHandler(null)
      browserSession.setPermissionCheckHandler(null)
      browserSession.setDevicePermissionHandler(null)
      browserSession.setDisplayMediaRequestHandler(null)
      this.snapchatUserAgentSessions.delete(browserSession)
      this.browserViewports.delete(browserSession)
    }
  }

  private createWindow(browserSession: Session, origins?: string | readonly string[],
    options?: BrowserWindowConstructorOptions): BrowserWindow {
    const window = new BrowserWindow({
      show: false,
      ...options,
      ...this.browserViewports.get(browserSession),
      webPreferences: { session: browserSession, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true },
    })
    if (this.snapchatUserAgentSessions.has(browserSession)) {
      const electron = `Electron/${process.versions.electron}`
      window.webContents.setUserAgent(window.webContents.getUserAgent().split(' ').filter(token => token !== electron).join(' '))
    }
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    if (origins) {
      const allowed = typeof origins === 'string' ? [origins] : origins
      window.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
      const guard = (event: Electron.Event & { url: string }) => {
        const target = URL.parse(event.url)
        if (!target || target.username || target.password || !allowed.includes(target.origin)) event.preventDefault()
      }
      window.webContents.on('will-navigate', guard)
      window.webContents.on('will-redirect', guard)
    }
    window.webContents.on('will-attach-webview', (event) => { event.preventDefault() })
    window.webContents.on('login', (event, _details, _auth, callback) => { event.preventDefault(); callback() })
    return window
  }

  private allowAppleMusicConsent(opener: BrowserWindow, browserSession: Session, pageUrl: string): void {
    const allowed = [appleMusicConsentPopup.origin, 'https://activate.apple.com', 'https://idmsa.apple.com',
      'https://appleid.apple.com', 'https://account.apple.com']
    let popup: BrowserWindow | undefined
    opener.once('closed', () => { if (popup && !popup.isDestroyed()) popup.destroy() })
    opener.webContents.setWindowOpenHandler(({ url, frameName, postBody }) => {
      const target = URL.parse(url)
      if (popup || this.disposed || this.releasing || opener.webContents.getURL() !== pageUrl
        || frameName !== appleMusicConsentPopup.target || postBody != null || !target || target.username || target.password
        || target.origin !== appleMusicConsentPopup.origin || target.pathname !== appleMusicConsentPopup.path) {
        return { action: 'deny' }
      }
      return {
        action: 'allow',
        createWindow: (options) => {
          const child = this.createWindow(browserSession, allowed, { ...options, parent: opener, show: true })
          popup = child
          child.once('closed', () => { if (popup === child) popup = undefined })
          return child.webContents
        },
      }
    })
  }

  private limitPublicVerification(window: BrowserWindow, page: URL, route?: FeedPublicVerificationRoute): void {
    const guard = (event: Electron.Event & { url: string; isMainFrame: boolean }) => {
      if (!event.isMainFrame) return
      const target = URL.parse(event.url)
      if (!target || target.origin !== page.origin || target.username || target.password || target.hash) {
        event.preventDefault()
        return
      }
      const allowed = route ? route.allowsNavigation(target, page, URL.parse(window.webContents.getURL()))
        : target.pathname === page.pathname && [...target.searchParams.keys()].every(key => /^__cf_chl_(?:tk|rt_tk|f_tk)$/.test(key))
      if (!allowed) event.preventDefault()
    }
    window.webContents.on('will-navigate', guard)
    window.webContents.on('will-redirect', guard)
  }

  private async flush(browserSession: Session): Promise<void> {
    browserSession.flushStorageData()
    await browserSession.cookies.flushStore()
  }

  private async clearPartition(entry: FeedPartition): Promise<void> {
    this.removeSnapshots(entry)
    entry.login?.window.destroy()
    entry.read?.controller.abort()
    await entry.read?.done
    await this.stopProbes(entry)
    await this.stopInstanceNetwork(entry)
    await entry.session.closeAllConnections()
    await entry.session.clearData()
    await entry.session.clearAuthCache()
    await this.flush(entry.session)
    entry.rejected.clear()
    entry.verifiedStorage.clear()
    entry.pageActors.clear()
    entry.signedOut = true
  }

  private async cookieKey(browserSession: Session, probe: NonNullable<FeedCommand['authCookies']>): Promise<string | null> {
    const cookies = await browserSession.cookies.get({ url: probe.url })
    const values = cookies.filter(cookie => cookie.value && probe.names.some(name => typeof name === 'string' ? name === cookie.name : name.includes(cookie.name)))
    if (!probe.names.every(name => values.some(cookie => typeof name === 'string' ? name === cookie.name : name.includes(cookie.name)))) return null
    return createHash('sha256').update(JSON.stringify(values.map(cookie => [cookie.name, cookie.domain, cookie.path, cookie.value]).sort())).digest('hex')
  }

  private retentionKey(source: OpenCliFeedDescriptor, operation: FeedOperation, instance?: string,
    signal?: AbortSignal): Promise<string | null>
  private retentionKey(source: OpenCliFeedDescriptor, operation: FeedOperation, instance: string | undefined,
    signal: AbortSignal | undefined, unavailable: 'report-unavailable',
  ): Promise<string | null | undefined>
  private async retentionKey(source: OpenCliFeedDescriptor, operation: FeedOperation, instance?: string, signal?: AbortSignal,
    unavailable?: 'report-unavailable',
  ): Promise<string | null | undefined> {
    const command = operationCommand(source, operation)
    if (!command || !hasIdentity(command)) return null
    if (Boolean(command.instance) !== Boolean(instance)) return null
    const entry = this.partition(source, instance)
    const blocked = () => entry.disconnect || entry.clearFailed || this.disposed || this.releasing
    if (blocked()) return null
    const key = await this.verifiedIdentityKey(entry, command, signal).catch((error: unknown) => {
      // An unavailable probe cannot authorize a private snapshot.
      if (unavailable && error instanceof FeedUnavailableError) return undefined
      return null
    })
    return blocked() || key && this.rejected(entry, key) ? null : key
  }

  private rejected(entry: FeedPartition, identity: string): boolean {
    return [...entry.rejected.values()].includes(identity)
  }

  private async identityKey(entry: FeedPartition, command: FeedCommand): Promise<string | null> {
    if (command.instance) {
      if (!entry.instance) return null
      const url = command.instance.authCookiesAtLoginPath ? new URL(command.instance.loginPath, entry.instance).href : entry.instance
      const digest = await this.cookieKey(entry.session, { url, names: command.instance.authCookies })
      return digest && createHash('sha256').update(JSON.stringify([entry.source, entry.instance, digest])).digest('hex')
    }
    const cookies = command.authCookies && await this.cookieKey(entry.session, command.authCookies)
    if (command.authCookies && !cookies) return null
    const storage = command.authStorage && await this.storageKey(entry, command.authStorage)
    if (command.authStorage && !storage) return null
    if (cookies && storage) return createHash('sha256').update(JSON.stringify([cookies, storage])).digest('hex')
    return cookies ?? storage ?? null
  }

  private async verifiedIdentityKey(entry: FeedPartition, command: FeedCommand, caller?: AbortSignal): Promise<string | null> {
    const verify = actorVerifier(command)
    const pageActor = command.authPage
    const probe = pageActor ? (signal: AbortSignal) => this.probePageActor(entry, pageActor, signal)
      : verify ? (signal: AbortSignal) => this.probeActor(entry, command, verify, signal) : undefined
    if (!probe) return this.identityKey(entry, command)
    const identity = pageActor ?? command
    const generation = entry.generation
    if (entry.disconnect || entry.clearFailed || this.disposed || this.releasing) return null
    let active = entry.actorProbes.get(identity)
    if (!active) {
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.limits.timeoutMs)])
      const result = (async () => {
        try { return await probe(signal) }
        finally {
          entry.actorProbes.delete(identity)
          if (!entry.login && !entry.read && !entry.actorProbes.size) await this.stopInstanceNetwork(entry)
        }
      })()
      active = { controller, result, waiters: 0 }
      entry.actorProbes.set(identity, active)
    }
    const current = active
    current.waiters++
    try {
      const key = await (caller ? waitForProbe(caller, () => current.result) : current.result)
      return pageActor && generation !== entry.generation ? null : key
    }
    finally {
      if (--current.waiters === 0 && entry.actorProbes.get(identity) === current) current.controller.abort()
    }
  }

  private async probePageActor(entry: FeedPartition, probe: FeedPageActor, signal: AbortSignal): Promise<string | null> {
    if (probe.startup && process.env.OPENCLI_CDP_INIT_SCRIPT) throw new FeedUnavailableError('Feed account startup capture is unavailable')
    if (this.pageProbes + this.reads >= this.limits.maxReads) throw new Error('Feed page probe limit reached')
    const origin = new URL(probe.url).origin
    const generation = entry.generation
    const window = this.createWindow(entry.session, origin)
    const contents = window.webContents
    this.pageProbes++
    let closeCapture: (() => Promise<void>) | undefined
    try {
      const usable = () => {
        signal.throwIfAborted()
        if (contents.isDestroyed() || entry.generation !== generation || new URL(contents.getURL()).origin !== origin) {
          throw new Error('Feed actor page is unavailable')
        }
      }
      function evaluate<T = unknown>(js: string): Promise<T>
      function evaluate<Args extends unknown[], T>(fn: BrowserEvaluateFunction<Args, T>, ...args: Args): Promise<Awaited<T>>
      async function evaluate(code: string | ((...args: never[]) => unknown), ...args: unknown[]): Promise<unknown> {
        usable()
        const expression = buildEvaluateExpression(code, args)
        if (Buffer.byteLength(expression) > maxBytes) throw new Error('Feed actor script exceeds byte limit')
        const result: unknown = await contents.executeJavaScript(`if (location.origin === ${JSON.stringify(origin)}) {\n${expression}\n}
          else { throw new Error('Unexpected feed actor origin') }`)
        usable()
        return result
      }
      const maxBytes = this.limits.maxBytes
      let startup: (() => Promise<string | null>) | undefined
      if (probe.startup) {
        const { CDPBridge } = await import('@jackwener/opencli/browser/cdp')
        await waitForProbe(signal, () => window.loadURL('about:blank'))
        const transport = await attachFeedCdp(contents, signal, maxBytes)
        const bridge = new CDPBridge()
        const send = bridge.send.bind(bridge)
        bridge.send = async (...args: Parameters<typeof bridge.send>) => {
          // OpenCLI can receive its client handshake after close() ran before the socket opened.
          signal.throwIfAborted()
          return send(...args)
        }
        let setup: Promise<(() => Promise<string | null>) | undefined> | undefined
        closeCapture = async () => {
          try { await bridge.close() }
          finally {
            try { await transport.close() }
            finally { if (setup) await Promise.allSettled([setup]) }
          }
        }
        startup = await waitForProbe(signal, () => setup = (async () => {
          if (process.env.OPENCLI_CDP_INIT_SCRIPT) throw new FeedUnavailableError('Feed account startup capture is unavailable')
          const page = await bridge.connect({ cdpEndpoint: transport.endpoint, timeout: this.limits.timeoutMs / 1000 })
          return prepareFeedActorStartup(page, probe, signal)
        })())
      }
      const key = await waitForProbe(signal, async () => {
        await window.loadURL(probe.url, { extraHeaders: 'Cache-Control: no-cache' })
        usable()
        const sessionFetch = probe.startup && createSessionFetch({ evaluate }, [new URL(probe.startup.url).origin],
          probe.startup.verificationRequests, maxBytes, this.limits.timeoutMs, signal, origin)
        return feedPageActorKey(entry.source, probe, { evaluate }, await startup?.(), sessionFetch)
      })
      if (closeCapture) {
        const close = closeCapture
        closeCapture = undefined
        await close()
      }
      usable()
      const previous = entry.pageActors.get(probe)
      if (previous && previous !== key) this.removeSnapshots(entry, probe)
      if (key) entry.pageActors.set(probe, key)
      else entry.pageActors.delete(probe)
      return key
    } finally {
      try { if (closeCapture) await closeCapture() }
      finally {
        this.pageProbes--
        if (!window.isDestroyed()) window.destroy()
      }
    }
  }

  private async probeActor(
    entry: FeedPartition, command: FeedCommand, verify: FeedActorVerifier, signal: AbortSignal,
  ): Promise<string | null> {
    const origin = entry.instance ?? (command.authCookies && new URL(command.authCookies.url).origin)
    if (!origin) throw new Error('Feed actor verification requires a declared origin')
    const cookie = await this.identityKey(entry, command)
    if (!cookie) return null
    if (entry.instance) await this.waitForInstanceNetwork(entry, origin, signal)
    signal.throwIfAborted()
    const actorPostPath = command.authCookies?.actorPostPath
    const actorPostUrl = actorPostPath === undefined ? undefined : new URL(actorPostPath, origin).href
    const actorPostBody = command.authCookies?.actorPostBody ?? '{}'
    let requested = false
    const wasRequested = () => requested
    const guarded: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const target = new URL(request.url)
      const methodAllowed = actorPostUrl === undefined ? request.method === 'GET'
        : request.method === 'POST' && target.href === actorPostUrl && request.body === null && [...request.headers].length === 0
      if (requested || !methodAllowed || target.origin !== origin) throw new Error('Invalid feed actor request')
      requested = true
      const response = await entry.session.fetch(request.url, {
        ...(actorPostUrl === undefined ? { headers: request.headers } : {
          method: 'POST', body: actorPostBody, headers: { accept: 'application/json', 'content-type': 'application/json' },
        }),
        credentials: 'include', redirect: 'error', cache: 'no-store',
        signal: AbortSignal.any([signal, request.signal]), bypassCustomProtocolHandlers: true,
      })
      if (response.status === 401) {
        await response.body?.cancel()
        throw new FeedAuthRequiredError()
      }
      return boundedFeedResponse(response, signal, this.limits.maxBytes)
    }
    const actor = await verify(guarded, origin)
    signal.throwIfAborted()
    if (!wasRequested() || typeof actor !== 'string' || !actor.trim() || actor.length > 256) throw new Error('Invalid feed actor identity')
    if (cookie !== await this.identityKey(entry, command)) return null
    return createHash('sha256').update(JSON.stringify([cookie, actor])).digest('hex')
  }

  private storageKey(entry: FeedPartition, probe: NonNullable<FeedCommand['authStorage']>): Promise<string | null> {
    const id = JSON.stringify(probe)
    const previous = entry.probes.get(id)
    if (previous) return previous.result
    if (entry.disconnect || entry.clearFailed || this.disposed || this.releasing) return Promise.resolve(null)
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.limits.timeoutMs)])
    const window = this.createWindow(entry.session)
    const result = fingerprintFeedStorage(window, probe.origin, probe.names, signal).finally(() => { entry.probes.delete(id) })
    entry.probes.set(id, { controller, result })
    return result
  }

  private async stopProbes(entry: FeedPartition): Promise<void> {
    const probes = [...entry.probes.values(), ...entry.actorProbes.values()]
    for (const probe of probes) probe.controller.abort()
    await Promise.allSettled(probes.map(probe => probe.result))
  }

  private async visiblePrivateSnapshots(onlySource?: DesktopFeedSource['id']): Promise<FeedCollectionSnapshot[]> {
    const visible: FeedCollectionSnapshot[] = []
    const keys = new Map<string, Promise<string | null>>()
    const keyFor = (source: OpenCliFeedDescriptor, operation: FeedOperation, instance?: string) => {
      const identity = JSON.stringify([source.id, operation, instance ?? null])
      const existing = keys.get(identity)
      if (existing) return existing
      const pending = this.retentionKey(source, operation, instance)
      keys.set(identity, pending)
      return pending
    }
    for (const snapshot of this.collection.snapshots()) {
      if (supersededMailbox(snapshot.source, snapshot.flow, snapshot.resource)) {
        if (!this.source(snapshot.source).commands[snapshot.flow]) this.collection.removeSource(snapshot.source, [snapshot.flow])
        continue
      }
      if (!snapshot.accountKey || onlySource && snapshot.source !== onlySource) continue
      const source = this.source(snapshot.source)
      const operation = snapshot.nativeQuery === undefined ? snapshot.flow : 'search'
      const instance = operationCommand(source, operation)?.instance && feedInstanceOrigin(snapshot.resource)
      if (snapshot.accountKey === await keyFor(source, operation, instance)) visible.push(snapshot)
    }
    const retained = new Set(this.collection.snapshots())
    return visible.filter(snapshot => retained.has(snapshot))
  }

  private async hostRead(
    source: OpenCliFeedDescriptor, operation: FeedOperation, input: unknown, signal: AbortSignal, expectedAccountKey?: string,
  ): Promise<DesktopFeedReadResult> {
    signal.throwIfAborted()
    const command = operationCommand(source, operation)
    if (!command) return { status: 'unavailable' }
    if (anonymous(command)) return expectedAccountKey === undefined
      ? this.execute(source, operation, input, undefined, signal) : { status: 'unavailable' }
    if ((operation === 'search' || operation === 'detail') && expectedAccountKey === undefined) return { status: 'auth-required' }
    const instance = command.instance && feedInstanceOrigin(input)
    if (command.instance && !instance) return { status: 'failed' }
    const entry = this.partition(source, instance)
    const generation = entry.generation
    const key = await waitForProbe(signal, () => this.retentionKey(source, operation, instance, signal, 'report-unavailable'))
    signal.throwIfAborted()
    if (key === undefined) return { status: 'unavailable' }
    if (!key || expectedAccountKey !== undefined && key !== expectedAccountKey) return { status: 'auth-required' }
    const result = await this.execute(source, operation, instance ? undefined : input, undefined, signal, instance, key)
    return result.status === 'ok' && (key !== await waitForProbe(signal, () => this.retentionKey(source, operation, instance, signal)) || generation !== entry.generation)
      ? { status: 'failed' } : result
  }

  private allowed(value: string, instance?: string): boolean {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    if (['about:', 'data:', 'blob:'].includes(url.protocol)) return true
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false
    if (instance && url.origin !== instance) return false
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '')
    if (!hostname.includes('.') || hostname.endsWith('.localhost') || hostname.endsWith('.local') || isIP(hostname) || hostname.startsWith('[')) return false
    const host = this.hostUrl()
    return host === undefined || new URL(host).hostname !== hostname
  }

  private async execute(
    source: OpenCliFeedDescriptor, operation: FeedOperation, input: unknown, owner?: WebContents, signal?: AbortSignal, instance?: string,
    accountKey: string | null = null,
  ): Promise<DesktopFeedReadResult> {
    const halted = (entry: FeedPartition, signal: AbortSignal) => entry.disconnect !== undefined || signal.aborted || this.disposed
    if (input !== undefined && (typeof input !== 'string' || input.length > 2048)) return { status: 'failed' }
    const command = operationCommand(source, operation)
    if (!command) return { status: 'unavailable' }
    if (Boolean(command.instance) !== Boolean(instance)) return { status: 'failed' }
    if (process.env.OPENCLI_CDP_INIT_SCRIPT || signal?.aborted || this.releasing || this.disposed) return { status: 'failed' }
    const entry = this.partition(source, instance)
    if (owner) this.assertOwner(entry, owner)
    if (entry.read || entry.disconnect || entry.clearFailed || this.reads + this.pageProbes >= this.limits.maxReads) return { status: 'failed' }
    const controller = new AbortController()
    const deadline = AbortSignal.timeout(this.limits.timeoutMs)
    const combined = AbortSignal.any(signal ? [controller.signal, deadline, signal] : [controller.signal, deadline])
    this.reads++
    const page = verificationPage(source, command, operation, input)
    const done = this.collect(entry, source, operation, command, input, combined, accountKey, page)
    entry.read = { owner, controller, done }
    try {
      const result = await done
      if (halted(entry, combined)) return { status: 'failed' }
      if (result.status === 'verification-required' && page) {
        const verificationOwner = source.publicVerificationRoute || canConnect(source) ? owner : undefined
        if (verificationOwner || !entry.publicVerificationPage?.owner) {
          entry.publicVerificationPage = { url: page, ...(verificationOwner && { owner: verificationOwner }) }
        }
      } else if (result.status === 'ok' && page && entry.publicVerificationPage?.url === page) {
        delete entry.publicVerificationPage
      }
      if (result.status === 'auth-required' && !anonymous(command)) {
        entry.signedOut = true
        this.removeSnapshots(entry, command.authPage)
      } else if (result.status === 'ok' && command.authentication === 'required') {
        entry.signedOut = false
      }
      return result
    } finally {
      if (!entry.login && !entry.actorProbes.size) await this.stopInstanceNetwork(entry)
      this.reads--
      delete entry.read
    }
  }

  private async collect(
    entry: FeedPartition, source: OpenCliFeedDescriptor, operation: FeedOperation, command: FeedCommand,
    input: string | undefined, signal: AbortSignal,
    accountKey: string | null, verification: string | undefined,
  ): Promise<DesktopFeedReadResult> {
    let window: BrowserWindow | undefined
    let transport: Awaited<ReturnType<typeof attachFeedCdp>> | undefined
    let worker: Worker | undefined
    const destroy = () => { if (window && !window.isDestroyed()) window.destroy() }
    signal.addEventListener('abort', destroy, { once: true })
    let result: DesktopFeedReadResult = { status: 'failed' }
    try {
      const key = !command.authPage && hasIdentity(command) ? await this.identityKey(entry, command) : null
      signal.throwIfAborted()
      if (!command.authPage && !actorVerifier(command) && accountKey !== null && key !== accountKey) return { status: 'failed' }
      if (command.authPage && !accountKey
        || !command.authPage && command.authentication === 'required' && hasIdentity(command) && !key) return { status: 'auth-required' }
      if (command.driver !== 'local' || command.browser) {
        if (entry.instance) await this.waitForInstanceNetwork(entry, entry.instance, signal)
        signal.throwIfAborted()
        const browserSession = anonymous(command) ? this.anonymousSession(source, entry) : entry.session
        window = this.createWindow(browserSession, command.authPage ? new URL(command.authPage.url).origin : entry.instance)
        // Chromium must initialize the hidden guest's first document before CDP can enable Page.
        await window.loadURL('about:blank')
        signal.throwIfAborted()
        transport = await attachFeedCdp(window.webContents, signal, this.limits.maxBytes)
      }
      worker = new Worker(new URL('./feed-worker.js', import.meta.url), {
        workerData: { source: source.id, operation, input, instance: entry.instance, endpoint: transport?.endpoint,
          ...(command.authPage && { accountKey }), ...this.limits },
        stdout: true, stderr: true,
      })
      // Adapter diagnostics can contain provider responses.
      worker.stdout.resume()
      worker.stderr.resume()
      const canVerifyPublic = command.driver === 'local' && command.browser && anonymous(command) && Boolean(verification)
      result = await this.receive(worker, window?.webContents, signal, canVerifyPublic)
      signal.throwIfAborted()
      if (result.status === 'auth-required' && key && !actorVerifier(command)) {
        entry.rejected.set(operation, key)
        entry.verifiedStorage.delete(operation)
      } else if (result.status === 'ok' && !command.authPage && hasIdentity(command)) {
        if (key !== await this.identityKey(entry, command)) {
          this.removeSnapshots(entry)
          result = { status: 'failed' }
        } else if (key && command.authentication === 'required') {
          for (const [rejectedOperation, rejected] of entry.rejected) {
            if (rejected === key) entry.rejected.delete(rejectedOperation)
          }
          if (command.authStorage) entry.verifiedStorage.set(operation, key)
        }
      }
    } catch (error) {
      // The outcome contains no provider data or error text.
      void error
      result = { status: 'failed' }
    } finally {
      try {
        await worker?.terminate()
      } catch (error) {
        void error
        result = { status: 'failed' }
      }
      try {
        await transport?.close()
      } catch (error) {
        void error
        result = { status: 'failed' }
      } finally {
        signal.removeEventListener('abort', destroy)
        destroy()
      }
    }
    return result
  }

  private async receive(
    worker: Worker, contents: WebContents | undefined, signal: AbortSignal, canVerifyPublic: boolean,
  ): Promise<DesktopFeedReadResult> {
    let remove = () => {}
    try {
      return await new Promise<DesktopFeedReadResult>((resolve) => {
        const failed = () => { resolve({ status: 'failed' }) }
        signal.addEventListener('abort', failed, { once: true })
        contents?.once('destroyed', failed)
        worker.once('error', failed)
        worker.once('exit', failed)
        worker.once('message', (value: unknown) => {
          if (!Array.isArray(value)) {
            const status = value && typeof value === 'object' && 'status' in value ? value.status : undefined
            if (status === 'auth-required' || status === 'unavailable' || status === 'verification-required' && canVerifyPublic) resolve({ status })
            else failed()
            return
          }
          if (value.length > this.limits.maxItems || Buffer.byteLength(JSON.stringify(value)) > this.limits.maxBytes) {
            failed()
            return
          }
          const rows: readonly unknown[] = value
          const items: ParsedFeedItem[] = []
          for (const row of rows) {
            const item = itemOf(row)
            if (!item) {
              failed()
              return
            }
            items.push(item)
          }
          resolve({ status: 'ok', items, fetchedAt: new Date().toISOString() })
        })
        remove = () => {
          signal.removeEventListener('abort', failed)
          contents?.removeListener('destroyed', failed)
        }
        if (signal.aborted || contents?.isDestroyed()) failed()
      })
    } finally { remove() }
  }
}
