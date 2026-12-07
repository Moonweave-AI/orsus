/** Choose one supported route for the selected flow and input. */
import type { DesktopFeedConnection, DesktopFeedSource } from '@moonweaveai/cantilune-feed-collector/desktop-types'
import type { FeedFlow, FeedInputKind, FeedSource } from '@moonweaveai/cantilune-feed-collector/types'

type RouteChoice = {
  source: FeedSource
  desktop: DesktopFeedSource | undefined
  flow: FeedFlow
  input: string
  hostConnected: boolean
  desktopConnection: DesktopFeedConnection | undefined
}

type FeedRoute =
  | { route: 'host' | 'desktop'; input?: FeedInputKind | undefined; needsInput: boolean; needsVerification?: boolean }
  | { route: 'unavailable'; reason: 'connectHost' | 'connectDesktop' | 'signingIn' | 'unavailable' }

const roboflowProject = new RegExp(
  String.raw`^(?:[A-Za-z0-9][A-Za-z0-9_-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}|`
  + String.raw`https:\/\/universe\.roboflow\.com\/[A-Za-z0-9][A-Za-z0-9_-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/?)$`,
)
const patreonHandle = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const nextdoorProfile = /^https:\/\/nextdoor\.com\/profile\/[A-Za-z0-9_-]{1,128}\/?$/

/**
 * Resolve the Host access required by the selected feed input.
 * @param source - Advertised Host routes.
 * @param flow - Selected flow.
 * @param input - Trimmed resource selection.
 * @returns The required Host access, if the selection has a Host route.
 */
