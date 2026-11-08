/** Private execution thread for bundled read-only feed adapters. */
import { parentPort, workerData } from 'node:worker_threads'
import { CDPBridge } from '@jackwener/opencli/browser/cdp'
import { AuthRequiredError } from '@jackwener/opencli/errors'
import { openCliFeedDescriptors, runFeedCommand, loadOpenCliCommand } from './feed-adapters.ts'
import { FeedAuthRequiredError, FeedPublicVerificationRequiredError, FeedUnavailableError } from './feed-descriptor.ts'
import { feedInstanceOrigin } from './feed-instance-origin.ts'

import { createFeedFetch } from './feed-http.ts'

interface Request {
  source: string
  operation: string
  endpoint?: string
  maxItems: number
  maxBytes: number
  timeoutMs: number
  input?: string
  instance?: string
  accountKey?: string
}

function request(value: unknown): Request {
  if (!value || typeof value !== 'object' || !('source' in value) || typeof value.source !== 'string'
    || !('operation' in value) || typeof value.operation !== 'string'
    || ('endpoint' in value && value.endpoint !== undefined && typeof value.endpoint !== 'string')
    || !('maxItems' in value) || typeof value.maxItems !== 'number' || !Number.isSafeInteger(value.maxItems) || value.maxItems < 1
    || !('maxBytes' in value) || typeof value.maxBytes !== 'number' || !Number.isSafeInteger(value.maxBytes) || value.maxBytes < 1
    || ('input' in value && value.input !== undefined && (typeof value.input !== 'string' || value.input.length > 2048))
    || ('accountKey' in value && (typeof value.accountKey !== 'string' || !/^[a-f0-9]{64}$/.test(value.accountKey)))
    || ('instance' in value && value.instance !== undefined && (!value.instance || feedInstanceOrigin(value.instance) !== value.instance))
    || !('timeoutMs' in value) || typeof value.timeoutMs !== 'number' || !Number.isSafeInteger(value.timeoutMs) || value.timeoutMs < 1) {
    throw new Error('Invalid feed worker request')
  }
  const endpoint = 'endpoint' in value && typeof value.endpoint === 'string' ? new URL(value.endpoint) : undefined
  if (endpoint && (endpoint.protocol !== 'ws:' || endpoint.hostname !== '127.0.0.1' || endpoint.username || endpoint.password)) {
    throw new Error('Invalid feed worker endpoint')
  }
  return { source: value.source, operation: value.operation, ...(endpoint && { endpoint: endpoint.href }), maxItems: value.maxItems,
    maxBytes: value.maxBytes, timeoutMs: value.timeoutMs,
    ...('accountKey' in value && typeof value.accountKey === 'string' && { accountKey: value.accountKey }),
    ...('input' in value && typeof value.input === 'string' && { input: value.input }),
    ...('instance' in value && typeof value.instance === 'string' && { instance: value.instance }) }
}

const selected = request(workerData)
const source = openCliFeedDescriptors.find(item => item.id === selected.source)
const operation = selected.operation
const bridge = new CDPBridge()
try {
  if (!source) throw new Error('Unknown feed worker source')
  const command = operation === 'search' ? source.search?.command
    : operation === 'detail' ? source.detail?.command
      : operation === 'F1' || operation === 'F2' || operation === 'F3' || operation === 'F4' || operation === 'F5' || operation === 'F6'
        ? source.commands[operation] : undefined
  if (!command) throw new Error('Unsupported feed operation')
  if (Boolean(command.authPage) !== Boolean(selected.accountKey)) throw new FeedAuthRequiredError()
  const nativeFetch = globalThis.fetch
  const signal = AbortSignal.timeout(selected.timeoutMs)
  globalThis.fetch = createFeedFetch(
    selected.instance ? [] : command.networkOrigins ?? [source.origin], command.maxRequests ?? 1, selected.maxBytes,
    signal, nativeFetch,
  )
  const loaded = await loadOpenCliCommand(command)
  let page: Awaited<ReturnType<CDPBridge['connect']>> | null = null
  if (loaded.browser !== false) {
    if (!selected.endpoint) throw new Error('Missing feed browser endpoint')
    page = await bridge.connect({ cdpEndpoint: selected.endpoint, timeout: selected.timeoutMs / 1000 })
  }
  const items = await runFeedCommand(source, command, page, selected.maxItems, selected.maxBytes, selected.input,
    { signal, timeoutMs: selected.timeoutMs, ...(selected.accountKey !== undefined && { accountKey: selected.accountKey }) },
    selected.instance)
  parentPort?.postMessage(items)
} catch (error) {
  if (error instanceof FeedAuthRequiredError || error instanceof AuthRequiredError) parentPort?.postMessage({ status: 'auth-required' })
  else if (error instanceof FeedPublicVerificationRequiredError) parentPort?.postMessage({ status: 'verification-required' })
  else if (error instanceof FeedUnavailableError) parentPort?.postMessage({ status: 'unavailable' })
  else parentPort?.postMessage({ status: 'failed' })
} finally {
  await bridge.close()
  parentPort?.close()
}
