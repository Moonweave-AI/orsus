/**
 * Standard Model Context Protocol (MCP) JSON-RPC 2.0 server exposing CUA 2.0 operations,
 * deterministic skill compilation/replay, and L0 -> L1 -> L2 router telemetry over in-process
 * dispatch or newline-delimited stdio.
 * @module @moonweaveai/orsus-cua/mcp-server
 */

import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { cuaToolParameters, Request } from './protocol.ts'
import type { DeterministicActionRouter, RouterTelemetry } from './router.ts'
import type { CompiledCuaSkill, SkillReplayResult } from './skill-compiler.ts'

/** Supported MCP protocol revision announced during `initialize`. */
export const CUA_MCP_PROTOCOL_VERSION = '2024-11-05'

/** JSON-RPC 2.0 request envelope accepted by {@link CuaMcpServer.handleRequest}. */
export interface McpJsonRpcRequest {
  /** Must equal `'2.0'` for standard JSON-RPC 2.0 calls. */
  readonly jsonrpc: '2.0'
  /** Optional request correlation identifier; notifications omit `id`. */
  readonly id?: string | number | null | undefined
  /** MCP method name (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`). */
  readonly method: string
  /** Optional method parameter object. */
  readonly params?: Record<string, unknown> | undefined
}

/** JSON-RPC 2.0 response envelope returned by {@link CuaMcpServer.handleRequest}. */
export interface McpJsonRpcResponse {
  /** Protocol marker. */
  readonly jsonrpc: '2.0'
  /** Correlation identifier copied from the request. */
  readonly id: string | number | null
  /** Result object on success. */
  readonly result?: JsonValue | undefined
  /** Structured error object on failure. */
  readonly error?: {
    readonly code: number
    readonly message: string
    readonly data?: JsonValue | undefined
  } | undefined
}

/** MCP tool descriptor returned by `tools/list`. */
export interface CuaMcpToolDefinition {
  /** Unique tool identifier. */
  readonly name: string
  /** Concise description shown to MCP clients. */
  readonly description: string
  /** JSON Schema for the tool's arguments object. */
  readonly inputSchema: Record<string, JsonValue>
}

/** MCP tool content item returned inside `tools/call` results. */
export type CuaMcpContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly data: string; readonly mimeType: string }

/** Result returned by {@link CuaMcpServer.callTool}. */
export interface CuaMcpToolCallResult {
  /** Rendered MCP content blocks. */
  readonly content: readonly CuaMcpContentBlock[]
  /** Structured JSON value mirroring the tool outcome. */
  readonly structuredContent?: JsonValue | undefined
  /** Whether tool execution failed. */
  readonly isError?: boolean | undefined
}

/** Input payload for compiling a recorded GUI trace into a deterministic skill via MCP. */
export interface CuaMcpCompileSkillInput {
  /** Optional trace identifier; omitted compiles the active or latest recorded trace. */
  readonly traceId?: string | undefined
  /** Optional kebab-case skill name override. */
  readonly skillName?: string | undefined
  /** Optional skill description override. */
  readonly description?: string | undefined
  /** Maximum retries per step on assertion drift. */
  readonly maxRetries?: number | undefined
  /** Optional persistence directory override. */
  readonly persistDir?: string | undefined
}

/** Input payload for replaying a compiled deterministic skill via MCP. */
export interface CuaMcpReplaySkillInput {
  /** Compiled skill name. */
  readonly skillName: string
  /** Optional parameter overrides keyed by declared parameter name. */
  readonly params?: Readonly<Record<string, string>> | undefined
  /** Optional target application handle for live observation and dispatch. */
  readonly appHandle?: string | undefined
}

