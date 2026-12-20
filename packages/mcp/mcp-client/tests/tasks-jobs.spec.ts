/**
 * End-to-end and unit tests for MCP 2026-07-28 Tasks as `ctx.jobs` background
 * jobs: in-process fake MCP server, post-turn `job_output` collection,
 * `job_kill` -> `tasks/cancel`, exponential backoff and limits, mid-task input
 * in foreground (`ctx.userQuestions`) and unattended (`'mcp/task-input'`) turns,
 * server errors, expired tasks, and elicitation schema projection.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { InMemoryTransport, type JSONRPCMessage, type Transport } from '@modelcontextprotocol/client'
import {
  mountAgentLoopTestDependencies,
  mountAgentLoopTestHarness,
  provideWorkingDirectoryFixture,
} from '@moonweaveai/orsus-agent-loop-testkit'
import LocalJobRegistry from '@moonweaveai/orsus-jobs-local'
import type { JobId } from '@moonweaveai/orsus-jobs'
import {
  createUserMessage,
  LlmAdapter,
  ToolCallId,
  type GenerateOptions,
  type StreamChunk,
} from '@moonweaveai/orsus-llm'
import { SessionId, SessionSeq } from '@moonweaveai/orsus-session'
import * as ToolJobs from '@moonweaveai/orsus-tool-jobs'
import UserQuestionService from '@moonweaveai/orsus-user-questions'
import {
  apply,
  Config,
  McpTaskError,
  type McpTaskInputRequest,
  type TaskPollConfig,
} from '../src/index.ts'
import { resolveReconnectPolicy, startConnection } from '../src/connection.ts'
import {
  computePollDelayMs,
  resolveTaskPolicy,
  TASK_POLL_DEFAULTS,
  TASKS_EXTENSION,
  taskTtlAnchor,
} from '../src/tasks.ts'
import {
  encodeElicitationAnswer,
  projectElicitation,
} from '../src/task-input.ts'

const { mockTransport } = vi.hoisted(() => ({ mockTransport: vi.fn<() => Transport>() }))
vi.mock('../src/transport.ts', () => ({ createTransport: mockTransport }))

let isolatedHome: string | undefined
let previousOrsusHome: string | undefined
let previousDshHome: string | undefined

beforeEach(() => {
  previousOrsusHome = process.env['ORSUS_HOME']
  previousDshHome = process.env['DSH_HOME']
  isolatedHome = mkdtempSync(join(tmpdir(), 'orsus-mcp-tasks-jobs-'))
  process.env['ORSUS_HOME'] = isolatedHome
  delete process.env['DSH_HOME']
})

afterEach(() => {
  if (previousOrsusHome === undefined) delete process.env['ORSUS_HOME']
  else process.env['ORSUS_HOME'] = previousOrsusHome
  if (previousDshHome === undefined) delete process.env['DSH_HOME']
  else process.env['DSH_HOME'] = previousDshHome
  if (isolatedHome !== undefined) {
    rmSync(isolatedHome, { recursive: true, force: true })
    isolatedHome = undefined
  }
})

/** State returned by the in-process fake 2026-07-28 MCP task server on `tasks/get`. */
type FakeTaskReply =
  | { readonly kind: 'task'; readonly state: Record<string, unknown> }
  | { readonly kind: 'error'; readonly code: number; readonly message: string }

interface FakeTaskServerOptions {
  readonly taskId?: string
  readonly ttlMs?: number | null
  /** ISO timestamp the server reports as `createdAt`; defaults to a fixed past instant. */
  readonly createdAt?: string
  readonly pollIntervalMs?: number
  readonly onGet?: (pollIndex: number, updates: readonly Record<string, unknown>[]) => FakeTaskReply
  readonly onUpdate?: (
    params: Record<string, unknown>,
  ) => { readonly error?: { readonly code: number; readonly message: string }; readonly drop?: boolean } | undefined
  readonly onCancel?: (
    taskId: string,
  ) => { readonly error?: { readonly code: number; readonly message: string } } | undefined
  readonly toolOutputSchema?: Record<string, unknown>
}

const BASE_TIMESTAMP = '2026-07-28T00:00:00Z'

/**
 * In-process fake MCP server speaking protocol revision 2026-07-28 with the
 * `io.modelcontextprotocol/tasks` extension over `InMemoryTransport`.
 */
async function createFakeTaskServer(options: FakeTaskServerOptions = {}) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const taskId = options.taskId ?? 'task-1'
  const seen: JSONRPCMessage[] = []
  const updates: Record<string, unknown>[] = []
  const cancelled: string[] = []
  const pollTimestamps: number[] = []
  let pollCount = 0
  let nextReply: FakeTaskReply = { kind: 'task', state: { status: 'working' } }

  const makeTask = (extra: Record<string, unknown>): Record<string, unknown> => ({
    taskId,
    status: 'working',
    createdAt: options.createdAt ?? BASE_TIMESTAMP,
    lastUpdatedAt: BASE_TIMESTAMP,
    ttlMs: options.ttlMs === undefined ? null : options.ttlMs,
    ...options.pollIntervalMs === undefined ? {} : { pollIntervalMs: options.pollIntervalMs },
    ...extra,
  })

  serverTransport.onmessage = (message) => {
    seen.push(message)
    if (!('method' in message) || !('id' in message)) return
    const params = (message.params ?? {}) as Record<string, unknown>
    switch (message.method) {
      case 'server/discover':
        void serverTransport.send({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            resultType: 'complete',
            supportedVersions: ['2026-07-28'],
            capabilities: {
              tools: {},
              extensions: { [TASKS_EXTENSION]: {} },
            },
            ttlMs: 0,
            cacheScope: 'private',
            _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'fake-tasks', version: '1.0.0' } },
          },
        })
        return
      case 'tools/list':
        void serverTransport.send({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            resultType: 'complete',
            tools: [
              {
                name: 'long_work',
                description: 'Long-running MCP task tool.',
                inputSchema: { type: 'object', properties: { prompt: { type: 'string' } } },
                ...options.toolOutputSchema === undefined ? {} : { outputSchema: options.toolOutputSchema },
              },
              {
                name: 'quick_echo',
                description: 'Synchronous MCP tool.',
                inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
              },
            ],
            ttlMs: 0,
            cacheScope: 'private',
          },
        })
        return
      case 'tools/call':
        if (params.name === 'quick_echo') {
          const args = (params.arguments ?? {}) as { text?: string }
          void serverTransport.send({
            jsonrpc: '2.0',
            id: message.id,
            result: { resultType: 'complete', content: [{ type: 'text', text: args.text ?? '' }] },
          })
          return
        }
        void serverTransport.send({
          jsonrpc: '2.0',
          id: message.id,
          result: { resultType: 'task', ...makeTask({}) },
        })
        return
      case 'tasks/get': {
        pollCount += 1
        pollTimestamps.push(Date.now())
        const reply = options.onGet !== undefined ? options.onGet(pollCount, updates) : nextReply
        if (reply.kind === 'error') {
          void serverTransport.send({
            jsonrpc: '2.0',
            id: message.id,
            error: { code: reply.code, message: reply.message },
          })
          return
        }
        void serverTransport.send({
          jsonrpc: '2.0',
          id: message.id,
          result: { resultType: 'complete', ...makeTask(reply.state) },
        })
        return
      }
      case 'tasks/update': {
        updates.push(params)
        const outcome = options.onUpdate?.(params)
        if (outcome?.drop === true) return
        if (outcome?.error !== undefined) {
          void serverTransport.send({
            jsonrpc: '2.0',
            id: message.id,
            error: outcome.error,
          })
          return
        }
        void serverTransport.send({
          jsonrpc: '2.0',
          id: message.id,
          result: { resultType: 'complete' },
        })
        return
      }
      case 'tasks/cancel': {
        const cancelTaskId = typeof params.taskId === 'string' ? params.taskId : ''
        cancelled.push(cancelTaskId)
        const outcome = options.onCancel?.(cancelTaskId)
        if (outcome?.error !== undefined) {
          void serverTransport.send({
            jsonrpc: '2.0',
            id: message.id,
            error: outcome.error,
          })
          return
        }
        void serverTransport.send({
          jsonrpc: '2.0',
          id: message.id,
          result: { resultType: 'complete' },
        })
        return
      }
      default:
        void serverTransport.send({
          jsonrpc: '2.0',
          id: message.id,
          result: { resultType: 'complete' },
        })
    }
  }

  await serverTransport.start()
  onTestFinished(() => serverTransport.close())

  return {
    clientTransport,
    serverTransport,
    seen,
    updates,
    cancelled,
    pollTimestamps,
    getPollCount: () => pollCount,
    setReply: (reply: FakeTaskReply) => { nextReply = reply },
  }
}

/** Scripted LlmAdapter subclass yielding one turn/step script per model request. */
class ScriptedAdapter extends LlmAdapter {
  private index = 0
  private readonly scripts: readonly ((requestText: string) => StreamChunk[])[]

  constructor(scripts: readonly ((requestText: string) => StreamChunk[])[]) {
    super()
    this.scripts = scripts
  }

