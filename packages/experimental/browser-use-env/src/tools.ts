/**
 * Attested CDP browser tools (`browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`)
 * backed by `ctx.browserEnvironment.run(...)` so every browser action streams live in the Environment panel
 * and respects human Takeover input leases.
 * @module @moonweaveai/cantilune-experimental-browser-use-env/tools
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import type { ToolDefinition, ToolRunContext } from '@moonweaveai/cantilune-tools'
import { WebSocket, type RawData } from 'ws'
import type { BrowserEnvironmentService } from './index.ts'
import type { BrowserEndpoint } from './session.ts'

/** Package identifier used to attest browser-use-env tools. */
export const BROWSER_ENV_PLUGIN = '@moonweaveai/cantilune-experimental-browser-use-env'

const CDP_TIMEOUT_MS = 15_000
const MAX_SNAPSHOT_CHARS = 12_000

const BROWSER_TOOL_OUTPUT: ToolDefinition['output'] = {
  schema: {
    type: 'object',
    properties: {
      summary: { type: 'string' },
    },
    required: ['summary'],
    additionalProperties: false,
  },
  render(_args, value) {
    const summary = typeof value === 'object' && value !== null && 'summary' in value && typeof value.summary === 'string'
      ? value.summary
      : typeof value === 'string' ? value : JSON.stringify(value ?? '')
    return [{ type: 'text', text: summary }]
  },
}

interface CdpCallFn {
  (method: string, params?: Record<string, unknown>, sessionId?: string): Promise<Record<string, unknown>>
}

function frameToString(raw: RawData): string {
  if (typeof raw === 'string') return raw
  if (Buffer.isBuffer(raw)) return raw.toString('utf8')
  if (Array.isArray(raw)) return Buffer.concat(raw).toString('utf8')
  return Buffer.from(raw).toString('utf8')
}

async function fetchVersionWsUrl(endpoint: BrowserEndpoint, signal: AbortSignal): Promise<{
  readonly wsUrl: string
  readonly headers: Record<string, string>
}> {
  const base = endpoint.endpoint.replace(/\/+$/u, '')
  const headers: Record<string, string> = endpoint.bearerSecret === undefined
    ? {}
    : { authorization: `Bearer ${endpoint.bearerSecret}` }
  const response = await fetch(`${base}/json/version`, { headers, signal })
  if (!response.ok) throw new Error(`CDP HTTP ${response.status} for ${base}/json/version`)
  const body = await response.json() as { readonly webSocketDebuggerUrl?: unknown }
  if (typeof body.webSocketDebuggerUrl !== 'string' || body.webSocketDebuggerUrl === '') {
    throw new Error('Browser CDP endpoint did not return webSocketDebuggerUrl.')
  }
  return { wsUrl: body.webSocketDebuggerUrl, headers }
}

async function openBrowserCdpSocket(endpoint: BrowserEndpoint, signal: AbortSignal): Promise<WebSocket> {
  const { wsUrl, headers } = await fetchVersionWsUrl(endpoint, signal)
  const ws = new WebSocket(wsUrl, { headers, perMessageDeflate: false })
  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => { ws.terminate(); reject(new Error('Browser CDP connection aborted.')) }
    signal.addEventListener('abort', onAbort, { once: true })
    ws.once('open', () => { signal.removeEventListener('abort', onAbort); resolve() })
    ws.once('error', (error) => { signal.removeEventListener('abort', onAbort); reject(error) })
  })
  return ws
}