/** Runtime collaborators supplied to {@link createCuaMcpServer}. */
export interface CuaMcpServerDeps {
  /** Server display name advertised during `initialize`; defaults to `'orsus-cua'`. */
  readonly serverName?: string | undefined
  /** Server version advertised during `initialize`; defaults to `'2.0.0'`. */
  readonly serverVersion?: string | undefined
  /**
   * Execute a validated CUA operation (`getApp`, `getState`, `click`, `setValue`, `screenshot`, ...).
   * @param args - validated `{ method, params }` operation payload.
   * @param signal - optional cancellation signal.
   * @returns operation JSON result.
   */
  executeCua(args: Record<string, unknown>, signal?: AbortSignal): Promise<JsonValue>
  /**
   * Optional deterministic skill compiler callback backing `cua_compile_skill`.
   * @param input - compilation options.
   * @param signal - optional cancellation signal.
   * @returns compiled skill metadata and persistence details.
   */
  compileSkill?(
    input: CuaMcpCompileSkillInput,
    signal?: AbortSignal,
  ): Promise<{
    readonly skill: CompiledCuaSkill
    readonly registeredInCatalog?: boolean | undefined
    readonly persistedSkillPath?: string | undefined
  }>
  /**
   * Optional zero-token deterministic skill replay callback backing `cua_replay_skill`.
   * @param input - replay options and parameter bindings.
   * @param signal - optional cancellation signal.
   * @returns replay execution summary.
   */
  replaySkill?(input: CuaMcpReplaySkillInput, signal?: AbortSignal): Promise<SkillReplayResult>
  /** Optional router supplying live L0/L1/L2 telemetry for `cua_router_telemetry`. */
  readonly router?: DeterministicActionRouter | undefined
  /** Optional telemetry reader override when no router instance is directly attached. */
  readonly readTelemetry?: (() => RouterTelemetry) | undefined
}

/** In-process and stdio-capable MCP server exposing CUA 2.0 tools. */
export interface CuaMcpServer {
  /**
   * List all exposed MCP tool definitions.
   * @returns immutable array of MCP tool descriptors.
   */
  listTools(): readonly CuaMcpToolDefinition[]
  /**
   * Invoke a single exposed CUA MCP tool directly.
   * @param name - tool name (`cua`, `cua_compile_skill`, `cua_replay_skill`, `cua_router_telemetry`).
   * @param args - JSON object arguments for the tool.
   * @param signal - optional cancellation signal.
   * @returns MCP tool call result containing text/image blocks and structured content.
   */
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<CuaMcpToolCallResult>
  /**
   * Dispatch one JSON-RPC 2.0 MCP request envelope.
   * @param request - incoming JSON-RPC request.
   * @param signal - optional cancellation signal.
   * @returns JSON-RPC response, or `undefined` for notifications without an `id`.
   */
  handleRequest(request: McpJsonRpcRequest, signal?: AbortSignal): Promise<McpJsonRpcResponse | undefined>
}

const COMPILE_SKILL_SCHEMA: Record<string, JsonValue> = {
  type: 'object',
  properties: {
    traceId: { type: 'string', description: 'Optional recorded trace identifier; defaults to the latest trace.' },
    skillName: { type: 'string', description: 'Optional kebab-case skill name override.' },
    description: { type: 'string', description: 'Optional workflow description override.' },
    maxRetries: { type: 'integer', minimum: 0, maximum: 10, description: 'Maximum verify_and_retry attempts per step.' },
    persistDir: { type: 'string', description: 'Optional directory where SKILL.md and replay.ts are persisted.' },
  },
  additionalProperties: false,
}

const REPLAY_SKILL_SCHEMA: Record<string, JsonValue> = {
  type: 'object',
  properties: {
    skillName: { type: 'string', description: 'Compiled deterministic skill name.' },
    appHandle: { type: 'string', description: 'Optional active application handle for replay observation.' },
    params: {
      type: 'object',
      additionalProperties: { type: 'string' },
      description: 'Optional parameter values overriding recorded input defaults.',
    },
  },
  required: ['skillName'],
  additionalProperties: false,
}

const TELEMETRY_SCHEMA: Record<string, JsonValue> = {
  type: 'object',
  properties: {},
  additionalProperties: false,
}