export function hostFeedAccess(source: FeedSource, flow: FeedFlow, input: string): 'publisher' | 'account' | 'public' | undefined {
  if (source.name === 'Google Scholar' && flow === 'F2' && input) return undefined
  if (source.issuer === 'discord' && input.startsWith('web/')) return undefined
  const publisher = source.ephemeralFlows?.includes(flow)
  const account = source.accountFlows?.includes(flow)
  if (source.name === 'Trustpilot' && (flow === 'F3' || flow === 'F5')) {
    return publisher && (input === '' || /^[a-f0-9]{24}$/.test(input)) ? 'publisher' : undefined
  }
  if (source.name === 'Expedia' && flow === 'F5') {
    if (publisher && input === 'newsroom') return 'publisher'
    if (!input && source.fixedFlows?.includes(flow)) return 'public'
    return publisher && !input ? 'publisher' : undefined
  }
  if (source.name === 'Etsy' && flow === 'F5') {
    return publisher && (input === '' || /^[1-9][0-9]{0,15}$/.test(input)) ? 'publisher' : undefined
  }
  if (source.name === 'Associated Press AP' && flow === 'F5') {
    return publisher && (input === '' || /^[\p{L}\p{M}\p{N} .,’'\-]{2,80}$/u.test(input.normalize('NFKC').trim().replace(/ +/g, ' ')))
      ? 'publisher' : undefined
  }
  if (source.name === 'Patreon' && flow === 'F5') {
    return source.available.includes(flow) && (!input || patreonHandle.test(input)) ? 'public' : undefined
  }
  if (source.name === 'Ko-fi' && flow === 'F5' && input.startsWith('member:')) return undefined
  if (source.issuer === 'kugou' && flow === 'F6') return input === 'history' && account ? 'account' : undefined
  if (source.issuer === 'roboflow' && flow === 'F2') {
    return account && (!input || roboflowProject.test(input)) ? 'account' : undefined
  }
  if (source.issuer === 'ebay' && flow === 'F5') {
    return account && (!input || /^[A-Za-z0-9_.-]{1,100}\/[1-9][0-9]{0,9}$/.test(input)) ? 'account' : undefined
  }
  if (source.available.includes(flow) && account && (
    source.issuer === 'wordpress' && flow === 'F2' && input === 'reader'
    || source.issuer === 'eventbrite' && flow === 'F5' && /^[1-9][0-9]{0,19}\/[1-9][0-9]{0,19}$/.test(input)
  )) return 'account'
  if (source.name === 'Nextdoor') {
    if (flow === 'F5' && nextdoorProfile.test(input)) return undefined
    if (flow === 'F3' && input.startsWith('topic:') || flow === 'F4' && /^(?:city:|popular_city_post_v1__)/.test(input)
      || flow === 'F5' && input.startsWith('agency:')) return publisher ? 'publisher' : undefined
    if (flow === 'F5' && (input === 'self' || input.startsWith('neighbor:'))) return account ? 'account' : undefined
    if (source.available.includes(flow) && (flow === 'F3' || flow === 'F4' || flow === 'F5')) return 'public'
  }
  if (source.mailboxProvider && account) return 'account'
  if (source.available.includes(flow)) return publisher ? 'publisher' : 'public'
  if (account) return 'account'
}

/**
 * Resolve the flow route used by both the availability label and the read action.
 * @param choice - advertised routes and connection status for this source.
 * @returns the route, required input, or reason it cannot run.
 */
export function feedRoute(choice: RouteChoice): FeedRoute {
  const { source, desktop, flow, input, hostConnected, desktopConnection } = choice
  if (source.name === 'Google Scholar' && flow === 'F2') {
    if (input === 'gmail' && desktop?.flows.includes(flow)) {
      if (desktopConnection === 'signing-in') return { route: 'unavailable', reason: 'signingIn' }
      return desktopConnection === 'saved-session'
        ? { route: 'desktop', needsInput: true } : { route: 'unavailable', reason: 'connectDesktop' }
    }
    if (!input && source.accountFlows?.includes(flow)) {
      return hostConnected ? { route: 'host', needsInput: false } : { route: 'unavailable', reason: 'connectHost' }
    }
    return { route: 'unavailable', reason: 'unavailable' }
  }
  const hostInput = source.inputFlows?.includes(flow) ? (source.inputByFlow?.[flow] ?? source.input) : undefined
  const hostFixed = !hostInput || source.fixedFlows?.includes(flow)
  const access = hostFeedAccess(source, flow, input)
  if (input && access === 'publisher' && (source.name === 'Trustpilot' || source.name === 'Etsy' || source.name === 'Associated Press AP' || source.name === 'Expedia')) {
    return { route: 'host', input: hostInput, needsInput: true }
  }
  if (input && access === 'public' && flow === 'F5' && (source.name === 'Patreon' || source.name === 'Ko-fi')) {
    return { route: 'host', input: hostInput, needsInput: true }
  }
  const hostPrivate = access === 'account'
  if (source.issuer === 'ebay' && flow === 'F5' && hostPrivate && hostConnected && input) {
    return { route: 'host', input: hostInput, needsInput: true }
  }
  if (source.name === 'Nextdoor' && flow === 'F5' && input) {
    if (access === 'public' || access === 'publisher') return { route: 'host', input: hostInput, needsInput: true }
    if (hostPrivate && (input !== 'self' || hostConnected)) {
      return hostConnected ? { route: 'host', input: hostInput, needsInput: true } : { route: 'unavailable', reason: 'connectHost' }
    }
  }
  if (hostPrivate && input && (source.issuer === 'discord' || source.issuer === 'roboflow' && flow === 'F2')) {
    if (hostConnected) return { route: 'host', input: hostInput, needsInput: true }
    if (source.issuer !== 'roboflow' || !input.startsWith('https://universe.roboflow.com/') || !desktop?.publicFlows?.includes(flow)) {
      return { route: 'unavailable', reason: 'connectHost' }
    }
  }
  if (hostPrivate && source.available.includes(flow) && (source.issuer === 'wordpress' || source.issuer === 'eventbrite')) {
    return hostConnected ? { route: 'host', input: hostInput, needsInput: true } : { route: 'unavailable', reason: 'connectHost' }
  }
  const hostReady = access === 'public' || access === 'publisher' || hostPrivate && hostConnected
  if (source.issuer === 'kugou' && flow === 'F6' && hostPrivate) {
    return hostConnected ? { route: 'host', needsInput: true } : { route: 'unavailable', reason: 'connectHost' }
  }
  const mailbox = Boolean(source.mailboxProvider && hostPrivate)
  if (mailbox && hostReady) return { route: 'host', input: hostInput, needsInput: Boolean(hostInput && !hostFixed) }
  const desktopInput = desktop?.inputFlows?.[flow] ?? (desktop?.instanceFlows?.includes(flow) ? 'site' : undefined)
  const desktopPrivate = desktop?.loginFlows?.includes(flow)
  const desktopEligible = desktop?.flows.includes(flow) && (desktopConnection === 'saved-session'
    || !mailbox && (!desktopPrivate || !hostReady && desktopConnection !== 'signed-out' && desktopConnection !== 'signing-in'))
  if (desktopEligible && (desktopInput ? Boolean(input) || !hostReady || !hostFixed : !(input && hostReady && hostInput))) {
    return {
      route: 'desktop',
      input: desktopInput ?? (hostReady ? hostInput : undefined),
      needsInput: Boolean(desktopInput && !desktop?.optionalInputFlows?.includes(flow) && !(hostReady && hostFixed)),
      needsVerification: Boolean(desktopConnection !== 'saved-session' &&
        (desktopPrivate || desktop?.canConnect && !desktop.publicFlows?.includes(flow))),
    }
  }
  if (hostReady) return { route: 'host', input: hostInput ?? (desktopEligible ? desktopInput : undefined), needsInput: Boolean(hostInput && !hostFixed) }
  if (desktopPrivate && desktop?.flows.includes(flow)) {
    if (desktopConnection === 'signing-in') return { route: 'unavailable', reason: 'signingIn' }
    if (!mailbox) return { route: 'unavailable', reason: 'connectDesktop' }
  }
  if (hostPrivate) return { route: 'unavailable', reason: 'connectHost' }
  return { route: 'unavailable', reason: 'unavailable' }
}

/**
 * Resolve an HTTPS origin for an instance-scoped Desktop command.
 * @param input - instance entered in the flow's resource field.
 * @returns Canonical origin for the Desktop bridge.
 */
export function desktopInstanceOrigin(input: string): string | undefined {
  try {
    const url = new URL(input.trim())
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      url.pathname === '/' && !url.search && !url.hash ? url.origin : undefined
  } catch (error) {
    // The field may still be incomplete while the user is typing.
    void error
    return undefined
  }
}
