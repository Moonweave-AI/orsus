/** Browser handoff to the configured Space identity provider and one-use completion through the Host. */
import type { ResourceProvider } from '@moonweaveai/cantilune-client-resources/client'
import type { ConnectionGenerationState } from '@moonweaveai/cantilune-client-connection/client'
import { RemoteError } from '@moonweaveai/cantilune-typert-protocol'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface ResourceProtocolMap {
    /** Whether the selected Space has browser single sign-on. */
    'space-sso': boolean
  }
}

const storageKey = 'dsh.space.sso.pending'
const returnKey = 'spaceSaml'
const opaque = /^[A-Za-z0-9_-]{43}$/u
const loopback = new Set(['localhost', '127.0.0.1', '[::1]'])

interface PendingSso {
  readonly spaceId: string
  readonly verifier: string
}

/** A return to the tab that initiated Space sign-in. */
export interface SpaceSsoReturn extends PendingSso {
  readonly state: string
}

/** One authenticated browser's access to the Host's SSO routes. */
export interface SpaceSsoBrowser {
  /**
   * Read whether the selected Space can start a browser redirect.
   * @param spaceId - selected Space.
   * @param signal - lifetime of the resource consumer.
   * @returns whether the Host offers SSO for this Space.
   */
  available(spaceId: string, signal: AbortSignal): Promise<boolean>
  /**
   * Save the tab's verifier and navigate to the provider's Host-issued URL.
   * @param spaceId - selected Space.
   * @param signal - invalidated when the original selection or plugin lifetime ends.
   */
  start(spaceId: string, signal: AbortSignal): Promise<void>
  /**
   * Read and clear this tab's stored verifier and callback query.
   * @returns the unfinished return to send to the Host, when present.
   */
  takeReturn(): SpaceSsoReturn | undefined
  /**
   * Redeem the browser's one-use return over the same authenticated Host origin.
   * @param returned - state and verifier from the initiating tab.
   * @param signal - lifetime of this member sign-in.
   * @returns the Host-issued Space member login.
   */
  finish(returned: SpaceSsoReturn, signal: AbortSignal): Promise<{ token: string; principalId: string }>
}

/**
 * Wait for the actual browser Connection that can bind the one-use sign-in.
 * @param generation - the Client's active Connection generation.
 * @param signal - lifetime of the callback receiver.
 * @returns when a generation is available. Rejects if the callback receiver is disposed first.
 */
export async function waitForSpaceSsoConnection(generation: ConnectionGenerationState, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  if (generation.getSnapshot() !== undefined) return
  const { promise, resolve } = Promise.withResolvers<void>()
  const check = (): void => { if (generation.getSnapshot() !== undefined || signal.aborted) resolve() }
  const stop = generation.subscribe(check)
  signal.addEventListener('abort', check, { once: true })
  try {
    check()
    await promise
    signal.throwIfAborted()
  } finally {
    signal.removeEventListener('abort', check)
    stop()
  }
}

/**
 * Read only the sign-in availability reported by the active Host.
 * @param browser - Web carrier for this same-origin HTTP document.
 * @returns the availability provider for the open sign-in dialog.
 */
export function spaceSsoResource(browser: SpaceSsoBrowser): ResourceProvider<'space-sso'> {
  return { protocol: 'space-sso', async *open(address, { signal }) {
    const spaceId = new URL(address).searchParams.get('spaceId')
    try {
      const available = spaceId !== null && await browser.available(spaceId, signal)
      if (!signal.aborted) yield { ok: true, value: available }
    } catch {
      if (!signal.aborted) yield { ok: false, error: new RemoteError('gateway/internal', 'Space sign-in availability could not be read.', {}) }
    }
  } }
}

/**
 * Install the Web document's one-tab SSO handoff. Authentication and provider trust stay on the Host.
 * @param browser - the same browser window that owns navigation and tab storage.
 * @returns the handoff operations for a served Web page.
 */
export function createSpaceSsoBrowser(browser: Window): SpaceSsoBrowser | undefined {
  const origin = browser.location.origin
  const base = new URL(browser.document.baseURI)
  if (!['http:', 'https:'].includes(base.protocol) || base.origin !== origin) return undefined
  const request = async (action: 'status' | 'start' | 'finish', fields: Record<string, string>, signal: AbortSignal): Promise<unknown> => {
    const response = await browser.fetch(new URL(`space-sso/${action}`, base), {
      method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      body: new URLSearchParams(fields), signal,
    })
    if (action === 'status' && response.status === 404) return { available: false }
    if (!response.ok) throw new Error('Space SSO request failed')
    return response.json()
  }
  return {
    async available(spaceId, signal) {
      const result = await request('status', { spaceId }, signal)
      if (!isRecord(result) || typeof result['available'] !== 'boolean') throw new Error('Space SSO availability is invalid')
      return result['available']
    },
    async start(spaceId, signal) {
      const bytes = browser.crypto.getRandomValues(new Uint8Array(32))
      const verifier = browser.btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
      const result = await request('start', { spaceId, verifier }, signal)
      signal.throwIfAborted()
      if (!isRecord(result) || typeof result['url'] !== 'string') throw new Error('Space SSO sign-in URL is missing')
      const url = new URL(result['url'])
      const localHttp = url.protocol === 'http:' && isLoopback(url.hostname) && isLoopback(base.hostname)
      if ((url.protocol !== 'https:' && !localHttp) || url.username !== '' || url.password !== '') {
        throw new Error('Space SSO sign-in URL is invalid')
      }
      browser.sessionStorage.setItem(storageKey, JSON.stringify({ spaceId, verifier } satisfies PendingSso))
      browser.location.assign(url)
    },
    takeReturn() {
      const url = new URL(browser.location.href)
      const state = url.searchParams.get(returnKey)
      if (state === null) return undefined
      url.searchParams.delete(returnKey)
      browser.history.replaceState(browser.history.state, '', url)
      try {
        const pending = browser.sessionStorage.getItem(storageKey)
        browser.sessionStorage.removeItem(storageKey)
        if (pending === null || (state !== 'failed' && !opaque.test(state))) return undefined
        const value: unknown = JSON.parse(pending)
        if (isRecord(value) && typeof value['spaceId'] === 'string' && typeof value['verifier'] === 'string' && opaque.test(value['verifier'])) {
          return { state, spaceId: value['spaceId'], verifier: value['verifier'] }
        }
      } catch (error) {
        console.warn('Space SSO return could not read its browser sign-in state.', error instanceof Error ? error.name : typeof error)
      }
      return undefined
    },
    async finish(returned, signal) {
      const result = await request('finish', { state: returned.state, spaceId: returned.spaceId, verifier: returned.verifier }, signal)
      if (!isRecord(result) || typeof result['token'] !== 'string' || typeof result['principalId'] !== 'string'
        || result['token'] === '' || result['principalId'] === '') throw new Error('Space SSO login is invalid')
      return { token: result['token'], principalId: result['principalId'] }
    },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isLoopback(hostname: string): boolean {
  return loopback.has(hostname) || hostname.endsWith('.localhost')
}