async function sendCdpRequest(
  ws: WebSocket,
  id: number,
  method: string,
  params: Record<string, unknown>,
  sessionId: string | undefined,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  return await new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error(`CDP ${method} timed out.`)) }, CDP_TIMEOUT_MS)
    const onAbort = (): void => { cleanup(); reject(new Error(`CDP ${method} aborted.`)) }
    const onClose = (): void => { cleanup(); reject(new Error(`Browser CDP socket closed during ${method}.`)) }
    const onMessage = (raw: RawData): void => {
      try {
        const msg = JSON.parse(frameToString(raw)) as {
          readonly id?: number
          readonly result?: Record<string, unknown>
          readonly error?: { readonly message?: string }
        }
        if (msg.id !== id) return
        cleanup()
        if (msg.error !== undefined) reject(new Error(msg.error.message ?? `CDP ${method} failed.`))
        else resolve(msg.result ?? {})
      } catch (error: unknown) {
        // Ignore unrelated or malformed CDP event frames while waiting for matching request id.
        void error
      }
    }
    const cleanup = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      ws.off('message', onMessage)
      ws.off('close', onClose)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    ws.on('message', onMessage)
    ws.once('close', onClose)
    const payload = sessionId === undefined ? { id, method, params } : { id, sessionId, method, params }
    ws.send(JSON.stringify(payload))
  })
}

async function withPageCdp<R>(
  service: BrowserEnvironmentService,
  agent: Agent,
  signal: AbortSignal,
  fn: (pageCall: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>) => Promise<R>,
): Promise<R> {
  return await service.run(agent, signal, async (endpoint, runSignal) => {
    const ws = await openBrowserCdpSocket(endpoint, runSignal)
    let nextId = 1
    const browserCall: CdpCallFn = (method, params = {}, sessionId) =>
      sendCdpRequest(ws, nextId++, method, params, sessionId, runSignal)
    try {
      const targetsResult = await browserCall('Target.getTargets')
      const targetInfos = Array.isArray(targetsResult['targetInfos'])
        ? targetsResult['targetInfos'] as readonly { readonly targetId?: unknown; readonly type?: unknown }[]
        : []
      let targetId = targetInfos.find(
        t => t.type === 'page' && typeof t.targetId === 'string' && t.targetId !== '',
      )?.targetId as string | undefined
      if (targetId === undefined) {
        const created = await browserCall('Target.createTarget', { url: 'about:blank' })
        if (typeof created['targetId'] === 'string' && created['targetId'] !== '') {
          targetId = created['targetId']
        }
      }
      if (targetId === undefined) throw new Error('No attachable browser page target found.')
      const attached = await browserCall('Target.attachToTarget', { targetId, flatten: true })
      const sessionId = typeof attached['sessionId'] === 'string' ? attached['sessionId'] : undefined
      if (sessionId === undefined || sessionId === '') {
        throw new Error('Failed to attach CDP session to browser page target.')
      }
      const pageCall = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> =>
        browserCall(method, params, sessionId)
      await pageCall('Page.enable')
      await pageCall('Runtime.enable')
      return await fn(pageCall)
    } finally {
      ws.close()
    }
  })
}

async function readPageSummary(
  pageCall: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>,
): Promise<string> {
  const evalResult = await pageCall('Runtime.evaluate', {
    expression: 'JSON.stringify({ url: location.href, title: document.title, text: (document.body?.innerText || "").slice(0, 10000) })',
    returnByValue: true,
  })
  const raw = (evalResult['result'] as { readonly value?: unknown } | undefined)?.value
  if (typeof raw !== 'string') return '(Empty browser page)'
  const parsed = JSON.parse(raw) as { readonly url?: string; readonly title?: string; readonly text?: string }
  const header = `URL: ${parsed.url ?? ''}\nTitle: ${parsed.title ?? ''}\n`
  const body = (parsed.text ?? '').trim()
  return `${header}\n${body}`.slice(0, MAX_SNAPSHOT_CHARS)
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  return typeof value === 'string' ? value : ''
}

function asArgsRecord(args: unknown): Record<string, unknown> {
  return typeof args === 'object' && args !== null && !Array.isArray(args) ? args as Record<string, unknown> : {}
}

function requireAgent(context: ToolRunContext): Agent {
  if (context.agent === undefined) throw new Error('Browser tools require an active Agent session.')
  return context.agent
}

/**
 * Register attested CDP browser tools on `ctx.tools` once the tools service is mounted.
 * @param ctx - Host Cordis context.
 * @param service - live browser environment service.
 */
