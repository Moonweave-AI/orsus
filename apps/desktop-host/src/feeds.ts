/** Desktop Host client for the Electron shell's private feed channel. */
import type { Context } from '@moonweaveai/cordis'
import {
  isDesktopFeedCatalog, isDesktopFeedReadResult, parseDesktopFeedReply,
  isDoubanNativeAuthorizationUrl, parseDoubanNativeCallback,
  type DesktopFeedOperation, type DesktopFeedProvider, type DesktopFeedRequest,
} from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { DesktopFeedReadResult } from '@moonweaveai/cantilune-feed-collector/desktop-types'

// This watchdog bounds IPC failures after the shell's own collection deadline.
const RESPONSE_DEADLINE_MS = 45_000

class DesktopFeedChannel {
  private nextRequestId = 1
  private readonly lifetime = new AbortController()
  private readonly pending = new Map<number, (result: unknown) => void>()

  constructor() {
    process.on('message', this.receive)
    process.once('disconnect', this.close)
  }

  private readonly receive = (message: unknown): void => {
    const reply = parseDesktopFeedReply(message)
    if (reply !== undefined) this.pending.get(reply.requestId)?.(reply.result)
  }

  readonly close = (): void => {
    this.lifetime.abort(new Error('Desktop feed channel disconnected'))
    process.off('message', this.receive)
    process.off('disconnect', this.close)
  }

  async request(operation: DesktopFeedOperation, signal?: AbortSignal): Promise<unknown> {
    if (!process.connected || process.send === undefined) throw new Error('Desktop feed channel is unavailable')
    const deadlines = operation.operation === 'douban-authorize' ? [] : [AbortSignal.timeout(RESPONSE_DEADLINE_MS)]
    const cancellation = AbortSignal.any([this.lifetime.signal, ...deadlines, ...(signal === undefined ? [] : [signal])])
    cancellation.throwIfAborted()
    const requestId = this.nextRequestId++
    const { promise, resolve, reject } = Promise.withResolvers<unknown>()
    const cancel = () => {
      reject(cancellation.reason)
      if (process.connected) {
        const message: DesktopFeedRequest = { type: 'desktop-feed-cancel', requestId }
        process.send?.(message, (_error) => { /* The local request has already settled. */ })
      }
    }
    this.pending.set(requestId, resolve)
    cancellation.addEventListener('abort', cancel, { once: true })
    try {
      const message: DesktopFeedRequest = { type: 'desktop-feed-request', requestId, ...operation }
      process.send(message, (error) => { if (error !== null) reject(error) })
      const result = await promise
      cancellation.throwIfAborted()
      return result
    } finally {
      this.pending.delete(requestId)
      cancellation.removeEventListener('abort', cancel)
    }
  }

  async collect(
    operation: Extract<DesktopFeedOperation, { operation: 'read' | 'search' | 'detail' }>, signal?: AbortSignal,
  ): Promise<DesktopFeedReadResult> {
    if (operation.expectedAccountKey !== undefined && !/^[0-9a-f]{64}$/u.test(operation.expectedAccountKey)) return { status: 'unavailable' }
    const result = await this.request(operation, signal)
    if (!isDesktopFeedReadResult(result)) throw new Error('Desktop shell sent an invalid feed result')
    return result
  }
}

/** Cordis identity of the profile-owned feed channel. */
export const name = 'desktop-feed-provider'

/**
 * Publish shell collection after receiving the catalog over the spawning process channel.
 * @param ctx - Profile scope that owns the channel and its pending reads.
 */
export async function apply(ctx: Context): Promise<void> {
  const channel = new DesktopFeedChannel()
  ctx.effect(() => channel.close)
  const catalog = await channel.request({ operation: 'catalog' })
  if (!isDesktopFeedCatalog(catalog)) throw new Error('Desktop shell sent an invalid feed catalog')
  const provider: DesktopFeedProvider = {
    catalog: () => catalog,
    async authorizeDouban(url, signal) {
      if (!isDoubanNativeAuthorizationUrl(url)) throw new Error('Invalid native Douban authorization request')
      const result = await channel.request({ operation: 'douban-authorize', url }, signal)
      if (result === null || typeof result === 'string' && parseDoubanNativeCallback(result) !== undefined) return result
      throw new Error('Desktop shell sent an invalid native Douban callback')
    },
    async accountKey(source, flow, signal, scope, resource) {
      const result = await channel.request({ operation: 'account-key', source, flow,
        ...(scope === undefined ? {} : { scope }), ...(resource === undefined ? {} : { resource }) }, signal)
      if (result === null || (typeof result === 'string' && /^[0-9a-f]{64}$/u.test(result))) return result
      throw new Error('Desktop shell sent an invalid feed account scope')
    },
    read: (source, flow, input, signal, expectedAccountKey) => channel.collect({ operation: 'read', source, flow,
      ...(input === undefined ? {} : { input }), ...(expectedAccountKey === undefined ? {} : { expectedAccountKey }) }, signal),
    search: (source, query, signal, expectedAccountKey) => channel.collect({ operation: 'search', source, query,
      ...(expectedAccountKey === undefined ? {} : { expectedAccountKey }) }, signal),
    readItem: (source, flow, item, signal, expectedAccountKey) => channel.collect({ operation: 'detail', source, flow, item,
      ...(expectedAccountKey === undefined ? {} : { expectedAccountKey }) }, signal),
  }
  ctx.provide('desktopFeedProvider', provider)
}
