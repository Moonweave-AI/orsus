/** Session events, Remote request values, and projection state of the MCP Apps host. */

import type {} from '@moonweaveai/dsh-typert-protocol'
import type { FileAttachmentRef } from '@moonweaveai/dsh-attachment'
import type { ToolCallId } from '@moonweaveai/dsh-llm/brand'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type { JsonValue } from '@moonweaveai/dsh-util-values'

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
}

declare module '@moonweaveai/dsh-session/types' {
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

declare module '@moonweaveai/dsh-session-projection/types' {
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

/** HTML document of one recorded app. */
export interface McpAppResourceView {
  /** MCP server that supplied the app. */
  server: string
  /** Complete UTF-8 HTML document. */
  html: string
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

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The app or its stored document could not be read; the message omits storage details. */
    'mcpApps/unavailable': Record<string, never>
  }
}
