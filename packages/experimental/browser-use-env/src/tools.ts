/**
 * Attested CDP browser tools (`browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`,
 * `browser_scroll`, `browser_press_key`) backed by `ctx.browserEnvironment.run(...)` so every browser
 * action streams live in the Environment panel and respects human Takeover input leases.
 * @module @moonweaveai/orsus-experimental-browser-use-env/tools
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { ToolDefinition, ToolRunContext } from '@moonweaveai/orsus-tools'
import { on } from 'node:events'
import { WebSocket, type RawData } from 'ws'
import type { BrowserEnvironmentService } from './index.ts'
import type { BrowserEndpoint } from './session.ts'
import { pageSignIn, type PageSignIn } from './signin.ts'
import type {} from '@moonweaveai/orsus-session'

/** Package identifier used to attest browser-use-env tools. */
export const BROWSER_ENV_PLUGIN = '@moonweaveai/orsus-experimental-browser-use-env'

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

async function readHttpErrorDetail(response: Response): Promise<string> {
  try {
    const raw = (await response.text()).trim()
    if (raw === '') return ''
    try {
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed === 'object' && parsed !== null) {
        const record = parsed as { readonly error?: unknown; readonly code?: unknown; readonly detail?: unknown }
        const errorText = typeof record.error === 'string' ? record.error.trim() : ''
        const codeText = typeof record.code === 'string' ? record.code.trim() : ''
        const detailText = typeof record.detail === 'string' ? record.detail.trim() : ''
        if (errorText !== '' && detailText !== '' && !errorText.includes(detailText)) {
          return `${errorText} (${detailText})`
        }
        if (errorText !== '') return errorText
        if (codeText !== '' && detailText !== '') return `${codeText}: ${detailText}`
        if (detailText !== '') return detailText
        if (codeText !== '') return codeText
      }
    } catch (_notJson) {
      // Non-JSON response body is reported as plain text below.
    }
    return raw.slice(0, 500)
  } catch (_readFailed) {
    // Unreadable error body leaves the HTTP status diagnostic intact.
    return ''
  }
}

const RECOVERABLE_CDP_PATTERNS: readonly RegExp[] = [
  /CDP HTTP (?:502|503)\b/u,
  /Browser CDP socket closed|Unexpected server response: 50[23]/iu,
  /ECONNREFUSED|ECONNRESET|EPIPE|socket hang up|lost its connection/iu,
  /WebSocket is not open|Target closed|Session closed|fetch failed/iu,
]

function isRecoverableCdpError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  if (
    /BROWSER_ENV_(?:NOT_BOUND|UNSUPPORTED|POLICY|CLOSED|OWNER)/u.test(message)
    || /CDP HTTP (?:401|403|404)\b/u.test(message)
    || /Element not found|timed out|no answer within|aborted/iu.test(message)
  ) {
    return false
  }
  return RECOVERABLE_CDP_PATTERNS.some(pattern => pattern.test(message))
}

async function fetchVersionWsUrl(endpoint: BrowserEndpoint, signal: AbortSignal): Promise<{
  readonly wsUrl: string
  readonly headers: Record<string, string>
}> {
  const base = endpoint.endpoint.replace(/\/+$/u, '')
  const headers: Record<string, string> = endpoint.bearerSecret === undefined
    ? {}
    : { authorization: `Bearer ${endpoint.bearerSecret}` }
  if (endpoint.wsEndpoint !== undefined) return { wsUrl: endpoint.wsEndpoint, headers }
  const response = await fetch(`${base}/json/version`, { headers, signal, redirect: 'error' })
  if (!response.ok) {
    const detail = await readHttpErrorDetail(response)
    throw new Error(detail === ''
      ? `CDP HTTP ${response.status} for browser discovery`
      : `CDP HTTP ${response.status} for browser discovery: ${detail}`)
  }
  const body = await response.json() as { readonly webSocketDebuggerUrl?: unknown }
  if (typeof body.webSocketDebuggerUrl !== 'string' || body.webSocketDebuggerUrl === '') {
    throw new Error('Browser CDP endpoint did not return webSocketDebuggerUrl.')
  }
  const socket = URL.parse(body.webSocketDebuggerUrl)
  if (socket?.protocol !== 'ws:' || socket.host !== new URL(base).host || socket.username || socket.password) {
    throw new Error('Browser discovery returned an untrusted socket address.')
  }
  return { wsUrl: body.webSocketDebuggerUrl, headers }
}

