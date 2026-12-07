/** Session events, Remote request values, and projection state of the MCP Apps host. */

import type {} from '@moonweaveai/cantilune-typert-protocol'
import type { FileAttachmentRef } from '@moonweaveai/cantilune-attachment'
import type { ToolCallId } from '@moonweaveai/cantilune-llm/brand'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'

/** Content type that marks an MCP resource as an MCP Apps HTML document. */
export type McpAppMimeType = 'text/html;profile=mcp-app'

/** Why the host refused an app-initiated tool call. */
export type McpAppRefusalCode =
  /** The Session no longer resolves to a live Agent. */
  | 'session-unavailable'
  /** No app was recorded for the named Tool call. */
  | 'unknown-app'
  /** The Session's Agent has no visible tool of that name. */
  | 'tool-unavailable'
  /** The tool belongs to a different MCP server than the app. */
  | 'foreign-server'
  /** The request fields do not match the wire values. */
  | 'malformed-request'
  /** The call result exceeded the configured result bound. */
  | 'result-too-large'
  /** The call arguments exceeded the configured byte bound. */
  | 'arguments-too-large'
  /** The app already has the configured number of calls in flight. */
  | 'too-many-calls'
  /** The app exceeded the configured number of calls in the current window. */
  | 'rate-limited'
  /** No approval service is mounted and the deployment did not opt out of approvals. */
  | 'approval-unavailable'

/**
 * Final state of one app-initiated tool call: `ok` and `error` follow the tool result, `refused` means
 * the host ran nothing, and `withheld` means the tool ran but its result was not returned to the app.
 */
export type McpAppCallOutcome = 'ok' | 'error' | 'refused' | 'withheld'

/** Durable record of one UI resource received from an MCP tool result. */
export interface McpAppResourceRecord {
  /** Turn that was open when the result arrived. */
  turn: number
  /** Tool call whose result carried the resource. */
  callId: ToolCallId
  /** Configured MCP server name that supplied the resource. */
  server: string
  /** Resource URI with the `ui://` scheme. */
  uri: string
  /** Stored HTML document bytes. */
  attachment: FileAttachmentRef
}

/** Durable audit record of one app-initiated tool call. */
export interface McpAppCallRecord {
  /** Turn that was open when the call arrived. */
  turn: number
  /** Tool call that supplied the app. */
  resourceCallId: ToolCallId
  /** Identity of the forwarded tool call. */
  callId: ToolCallId
  /** Tool name the app requested. */
  tool: string
  /** Settlement of the call. */
  outcome: McpAppCallOutcome
  /** Reason; present when `outcome` is `refused` or `withheld`. */
  code?: McpAppRefusalCode
  /**
   * Number of further refusals with the same app and `code` that arrived after the previous record and before the
   * coalescing window closed; present only on the summary record the window appends.
   */
  suppressed?: number
}

declare module '@moonweaveai/cantilune-session/types' {
  interface SessionEventMap {
    /** An MCP tool result carried an MCP Apps HTML resource, stored as a durable attachment. */
    'mcp-apps/resource': McpAppResourceRecord
    /** An app asked the host to run a tool; the record names the outcome and never carries arguments or results. */
    'mcp-apps/call': McpAppCallRecord
  }
}

/** Plain JSON state of the `mcpApps` Session projection. */
export interface McpAppsProjectionState {
  /** Received resources in log order. */
  resources: McpAppResourceRecord[]
}

declare module '@moonweaveai/cantilune-session-projection/types' {
  interface SessionProjectionStateMap {
    /** UI resources received in this Session, for Remote reads. */
    mcpApps: McpAppsProjectionState
  }
}

/** Request for the HTML document of one recorded app. */
export interface McpAppResourceRequest {
  /** Session that recorded the app. */
  sessionId: SessionId
  /** Tool call whose result carried the app. */
  callId: ToolCallId
  /** Resource URI recorded for that call. */
  uri: string
}

/** Frame height bounds the Client applies to an app, in CSS pixels. */
export interface McpAppFrameBounds {
  /** Smallest height the app may request. */
  minHeight: number
  /** Height before the app reports its own. */
  initialHeight: number
  /** Largest height the app may request. */
  maxHeight: number
}

/** HTML document of one recorded app, with the presentation settings the Host applies to it. */
export interface McpAppResourceView {
  /** MCP server that supplied the app. */
  server: string
  /** Complete UTF-8 HTML document. */
  html: string
  /** Frame height bounds from the Host configuration. */
  frame: McpAppFrameBounds
  /** Host package version reported to the app as `hostInfo.version`. */
  hostVersion: string
}

/** Request to run one tool for an app. */
export interface McpAppCallRequest {
  /** Session that recorded the app. */
  sessionId: SessionId
  /** Tool call whose result carried the app. */
  callId: ToolCallId
  /** Resource URI of the calling app. */
  uri: string
  /** Wire name of the tool, as the Session's Agent sees it. */
  name: string
  /** JSON arguments for the tool. */
  arguments: Record<string, JsonValue>
}

/** MCP `CallToolResult` fields returned to an app. */
export interface McpAppCallToolResult {
  /** MCP content blocks. */
  content: JsonValue[]
  /** Structured result, when the tool produced one. */
  structuredContent?: JsonValue
  /** Whether the tool reported a failure. */
  isError: boolean
}

/** Typed result of an app-initiated tool call. */
export type McpAppCallResult =
  | { ok: true; result: McpAppCallToolResult }
  | { ok: false; code: McpAppRefusalCode; message: string }

declare module '@moonweaveai/cantilune-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The app or its stored document could not be read; the message omits storage details. */
    'mcpApps/unavailable': Record<string, never>
  }
}
