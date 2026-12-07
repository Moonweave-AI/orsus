/** Static declarations of read-only OpenCLI feed sources. */
import { createHash } from 'node:crypto'
import type { IPage } from '@jackwener/opencli/types'
import { feedCatalog } from '@moonweaveai/cantilune-feed-collector/catalog'
import type { FeedFlow, FeedInputKind, FeedSourceId } from '@moonweaveai/cantilune-feed-collector/types'
import type { DesktopFeedView } from '@moonweaveai/cantilune-feed-collector/desktop-types'

/** Flat adapter output field names. */
export interface FeedFields {
  readonly id?: string
  /** Require the selected identity field to match completely and retain its first capture. */
  readonly idCapture?: RegExp
  readonly title?: string
  readonly url?: string
  readonly publishedAt?: string
  readonly summary?: string
  readonly content?: string
  readonly contentFormat?: 'text' | 'html'
}

/** OpenCLI detail output that needs grouping or selection before item normalization. */
export interface FeedDetailProjection {
  readonly kind: 'field-values' | 'matching-row'
  readonly identity: readonly string[]
  /** Optional first capture extracting the provider ID from the requested URL. */
  readonly requestId?: RegExp
  /** Optional first capture extracting the provider ID from a returned URL. */
  readonly resultId?: RegExp
  /** Publish the verified requested alias when the provider returns multiple equivalent IDs. */
  readonly retainMatchedId?: true
  /** The upstream detail command may supply only part of the body. */
  readonly truncated?: true
}

/** A provider explicitly rejected the retained browser session. */
export class FeedAuthRequiredError extends Error {
  constructor() {
    super('Platform sign-in required')
  }
}

/** The authorized provider could not supply the requested feed content. */
export class FeedUnavailableError extends Error {}

/** The provider displayed a browser verification challenge for a public read. */
export class FeedPublicVerificationRequiredError extends Error {
  constructor() {
    super('Public site verification required')
  }
}

/** Local SDK reader receiving the guarded transport and optional browser page. */
export type LocalFeedReader = (context: {
  page: IPage | null
  args: Readonly<Record<string, unknown>>
  fetch: typeof fetch
  /** Credentialed fetch in the current browser document. Omitted in direct adapter fixtures. */
  sessionFetch?: typeof fetch | null
  /** Verified current provider account when the command declares a page actor. */
  actor?: string
  /** Exact user-selected origin when the command declares a supported instance. */
  instance?: string
}) => Promise<unknown>

/**
 * Resolve a signed-in actor through the command's guarded provider session.
 * @param sessionFetch - One bounded GET or the declared read-only actor POST on the provider origin.
 * @param origin - Provider origin serving the actor endpoint.
 * @returns Stable account identity or rejects when the provider cannot verify it.
 */
export type FeedActorVerifier = (sessionFetch: typeof fetch, origin: string) => Promise<string>

/** Positive identity check in a provider document using the same saved browser partition as the read. */
export interface FeedPageActor {
  readonly url: string
  /** Optional account response produced by the provider's normal page startup. */
  readonly startup?: {
    readonly url: string
    readonly method: 'GET' | 'POST'
    /** Refine queries and parsed JSON requests after the fixed origin, path and method match.
     * Incomplete requests never reach this callback.
     */
    readonly matchesRequest?: (url: URL, body: unknown) => boolean
    readonly actor: (body: unknown) => string | null
    readonly verificationRequests: number
  }
  /** Resolve a stable, non-secret account identifier, return null for sign-out, or reject if identity cannot be checked. */
  readonly verifyActor: (page: Pick<IPage, 'evaluate'>, startupActor?: string | null, sessionFetch?: typeof fetch) => Promise<string | null>
}

/** Resolve the provider actor and derive its private snapshot identity.
 * @param source - Desktop catalog source being read.
 * @param probe - Fixed provider page and identity check.
 * @param page - Same-origin provider document.
 * @param startupActor - Actor from an observed first-party startup response, when declared.
 * @param sessionFetch - Bounded fetch using the same browser partition as the actor page.
 * @returns The account and its source-scoped digest, or null when the provider reports sign-out.
 */
