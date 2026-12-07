/**
 * Host side of the MCP Apps message channel: JSON-RPC 2.0 over `postMessage` between the chat and one
 * sandboxed app iframe. The bridge answers only the messages it implements and drops every other input.
 */

import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type { McpAppCallResult } from '../types.ts'

/** MCP Apps specification revision the bridge speaks. */
export const MCP_APPS_PROTOCOL_VERSION = '2026-01-26'

/** JSON-RPC error codes the bridge answers with. */
export const RPC_ERROR = {
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  /** The host refused or could not run the requested tool. */
  toolRefused: -32000,
} as const

/** Everything the bridge needs from its owner. */
export interface BridgeOptions {
  /** Window that receives the app's messages; the chat page. */
  readonly listener: Window
  /**
   * Window of the app iframe, read on every message because the iframe document replaces it on load.
   * @returns the iframe's current content window, or null or undefined while detached.
   */
  readonly frame: () => Window | null | undefined
  /** Host identity reported to the app. */
  readonly hostInfo: { readonly name: string; readonly version: string }
  /**
   * Run one tool for the app.
   * @param name - tool name the app requested.
   * @param args - JSON arguments from the app.
   * @param signal - aborted when the bridge is disposed.
   * @returns the typed host outcome.
   */
  readonly callTool: (name: string, args: Record<string, JsonValue>, signal: AbortSignal) => Promise<McpAppCallResult>
  /**
   * Called once the app finished its handshake.
   * @returns the result of the originating tool call to deliver, as MCP `content` blocks.
   */
  readonly toolResult: () => JsonValue[]
  /**
   * Called when the app reports its content height.
   * @param height - requested height in CSS pixels.
   */
  readonly resize: (height: number) => void
}

type Json = { [key: string]: JsonValue }

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Owns one app iframe's message channel and the tool calls it has in flight. */
export class AppBridge {
  private readonly lifetime = new AbortController()
  private initialized = false
  private readonly onMessage = (event: MessageEvent): void => { this.receive(event) }

  /**
   * Start listening.
   * @param options - owner callbacks and windows.
   */
  constructor(private readonly options: BridgeOptions) {
    options.listener.addEventListener('message', this.onMessage)
  }

  /**
   * Stop listening, cancel in-flight tool calls, and tell the app it is going away. The handshake state is cleared,
   * so a disposed bridge never serves a document that replays `ui/notifications/initialized`; a new frame needs a new bridge.
   */
  dispose(): void {
    if (this.lifetime.signal.aborted) return
    this.initialized = false
    this.options.listener.removeEventListener('message', this.onMessage)
    this.lifetime.abort()
    this.post({ jsonrpc: '2.0', method: 'ui/notifications/teardown', params: {} })
  }

  private post(message: Json): void {
    // The sandboxed document has an opaque origin, so only a wildcard target reaches it; the window object is the address.
    this.options.frame()?.postMessage(message, '*')
  }

  private receive(event: MessageEvent): void {
    const frame = this.options.frame()
    if (frame === null || event.source !== frame || event.origin !== 'null') return
    const message: unknown = event.data
    if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return
    const { id } = message
    if (id === undefined) {
      this.notification(message.method, message.params)
      return
    }
    if (typeof id !== 'string' && typeof id !== 'number') return
    void this.request(id, message.method, message.params)
  }

  private notification(method: string, params: unknown): void {
    if (method === 'ui/notifications/initialized') {
      if (this.initialized) return
      this.initialized = true
      this.post({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: this.options.toolResult(), isError: false } })
      return
    }
    if (method === 'ui/notifications/size-changed' && isObject(params)
      && typeof params.height === 'number' && Number.isFinite(params.height) && params.height >= 0) {
      this.options.resize(params.height)
    }
  }

  private reply(id: string | number, result: JsonValue): void {
    this.post({ jsonrpc: '2.0', id, result })
  }

  private fail(id: string | number, code: number, message: string): void {
    this.post({ jsonrpc: '2.0', id, error: { code, message } })
  }

  private async request(id: string | number, method: string, params: unknown): Promise<void> {
    switch (method) {
      case 'ping':
        this.reply(id, {})
        return
      case 'ui/initialize':
        this.reply(id, {
          protocolVersion: MCP_APPS_PROTOCOL_VERSION,
          hostInfo: { ...this.options.hostInfo },
          hostCapabilities: { serverTools: {} },
          hostContext: { displayMode: 'inline', platform: 'web' },
        })
        return
      case 'tools/call':
        await this.callTool(id, params)
        return
      default:
        this.fail(id, RPC_ERROR.methodNotFound, `Method ${method} is not supported by this host`)
    }
  }

  private async callTool(id: string | number, params: unknown): Promise<void> {
    if (!this.initialized) {
      this.fail(id, RPC_ERROR.invalidRequest, 'The app must finish ui/initialize before calling tools')
      return
    }
    if (!isObject(params) || typeof params.name !== 'string' || params.name.length === 0
      || (params.arguments !== undefined && !isObject(params.arguments))) {
      this.fail(id, RPC_ERROR.invalidParams, 'tools/call requires a tool name and an optional arguments object')
      return
    }
    try {
      const outcome = await this.options.callTool(params.name, params.arguments ?? {}, this.lifetime.signal)
      if (this.lifetime.signal.aborted) return
      if (outcome.ok) this.reply(id, { ...outcome.result })
      else this.fail(id, RPC_ERROR.toolRefused, outcome.message)
    } catch (_error) {
      if (!this.lifetime.signal.aborted) this.fail(id, RPC_ERROR.internal, 'The host could not run the tool')
    }
  }
}