export function registerBrowserTools(ctx: Context, service: BrowserEnvironmentService): void {
  const defs: readonly { readonly tool: ToolDefinition; readonly effect: 'read' | 'write' }[] = [
    {
      effect: 'write',
      tool: {
        name: 'browser_navigate',
        description: 'Open a URL in the Agent supervised browser (visible live in the Environment panel).',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: 'Full http:// or https:// URL to open.' },
          },
          required: ['url'],
          additionalProperties: false,
        },
        output: BROWSER_TOOL_OUTPUT,
        async execute(args, context) {
          const url = stringField(asArgsRecord(args), 'url').trim()
          if (!/^https?:\/\//iu.test(url)) {
            throw new Error('url must start with http:// or https://')
          }
          const summary = await withPageCdp(service, requireAgent(context), context.signal, async (pageCall) => {
            await pageCall('Page.navigate', { url })
            await new Promise(resolve => setTimeout(resolve, 1200))
            return await readPageSummary(pageCall)
          })
          return { summary }
        },
      },
    },
    {
      effect: 'read',
      tool: {
        name: 'browser_snapshot',
        description: 'Read the current URL, title, and visible text of the Agent supervised browser page.',
        parameters: {
          type: 'object',
          properties: {},
          additionalProperties: false,
        },
        output: BROWSER_TOOL_OUTPUT,
        async execute(_args, context) {
          const summary = await withPageCdp(service, requireAgent(context), context.signal, pageCall => readPageSummary(pageCall))
          return { summary }
        },
      },
    },
    {
      effect: 'write',
      tool: {
        name: 'browser_click',
        description: 'Click an element matching a CSS selector in the Agent supervised browser.',
        parameters: {
          type: 'object',
          properties: {
            selector: { type: 'string', description: 'CSS selector of the element to click.' },
          },
          required: ['selector'],
          additionalProperties: false,
        },
        output: BROWSER_TOOL_OUTPUT,
        async execute(args, context) {
          const selector = stringField(asArgsRecord(args), 'selector').trim()
          if (selector === '') throw new Error('selector must be a non-empty CSS selector')
          const summary = await withPageCdp(service, requireAgent(context), context.signal, async (pageCall) => {
            await pageCall('Runtime.evaluate', {
              expression: `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('Element not found'); el.click(); return true; })()`,
              returnByValue: true,
            })
            await new Promise(resolve => setTimeout(resolve, 500))
            return await readPageSummary(pageCall)
          })
          return { summary }
        },
      },
    },
    {
      effect: 'write',
      tool: {
        name: 'browser_type',
        description: 'Type text into an input or textarea matching a CSS selector in the Agent supervised browser.',
        parameters: {
          type: 'object',
          properties: {
            selector: { type: 'string', description: 'CSS selector of the input element.' },
            text: { type: 'string', description: 'Text to type into the element.' },
          },
          required: ['selector', 'text'],
          additionalProperties: false,
        },
        output: BROWSER_TOOL_OUTPUT,
        async execute(args, context) {
          const record = asArgsRecord(args)
          const selector = stringField(record, 'selector').trim()
          if (selector === '') throw new Error('selector must be a non-empty CSS selector')
          const text = stringField(record, 'text')
          const summary = await withPageCdp(service, requireAgent(context), context.signal, async (pageCall) => {
            await pageCall('Runtime.evaluate', {
              expression: `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('Element not found'); el.focus(); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`,
              returnByValue: true,
            })
            return await readPageSummary(pageCall)
          })
          return { summary }
        },
      },
    },
  ]

  ctx.inject(['tools'], (child) => {
    child.effect(function* () {
      for (const { tool, effect } of defs) {
        yield child.tools.register(tool)
        yield child.tools.attestEffect(tool, { plugin: BROWSER_ENV_PLUGIN, effect })
      }
    }, `${BROWSER_ENV_PLUGIN}.tools`)
  })
}