export async function feedPageActorIdentity(source: FeedSourceId, probe: FeedPageActor, page: Pick<IPage, 'evaluate'>,
  startupActor?: string | null,
  sessionFetch?: typeof fetch,
): Promise<{ id: string; key: string } | null> {
  const origin = new URL(probe.url).origin
  if (!await page.evaluate(expected => location.origin === expected, origin)) throw new Error('Unexpected feed actor origin')
  const actor = await probe.verifyActor(page, startupActor, sessionFetch)
  if (!await page.evaluate(expected => location.origin === expected, origin)) throw new Error('Unexpected feed actor origin')
  if (actor === null) return null
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 256) throw new Error('Invalid feed page actor')
  return { id: actor, key: createHash('sha256').update(JSON.stringify([source, origin, actor])).digest('hex') }
}

/** Derive the private snapshot identity from the provider's currently verified account.
 * @param source - Desktop catalog source being read.
 * @param probe - Fixed provider page and identity check.
 * @param page - Same-origin provider document.
 * @param startupActor - Actor from an observed first-party startup response, when declared.
 * @param sessionFetch - Bounded fetch using the same browser partition as the actor page.
 * @returns A source-scoped digest or null when the provider reports sign-out.
 */
export async function feedPageActorKey(source: FeedSourceId, probe: FeedPageActor, page: Pick<IPage, 'evaluate'>,
  startupActor?: string | null, sessionFetch?: typeof fetch,
): Promise<string | null> {
  return (await feedPageActorIdentity(source, probe, page, startupActor, sessionFetch))?.key ?? null
}

/** Shared fixed arguments and output settings for a feed command. */
interface FeedCommandCommon {
  readonly args: Readonly<Record<string, string | number | boolean>>
  readonly networkOrigins?: readonly string[]
  readonly maxRequests?: number
  readonly input?: {
    readonly kind: FeedInputKind
    readonly argument: string
    readonly pattern: string
    /** Omission selects the command's default stream. A supplied resource must match the pattern. */
    readonly optional?: true
  }
  /** Named views for a fixed flow. The first view is used when the caller omits input. */
  readonly inputChoices?: { readonly argument: string; readonly values: readonly [DesktopFeedView, ...DesktopFeedView[]] }
  /** Fixed page to open before running the command. */
  readonly origin?: string
  /** Anonymous results can be retained without an account. Their browser commands use a separate in-memory partition. */
  readonly authentication?: 'required' | 'anonymous'
  /** A cookie from each name or alias group must be present at this URL. */
  readonly authCookies?: {
    readonly url: string
    readonly names: readonly (string | readonly string[])[]
    /** Required when these cookies can also identify a guest session. */
    readonly verifyActor?: FeedActorVerifier
    /** Exact path for a bodyless actor probe that the runtime sends upstream as POST. */
    readonly actorPostPath?: string
    /** Fixed JSON object or array for the read-only actor POST. Defaults to an empty object. */
    readonly actorPostBody?: string
  }
  /** Exact origin and auth-only localStorage keys used to scope private collection. */
  readonly authStorage?: { readonly origin: string; readonly names: readonly string[] }
  /** Actor verified on the command origin, also listed in networkOrigins when it differs from the source origin. */
  readonly authPage?: FeedPageActor
  /** Same-origin login page and credential names for a supported federated feed. */
  readonly instance?: {
    readonly loginPath: string
    readonly authCookies: readonly (string | readonly string[])[]
    /** Scope the cookie probe to the same-origin login path when the provider sets a path-limited cookie. */
    readonly authCookiesAtLoginPath?: true
    /** Verify the current provider actor when a cookie can also identify a guest. */
    readonly verifyActor?: FeedActorVerifier
  }
  readonly fields?: FeedFields
}

/** A static OpenCLI or local SDK feed declaration. */
export type FeedCommand = FeedCommandCommon & (
  | { readonly driver?: 'opencli'; readonly site: string; readonly name: string; readonly module?: string; readonly detailProjection?: FeedDetailProjection }
  | { readonly driver: 'local'; readonly browser: boolean; readonly parameters?: readonly { name: string; required?: boolean; default?: unknown }[]; readonly read: LocalFeedReader }
)

/** An allowlisted source and the commands supplying its desktop flows. */
export interface OpenCliFeedDescriptor extends FeedSourceOptions {
  readonly id: FeedSourceId
  readonly sourceName: string
  readonly origin: string
  readonly commands: Readonly<Partial<Record<FeedFlow, FeedCommand>>>
}

type PublicVerificationOperation = FeedFlow | 'search' | 'detail'