  async *stream(request: GenerateOptions): AsyncIterable<StreamChunk> {
    const next = this.scripts[this.index++]
    if (next === undefined) throw new Error(`unexpected model request #${String(this.index)}`)
    const text = JSON.stringify(request.messages)
    for (const chunk of next(text)) yield chunk
  }
}

function scriptedAdapter(scripts: ((requestText: string) => StreamChunk[])[]): LlmAdapter {
  return new ScriptedAdapter(scripts)
}

function toolCallChunks(callId: string, name: string, args: Record<string, unknown>): StreamChunk[] {
  const brandedId = ToolCallId(callId)
  const argumentsText = JSON.stringify(args)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: brandedId, name, argumentsDelta: argumentsText },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: brandedId, name, arguments: argumentsText } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

function textChunks(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

interface HarnessOptions {
  readonly server?: FakeTaskServerOptions
  readonly tasks?: TaskPollConfig
  readonly maxConcurrentJobsPerOwner?: number
  readonly mountToolJobs?: boolean
  readonly mountUserQuestions?: boolean
  readonly completionDelivery?: 'wakeup' | 'quiet'
  readonly toolCallTimeoutMs?: number
}

async function setupJobHarness(options: HarnessOptions = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  provideWorkingDirectoryFixture(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(LocalJobRegistry, {
    pumpPollMs: 10,
    ...options.maxConcurrentJobsPerOwner === undefined
      ? {}
      : { maxConcurrentJobsPerOwner: options.maxConcurrentJobsPerOwner },
  })
  if (options.mountToolJobs !== false) {
    await ctx.plugin(ToolJobs, {
      completionDelivery: options.completionDelivery ?? 'wakeup',
    })
  }
  if (options.mountUserQuestions !== false) {
    await ctx.plugin(UserQuestionService)
  }
  const loop = await mountAgentLoopTestHarness(ctx)
  const server = await createFakeTaskServer(options.server)
  mockTransport.mockReturnValue(server.clientTransport)
  const handle = startConnection(
    ctx,
    {
      transport: 'stdio',
      serverName: 'tasks',
      command: '',
      args: [],
      env: {},
      cwd: '',
      toolCallTimeoutMs: options.toolCallTimeoutMs ?? 5_000,
      failOnStartupError: true,
      tasks: {
        initialPollIntervalMs: 5,
        maxPollIntervalMs: 40,
        backoffMultiplier: 2,
        maxPollAttempts: 50,
        maxDurationMs: 10_000,
        inputTimeoutMs: 5_000,
        ...options.tasks,
      },
    },
    resolveReconnectPolicy({ enabled: false }, 'tasks'),
  )
  onTestFinished(() => handle.dispose())
  expect(await handle.ready).toEqual({})
  return { ctx, loop, server, handle }
}

function readText(result: { readonly content: readonly { readonly type: string; readonly text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n')
}

describe('MCP Tasks policy and backoff calculation', () => {
  it('applies all defaults solely in resolveTaskPolicy and respects taskPollIntervalMs fallback', () => {
    expect(resolveTaskPolicy({}, 'mcp')).toEqual(TASK_POLL_DEFAULTS)
    expect(resolveTaskPolicy({ taskPollIntervalMs: 250 }, 'mcp')).toEqual({
      ...TASK_POLL_DEFAULTS,
      initialPollIntervalMs: 250,
    })
    expect(resolveTaskPolicy({ taskPollIntervalMs: 60_000 }, 'mcp')).toEqual({
      ...TASK_POLL_DEFAULTS,
      initialPollIntervalMs: 60_000,
      maxPollIntervalMs: 60_000,
    })
    expect(resolveTaskPolicy({
      taskPollIntervalMs: 250,
      tasks: {
        initialPollIntervalMs: 50,
        maxPollIntervalMs: 500,
        backoffMultiplier: 1.5,
        maxPollAttempts: 20,
        maxDurationMs: 5_000,
        inputTimeoutMs: 2_000,
      },
    }, 'mcp')).toEqual({
      initialPollIntervalMs: 50,
      maxPollIntervalMs: 500,
      backoffMultiplier: 1.5,
      maxPollAttempts: 20,
      maxDurationMs: 5_000,
      inputTimeoutMs: 2_000,
    })
  })

  it('rejects invalid task config fields loud at load before registration', async () => {
    expect(() => resolveTaskPolicy({ taskPollIntervalMs: 0 }, 'mcp')).toThrow('taskPollIntervalMs')
    expect(() => resolveTaskPolicy({ tasks: { unknown: 1 } as TaskPollConfig }, 'mcp')).toThrow('tasks.unknown')
    expect(() => resolveTaskPolicy({ tasks: { initialPollIntervalMs: 0 } }, 'mcp')).toThrow('initialPollIntervalMs')
    expect(() => resolveTaskPolicy({ tasks: { maxPollIntervalMs: 0 } }, 'mcp')).toThrow('maxPollIntervalMs')
    expect(() => resolveTaskPolicy({
      tasks: { initialPollIntervalMs: 500, maxPollIntervalMs: 100 },
    }, 'mcp')).toThrow('less than or equal')
    expect(() => resolveTaskPolicy({ tasks: { backoffMultiplier: 0.5 } }, 'mcp')).toThrow('backoffMultiplier')
    expect(() => resolveTaskPolicy({ tasks: { backoffMultiplier: Number.POSITIVE_INFINITY } }, 'mcp')).toThrow('backoffMultiplier')
    expect(() => resolveTaskPolicy({ tasks: { maxPollAttempts: 0 } }, 'mcp')).toThrow('maxPollAttempts')
    expect(() => resolveTaskPolicy({ tasks: { maxPollAttempts: 1.5 } }, 'mcp')).toThrow('maxPollAttempts')
    expect(() => resolveTaskPolicy({ tasks: { maxDurationMs: -1 } }, 'mcp')).toThrow('maxDurationMs')
    expect(() => resolveTaskPolicy({ tasks: { inputTimeoutMs: 0 } }, 'mcp')).toThrow('inputTimeoutMs')

    const parsed = Config({
      transport: 'stdio',
      serverName: 'tasks',
      command: 'fixture',
      tasks: { initialPollIntervalMs: 20, maxPollIntervalMs: 80, backoffMultiplier: 2, maxPollAttempts: 10 },
    })
    expect(parsed.tasks).toEqual({
      initialPollIntervalMs: 20,
      maxPollIntervalMs: 80,
      backoffMultiplier: 2,
      maxPollAttempts: 10,
    })

    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await expect(apply(ctx, {
      transport: 'stdio',
      serverName: 'tasks',
      command: '',
      args: [],
      env: {},
      cwd: '',
      toolCallTimeoutMs: 1000,
      failOnStartupError: false,
      tasks: { initialPollIntervalMs: 500, maxPollIntervalMs: 100 },
    })).rejects.toThrow('tasks.initialPollIntervalMs')
  })

  it('computes exponential backoff floored by server pollIntervalMs and capped at maxPollIntervalMs', () => {
    const policy = resolveTaskPolicy({
      tasks: { initialPollIntervalMs: 10, maxPollIntervalMs: 50, backoffMultiplier: 2 },
    }, 'mcp')
    expect(computePollDelayMs(policy, 0)).toBe(10)
    expect(computePollDelayMs(policy, 1)).toBe(20)
    expect(computePollDelayMs(policy, 2)).toBe(40)
    expect(computePollDelayMs(policy, 3)).toBe(50)
    expect(computePollDelayMs(policy, 10)).toBe(50)
    expect(computePollDelayMs(policy, 0, 35)).toBe(35)
    expect(computePollDelayMs(policy, 0, 120)).toBe(50)
  })
})

describe('MCP elicitation projection and encoding', () => {
  it('projects form fields, empty confirmation, and URL mode and encodes answers back to valid ElicitResult', () => {
    expect(projectElicitation(undefined)).toBeUndefined()
    expect(projectElicitation({})).toBeUndefined()

    const urlProjected = projectElicitation({
      mode: 'url',
      message: 'Approve OAuth',
      elicitationId: 'el-1',
      url: 'https://example.test/auth',
    })
    expect(urlProjected?.questions).toHaveLength(1)
    expect(encodeElicitationAnswer(urlProjected!, {
      answers: [{ id: '__confirm__', selected: ['Accept'] }],
    })).toEqual({ action: 'accept' })
    expect(encodeElicitationAnswer(urlProjected!, {
      answers: [{ id: '__confirm__', selected: ['Decline'] }],
    })).toEqual({ action: 'decline' })

    const emptyForm = projectElicitation({
      message: 'Proceed?',
      requestedSchema: { type: 'object', properties: {} },
    })
    expect(encodeElicitationAnswer(emptyForm!, {
      answers: [{ id: '__confirm__', selected: ['Accept'] }],
    })).toEqual({ action: 'accept', content: {} })
    expect(encodeElicitationAnswer(emptyForm!, {
      answers: [{ id: '__confirm__', selected: [] }],
    })).toEqual({ action: 'decline' })

    const richForm = projectElicitation({
      message: 'Configure deploy',
      requestedSchema: {
        type: 'object',
        required: ['env', 'count', 'dryRun', 'tags'],
        properties: {
          env: {
            type: 'string',
            title: 'Environment',
            oneOf: [{ const: 'prod', title: 'Production' }, { const: 'stg', title: 'Staging' }],
          },
          tier: {
            type: 'string',
            enum: ['a', 'b'],
            enumNames: ['Tier A', 'Tier B'],
          },
          plainEnum: {
            type: 'string',
            enum: ['x', 'y'],
          },
          note: {
            type: 'string',
            description: 'Configure deploy',
          },
          count: { type: 'integer', minimum: 1, maximum: 10 },
          ratio: { type: 'number', minimum: 0, maximum: 1 },
          dryRun: { type: 'boolean' },
          tags: {
            type: 'array',
            minItems: 1,
            maxItems: 2,
            items: { anyOf: [{ const: 'fast', title: 'Fast' }, { const: 'safe', title: 'Safe' }] },
          },
          plainTags: {
            type: 'array',
            items: { type: 'string', enum: ['t1', 't2'] },
          },
        },
      },
    })
    expect(richForm?.questions.map(q => q.id)).toEqual([
      'env', 'tier', 'plainEnum', 'note', 'count', 'ratio', 'dryRun', 'tags', 'plainTags',
    ])

    expect(encodeElicitationAnswer(richForm!, {
      answers: [
        { id: 'env', selected: ['Production'] },
        { id: 'tier', selected: ['Tier B'] },
        { id: 'plainEnum', selected: ['x'] },
        { id: 'note', selected: [], custom: 'ship it' },
        { id: 'count', selected: [], custom: '3' },
        { id: 'ratio', selected: [], custom: '0.5' },
        { id: 'dryRun', selected: ['false'] },
        { id: 'tags', selected: ['Fast'] },
        { id: 'plainTags', selected: ['t1'], custom: 't2' },
      ],
    })).toEqual({
      action: 'accept',
      content: {
        env: 'prod',
        tier: 'b',
        plainEnum: 'x',
        note: 'ship it',
        count: 3,
        ratio: 0.5,
        dryRun: false,
        tags: ['fast'],
        plainTags: ['t1', 't2'],
      },
    })

    // Missing required field or invalid values decline cleanly.
    expect(encodeElicitationAnswer(richForm!, { answers: [] })).toEqual({ action: 'decline' })
    expect(encodeElicitationAnswer(richForm!, {
      answers: [
        { id: 'env', selected: ['invalid'] },
        { id: 'count', selected: [], custom: '2' },
        { id: 'dryRun', selected: ['true'] },
        { id: 'tags', selected: ['Fast'] },
      ],
    })).toEqual({ action: 'decline' })
    expect(encodeElicitationAnswer(richForm!, {
      answers: [
        { id: 'env', selected: ['Production'] },
        { id: 'plainEnum', selected: ['bad'] },
        { id: 'count', selected: [], custom: '2' },
        { id: 'dryRun', selected: ['true'] },
        { id: 'tags', selected: ['Fast'] },
      ],
    })).toEqual({ action: 'decline' })
    expect(encodeElicitationAnswer(richForm!, {
      answers: [
        { id: 'env', selected: ['Production'] },
        { id: 'count', selected: [], custom: 'not-a-number' },
        { id: 'dryRun', selected: ['true'] },
        { id: 'tags', selected: ['Fast'] },
      ],
    })).toEqual({ action: 'decline' })
    expect(encodeElicitationAnswer(richForm!, {
      answers: [
        { id: 'env', selected: ['Production'] },
        { id: 'count', selected: [], custom: '2.5' },
        { id: 'dryRun', selected: ['true'] },
        { id: 'tags', selected: ['Fast'] },
      ],
    })).toEqual({ action: 'decline' })
    expect(encodeElicitationAnswer(richForm!, {
      answers: [
        { id: 'env', selected: ['Production'] },
        { id: 'count', selected: [], custom: '0' },
        { id: 'dryRun', selected: ['true'] },
        { id: 'tags', selected: ['Fast'] },
      ],
    })).toEqual({ action: 'decline' })
    expect(encodeElicitationAnswer(richForm!, {
      answers: [
        { id: 'env', selected: ['Production'] },
        { id: 'count', selected: [], custom: '99' },
        { id: 'dryRun', selected: ['true'] },
        { id: 'tags', selected: ['Fast'] },
      ],
    })).toEqual({ action: 'decline' })
    expect(encodeElicitationAnswer(richForm!, {
      answers: [
        { id: 'env', selected: ['Production'] },
        { id: 'count', selected: [], custom: '2' },
        { id: 'dryRun', selected: ['maybe'] },
        { id: 'tags', selected: ['Fast'] },
      ],
    })).toEqual({ action: 'decline' })
    expect(encodeElicitationAnswer(richForm!, {
      answers: [
        { id: 'env', selected: ['Production'] },
        { id: 'count', selected: [], custom: '2' },
        { id: 'dryRun', selected: ['true'] },
        { id: 'tags', selected: ['unknown-tag'] },
      ],
    })).toEqual({ action: 'decline' })
    expect(encodeElicitationAnswer(richForm!, {
      answers: [
        { id: 'env', selected: ['Production'] },
        { id: 'count', selected: [], custom: '2' },
        { id: 'dryRun', selected: ['true'] },
        { id: 'tags', selected: ['Fast', 'Safe'], custom: 'fast' },
      ],
    })).toEqual({ action: 'decline' })
    const minItemsForm = projectElicitation({
      message: 'Pick two',
      requestedSchema: {
        type: 'object',
        properties: {
          tags: { type: 'array', minItems: 2, items: { type: 'string', enum: ['a', 'b'] } },
        },
      },
    })
    expect(encodeElicitationAnswer(minItemsForm!, {
      answers: [{ id: 'tags', selected: ['a'] }],
    })).toEqual({ action: 'decline' })
  })
})

describe('MCP Tasks as ctx.jobs background jobs', () => {
  it('promotes a long tool call to ctx.jobs and collects its result via job_output after Turn 1 ends', async () => {
    const { ctx, loop, server } = await setupJobHarness({
      server: {
        taskId: 'long-task-42',
        toolOutputSchema: {
          type: 'object',
          properties: { summary: { type: 'string' } },
          required: ['summary'],
        },
      },
      tasks: { initialPollIntervalMs: 10, maxPollIntervalMs: 20, backoffMultiplier: 2 },
    })

    let collectedOutput = ''
    let recordedJobId = ''
    ctx.llm.registerAdapter(['test-llm'], scriptedAdapter([
      // Turn 1, Step 1: call the long MCP tool.
      () => toolCallChunks('call-long', 'mcp__tasks__long_work', { prompt: 'crunch numbers' }),
      // Turn 1, Step 2: observe background job id and finish Turn 1 while the task is still working.
      (req) => {
        const match = /mcp-[0-9a-f]{16}/.exec(req)
        recordedJobId = match?.[0] ?? ''
        return textChunks(`Started ${recordedJobId}; waiting for completion.`)
      },
      // Turn 2 (woken by tool-jobs completion notice): call job_output.
      (req) => {
        expect(req).toContain(recordedJobId)
        return toolCallChunks('call-collect', 'job_output', { job_id: recordedJobId })
      },
      // Turn 2, Step 2: report collected output.
      (req) => {
        collectedOutput = req
        return textChunks('Collected long task output.')
      },
    ]))

    const agent = await loop.create(SessionId('mcp-post-turn'), { provider: 'test-llm', model: 'test-model' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Run the long MCP task.' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    // Turn 1 ended while the remote task is still working!
    expect(recordedJobId).toMatch(/^mcp-[0-9a-f]{16}$/)
    expect(agent.status).toBe('idle')
    expect(ctx.jobs.get(recordedJobId as JobId, agent.id).status).toBe('running')

    // Complete the remote MCP task after Turn 1 has ended.
    server.setReply({
      kind: 'task',
      state: {
        status: 'completed',
        result: {
          content: [{ type: 'text', text: 'FINAL_TASK_RESULT_42' }],
          structuredContent: { summary: 'done' },
        },
      },
    })

    // tool-jobs wakes the idle agent for Turn 2 and job_output collects the result.
    await vi.waitFor(() => {
      expect(collectedOutput).toContain('FINAL_TASK_RESULT_42')
    }, { timeout: 5_000 })
    // structuredContent follows the content text like the declared output schema promises.
    expect(collectedOutput).toContain('structuredContent: {\\"summary\\":\\"done\\"}')
    await agent.whenIdle()

    // Verify full Session log reconstructability: job/registered, Turn 1 turn/end, job/settled, Turn 2 job_output.
    const events = []
    for (let i = 0; i < agent.session.seq; i++) {
      events.push(agent.session.eventAt(SessionSeq(i)))
    }
    const types = events.map(e => e?.type)
    const regIdx = types.indexOf('job/registered')
    const turn1EndIdx = types.indexOf('turn/end')
    const settledIdx = types.indexOf('job/settled')
    expect(regIdx).toBeGreaterThan(-1)
    expect(turn1EndIdx).toBeGreaterThan(regIdx)
    expect(settledIdx).toBeGreaterThan(turn1EndIdx)
    expect(types.filter(t => t === 'turn/end')).toHaveLength(2)

    // Synchronous MCP tool on the same Tasks-capable server still returns directly without creating a job.
    const syncResult = await ctx.tools.execute({
      name: 'mcp__tasks__quick_echo',
      arguments: { text: 'hello-sync' },
      callId: ToolCallId('sync-call'),
      agent,
      signal: new AbortController().signal,
    })
    expect(syncResult.isError).toBe(false)
    expect(readText(syncResult)).toBe('hello-sync')
  })

  it('propagates job_kill cancellation to tasks/cancel with reason', async () => {
    const { ctx, loop, server } = await setupJobHarness({
      server: { taskId: 'cancel-me' },
      tasks: { initialPollIntervalMs: 25, maxPollIntervalMs: 100 },
    })
    const agent = await loop.create(SessionId('mcp-cancel'), { provider: 'test-llm', model: 'test-model' })

    const startRes = await ctx.tools.execute({
      name: 'mcp__tasks__long_work',
      arguments: {},
      callId: ToolCallId('call-cancel'),
      agent,
      signal: new AbortController().signal,
    })
    expect(startRes.isError).toBe(false)
    const jobId = (startRes.value as { jobId: JobId }).jobId
    expect(jobId).toMatch(/^mcp-[0-9a-f]{16}$/)

    await vi.waitFor(() => { expect(server.getPollCount()).toBeGreaterThanOrEqual(1) })

    const killRes = await ctx.tools.execute({
      name: 'job_kill',
      arguments: { job_id: jobId, reason: 'no longer needed' },
      callId: ToolCallId('call-kill'),
      agent,
      signal: new AbortController().signal,
    })
    expect(killRes.isError).toBe(false)
    expect(readText(killRes)).toContain(`requested cancellation of job ${jobId}`)

    const settled = await ctx.jobs.wait(jobId, 2_000, agent.id)
    expect(settled.status).toBe('killed')
    expect(settled.detail).toContain('no longer needed')
    expect(server.cancelled).toContain('cancel-me')
  })

  it('backs off polling delays across consecutive working polls and stops at maxPollAttempts', async () => {
    const { ctx, loop, server } = await setupJobHarness({
      server: { taskId: 'backoff-task', pollIntervalMs: 1 },
      tasks: {
        initialPollIntervalMs: 15,
        maxPollIntervalMs: 60,
        backoffMultiplier: 2,
        maxPollAttempts: 3,
        maxDurationMs: 10_000,
      },
    })
    const agent = await loop.create(SessionId('mcp-backoff'), { provider: 'test-llm', model: 'test-model' })

    const startRes = await ctx.tools.execute({
      name: 'mcp__tasks__long_work',
      arguments: {},
      callId: ToolCallId('call-backoff'),
      agent,
      signal: new AbortController().signal,
    })
    const jobId = (startRes.value as { jobId: JobId }).jobId
    const settled = await ctx.jobs.wait(jobId, 5_000, agent.id)
    expect(settled.status).toBe('failed')
    expect(settled.detail).toContain('MCP_TASK_POLL_LIMIT')
    expect(server.getPollCount()).toBe(3)
    expect(server.cancelled).toContain('backoff-task')

    // Gap between poll 2 and poll 3 (60ms backoff) should be longer than gap between poll 1 and poll 2 (30ms).
    const [t1, t2, t3] = server.pollTimestamps
    expect(t2! - t1!).toBeGreaterThanOrEqual(15)
    expect(t3! - t2!).toBeGreaterThanOrEqual(30)
  })

  it('fails with MCP_TASK_TIMEOUT and sends tasks/cancel when maxDurationMs is exceeded', async () => {
    const { ctx, loop, server } = await setupJobHarness({
      server: { taskId: 'slow-task' },
      tasks: {
        initialPollIntervalMs: 15,
        maxPollIntervalMs: 30,
        maxPollAttempts: 100,
        maxDurationMs: 45,
      },
    })
    const agent = await loop.create(SessionId('mcp-duration'), { provider: 'test-llm', model: 'test-model' })
    const startRes = await ctx.tools.execute({
      name: 'mcp__tasks__long_work',
      arguments: {},
      callId: ToolCallId('call-duration'),
      agent,
      signal: new AbortController().signal,
    })
    const jobId = (startRes.value as { jobId: JobId }).jobId
    const settled = await ctx.jobs.wait(jobId, 2_000, agent.id)
    expect(settled.status).toBe('failed')
    expect(settled.detail).toContain('MCP_TASK_TIMEOUT')
    expect(server.cancelled).toContain('slow-task')
  })

  it('routes mid-task input through ctx.userQuestions in a foreground turn without creating an inbox item', async () => {
    const { ctx, loop, server } = await setupJobHarness({
      server: {
        taskId: 'fg-input-task',
        onGet: (_poll, updates) => {
          if (updates.length === 0) {
            return {
              kind: 'task',
              state: {
                status: 'input_required',
                inputRequests: {
                  regionChoice: {
                    method: 'elicitation/create',
                    params: {
                      message: 'Pick deployment region',
                      requestedSchema: {
                        type: 'object',
                        required: ['region'],
                        properties: {
                          region: {
                            type: 'string',
                            title: 'Region',
                            enum: ['us-east', 'eu-west'],
                          },
                        },
                      },
                    },
                  },
                },
              },
            }
          }
          const submitted = (updates[0]?.inputResponses as Record<string, { action: string; content?: { region?: string } }>).regionChoice
          return {
            kind: 'task',
            state: {
              status: 'completed',
              result: {
                content: [{ type: 'text', text: `deployed:${submitted?.action}:${submitted?.content?.region ?? ''}` }],
              },
            },
          }
        },
      },
      tasks: { initialPollIntervalMs: 5, maxPollIntervalMs: 20, inputTimeoutMs: 2_000 },
    })

    const inboxTriggered = vi.fn()
    ctx.on('mcp/task-input', async (_req, next) => {
      inboxTriggered()
      return next()
    })
    ctx.on('user-questions/request', async (request) => {
      expect(request.questions[0]?.id).toBe('region')
      return { answers: [{ id: 'region', selected: ['eu-west'] }] }
    })

    let outputText = ''
    ctx.llm.registerAdapter(['test-llm'], scriptedAdapter([
      // Step 1: start the MCP task job inside a running foreground turn.
      () => toolCallChunks('fg-start', 'mcp__tasks__long_work', {}),
      // Step 2: wait for completion inside the same foreground turn while mid-task input resolves via userQuestions.
      (req) => {
        const jobId = /mcp-[0-9a-f]{16}/.exec(req)![0]
        return toolCallChunks('fg-wait', 'job_output', { job_id: jobId, wait: true, timeout_ms: 5_000 })
      },
      // Step 3: finish turn.
      (req) => {
        outputText = req
        return textChunks('Foreground input complete.')
      },
    ]))

    const agent = await loop.create(SessionId('mcp-fg-input'), { provider: 'test-llm', model: 'test-model' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Deploy now.' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(outputText).toContain('deployed:accept:eu-west')
    expect(inboxTriggered).not.toHaveBeenCalled()
    expect(server.updates).toHaveLength(1)
  })

  it('declines mid-task input on foreground inputTimeoutMs without falling back to inbox', async () => {
    const { ctx, loop } = await setupJobHarness({
      server: {
        taskId: 'fg-timeout-task',
        onGet: (_poll, updates) => {
          if (updates.length === 0) {
            return {
              kind: 'task',
              state: {
                status: 'input_required',
                inputRequests: {
                  confirm: {
                    method: 'elicitation/create',
                    params: { message: 'Confirm?', requestedSchema: { type: 'object', properties: {} } },
                  },
                },
              },
            }
          }
          const submitted = (updates[0]?.inputResponses as Record<string, { action: string }>).confirm
          return {
            kind: 'task',
            state: { status: 'completed', result: { content: [{ type: 'text', text: `outcome:${submitted?.action}` }] } },
          }
        },
      },
      tasks: { initialPollIntervalMs: 5, maxPollIntervalMs: 20, inputTimeoutMs: 25 },
    })

    const inboxTriggered = vi.fn()
    ctx.on('mcp/task-input', async (_req, next) => {
      inboxTriggered()
      return next()
    })
    ctx.on('user-questions/request', request => new Promise((_resolve, reject) => {
      request.signal?.addEventListener('abort', () => { reject(new Error('timed out')) }, { once: true })
    }))

    let outputText = ''
    ctx.llm.registerAdapter(['test-llm'], scriptedAdapter([
      () => toolCallChunks('fg-to-start', 'mcp__tasks__long_work', {}),
      (req) => {
        const jobId = /mcp-[0-9a-f]{16}/.exec(req)![0]
        return toolCallChunks('fg-to-wait', 'job_output', { job_id: jobId, wait: true, timeout_ms: 5_000 })
      },
      (req) => {
        outputText = req
        return textChunks('Done.')
      },
    ]))

    const agent = await loop.create(SessionId('mcp-fg-timeout'), { provider: 'test-llm', model: 'test-model' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Go.' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(outputText).toContain('outcome:decline')
    expect(inboxTriggered).not.toHaveBeenCalled()
  })

  it('routes mid-task input in an unattended turn to an inbox item with a single-shot continuation', async () => {
    const { ctx, loop, server } = await setupJobHarness({
      server: {
        taskId: 'unattended-task',
        onGet: (_poll, updates) => {
          if (updates.length === 0) {
            return {
              kind: 'task',
              state: {
                status: 'input_required',
                inputRequests: {
                  approval: {
                    method: 'elicitation/create',
                    params: {
                      message: 'Approve nightly migration?',
                      requestedSchema: {
                        type: 'object',
                        required: ['target'],
                        properties: {
                          target: { type: 'string', title: 'Target DB' },
                        },
                      },
                    },
                  },
                },
              },
            }
          }
          const submitted = (updates[0]?.inputResponses as Record<string, { action: string; content?: { target?: string } }>).approval
          return {
            kind: 'task',
            state: {
              status: 'completed',
              result: {
                content: [{ type: 'text', text: `migrated:${submitted?.action}:${submitted?.content?.target ?? ''}` }],
              },
            },
          }
        },
      },
      tasks: { initialPollIntervalMs: 5, maxPollIntervalMs: 20 },
    })

    // Simulate an inbox service that queues items and stores each single-shot continuation.
    const inboxItems: { readonly id: string; readonly request: McpTaskInputRequest }[] = []
    ctx.on('mcp/task-input', async (request) => {
      const id = `inbox-${String(inboxItems.length + 1)}`
      inboxItems.push({ id, request })
      return { kind: 'queued', inboxItemId: id }
    })

    // Agent is idle (unattended / between turns).
    const agent = await loop.create(SessionId('mcp-unattended-idle'), { provider: 'test-llm', model: 'test-model' })
    const startRes = await ctx.tools.execute({
      name: 'mcp__tasks__long_work',
      arguments: {},
      callId: ToolCallId('unattended-call'),
      agent,
      signal: new AbortController().signal,
    })
    const jobId = (startRes.value as { jobId: JobId }).jobId

    await vi.waitFor(() => { expect(inboxItems).toHaveLength(1) })
    const item = inboxItems[0]!
    expect(item.request.jobId).toBe(jobId)
    expect(item.request.taskId).toBe('unattended-task')
    expect(item.request.questions[0]?.id).toBe('target')
    expect(ctx.jobs.get(jobId, agent.id).progress).toBe('waiting for inbox input')

    // Human answers the inbox item once; a duplicate invocation returns false.
    expect(item.request.continueWith({
      kind: 'answered',
      answer: { answers: [{ id: 'target', selected: [], custom: 'replica-2' }] },
    })).toBe(true)
    expect(item.request.continueWith({ kind: 'declined' })).toBe(false)

    const settled = await ctx.jobs.wait(jobId, 2_000, agent.id)
    expect(settled.status).toBe('completed')
    const output = ctx.jobs.read(jobId, agent.id)
    expect(output.result).toBe('migrated:accept:replica-2')
    expect(server.updates).toHaveLength(1)
  })

  it('falls back to unattended inbox when a running turn has no foreground userQuestions provider, and supports decline/cancel/abort', async () => {
    const { ctx, loop, server } = await setupJobHarness({
      server: {
        taskId: 'unattended-running',
        onGet: (_poll, updates) => {
          if (updates.length === 0) {
            return {
              kind: 'task',
              state: {
                status: 'input_required',
                inputRequests: {
                  step1: {
                    method: 'elicitation/create',
                    params: { message: 'Confirm step 1?', requestedSchema: { type: 'object', properties: {} } },
                  },
                },
              },
            }
          }
          if (updates.length === 1) {
            return {
              kind: 'task',
              state: {
                status: 'input_required',
                inputRequests: {
                  step1: {
                    method: 'elicitation/create',
                    params: { message: 'Confirm step 1?', requestedSchema: { type: 'object', properties: {} } },
                  },
                  step2: {
                    method: 'elicitation/create',
                    params: { message: 'Confirm step 2?', requestedSchema: { type: 'object', properties: {} } },
                  },
                },
              },
            }
          }
          const r1 = (updates[0]?.inputResponses as Record<string, { action: string }>).step1?.action
          const r2 = (updates[1]?.inputResponses as Record<string, { action: string }>).step2?.action
          return {
            kind: 'task',
            state: { status: 'completed', result: { content: [{ type: 'text', text: `${r1}/${r2}` }] } },
          }
        },
      },
      tasks: { initialPollIntervalMs: 5, maxPollIntervalMs: 20 },
    })

    // No foreground userQuestions listener is registered -> NO_PROVIDER -> routes to mcp/task-input.
    ctx.on('mcp/task-input', async (request) => {
      if (request.inputKey === 'step1') {
        queueMicrotask(() => { request.continueWith({ kind: 'declined' }) })
      } else {
        queueMicrotask(() => { request.continueWith({ kind: 'cancelled' }) })
      }
      return { kind: 'queued', inboxItemId: `item-${request.inputKey}` }
    })

    let outputText = ''
    ctx.llm.registerAdapter(['test-llm'], scriptedAdapter([
      () => toolCallChunks('un-run-start', 'mcp__tasks__long_work', {}),
      (req) => {
        const jobId = /mcp-[0-9a-f]{16}/.exec(req)![0]
        return toolCallChunks('un-run-wait', 'job_output', { job_id: jobId, wait: true, timeout_ms: 5_000 })
      },
      (req) => {
        outputText = req
        return textChunks('Done.')
      },
    ]))

    const agent = await loop.create(SessionId('mcp-unattended-running'), { provider: 'test-llm', model: 'test-model' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Run unattended.' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    expect(outputText).toContain('decline/cancel')
    expect(server.updates).toHaveLength(2)
  })

  it('aborts a queued inbox continuation when the job is killed or TTL expires', async () => {
    const { ctx, loop, server } = await setupJobHarness({
      server: {
        taskId: 'inbox-kill-task',
        onGet: () => ({
          kind: 'task',
          state: {
            status: 'input_required',
            inputRequests: {
              q1: {
                method: 'elicitation/create',
                params: { message: 'Need input', requestedSchema: { type: 'object', properties: {} } },
              },
            },
          },
        }),
      },
      tasks: { initialPollIntervalMs: 5, maxPollIntervalMs: 20 },
    })

    let captured: McpTaskInputRequest | undefined
    ctx.on('mcp/task-input', async (request) => {
      captured = request
      return { kind: 'queued', inboxItemId: 'inbox-kill-1' }
    })

    const agent = await loop.create(SessionId('mcp-inbox-kill'), { provider: 'test-llm', model: 'test-model' })
    const startRes = await ctx.tools.execute({
      name: 'mcp__tasks__long_work',
      arguments: {},
      callId: ToolCallId('call-inbox-kill'),
      agent,
      signal: new AbortController().signal,
    })
    const jobId = (startRes.value as { jobId: JobId }).jobId
    await vi.waitFor(() => { expect(captured).toBeDefined() })

    ctx.jobs.kill(jobId, agent.id, 'cancelled while waiting')
    const settled = await ctx.jobs.wait(jobId, 2_000, agent.id)
    expect(settled.status).toBe('killed')
    expect(captured!.signal.aborted).toBe(true)
    expect(captured!.continueWith({ kind: 'declined' })).toBe(false)
    expect(server.cancelled).toContain('inbox-kill-task')
  })

  it('handles server errors, expired tasks (local ttlMs and RPC -32602), server cancellation, invalid results, and connection teardown', async () => {
    // 1. Local ttlMs = 0 expires immediately without polling or cancelling.
    {
      const { ctx, loop, server } = await setupJobHarness({
        server: { taskId: 'ttl-zero', ttlMs: 0 },
        tasks: { initialPollIntervalMs: 5 },
      })
      const agent = await loop.create(SessionId('mcp-ttl-0'), { provider: 'test-llm', model: 'test-model' })
      const startRes = await ctx.tools.execute({
        name: 'mcp__tasks__long_work',
        arguments: {},
        callId: ToolCallId('c-ttl-0'),
        agent,
        signal: new AbortController().signal,
      })
      const jobId = (startRes.value as { jobId: JobId }).jobId
      const settled = await ctx.jobs.wait(jobId, 2_000, agent.id)
      expect(settled.status).toBe('failed')
      expect(settled.detail).toContain('MCP_TASK_EXPIRED')
      expect(server.getPollCount()).toBe(0)
      expect(server.cancelled).toEqual([])
    }

    // 2. Server returns JSON-RPC -32602 (unknown/expired task).
    {
      const { ctx, loop, server } = await setupJobHarness({
        server: {
          taskId: 'rpc-expired',
          onGet: () => ({ kind: 'error', code: -32602, message: 'task expired' }),
        },
        tasks: { initialPollIntervalMs: 5 },
      })
      const agent = await loop.create(SessionId('mcp-rpc-expired'), { provider: 'test-llm', model: 'test-model' })
      const startRes = await ctx.tools.execute({
        name: 'mcp__tasks__long_work',
        arguments: {},
        callId: ToolCallId('c-rpc-expired'),
        agent,
        signal: new AbortController().signal,
      })
      const jobId = (startRes.value as { jobId: JobId }).jobId
      const settled = await ctx.jobs.wait(jobId, 2_000, agent.id)
      expect(settled.status).toBe('failed')
      expect(settled.detail).toContain('MCP_TASK_EXPIRED')
      expect(server.cancelled).toEqual([])
    }

    // 3. Server returns JSON-RPC -32603 (internal server error) -> fails and attempts cancel.
    {
      const { ctx, loop, server } = await setupJobHarness({
        server: {
          taskId: 'rpc-internal',
          onGet: () => ({ kind: 'error', code: -32603, message: 'boom' }),
        },
        tasks: { initialPollIntervalMs: 5 },
      })
      const agent = await loop.create(SessionId('mcp-rpc-internal'), { provider: 'test-llm', model: 'test-model' })
      const startRes = await ctx.tools.execute({
        name: 'mcp__tasks__long_work',
        arguments: {},
        callId: ToolCallId('c-rpc-internal'),
        agent,
        signal: new AbortController().signal,
      })
      const jobId = (startRes.value as { jobId: JobId }).jobId
      const settled = await ctx.jobs.wait(jobId, 2_000, agent.id)
      expect(settled.status).toBe('failed')
      expect(settled.detail).toContain('MCP_TASK_SERVER_ERROR')
      expect(server.cancelled).toContain('rpc-internal')
    }

    // 4. Server reports status: failed, status: cancelled, isError result, and invalid result.
    for (const scenario of [
      {
        name: 'failed',
        state: { status: 'failed', error: { code: -32000, message: 'worker crashed' } },
        expectedStatus: 'failed' as const,
        expectedDetail: 'MCP_TASK_FAILED',
      },
      {
        name: 'cancelled',
        state: { status: 'cancelled' },
        expectedStatus: 'killed' as const,
        expectedDetail: 'cancelled by the server',
      },
      {
        name: 'isError',
        state: { status: 'completed', result: { content: [{ type: 'text', text: 'remote tool error' }], isError: true } },
        expectedStatus: 'failed' as const,
        expectedDetail: 'remote tool error',
      },
      {
        name: 'invalid-result',
        state: { status: 'completed', result: { content: 'not-an-array' } },
        expectedStatus: 'failed' as const,
        expectedDetail: 'invalid MCP result',
      },
      {
        name: 'unsupported-input',
        state: { status: 'input_required', inputRequests: { r: { method: 'roots/list' } } },
        expectedStatus: 'failed' as const,
        expectedDetail: 'MCP_TASK_UNSUPPORTED_INPUT',
      },
      {
        name: 'changed-taskId',
        state: { taskId: 'wrong-id', status: 'working' },
        expectedStatus: 'failed' as const,
        expectedDetail: 'MCP_TASK_PROTOCOL_ERROR',
      },
    ]) {
      const { ctx, loop } = await setupJobHarness({
        server: {
          taskId: `task-${scenario.name}`,
          onGet: () => ({ kind: 'task', state: scenario.state }),
        },
        tasks: { initialPollIntervalMs: 5 },
      })
      const agent = await loop.create(SessionId(`mcp-case-${scenario.name}`), { provider: 'test-llm', model: 'test-model' })
      const startRes = await ctx.tools.execute({
        name: 'mcp__tasks__long_work',
        arguments: {},
        callId: ToolCallId(`c-${scenario.name}`),
        agent,
        signal: new AbortController().signal,
      })
      const jobId = (startRes.value as { jobId: JobId }).jobId
      const settled = await ctx.jobs.wait(jobId, 2_000, agent.id)
      expect(settled.status).toBe(scenario.expectedStatus)
      expect(settled.detail).toContain(scenario.expectedDetail)
    }

    // 5. Connection disposal cancels active background job and sends tasks/cancel.
    {
      const { ctx, loop, server, handle } = await setupJobHarness({
        server: { taskId: 'dispose-task' },
        tasks: { initialPollIntervalMs: 20 },
      })
      const agent = await loop.create(SessionId('mcp-dispose'), { provider: 'test-llm', model: 'test-model' })
      const startRes = await ctx.tools.execute({
        name: 'mcp__tasks__long_work',
        arguments: {},
        callId: ToolCallId('c-dispose'),
        agent,
        signal: new AbortController().signal,
      })
      const jobId = (startRes.value as { jobId: JobId }).jobId
      await handle.dispose()
      const settled = await ctx.jobs.wait(jobId, 2_000, agent.id)
      expect(settled.status).toBe('killed')
      expect(settled.detail).toContain('MCP connection closed')
      expect(server.cancelled).toContain('dispose-task')
    }

    // 6. Unexpected transport close fails active background job without claiming cancellation.
    {
      const { ctx, loop, server } = await setupJobHarness({
        server: { taskId: 'drop-task' },
        tasks: { initialPollIntervalMs: 20 },
      })
      const agent = await loop.create(SessionId('mcp-drop'), { provider: 'test-llm', model: 'test-model' })
      const startRes = await ctx.tools.execute({
        name: 'mcp__tasks__long_work',
        arguments: {},
        callId: ToolCallId('c-drop'),
        agent,
        signal: new AbortController().signal,
      })
      const jobId = (startRes.value as { jobId: JobId }).jobId
      await server.serverTransport.close()
      const settled = await ctx.jobs.wait(jobId, 2_000, agent.id)
      expect(settled.status).toBe('failed')
      expect(settled.detail).toContain('MCP transport closed')
    }
  })

  it('cancels the remote task and reports the admission error when ctx.jobs.start fails', async () => {
    const { ctx, loop, server } = await setupJobHarness({
      server: { taskId: 'rejected-task' },
      mountToolJobs: false,
    })
    const agent = await loop.create(SessionId('mcp-no-controller'), { provider: 'test-llm', model: 'test-model' })
    const result = await ctx.tools.execute({
      name: 'mcp__tasks__long_work',
      arguments: {},
      callId: ToolCallId('c-no-ctrl'),
      agent,
      signal: new AbortController().signal,
    })
    expect(result.isError).toBe(true)
    expect(readText(result)).toContain('no job controller')
    await vi.waitFor(() => { expect(server.cancelled).toContain('rejected-task') })
  })

  it('expires an unattended inbox continuation when ttlMs elapses while waiting', async () => {
    const { ctx, loop } = await setupJobHarness({
      server: {
        taskId: 'inbox-ttl-task',
        ttlMs: 40,
        onGet: () => ({
          kind: 'task',
          state: {
            status: 'input_required',
            inputRequests: {
              q: {
                method: 'elicitation/create',
                params: { message: 'Wait too long', requestedSchema: { type: 'object', properties: {} } },
              },
            },
          },
        }),
      },
      tasks: { initialPollIntervalMs: 5, maxPollIntervalMs: 20 },
    })

    ctx.on('mcp/task-input', async () => ({ kind: 'queued', inboxItemId: 'inbox-ttl-1' }))
    const agent = await loop.create(SessionId('mcp-inbox-ttl'), { provider: 'test-llm', model: 'test-model' })
    const startRes = await ctx.tools.execute({
      name: 'mcp__tasks__long_work',
      arguments: {},
      callId: ToolCallId('c-inbox-ttl'),
      agent,
      signal: new AbortController().signal,
    })
    const jobId = (startRes.value as { jobId: JobId }).jobId
    const settled = await ctx.jobs.wait(jobId, 2_000, agent.id)
    expect(settled.status).toBe('failed')
    expect(settled.detail).toContain('MCP_TASK_EXPIRED')
  })

  it('handles job kill during an async inbox post and non-Error listener rejections cleanly', async () => {
    // 1. Job killed while the async mcp/task-input listener is still awaiting.
    {
      const { ctx, loop, server } = await setupJobHarness({
        server: {
          taskId: 'inbox-abort-during-post',
          onGet: () => ({
            kind: 'task',
            state: {
              status: 'input_required',
              inputRequests: {
                q: {
                  method: 'elicitation/create',
                  params: { message: 'Async post', requestedSchema: { type: 'object', properties: {} } },
                },
              },
            },
          }),
        },
        tasks: { initialPollIntervalMs: 5 },
      })
      const started: PromiseWithResolvers<void> = Promise.withResolvers()
      const release: PromiseWithResolvers<void> = Promise.withResolvers()
      ctx.on('mcp/task-input', async () => {
        started.resolve()
        await release.promise
        return { kind: 'queued', inboxItemId: 'late-item' }
      })
      const agent = await loop.create(SessionId('mcp-inbox-async-abort'), { provider: 'test-llm', model: 'test-model' })
      const startRes = await ctx.tools.execute({
        name: 'mcp__tasks__long_work',
        arguments: {},
        callId: ToolCallId('c-async-abort'),
        agent,
        signal: new AbortController().signal,
      })
      const jobId = (startRes.value as { jobId: JobId }).jobId
      await started.promise
      ctx.jobs.kill(jobId, agent.id, 'aborted during post')
      release.resolve()
      const settled = await ctx.jobs.wait(jobId, 2_000, agent.id)
      expect(settled.status).toBe('killed')
      expect(server.cancelled).toContain('inbox-abort-during-post')
    }

    // 2. Non-Error thrown by an inbox listener settles the job as failed without leaking stack traces.
    {
      const { ctx, loop } = await setupJobHarness({
        server: {
          taskId: 'inbox-string-throw',
          onGet: () => ({
            kind: 'task',
            state: {
              status: 'input_required',
              inputRequests: {
                q: {
                  method: 'elicitation/create',
                  params: { message: 'Throw string', requestedSchema: { type: 'object', properties: {} } },
                },
              },
            },
          }),
        },
        tasks: { initialPollIntervalMs: 5 },
      })
      ctx.on('mcp/task-input', async () => {
        throw 'inbox-unavailable'
      })
      const agent = await loop.create(SessionId('mcp-inbox-str-throw'), { provider: 'test-llm', model: 'test-model' })
      const startRes = await ctx.tools.execute({
        name: 'mcp__tasks__long_work',
        arguments: {},
        callId: ToolCallId('c-str-throw'),
        agent,
        signal: new AbortController().signal,
      })
      const jobId = (startRes.value as { jobId: JobId }).jobId
      const settled = await ctx.jobs.wait(jobId, 2_000, agent.id)
      expect(settled.status).toBe('failed')
      expect(settled.detail).toBe('inbox-unavailable')
    }
  })

  it('covers unowned background jobs, reasonless kill, foreground kill during ask, missing userQuestions, unhandled inbox, and tasks/update RPC errors', async () => {
    // 1. Unowned background job (no agent) with valid elicitation and no inbox listener -> declines cleanly.
    {
      const { ctx, server } = await setupJobHarness({
        server: {
          taskId: 'unowned-task',
          onGet: (_poll, updates) => {
            if (updates.length === 0) {
              return {
                kind: 'task',
                state: {
                  status: 'input_required',
                  inputRequests: {
                    q: {
                      method: 'elicitation/create',
                      params: { message: 'Unowned?', requestedSchema: { type: 'object', properties: {} } },
                    },
                  },
                },
              }
            }
            const action = (updates[0]?.inputResponses as Record<string, { action: string }>).q?.action
            return {
              kind: 'task',
              state: { status: 'completed', result: { content: [{ type: 'text', text: `unowned:${action}` }] } },
            }
          },
        },
        tasks: { initialPollIntervalMs: 5 },
      })
      const startRes = await ctx.tools.execute({
        name: 'mcp__tasks__long_work',
        arguments: {},
        callId: ToolCallId('c-unowned'),
        signal: new AbortController().signal,
      })
      const jobId = (startRes.value as { jobId: JobId }).jobId
      const settled = await ctx.jobs.wait(jobId, 2_000)
      expect(settled.status).toBe('completed')
      expect(ctx.jobs.read(jobId).result).toBe('unowned:decline')
      expect(server.updates).toHaveLength(1)
    }

    // 2. Reasonless job_kill followed by second kill (idempotent abort guard).
    {
      const { ctx, loop, server } = await setupJobHarness({
        server: { taskId: 'kill-no-reason' },
        tasks: { initialPollIntervalMs: 25 },
      })
      const agent = await loop.create(SessionId('mcp-kill-plain'), { provider: 'test-llm', model: 'test-model' })
      const startRes = await ctx.tools.execute({
        name: 'mcp__tasks__long_work',
        arguments: {},
        callId: ToolCallId('c-kill-plain'),
        agent,
        signal: new AbortController().signal,
      })
      const jobId = (startRes.value as { jobId: JobId }).jobId
      expect(ctx.jobs.kill(jobId, agent.id)).toBe('requested')
      expect(ctx.jobs.kill(jobId, agent.id)).toBe('requested')
      const settled = await ctx.jobs.wait(jobId, 2_000, agent.id)
      expect(settled.status).toBe('killed')
      expect(server.cancelled).toContain('kill-no-reason')
    }

    // 3. Foreground turn without userQuestions mounted routes directly to unattended inbox, and tasks/update RPC error fails cleanly.
    {
      const { ctx, loop } = await setupJobHarness({
        mountUserQuestions: false,
        server: {
          taskId: 'no-uq-update-fail',
          onGet: () => ({
            kind: 'task',
            state: {
              status: 'input_required',
              inputRequests: {
                q: {
                  method: 'elicitation/create',
                  params: { message: 'No userQuestions', requestedSchema: { type: 'object', properties: {} } },
                },
              },
            },
          }),
          onUpdate: () => ({ error: { code: -32603, message: 'update failed' } }),
        },
        tasks: { initialPollIntervalMs: 5 },
      })
      let outputText = ''
      ctx.llm.registerAdapter(['test-llm'], scriptedAdapter([
        () => toolCallChunks('nuq-start', 'mcp__tasks__long_work', {}),
        (req) => {
          const jobId = /mcp-[0-9a-f]{16}/.exec(req)![0]
          return toolCallChunks('nuq-wait', 'job_output', { job_id: jobId, wait: true, timeout_ms: 5_000 })
        },
        (req) => {
          outputText = req
          return textChunks('Observed update failure.')
        },
      ]))
      const agent = await loop.create(SessionId('mcp-no-uq'), { provider: 'test-llm', model: 'test-model' })
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Go.' }], source: { kind: 'user' } }))
      await agent.whenIdle()
      expect(outputText).toContain('MCP_TASK_SERVER_ERROR')
    }

    // 4. Job killed while waiting on foreground userQuestions.ask aborts the question and cancels the task.
    {
      const { ctx, loop, server } = await setupJobHarness({
        server: {
          taskId: 'fg-kill-ask',
          onGet: () => ({
            kind: 'task',
            state: {
              status: 'input_required',
              inputRequests: {
                q: {
                  method: 'elicitation/create',
                  params: { message: 'Hold on', requestedSchema: { type: 'object', properties: {} } },
                },
              },
            },
          }),
        },
        tasks: { initialPollIntervalMs: 5, inputTimeoutMs: 5_000 },
      })
      const askStarted: PromiseWithResolvers<void> = Promise.withResolvers()
      ctx.on('user-questions/request', (request) => {
        askStarted.resolve()
        return new Promise((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
        })
      })
      let killedJobId: JobId | undefined
      ctx.llm.registerAdapter(['test-llm'], scriptedAdapter([
        () => toolCallChunks('fgk-start', 'mcp__tasks__long_work', {}),
        (req) => {
          killedJobId = /mcp-[0-9a-f]{16}/.exec(req)![0] as JobId
          return toolCallChunks('fgk-wait', 'job_output', { job_id: killedJobId, wait: true, timeout_ms: 5_000 })
        },
        () => textChunks('Cancelled.'),
      ]))
      const agent = await loop.create(SessionId('mcp-fg-kill'), { provider: 'test-llm', model: 'test-model' })
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Wait then cancel.' }], source: { kind: 'user' } }))
      await askStarted.promise
      ctx.jobs.kill(killedJobId!, agent.id, 'user stopped job')
      await agent.whenIdle()
      expect(server.cancelled).toContain('fg-kill-ask')
    }

    // 5. Foreground polling mode (no ctx.jobs mounted) with valid elicitation and no inbox listener.
    {
      const ctx = new Context()
      onTestFinished(() => ctx.fiber.dispose())
      await mountAgentLoopTestDependencies(ctx)
      const server = await createFakeTaskServer({
        taskId: 'no-jobs-fg',
        onGet: (_poll, updates) => {
          if (updates.length === 0) {
            return {
              kind: 'task',
              state: {
                status: 'input_required',
                inputRequests: {
                  q: {
                    method: 'elicitation/create',
                    params: { message: 'No jobs', requestedSchema: { type: 'object', properties: {} } },
                  },
                },
              },
            }
          }
          return { kind: 'task', state: { status: 'completed', result: { content: [{ type: 'text', text: 'fg-done' }] } } }
        },
      })
      mockTransport.mockReturnValue(server.clientTransport)
      const handle = startConnection(
        ctx,
        {
          transport: 'stdio',
          serverName: 'tasks',
          command: '',
          args: [],
          env: {},
          cwd: '',
          toolCallTimeoutMs: 5_000,
          failOnStartupError: true,
          tasks: { initialPollIntervalMs: 5 },
        },
        resolveReconnectPolicy({ enabled: false }, 'tasks'),
      )
      onTestFinished(() => handle.dispose())
      expect(await handle.ready).toEqual({})
      const res = await ctx.tools.execute({
        name: 'mcp__tasks__long_work',
        arguments: {},
        callId: ToolCallId('c-no-jobs'),
        signal: new AbortController().signal,
      })
      expect(res.isError).toBe(false)
      expect(readText(res)).toBe('fg-done')
    }

    // 6. Transport closing mid-tasks/update propagates the non-ProtocolError cleanly.
    {
      const serverRef: { current?: Awaited<ReturnType<typeof createFakeTaskServer>> } = {}
      const { ctx, loop, server } = await setupJobHarness({
        server: {
          taskId: 'drop-on-update',
          onGet: () => ({
            kind: 'task',
            state: {
              status: 'input_required',
              inputRequests: {
                q: {
                  method: 'elicitation/create',
                  params: { message: 'Drop on update', requestedSchema: { type: 'object', properties: {} } },
                },
              },
            },
          }),
          onUpdate: () => {
            void serverRef.current?.serverTransport.close()
            return { drop: true }
          },
        },
        tasks: { initialPollIntervalMs: 5 },
      })
      serverRef.current = server
      const agent = await loop.create(SessionId('mcp-drop-update'), { provider: 'test-llm', model: 'test-model' })
      const startRes = await ctx.tools.execute({
        name: 'mcp__tasks__long_work',
        arguments: {},
        callId: ToolCallId('c-drop-update'),
        agent,
        signal: new AbortController().signal,
      })
      const jobId = (startRes.value as { jobId: JobId }).jobId
      const settled = await ctx.jobs.wait(jobId, 2_000, agent.id)
      expect(settled.status).toBe('failed')
    }
  })

  it('collects a settled job with job_output in a later user turn under quiet completion delivery', async () => {
    const { ctx, loop, server } = await setupJobHarness({
      completionDelivery: 'quiet',
      server: { taskId: 'later-turn-task' },
      tasks: { initialPollIntervalMs: 5, maxPollIntervalMs: 20 },
    })
    let jobId = ''
    let collected = ''
    ctx.llm.registerAdapter(['test-llm'], scriptedAdapter([
      () => toolCallChunks('lt-start', 'mcp__tasks__long_work', {}),
      (req) => {
        jobId = /mcp-[0-9a-f]{16}/.exec(req)![0]
        return textChunks('Started; will collect later.')
      },
      () => toolCallChunks('lt-collect', 'job_output', { job_id: jobId }),
      (req) => {
        collected = req
        return textChunks('Collected.')
      },
    ]))
    const agent = await loop.create(SessionId('mcp-later-turn'), { provider: 'test-llm', model: 'test-model' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Start the task.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(ctx.jobs.get(jobId as JobId, agent.id).status).toBe('running')

    server.setReply({
      kind: 'task',
      state: { status: 'completed', result: { content: [{ type: 'text', text: 'LATER_TURN_RESULT' }] } },
    })
    const settled = await ctx.jobs.wait(jobId as JobId, 5_000, agent.id)
    expect(settled.status).toBe('completed')
    // Quiet delivery queued no wakeup: the agent stays idle until the user asks again.
    expect(agent.status).toBe('idle')
    expect(collected).toBe('')

    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Collect it.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(collected).toContain('LATER_TURN_RESULT')

    const types: (string | undefined)[] = []
    for (let i = 0; i < agent.session.seq; i++) types.push(agent.session.eventAt(SessionSeq(i))?.type)
    const firstTurnEnd = types.indexOf('turn/end')
    expect(types.indexOf('job/settled')).toBeGreaterThan(firstTurnEnd)
    expect(types.filter(type => type === 'turn/end')).toHaveLength(2)
  })

  it('renders image blocks of a completed job result with a text-only diagnostic', async () => {
    const { ctx, loop } = await setupJobHarness({
      server: {
        taskId: 'image-task',
        onGet: () => ({
          kind: 'task',
          state: {
            status: 'completed',
            result: {
              content: [
                { type: 'text', text: 'caption' },
                { type: 'image', mimeType: 'image/png', data: 'AAAA' },
              ],
            },
          },
        }),
      },
    })
    const agent = await loop.create(SessionId('mcp-image-job'), { provider: 'test-llm', model: 'test-model' })
    const startRes = await ctx.tools.execute({
      name: 'mcp__tasks__long_work',
      arguments: {},
      callId: ToolCallId('c-image'),
      agent,
      signal: new AbortController().signal,
    })
    const jobId = (startRes.value as { jobId: JobId }).jobId
    await ctx.jobs.wait(jobId, 2_000, agent.id)
    const { result } = ctx.jobs.read(jobId, agent.id)
    expect(result).toContain('caption')
    expect(result).toContain('[image unavailable: image/png; background job results are delivered as text;')
  })

  it('anchors the task TTL at the server createdAt and caps it by the first observation under clock skew', async () => {
    const policy = { initialPollIntervalMs: 5, maxPollIntervalMs: 20 }
    // Created 10s before the first poll with a 10.4s TTL: the server expires it 0.4s after the handle arrives.
    {
      const createdAt = new Date(Date.now() - 10_000).toISOString()
      const { ctx, loop } = await setupJobHarness({ server: { taskId: 'ttl-created', ttlMs: 10_400, createdAt }, tasks: policy })
      const agent = await loop.create(SessionId('mcp-ttl-created'), { provider: 'test-llm', model: 'test-model' })
      const startRes = await ctx.tools.execute({
        name: 'mcp__tasks__long_work',
        arguments: {},
        callId: ToolCallId('c-ttl-created'),
        agent,
        signal: new AbortController().signal,
      })
      const jobId = (startRes.value as { jobId: JobId }).jobId
      const settled = await ctx.jobs.wait(jobId, 3_000, agent.id)
      expect(settled.status).toBe('failed')
      expect(settled.detail).toContain('MCP_TASK_EXPIRED')
    }
    // A createdAt a minute in the future means the server clock is ahead: the TTL counts from the first observation.
    {
      const createdAt = new Date(Date.now() + 60_000).toISOString()
      const { ctx, loop } = await setupJobHarness({ server: { taskId: 'ttl-skew', ttlMs: 300, createdAt }, tasks: policy })
      const agent = await loop.create(SessionId('mcp-ttl-skew'), { provider: 'test-llm', model: 'test-model' })
      const startRes = await ctx.tools.execute({
        name: 'mcp__tasks__long_work',
        arguments: {},
        callId: ToolCallId('c-ttl-skew'),
        agent,
        signal: new AbortController().signal,
      })
      const jobId = (startRes.value as { jobId: JobId }).jobId
      const settled = await ctx.jobs.wait(jobId, 3_000, agent.id)
      expect(settled.status).toBe('failed')
      expect(settled.detail).toContain('MCP_TASK_EXPIRED')
    }
    expect(taskTtlAnchor('2026-07-28T00:00:00Z', Date.parse('2026-07-28T00:00:05Z'))).toBe(Date.parse('2026-07-28T00:00:00Z'))
    expect(taskTtlAnchor('2026-07-28T00:00:10Z', Date.parse('2026-07-28T00:00:05Z'))).toBe(Date.parse('2026-07-28T00:00:05Z'))
  })

  it('declines unattended input with a logged MCP_TASK_INPUT_DECLINED reason and hands the inbox its task deadline', async () => {
    const createdAt = new Date(Date.now() - 1_000).toISOString()
    const inputRequests = {
      q: {
        method: 'elicitation/create',
        params: { message: 'Need a value', requestedSchema: { type: 'object', properties: {} } },
      },
    }
    const run = async (name: string, listen?: (ctx: Context) => void) => {
      const { ctx, loop } = await setupJobHarness({
        server: {
          taskId: name,
          ttlMs: 5_000,
          createdAt,
          onGet: (_poll, updates) => updates.length === 0
            ? { kind: 'task', state: { status: 'input_required', inputRequests } }
            : { kind: 'task', state: { status: 'completed', result: { content: [{ type: 'text', text: 'ok' }] } } },
        },
        tasks: { initialPollIntervalMs: 5, maxPollIntervalMs: 20, maxDurationMs: 60_000 },
      })
      const warnings: string[] = []
      vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => { warnings.push(String(message)) })
      listen?.(ctx)
      const agent = await loop.create(SessionId(`mcp-${name}`), { provider: 'test-llm', model: 'test-model' })
      const res = await ctx.tools.execute({
        name: 'mcp__tasks__long_work',
        arguments: {},
        callId: ToolCallId(`c-${name}`),
        agent,
        signal: new AbortController().signal,
      })
      const jobId = (res.value as { jobId: JobId }).jobId
      expect((await ctx.jobs.wait(jobId, 3_000, agent.id)).status).toBe('completed')
      return warnings
    }

    // No inbox composed: nothing claims the waterfall.
    const unclaimed = await run('unclaimed')
    expect(unclaimed.some(line => line.includes('MCP_TASK_INPUT_DECLINED') && line.includes('no inbox provider'))).toBe(true)

    // A claimed request carries the task's deadline and may decline with its own reason.
    let captured: McpTaskInputRequest | undefined
    const claimed = await run('claimed', (ctx) => {
      ctx.on('mcp/task-input', async (request) => {
        captured = request
        queueMicrotask(() => { request.continueWith({ kind: 'declined', reason: 'the inbox item expired' }) })
        return { kind: 'queued' }
      })
    })
    expect(captured?.expiresAt).toBe(Date.parse(createdAt) + 5_000)
    expect(claimed.some(line => line.includes('MCP_TASK_INPUT_DECLINED') && line.includes('the inbox item expired'))).toBe(true)
  })

  it('constructs McpTaskError with machine code, taskId, rpcCode, and cause', () => {
    const cause = new Error('root')
    const error = new McpTaskError('MCP_TASK_FAILED', 'failed remotely', { taskId: 't-1', rpcCode: -32000, cause })
    expect(error.name).toBe('McpTaskError')
    expect(error.code).toBe('MCP_TASK_FAILED')
    expect(error.taskId).toBe('t-1')
    expect(error.rpcCode).toBe(-32000)
    expect(error.cause).toBe(cause)
  })
})