async function openBrowserCdpSocket(endpoint: BrowserEndpoint, signal: AbortSignal): Promise<WebSocket> {
  const { wsUrl, headers } = await fetchVersionWsUrl(endpoint, signal)
  signal.throwIfAborted()
  const ws = new WebSocket(wsUrl, { headers, perMessageDeflate: false, handshakeTimeout: CDP_TIMEOUT_MS })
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
  signal.throwIfAborted()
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
        if (msg.error !== undefined) {
          const failure = method === 'Input.insertText'
            ? 'Browser input failed. Check whether the page needs human sign-in before trying again.'
            : msg.error.message ?? `CDP ${method} failed.`
          reject(new Error(failure))
        } else if (msg.result?.['exceptionDetails'] !== undefined) {
          reject(new Error('Browser script failed. Check the selector and page state.'))
        } else resolve(msg.result ?? {})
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

/** The tab each Agent worked in last. The browser lists tabs in no fixed order, and a live view can open its own. */
const workingTabs = new WeakMap<Agent, string>()

/** Attach to the Agent's tab, or to the tab its last link opened. */
async function attachPage(browserCall: CdpCallFn, agent: Agent): Promise<string> {
  const targetsResult = await browserCall('Target.getTargets')
  const targetInfos = Array.isArray(targetsResult['targetInfos'])
    ? targetsResult['targetInfos'] as readonly {
      readonly targetId?: unknown
      readonly type?: unknown
      readonly url?: unknown
      readonly openerId?: unknown
    }[]
    : []
  const tabs = targetInfos.flatMap(({ targetId: id, type, url, openerId }) =>
    type === 'page' && typeof id === 'string' && id !== '' ? [{ id, url, openerId }] : [])
  let targetId = workingTabs.get(agent)
  if (!tabs.some(tab => tab.id === targetId)) targetId = (tabs.find(tab => tab.url !== 'about:blank') ?? tabs[0])?.id
  // Each round follows one opened tab, so tabs that opened further tabs end at the newest one.
  for (const _round of tabs) targetId = tabs.find(tab => tab.openerId === targetId)?.id ?? targetId
  if (targetId === undefined) {
    const created = await browserCall('Target.createTarget', { url: 'about:blank' })
    if (typeof created['targetId'] === 'string' && created['targetId'] !== '') {
      targetId = created['targetId']
    }
  }
  if (targetId === undefined) throw new Error('No attachable browser page target found.')
  workingTabs.set(agent, targetId)
  const attached = await browserCall('Target.attachToTarget', { targetId, flatten: true })
  const sessionId = typeof attached['sessionId'] === 'string' ? attached['sessionId'] : undefined
  if (sessionId === undefined || sessionId === '') {
    throw new Error('Failed to attach CDP session to browser page target.')
  }
  return sessionId
}

type PageCall = (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>

type PageAction = { url: string } | { selector: string }

async function clickElement(call: PageCall, selector: string): Promise<boolean> {
  const clicked = await call('Runtime.evaluate', {
    expression: `(() => {
      const el = document.querySelector(${JSON.stringify(selector)})
      if (!el || el.matches(':disabled') || typeof el.click !== 'function') return false
      let navigation
      const requested = event => { navigation = event }
      window.navigation?.addEventListener('navigate', requested)
      try {
        el.click()
      } finally {
        window.navigation?.removeEventListener('navigate', requested)
      }
      return navigation && !navigation.defaultPrevented && !navigation.destination.sameDocument
        ? 'navigating' : true
    })()`,
    returnByValue: true,
  })
  const status = asArgsRecord(clicked['result'])['value']
  if (status === 'navigating') return true
  if (status !== true) throw new Error('Element not found or disabled.')
  return false
}

// A navigation may commit either before or after the initiating command returns.
async function applyPageAction(ws: WebSocket, signal: AbortSignal, call: PageCall, action: PageAction): Promise<void> {
  const events = on(ws, 'message', { signal: AbortSignal.any([signal, AbortSignal.timeout(CDP_TIMEOUT_MS)]), close: ['close'] })
  try {
    let loader: unknown
    if ('url' in action) {
      const result = await call('Page.navigate', { url: action.url })
      if (result['errorText'] || result['isDownload']) throw new Error('Browser navigation failed to open a document.')
      loader = result['loaderId']
      if (loader === undefined) return
    } else if (!await clickElement(call, action.selector)) {
      return
    }
    for await (const [data] of events) {
      const event = JSON.parse(frameToString(data as RawData)) as {
        method?: string
        params?: { frame?: { loaderId?: string; parentId?: string } }
      }
      const frame = event.params?.frame
      if (event.method === 'Page.frameNavigated' && frame && !frame.parentId && (loader === undefined || frame.loaderId === loader)) return
    }
    throw new Error('The browser closed before navigation completed.')
  } finally {
    await events.return?.()
  }
}

async function withPageCdp<R>(
  service: BrowserEnvironmentService,
  agent: Agent,
  signal: AbortSignal,
  fn: (
    pageCall: PageCall,
    act: (action: PageAction) => Promise<void>,
    requestSignIn: () => Promise<void>,
    nativeSignIn: boolean,
  ) => Promise<R>,
  handoff?: PageSignIn,
): Promise<R> {
  return await service.run(agent, signal, async (endpoint, runSignal) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let ws: WebSocket | undefined
      let dispatched = false
      try {
        ws = await openBrowserCdpSocket(endpoint, runSignal)
        let nextId = 1
        const activeWs = ws
        const browserCall: CdpCallFn = async (method, params = {}, sessionId) => {
          endpoint.assertControl?.()
          const result = await sendCdpRequest(activeWs, nextId++, method, params, sessionId, runSignal)
          endpoint.assertControl?.()
          return result
        }
        const sessionId = endpoint.wsEndpoint === undefined ? await attachPage(browserCall, agent) : undefined
        const pageCall = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> =>
          browserCall(method, params, sessionId)
        await pageCall('Page.enable')
        await pageCall('Runtime.enable')
        dispatched = true
        return await fn(pageCall, action => applyPageAction(activeWs, runSignal, pageCall, action), async () => {
          if (endpoint.requestSignIn !== undefined) await endpoint.requestSignIn(runSignal)
          else handoff?.start()
        }, endpoint.requestSignIn !== undefined)
      } catch (error) {
        if (!dispatched && attempt === 0 && !runSignal.aborted && isRecoverableCdpError(error)) {
          await endpoint.recover?.()
          continue
        }
        throw error
      } finally {
        ws?.close()
      }
    }
    /* v8 ignore next -- loop returns or throws within two attempts */
    throw new Error('Browser CDP operation failed after recovery retry.')
  })
}