/** Provider navigation for a human verification window opened on the challenged public resource. */
export interface FeedPublicVerificationRoute {
  /**
   * Resolve the original anonymous read without accepting a URL from the provider or UI.
   * @param operation - Registered collection or item operation.
   * @param input - Validated operation selector supplied to the read.
   * @returns The public resource to reopen, or undefined for an unsupported operation.
   */
  target(operation: PublicVerificationOperation, input: string | undefined): URL | undefined
  /**
   * Fence navigation to the provider's observed verification steps and the original public resource.
   * @param target - Requested top-level navigation.
   * @param original - Original public resource.
   * @param current - Current top-level document.
   * @returns Whether this step belongs to that verification.
   */
  allowsNavigation(target: URL, original: URL, current: URL | null): boolean
}

/** Source-specific entry points beyond its regular flow reads. */
export interface FeedSourceOptions {
  readonly loginUrl?: string
  /** Snapchat Web pages omit the current Electron product token from their engine UA. Omission keeps browser defaults. */
  readonly browserUserAgent?: 'snapchat-web'
  /** Initial BrowserWindow dimensions in pixels. Omission keeps Electron defaults; this does not emulate a device or change UA. */
  readonly browserViewport?: { readonly width: number; readonly height: number }
  /** Fixed page for manual browser verification in this source's anonymous partition. */
  readonly publicVerificationUrl?: string
  /** Resolve verification from the operation that triggered the provider challenge. */
  readonly publicVerificationRoute?: FeedPublicVerificationRoute
  readonly search?: { readonly flow: FeedFlow; readonly command: FeedCommand }
  readonly detail?: {
    readonly input: 'id' | 'url'
    readonly command: FeedCommand
    /** Resolve a legacy retained identity to the provider ID used by the current detail reader. */
    readonly legacyId?: (item: { id: string; url?: string }) => string | undefined
  }
}

function httpsPage(value: string): boolean {
  const url = new URL(value)
  return url.protocol === 'https:' && !url.username && !url.password && !url.port
}

function validCookieNames(names: readonly (string | readonly string[])[]): boolean {
  return names.length > 0 && names.every(name => typeof name === 'string' ? !!name : name.length > 0 && name.every(Boolean))
}

function validActorPostBody(body: string): boolean {
  if (Buffer.byteLength(body, 'utf8') > 1024) return false
  try {
    const value: unknown = JSON.parse(body)
    return value !== null && typeof value === 'object'
  } catch (error) {
    void error
    return false
  }
}

/** Define a source by its exact catalog name.
 * @param sourceName - Exact source name in the catalog.
 * @param origin - Browser origin for this source.
 * @param commands - Commands for supported flows.
 * @param options - Explicit sign-in page and native item operations. Omission uses the source origin and disables native operations.
 * @returns The source descriptor.
 */