function defaultTelemetry(): RouterTelemetry {
  return {
    l0Hits: 0,
    l1Hits: 0,
    l2Fallbacks: 0,
    totalActions: 0,
    avgLatencyMs: 0,
    zeroTokenRatio: 0,
    compiledSkillsCount: 0,
  }
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function asStringMap(value: unknown): Record<string, string> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') out[key] = entry
  }
  return out
}

function toJsonResult(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

/**
 * Create a standard MCP JSON-RPC 2.0 server exposing CUA 2.0 operations, deterministic skill compilation,
 * zero-token skill replay, and live L0 -> L1 -> L2 router telemetry.
 * @param deps - runtime CUA executor, optional skill compiler/replayer, and router telemetry source.
 * @returns configured {@link CuaMcpServer} instance.
 */
export function createCuaMcpServer(deps: CuaMcpServerDeps): CuaMcpServer {
  const serverName = deps.serverName ?? 'orsus-cua'
  const serverVersion = deps.serverVersion ?? '2.0.0'

  const tools: CuaMcpToolDefinition[] = [
    {
      name: 'cua',
      description: 'Execute a validated Computer Use (CUA 2.0) operation supporting compressed short-ID targets, A11y inspection, screenshots, non-acting annotate marks, and input actions. Declare intent ("send", "submit", "delete", "publish", "pay", or "none") whenever an input commits an action.',
      inputSchema: cuaToolParameters(),
    },
    ...(deps.compileSkill === undefined
      ? []
      : [{
        name: 'cua_compile_skill',
        description: 'Compile a recorded verified CUA GUI trajectory into a parameterized zero-token deterministic verify_and_retry skill.',
        inputSchema: COMPILE_SKILL_SCHEMA,
      }]),
    ...(deps.replaySkill === undefined
      ? []
      : [{
        name: 'cua_replay_skill',
        description: 'Replay a compiled deterministic CUA skill at 0 reasoning tokens with L0 -> L1 -> L2 fallback and post-step verification.',
        inputSchema: REPLAY_SKILL_SCHEMA,
      }]),
    {
      name: 'cua_router_telemetry',
      description: 'Read live CUA 2.0 deterministic-first router metrics (L0/L1/L2 hits, zeroTokenRatio, avgLatencyMs, compiledSkillsCount).',
      inputSchema: TELEMETRY_SCHEMA,
    },
  ]

  const callTool = async (
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<CuaMcpToolCallResult> => {
    try {
      if (name === 'cua') {
        const parsed = Request.parse(args)
        const value = await deps.executeCua(parsed, signal)
        if (
          parsed.method === 'screenshot'
          && typeof value === 'object'
          && value !== null
          && !Array.isArray(value)
          && typeof value.data === 'string'
          && typeof value.mimeType === 'string'
        ) {
          const { data, mimeType, ...metadata } = value
          return {
            content: [
              { type: 'text', text: JSON.stringify(metadata) },
              { type: 'image', data, mimeType },
            ],
            structuredContent: metadata,
          }
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(value) }],
          structuredContent: value,
        }
      }
      if (name === 'cua_compile_skill') {
        if (deps.compileSkill === undefined) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'cua_compile_skill is not configured on this MCP server' }],
          }
        }
        const rawRetries = typeof args.maxRetries === 'number' && Number.isInteger(args.maxRetries)
          ? args.maxRetries
          : undefined
        const compiled = await deps.compileSkill({
          traceId: asString(args.traceId),
          skillName: asString(args.skillName),
          description: asString(args.description),
          maxRetries: rawRetries,
          persistDir: asString(args.persistDir),
        }, signal)
        const payload = toJsonResult({
          name: compiled.skill.name,
          description: compiled.skill.description,
          traceId: compiled.skill.traceId,
          steps: compiled.skill.steps.length,
          parameters: compiled.skill.parameters,
          registeredInCatalog: compiled.registeredInCatalog ?? false,
          ...(compiled.persistedSkillPath === undefined ? {} : { persistedSkillPath: compiled.persistedSkillPath }),
        })
        return {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          structuredContent: payload,
        }
      }
      if (name === 'cua_replay_skill') {
        if (deps.replaySkill === undefined) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'cua_replay_skill is not configured on this MCP server' }],
          }
        }
        const skillName = asString(args.skillName)
        if (skillName === undefined) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'cua_replay_skill requires a non-empty skillName' }],
          }
        }
        const replay = await deps.replaySkill({
          skillName,
          appHandle: asString(args.appHandle),
          params: asStringMap(args.params),
        }, signal)
        const payload = toJsonResult(replay)
        return {
          isError: !replay.ok,
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          structuredContent: payload,
        }
      }
      if (name === 'cua_router_telemetry') {
        const metrics = deps.readTelemetry?.() ?? deps.router?.telemetry() ?? defaultTelemetry()
        const payload = toJsonResult(metrics)
        return {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          structuredContent: payload,
        }
      }
      return {
        isError: true,
        content: [{ type: 'text', text: `Unknown CUA MCP tool: ${name}` }],
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        isError: true,
        content: [{ type: 'text', text: message }],
      }
    }
  }

  const handleRequest = async (
    request: McpJsonRpcRequest,
    signal?: AbortSignal,
  ): Promise<McpJsonRpcResponse | undefined> => {
    const hasId = request.id !== undefined
    const id = request.id ?? null

    if (request.method === 'notifications/initialized') {
      return undefined
    }
    if (request.method === 'initialize') {
      if (!hasId) return undefined
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: CUA_MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: serverName,
            version: serverVersion,
          },
        },
      }
    }
    if (request.method === 'ping') {
      if (!hasId) return undefined
      return { jsonrpc: '2.0', id, result: {} }
    }
    if (request.method === 'tools/list') {
      if (!hasId) return undefined
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: tools.map(tool => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          })),
        },
      }
    }
    if (request.method === 'tools/call') {
      if (!hasId) return undefined
      const params = request.params ?? {}
      const toolName = asString(params.name)
      if (toolName === undefined) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'tools/call requires a non-empty string params.name' },
        }
      }
      const rawArgs = typeof params.arguments === 'object' && params.arguments !== null && !Array.isArray(params.arguments)
        ? params.arguments as Record<string, unknown>
        : {}
      const callResult = await callTool(toolName, rawArgs, signal)
      return {
        jsonrpc: '2.0',
        id,
        result: toJsonResult(callResult),
      }
    }
    if (!hasId) return undefined
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unknown MCP method: ${request.method}` },
    }
  }

  return {
    listTools: () => [...tools],
    callTool,
    handleRequest,
  }
}

/**
 * Attach a newline-delimited JSON-RPC 2.0 MCP server to readable/writable streams (defaulting to stdio).
 * @param deps - runtime CUA server collaborators.
 * @param input - incoming JSON-RPC stream; defaults to `process.stdin`.
 * @param output - outgoing JSON-RPC stream; defaults to `process.stdout`.
 * @returns disposer closing the readline interface and aborting active tool calls.
 */
export function runCuaMcpStdioServer(
  deps: CuaMcpServerDeps,
  input: Readable = process.stdin,
  output: Writable = process.stdout,
): () => void {
  const server = createCuaMcpServer(deps)
  const controller = new AbortController()
  const rl = createInterface({ input, crlfDelay: Infinity })
  rl.on('line', (rawLine) => {
    const line = rawLine.trim()
    if (line.length === 0) return
    void (async () => {
      let parsed: McpJsonRpcRequest
      try {
        parsed = JSON.parse(line) as McpJsonRpcRequest
      } catch (_invalidJson) {
        output.write(`${JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error: expected valid JSON-RPC 2.0 frame' },
        })}\n`)
        return
      }
      const response = await server.handleRequest(parsed, controller.signal)
      if (response !== undefined) {
        output.write(`${JSON.stringify(response)}\n`)
      }
    })()
  })
  return () => {
    controller.abort()
    rl.close()
  }
}