async function readPageSummary(
  pageCall: PageCall,
): Promise<string> {
  const evalResult = await pageCall('Runtime.evaluate', {
    expression: `(async () => {
      if (document.readyState === 'loading') await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }))
      return JSON.stringify({ url: location.origin === 'null' ? location.protocol : location.origin + location.pathname, title: document.title, text: (document.body?.innerText || "").slice(0, 10000) })
    })()`,
    awaitPromise: true,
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

async function showsPasswordField(pageCall: PageCall): Promise<boolean> {
  const found = await pageCall('Runtime.evaluate', {
    expression: 'Array.from(document.querySelectorAll("input[type=password]")).some(el => el.getClientRects().length > 0)',
    returnByValue: true,
  })
  return asArgsRecord(found['result'])['value'] === true
}

const SPECIAL_KEY_MAP: Readonly<Record<string, {
  readonly key: string
  readonly code: string
  readonly keyCode: number
  readonly text?: string
}>> = {
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
}

function resolveKeySpec(rawKey: string): { readonly key: string; readonly code: string; readonly keyCode: number; readonly text?: string } {
  const mapped = SPECIAL_KEY_MAP[rawKey.trim().toLowerCase()]
  if (mapped !== undefined) return mapped
  const key = rawKey.trim()
  if (key.length === 1) {
    const code = /[a-z]/iu.test(key) ? `Key${key.toUpperCase()}` : /[0-9]/u.test(key) ? `Digit${key}` : key
    return { key, code, keyCode: key.toUpperCase().charCodeAt(0), text: key }
  }
  return { key, code: key, keyCode: 0 }
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * Publish where one element of the Agent's page is, so a live view can mark what the Agent or the person acts on next.
 * A browser that cannot answer publishes nothing.
 * @param ctx - Host Cordis context.
 * @param service - live browser environment service.
 * @param agent - owner of the page.
 * @param selector - CSS selector of the element.
 */
async function markElement(ctx: Context, service: BrowserEnvironmentService, agent: Agent, selector: string): Promise<void> {
  const bus = ctx.root as Context & { emit(name: string, payload: unknown): void }
  try {
    const value = await withPageCdp(service, agent, AbortSignal.timeout(CDP_TIMEOUT_MS), async (pageCall) => {
      const found = await pageCall('Runtime.evaluate', {
        expression: `(() => {
          const box = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect()
          return box && box.width > 0 && box.height > 0
            ? [box.x, box.y, box.width, box.height, innerWidth, innerHeight] : null
        })()`,
        returnByValue: true,
      })
      return asArgsRecord(found['result'])['value']
    })
    // The page's own scripts can replace the functions that produced the value.
    if (!Array.isArray(value) || !value.every(Number.isFinite)) return
    const [x, y, width, height, viewportWidth, viewportHeight] = value as [number, number, number, number, number, number]
    bus.emit('cua/activity', {
      sessionId: agent.id,
      method: 'hover',
      x: x + width / 2,
      y: y + height / 2,
      targetBounds: { x, y, width, height },
      viewportWidth,
      viewportHeight,
      retain: true,
      at: Date.now(),
    })
  } catch (error) {
    // The mark only illustrates a pending step; the tool call itself reports a browser failure to the Agent.
    ctx.logger.debug('The browser target could not be located.', { error })
  }
}

/**
 * Mark the target of each pending `browser_click` or `browser_type` while the call waits for approval.
 * @param ctx - Host Cordis context.
 * @param service - live browser environment service.
 */
export function markBrowserTargets(ctx: Context, service: BrowserEnvironmentService): void {
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'tool/call' || (event.data.name !== 'browser_click' && event.data.name !== 'browser_type')) return
    const agent = ctx.agents.get(session.id)
    const selector = selectorOf(event.data.arguments)
    if (agent !== undefined && selector !== '') void markElement(ctx, service, agent, selector)
  })
}

function selectorOf(raw: string): string {
  try {
    return stringField(asArgsRecord(JSON.parse(raw)), 'selector').trim()
  } catch (error: unknown) {
    // Malformed model arguments: the tool call itself reports them.
    void error
    return ''
  }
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
          const parsed = URL.parse(url)
          if (!parsed || parsed.username || parsed.password) throw new Error('Use a valid browser URL without credentials.')
          const agent = requireAgent(context)
          const handoff = pageSignIn(ctx, agent)
          const page = await withPageCdp(service, agent, context.signal, async (pageCall, act, _requestSignIn, nativeSignIn) => {
            await act({ url })
            return {
              summary: await readPageSummary(pageCall),
              signIn: handoff !== undefined && !nativeSignIn && await showsPasswordField(pageCall),
            }
          })
          if (handoff === undefined || !page.signIn) return { summary: page.summary }
          await markElement(ctx, service, agent, 'input[type=password]')
          // The handoff waits outside the browser operation, which holds the input lease the person needs.
          handoff.start()
          await handoff.returned(context.signal)
          const after = await withPageCdp(service, agent, context.signal, pageCall => readPageSummary(pageCall))
          return { summary: `The page asked for a sign-in. The user was asked to sign in and has returned control.\n\n${after}` }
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
          const summary = await withPageCdp(service, requireAgent(context), context.signal, async (pageCall, act) => {
            await act({ selector })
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
          const text = record['text']
          if (typeof text !== 'string') throw new Error('text must be a string.')
          const agent = requireAgent(context)
          const summary = await withPageCdp(service, agent, context.signal, async (pageCall, _act, requestSignIn) => {
            const focused = await pageCall('Runtime.evaluate', {
              expression: `(() => {
                const el = document.querySelector(${JSON.stringify(selector)})
                if (!el || !el.matches('input, textarea') || el.matches(':disabled') || el.readOnly) return false
                if (el.type === 'password' || /password|one-time-code|cc-/i.test(el.autocomplete)) return 'sensitive'
                if (!['text', 'textarea', 'email', 'tel', 'url', 'search', 'number'].includes(el.type)) return false
                el.focus()
                if (document.activeElement !== el) return false
                el.select()
                return document.activeElement === el
              })()`,
              returnByValue: true,
            })
            const status = asArgsRecord(focused['result'])['value']
            if (status === 'sensitive') {
              await requestSignIn()
              throw new Error('Wait for the user to complete this sensitive field in the browser.')
            }
            if (status !== true) throw new Error('Element not found or not editable.')
            await pageCall('Input.insertText', { text })
            return await readPageSummary(pageCall)
          }, pageSignIn(ctx, agent))
          return { summary }
        },
      },
    },
    {
      effect: 'write',
      tool: {
        name: 'browser_scroll',
        description: 'Scroll the Agent supervised browser page or a scrollable container using real mouse-wheel input, or scroll an element into view.',
        parameters: {
          type: 'object',
          properties: {
            direction: {
              type: 'string',
              enum: ['down', 'up', 'left', 'right'],
              description: 'Scroll direction when deltaX/deltaY are omitted (defaults to "down").',
            },
            amount: {
              type: 'number',
              description: 'Scroll distance in pixels when deltaX/deltaY are omitted (defaults to 600).',
            },
            deltaX: {
              type: 'number',
              description: 'Explicit horizontal wheel delta in pixels (positive scrolls right).',
            },
            deltaY: {
              type: 'number',
              description: 'Explicit vertical wheel delta in pixels (positive scrolls down).',
            },
            selector: {
              type: 'string',
              description: 'Optional CSS selector of a scrollable container or target element.',
            },
            scrollIntoView: {
              type: 'boolean',
              description: 'When true with selector, scrolls that element into the viewport center instead of wheeling.',
            },
          },
          additionalProperties: false,
        },
        output: BROWSER_TOOL_OUTPUT,
        async execute(args, context) {
          const record = asArgsRecord(args)
          const direction = typeof record['direction'] === 'string' ? record['direction'] : 'down'
          const amount = finiteNumber(record['amount']) ?? 600
          const explicitX = finiteNumber(record['deltaX'])
          const explicitY = finiteNumber(record['deltaY'])
          const selector = stringField(record, 'selector').trim()
          const scrollIntoView = record['scrollIntoView'] === true
          let deltaX = 0
          let deltaY = 0
          if (explicitX !== undefined || explicitY !== undefined) {
            deltaX = explicitX ?? 0
            deltaY = explicitY ?? 0
          } else {
            switch (direction) {
              case 'up': deltaY = -Math.abs(amount); break
              case 'left': deltaX = -Math.abs(amount); break
              case 'right': deltaX = Math.abs(amount); break
              default: deltaY = Math.abs(amount); break
            }
          }
          const summary = await withPageCdp(service, requireAgent(context), context.signal, async (pageCall) => {
            if (selector !== '' && scrollIntoView) {
              const scrolled = await pageCall('Runtime.evaluate', {
                expression: `(() => {
                  const el = document.querySelector(${JSON.stringify(selector)})
                  if (!el || typeof el.scrollIntoView !== 'function') return false
                  el.scrollIntoView({ block: 'center', inline: 'nearest' })
                  return true
                })()`,
                returnByValue: true,
              })
              if (asArgsRecord(scrolled['result'])['value'] !== true) {
                throw new Error('Element not found for scrollIntoView.')
              }
            } else {
              const pointEval = await pageCall('Runtime.evaluate', {
                expression: selector !== ''
                  ? `(() => {
                    const el = document.querySelector(${JSON.stringify(selector)})
                    if (!el) return null
                    const rect = el.getBoundingClientRect()
                    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }
                  })()`
                  : '({ x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight / 2) })',
                returnByValue: true,
              })
              const pt = asArgsRecord(asArgsRecord(pointEval['result'])['value'])
              const x = finiteNumber(pt['x'])
              const y = finiteNumber(pt['y'])
              if (x === undefined || y === undefined) {
                throw new Error(selector !== '' ? 'Scroll target element not found.' : 'Viewport coordinates unavailable.')
              }
              await pageCall('Input.dispatchMouseEvent', {
                type: 'mouseWheel',
                x,
                y,
                deltaX,
                deltaY,
              })
            }
            const metricsEval = await pageCall('Runtime.evaluate', {
              expression: '({ scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY), clientHeight: document.documentElement.clientHeight, scrollHeight: document.documentElement.scrollHeight })',
              returnByValue: true,
            })
            const metrics = asArgsRecord(asArgsRecord(metricsEval['result'])['value'])
            const scrollX = finiteNumber(metrics['scrollX']) ?? 0
            const scrollY = finiteNumber(metrics['scrollY']) ?? 0
            const clientHeight = finiteNumber(metrics['clientHeight']) ?? 0
            const scrollHeight = finiteNumber(metrics['scrollHeight']) ?? 0
            const pageSummary = await readPageSummary(pageCall)
            return `Scroll position: scrollX=${scrollX}, scrollY=${scrollY}, clientHeight=${clientHeight}, scrollHeight=${scrollHeight}\n\n${pageSummary}`
          })
          return { summary }
        },
      },
    },
    {
      effect: 'write',
      tool: {
        name: 'browser_press_key',
        description: 'Press a keyboard key (such as PageDown, PageUp, ArrowDown, Enter, Escape, Tab) in the Agent supervised browser.',
        parameters: {
          type: 'object',
          properties: {
            key: { type: 'string', description: 'Key name to press (for example "PageDown", "Enter", "Escape", "ArrowDown").' },
          },
          required: ['key'],
          additionalProperties: false,
        },
        output: BROWSER_TOOL_OUTPUT,
        async execute(args, context) {
          const rawKey = stringField(asArgsRecord(args), 'key').trim()
          if (rawKey === '') throw new Error('key must be a non-empty string')
          const spec = resolveKeySpec(rawKey)
          const summary = await withPageCdp(service, requireAgent(context), context.signal, async (pageCall) => {
            await pageCall('Input.dispatchKeyEvent', {
              type: spec.text !== undefined ? 'keyDown' : 'rawKeyDown',
              key: spec.key,
              code: spec.code,
              windowsVirtualKeyCode: spec.keyCode,
              nativeVirtualKeyCode: spec.keyCode,
              ...(spec.text === undefined ? {} : { text: spec.text, unmodifiedText: spec.text }),
            })
            await pageCall('Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: spec.key,
              code: spec.code,
              windowsVirtualKeyCode: spec.keyCode,
              nativeVirtualKeyCode: spec.keyCode,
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