export function defineFeedSource(sourceName: string, origin: string, commands: OpenCliFeedDescriptor['commands'], options: FeedSourceOptions = {}): OpenCliFeedDescriptor {
  const source = feedCatalog.find(entry => entry.name === sourceName)
  if (!source) throw new Error(`Missing feed catalog source: ${sourceName}`)
  for (const flow of Object.keys(commands)) {
    if (!source.flows.some(candidate => candidate === flow)) throw new Error(`Invalid feed flow: ${sourceName}/${flow}`)
  }
  if (options.loginUrl && !httpsPage(options.loginUrl)) throw new Error(`Invalid feed login URL: ${sourceName}`)
  if (options.browserUserAgent && (sourceName !== 'Snapchat' || origin !== 'https://www.snapchat.com')) {
    throw new Error(`Invalid feed browser compatibility: ${sourceName}`)
  }
  if (options.browserViewport && (!Number.isSafeInteger(options.browserViewport.width) || options.browserViewport.width <= 0
    || !Number.isSafeInteger(options.browserViewport.height) || options.browserViewport.height <= 0)) {
    throw new Error(`Invalid feed browser viewport: ${sourceName}`)
  }
  if (options.search && (!source.flows.includes(options.search.flow) || options.search.command.input?.kind !== 'query')) {
    throw new Error(`Invalid feed search command: ${sourceName}`)
  }
  if (options.detail && !options.detail.command.input) throw new Error(`Missing feed detail input: ${sourceName}`)
  const operations = [options.search?.command, options.detail?.command].filter(command => command !== undefined)
  if (options.publicVerificationUrl || options.publicVerificationRoute) {
    const target = options.publicVerificationUrl ? new URL(options.publicVerificationUrl) : undefined
    if ((target && (options.publicVerificationRoute || !httpsPage(target.href)
      || target.origin !== new URL(origin).origin || target.search || target.hash))
      || !Object.values(commands).some(command => command.driver === 'local' && command.browser && command.authentication === 'anonymous')) {
      throw new Error(`Invalid public feed verification page: ${sourceName}`)
    }
  }
  if (operations.some(command => command.instance || command.inputChoices || command.input?.optional)) {
    throw new Error(`Unexpected native operation input: ${sourceName}`)
  }
  for (const command of [...Object.values(commands), ...operations]) {
    if (command.inputChoices && (command.input || command.instance
      || new Set(command.inputChoices.values).size !== command.inputChoices.values.length)) {
      throw new Error(`Invalid feed command views: ${sourceName}`)
    }
    if (command.origin && !httpsPage(command.origin)) throw new Error(`Invalid feed command page: ${sourceName}`)
    if (command.authCookies && (command.authentication === 'anonymous' || !httpsPage(command.authCookies.url) || !validCookieNames(command.authCookies.names))) {
      throw new Error(`Invalid feed auth cookies: ${sourceName}`)
    }
    const actorPostPath = command.authCookies?.actorPostPath
    const actorPostBody = command.authCookies?.actorPostBody
    if (actorPostPath !== undefined && (!command.authCookies?.verifyActor || command.authentication !== 'required'
      || new URL(command.authCookies.url).origin !== origin
      || !/^\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+$/iu.test(actorPostPath))) {
      throw new Error(`Invalid feed actor POST: ${sourceName}`)
    }
    if (actorPostBody !== undefined && (actorPostPath === undefined || !validActorPostBody(actorPostBody))) {
      throw new Error(`Invalid feed actor POST body: ${sourceName}`)
    }
    if (command.authStorage && (command.authentication === 'anonymous' || !httpsPage(command.authStorage.origin)
      || new URL(command.authStorage.origin).origin !== command.authStorage.origin || !command.authStorage.names.length
      || command.authStorage.names.some(name => !name || name.length > 128))) {
      throw new Error(`Invalid feed auth storage: ${sourceName}`)
    }
    if (command.authPage) {
      const actorOrigin = new URL(command.authPage.url).origin
      const declaredOrigin = actorOrigin === new URL(origin).origin || command.networkOrigins?.includes(actorOrigin)
      const startup = command.authPage.startup
      const endpoint = startup && new URL(startup.url)
      if (command.driver !== 'local' || !command.browser || command.authentication !== 'required'
        || command.instance || command.authCookies || command.authStorage || !httpsPage(command.authPage.url)
        || !declaredOrigin || !command.origin || new URL(command.origin).origin !== actorOrigin
        || startup && endpoint && (!httpsPage(endpoint.href) || endpoint.search || endpoint.hash
          || !Number.isSafeInteger(startup.verificationRequests) || startup.verificationRequests < 1
          || endpoint.origin !== actorOrigin && !command.networkOrigins?.includes(endpoint.origin))) {
        throw new Error(`Invalid feed auth page: ${sourceName}`)
      }
    }
    if (command.instance && (command.driver !== 'local' || !command.browser || command.authentication !== 'required'
      || command.origin || command.input || command.networkOrigins || command.authCookies || command.authStorage
      || !/^\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\/?$/iu.test(command.instance.loginPath) || !validCookieNames(command.instance.authCookies))) {
      throw new Error(`Invalid feed instance reader: ${sourceName}`)
    }
    if (command.driver === 'local' && !command.browser && (command.origin || command.authentication === 'required' || command.authCookies || command.authStorage)) {
      throw new Error(`Unexpected browser settings on feed command: ${sourceName}`)
    }
    if (command.driver === 'local') continue
    const module = command.module ?? `${command.site}/${command.name}.js`
    if (!/^[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*\.js$/.test(module)
      || !/^[a-z0-9][a-z0-9_-]*$/.test(command.site) || !/^[a-z0-9][a-z0-9_-]*$/.test(command.name)) {
      throw new Error(`Invalid feed adapter module: ${module}`)
    }
  }
  return { id: source.id as FeedSourceId, sourceName, origin, commands, ...options }
}
