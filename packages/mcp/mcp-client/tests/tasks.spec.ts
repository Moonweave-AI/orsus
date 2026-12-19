/** Task extension traffic through the real SDK and ToolRuntime, without sockets or subprocesses. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { InMemoryTransport, specTypeSchemas, Client, type JSONRPCMessage, type Transport } from '@modelcontextprotocol/client'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime, { type ToolExecutionToken } from '@moonweaveai/orsus-tools'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { apply, Config } from '../src/index.ts'
import { startConnection, resolveReconnectPolicy } from '../src/connection.ts'
import { createFileUnreconciledTaskStore, installTasks, resolveTaskPolicy, TASKS_EXTENSION, type McpUnreconciledTask } from '../src/tasks.ts'
import { renderTaskToolResult } from '../src/tools.ts'

function tempLedgerPath(): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-tasks-ledger-'))
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
  return { dir, file: join(dir, 'tasks.json') }
}

const { mockTransport } = vi.hoisted(() => ({ mockTransport: vi.fn<() => Transport>() }))
vi.mock('../src/transport.ts', () => ({ createTransport: mockTransport }))

const base = {
  taskId: 'opaque-task', status: 'working', createdAt: '2026-07-28T00:00:00Z',
  lastUpdatedAt: '2026-07-28T00:00:00Z', ttlMs: null, pollIntervalMs: 1,
}
const output = { content: [{ type: 'text', text: 'finished' }] }

async function fixture(
  states: Record<string, unknown>[],
  options: { timeout?: number; declared?: boolean; seed?: object; failCancel?: boolean } = {},
) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  mockTransport.mockReturnValue(clientTransport)
  const seen: JSONRPCMessage[] = []
  const errors: string[] = []
  ctx.logger.warn = (message: unknown) => { errors.push(String(message)) }
  serverTransport.onmessage = (message) => {
    seen.push(message)
    if (!('method' in message) || !('id' in message)) return
    let result: Record<string, unknown>
    switch (message.method) {
      case 'server/discover':
        result = { supportedVersions: ['2026-07-28'], capabilities: {
          tools: {}, ...options.declared === false ? {} : { extensions: { [TASKS_EXTENSION]: {} } },
        }, ttlMs: 0, cacheScope: 'private', _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'tasks', version: '1' } } }
        break
      case 'tools/list':
        result = { tools: [{ name: 'work', inputSchema: { type: 'object' } }], ttlMs: 0, cacheScope: 'private' }
        break
      case 'tools/call': result = { ...base, ...options.seed, resultType: 'task' }; break
      case 'tasks/get': result = { ...base, ...states.shift() }; break
      case 'tasks/cancel':
        if (options.failCancel) {
          void serverTransport.send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'cancel failed' } })
          return
        }
        result = {}
        break
      default: result = {}
    }
    void serverTransport.send({ jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', ...result } })
  }
  await serverTransport.start()
  onTestFinished(() => serverTransport.close())
  const { file } = tempLedgerPath()
  const handle = startConnection(ctx, {
    transport: 'stdio', serverName: 'tasks', command: '', args: [], env: {}, cwd: '',
    toolCallTimeoutMs: options.timeout ?? 5000, taskPollIntervalMs: 1, failOnStartupError: true,
  }, resolveReconnectPolicy({ enabled: false }, 'tasks'), undefined, createFileUnreconciledTaskStore(file))
  onTestFinished(() => handle.dispose())
  expect(await handle.ready).toEqual({})
  const execute = (signal = new AbortController().signal) => ctx.tools.execute({
    name: 'mcp__tasks__work', arguments: {}, callId: ToolCallId('tasks'), signal,
  })
  return { execute, seen, errors, handle }
}

describe('MCP Tasks extension', () => {
  it('polls to final output and sends version and extension metadata on every request', async () => {
    const { execute, seen } = await fixture([{ status: 'working' }, { status: 'completed', result: output }])
    const result = await execute()
    if (result.isError) throw new Error(JSON.stringify(result))
    expect(result).toMatchObject({ isError: false, value: output })
    expect(seen.filter(message => 'method' in message && message.method === 'tasks/get')).toHaveLength(2)
    for (const message of seen) {
      if (!('method' in message) || !('id' in message)) continue
      expect(message.params?._meta).toMatchObject({
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientCapabilities': { extensions: { [TASKS_EXTENSION]: {} } },
      })
    }
  })

  it('declines task elicitation once per key via tasks/update', async () => {
    const input = { status: 'input_required', inputRequests: { consent: { method: 'elicitation/create', params: {} } } }
    const { execute, seen } = await fixture([input, input, { status: 'completed', result: output }])
    expect((await execute()).isError).toBe(false)
    const updates = seen.filter(message => 'method' in message && message.method === 'tasks/update')
    expect(updates).toHaveLength(1)
    const response = { action: 'decline' }
    expect(specTypeSchemas.ElicitResult['~standard'].validate(response)).not.toHaveProperty('issues')
    expect(updates[0]).toMatchObject({ params: {
      taskId: base.taskId, inputResponses: { consent: { action: 'decline' } },
    } })
  })

  it.each([
    { status: 'failed', error: { code: -32000, message: 'remote failure' } },
    { status: 'cancelled' },
    { status: 'completed', result: { content: 'invalid' } },
    { status: 'completed', result: { content: [], isError: true } },
    { status: 'invented' },
    { status: 'input_required', inputRequests: { roots: { method: 'roots/list' } } },
    { taskId: 'another-task' },
    { pollIntervalMs: 2 ** 32 },
  ])('contains invalid or unsuccessful task state %j', async (state) => {
    const { execute } = await fixture([state])
    expect((await execute()).isError).toBe(true)
  })

  it('uses the configured fallback interval when the server omits one', async () => {
    const { execute } = await fixture([{ status: 'working', pollIntervalMs: undefined },
      { status: 'completed', result: output }], { seed: { pollIntervalMs: undefined } })
    expect((await execute()).isError).toBe(false)
  })

  it('rejects undeclared task support', async () => {
    const { execute, seen } = await fixture([], { declared: false })
    expect((await execute()).isError).toBe(true)
    expect(seen.some(message => 'method' in message && message.method === 'tasks/get')).toBe(false)
  })

  it('rejects malformed task handles', async () => {
    const { execute } = await fixture([], { seed: { taskId: '' } })
    expect((await execute()).isError).toBe(true)
  })

  it('cancels the remote task when the caller aborts while polling', async () => {
    const { execute, seen } = await fixture([])
    const controller = new AbortController()
    const execution = execute(controller.signal)
    await vi.waitFor(() => { expect(seen.some(message => 'method' in message && message.method === 'tasks/get')).toBe(true) })
    controller.abort()
    expect((await execution).isError).toBe(true)
    await vi.waitFor(() => { expect(seen.some(message => 'method' in message && message.method === 'tasks/cancel')).toBe(true) })
  })

  it('reports an unknown remote outcome when cancellation fails', async () => {
    const { execute, errors } = await fixture([], { timeout: 20, failCancel: true })
    expect((await execute()).isError).toBe(true)
    await vi.waitFor(() => { expect(errors.some(message => message.includes('remote outcome is unknown'))).toBe(true) })
  })

  it('uses the original tool deadline for the entire polling lifetime', async () => {
    const { execute, seen } = await fixture([], { timeout: 20 })
    expect((await execute()).isError).toBe(true)
    await vi.waitFor(() => { expect(seen.some(message => 'method' in message && message.method === 'tasks/cancel')).toBe(true) })
  })
})


async function adapter(options: {
  stream?: boolean
  failCancel?: boolean
  failSend?: boolean
  holdCancel?: Promise<void>
  silent?: boolean
  failTaskSend?: boolean
} = {}) {
  const received: JSONRPCMessage[] = []
  const sent: JSONRPCMessage[] = []
  const report = vi.fn()
  const transport: Transport = {
    ...options.stream === undefined ? {} : { hasPerRequestStream: options.stream },
    start: async () => {}, close: async () => {},
    onmessage: (message) => { received.push(message) },
    onclose: vi.fn(),
    send: async (message) => {
      sent.push(message)
      if (options.failSend || (options.failTaskSend && 'method' in message && message.method.startsWith('tasks/'))) {
        throw new Error('send failed')
      }
      if ('method' in message && message.method === 'tasks/cancel') await options.holdCancel
      if (!options.silent && 'method' in message && 'id' in message && message.method.startsWith('tasks/')) {
        queueMicrotask(() => transport.onmessage?.(options.failCancel && message.method === 'tasks/cancel'
          ? { jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'cancel failed' } }
          : { jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', ...base } }))
      }
    },
  }
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const client = new Client({ name: 'tasks-adapter-test', version: '1' })
  vi.spyOn(client, 'getServerCapabilities').mockReturnValue({ extensions: { [TASKS_EXTENSION]: {} } })
  const { file } = tempLedgerPath()
  const controllerHandle = installTasks({
    ctx,
    client,
    transport,
    serverName: 'tasks',
    policy: resolveTaskPolicy({ taskPollIntervalMs: 1 }, 'tasks'),
    requestTimeoutMs: 100,
    renderResult: renderTaskToolResult,
    unreconciledStore: createFileUnreconciledTaskStore(file),
    reportCancelFailure: report,
  })
  const stop = () => controllerHandle.dispose()
  onTestFinished(stop)
  const controller = new AbortController()
  await transport.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {} }, { requestSignal: controller.signal })
  return { transport, stop, controller, received, sent, report }
}

describe('Tasks transport lifecycle', () => {
  it('rejects admission while disposal drains an existing task', async () => {
    const acknowledgement: PromiseWithResolvers<void> = Promise.withResolvers()
    const { transport, stop, received, sent } = await adapter({ holdCancel: acknowledgement.promise })
    transport.onmessage?.({ jsonrpc: '2.0', id: 1, result: { resultType: 'task', ...base } })
    const stopping = stop()
    await expect(transport.send({ jsonrpc: '2.0', id: 2, method: 'tools/call' })).rejects.toThrow('stopping')
    acknowledgement.resolve()
    await stopping
    expect(received).toEqual([])
    expect(sent.filter(message => 'method' in message && message.method === 'tools/call')).toHaveLength(1)
  })

  it('cancels on per-request stream abort and reports a failed acknowledgement', async () => {
    const { transport, controller, stop, report, sent } = await adapter({ stream: true, failCancel: true })
    transport.onmessage?.({ jsonrpc: '2.0', id: 1, result: { resultType: 'task', ...base } })
    controller.abort()
    await stop()
    expect(report).toHaveBeenCalledOnce()
    expect(sent.some(message => 'method' in message && message.method === 'tasks/cancel')).toBe(true)
  })

  it('stops polling when the underlying transport closes', async () => {
    const { transport, stop, sent } = await adapter()
    transport.onmessage?.({ jsonrpc: '2.0', id: 1, result: { resultType: 'task', ...base } })
    transport.onclose?.()
    await stop()
    expect(sent.some(message => 'method' in message && message.method === 'tasks/cancel')).toBe(false)
  })

  it('passes ordinary results and unrelated notifications through without polling', async () => {
    const { transport, received } = await adapter()
    const notification = { jsonrpc: '2.0', method: 'notifications/message' } as const
    const ordinary = { jsonrpc: '2.0', id: 1, result: { resultType: 'complete', ...output } } as const
    transport.onmessage?.(notification)
    transport.onmessage?.(ordinary)
    transport.onmessage?.({ jsonrpc: '2.0', id: 'unrelated-id', error: { code: -32603, message: 'unrelated' } })
    transport.onmessage?.({ jsonrpc: '2.0', id: 99, error: { code: -32603, message: 'unrelated' } })
    expect(received).toHaveLength(4)
  })

  it('passes responses with an undefined id through without polling', async () => {
    const { transport, received, sent } = await adapter()
    const response: JSONRPCMessage = { jsonrpc: '2.0', id: undefined, error: { code: -32700, message: 'Parse error' } }
    transport.onmessage?.(response)
    expect(received).toEqual([response])
    expect(sent).toHaveLength(1)
  })

  it('ignores duplicate handles while one driver owns the response', async () => {
    const { transport, stop, sent } = await adapter()
    const handle = { jsonrpc: '2.0', id: 1, result: { resultType: 'task', ...base } } as const
    transport.onmessage?.(handle)
    transport.onmessage?.(handle)
    await stop()
    expect(sent.filter(message => 'method' in message && message.method === 'tasks/cancel')).toHaveLength(1)
  })

  it('cleans up an outgoing request whose transport send fails', async () => {
    await expect(adapter({ failSend: true })).rejects.toThrow('send failed')
  })

  it('handles an already aborted per-request stream without retaining its request', async () => {
    const { transport, controller, received } = await adapter()
    controller.abort()
    await transport.send({ jsonrpc: '2.0', id: 2, method: 'tools/call' }, { requestSignal: controller.signal })
    transport.onmessage?.({ jsonrpc: '2.0', id: 2, error: { code: -32603, message: 'late' } })
    expect(received).toHaveLength(1)
  })

  it('forwards cancellation of an ordinary non-task request', async () => {
    const { transport, sent } = await adapter()
    await transport.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: {} })
    await transport.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } })
    expect(sent.at(-1)).toMatchObject({ method: 'notifications/cancelled' })
  })

  it('times out a task poll and reports cancellation acknowledgement timeout', async () => {
    const { transport, received, report } = await adapter({ silent: true })
    transport.onmessage?.({ jsonrpc: '2.0', id: 1, result: { resultType: 'task', ...base } })
    await vi.waitFor(() => { expect(received).toHaveLength(1) })
    expect(received[0]).toHaveProperty('error')
    expect(report).toHaveBeenCalledOnce()
  })

  it('contains polling send failures and reports failed remote cancellation', async () => {
    const { transport, received, report } = await adapter({ failTaskSend: true })
    transport.onmessage?.({ jsonrpc: '2.0', id: 1, result: { resultType: 'task', ...base } })
    await vi.waitFor(() => { expect(received).toHaveLength(1) })
    expect(received[0]).toHaveProperty('error')
    expect(report).toHaveBeenCalledOnce()
  })

  it('settles cancellation acknowledgement waits when the transport closes', async () => {
    const acknowledgement: PromiseWithResolvers<void> = Promise.withResolvers()
    const { transport, stop, sent, report } = await adapter({ holdCancel: acknowledgement.promise })
    transport.onmessage?.({ jsonrpc: '2.0', id: 1, result: { resultType: 'task', ...base } })
    const stopped = stop()
    await vi.waitFor(() => {
      expect(sent.some(message => 'method' in message && message.method === 'tasks/cancel')).toBe(true)
    })
    transport.onclose?.()
    await stopped
    acknowledgement.resolve()
    expect(report).toHaveBeenCalledOnce()
  })
})

describe('Tasks polling configuration', () => {
  it('resolves the minimum polling interval from configuration', () => {
    expect(Config({ transport: 'stdio', serverName: 'tasks', command: 'fixture' }).taskPollIntervalMs).toBe(1000)
  })

  it.each([0, -1, 0.5, Number.NaN, 2 ** 32])('rejects polling interval %s before registration', async (taskPollIntervalMs) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await expect(apply(ctx, {
      transport: 'stdio', serverName: 'tasks', command: '', args: [], env: {}, cwd: '',
      toolCallTimeoutMs: 1000, failOnStartupError: false, taskPollIntervalMs,
    })).rejects.toThrow('taskPollIntervalMs')
    expect(() => Config({ transport: 'stdio', serverName: 'tasks', command: 'fixture', taskPollIntervalMs })).toThrow()
  })
})

describe('Durable unreconciled task ledger and retry gate (Q02-10)', () => {
  it('persists unknown outcomes across restart/new controller, blocks re-dispatch until cleared, and fails closed on corrupt ledger', async () => {
    const { file } = tempLedgerPath()
    const firstStore = createFileUnreconciledTaskStore(file)
    firstStore.record({
      serverName: 'srv',
      rawName: 'deploy',
      taskId: 'task-42',
      createdAt: '2026-07-28T00:00:00Z',
      ttlMs: null,
      reason: 'disconnect',
      recordedAt: 1_700_000_000_000,
    })
    expect(readFileSync(file, 'utf8')).toContain('task-42')

    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const client = new Client({ name: 'restarted-client', version: '1' })
    const callToolSpy = vi.spyOn(client, 'callTool')
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    onTestFinished(() => serverTransport.close())
    const restarted = installTasks({
      ctx,
      client,
      transport: clientTransport,
      serverName: 'srv',
      policy: resolveTaskPolicy({ taskPollIntervalMs: 10 }, 'srv'),
      requestTimeoutMs: 100,
      renderResult: renderTaskToolResult,
      unreconciledStore: createFileUnreconciledTaskStore(file),
      reportCancelFailure: vi.fn(),
    })
    onTestFinished(() => restarted.dispose())
    expect(restarted.listUnreconciledTasks()).toHaveLength(1)
    await expect(restarted.callTool(
      { name: 'deploy', inputSchema: { type: 'object' } },
      {},
      {
        signal: new AbortController().signal,
        callId: ToolCallId('retry-1'),
        rootCallId: ToolCallId('retry-1'),
        token: Symbol('retry-1') as ToolExecutionToken,
        name: 'deploy',
        arguments: {},
      },
      100,
    )).rejects.toMatchObject({ code: 'MCP_TASK_OUTCOME_UNKNOWN', taskId: 'task-42' })
    expect(callToolSpy).not.toHaveBeenCalled()

    expect(restarted.clearUnreconciledTask('task-42')).toBe(true)
    expect(restarted.listUnreconciledTasks()).toEqual([])

    writeFileSync(file, '{not-json', 'utf8')
    expect(() => createFileUnreconciledTaskStore(file).list('srv')).toThrow(/Failed to read unreconciled MCP task ledger/)
  })

  it('persists disconnect outcome on foreground polling without ctx.jobs and blocks fresh retry with zero wire tools/call (Q02-10)', async () => {
    const { file } = tempLedgerPath()
    const ctx1 = new Context()
    onTestFinished(() => ctx1.fiber.dispose())
    const client1 = new Client({ name: 'fg-client-1', version: '1' })
    const [clientTransport1, serverTransport1] = InMemoryTransport.createLinkedPair()
    serverTransport1.onmessage = (message) => {
      if (!('method' in message) || !('id' in message)) return
      if (message.method === 'tools/call') {
        void serverTransport1.send({ jsonrpc: '2.0', id: message.id, result: { ...base, taskId: 'fg-task-1', resultType: 'task' } })
        return
      }
      if (message.method === 'tasks/get') {
        void serverTransport1.close()
        return
      }
      if (message.method === 'initialize') {
        void serverTransport1.send({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: '2025-11-25',
            capabilities: { tools: {}, extensions: { [TASKS_EXTENSION]: {} } },
            serverInfo: { name: 'fg-srv', version: '1' },
          },
        })
        return
      }
      const result = message.method === 'server/discover'
        ? {
          supportedVersions: ['2026-07-28'],
          capabilities: { tools: {}, extensions: { [TASKS_EXTENSION]: {} } },
          ttlMs: 0,
          cacheScope: 'private',
          _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'fg-srv', version: '1' } },
        }
        : message.method === 'tools/list'
          ? { tools: [{ name: 'deploy', inputSchema: { type: 'object' } }], ttlMs: 0, cacheScope: 'private' }
          : {}
      void serverTransport1.send({ jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', ...result } })
    }
    await serverTransport1.start()
    await client1.connect(clientTransport1)
    const controller1 = installTasks({
      ctx: ctx1,
      client: client1,
      transport: clientTransport1,
      serverName: 'fg-srv',
      policy: resolveTaskPolicy({ taskPollIntervalMs: 1 }, 'fg-srv'),
      requestTimeoutMs: 1000,
      renderResult: renderTaskToolResult,
      unreconciledStore: createFileUnreconciledTaskStore(file),
      reportCancelFailure: vi.fn(),
    })
    onTestFinished(() => controller1.dispose())

    await expect(controller1.callTool(
      { name: 'deploy', inputSchema: { type: 'object' } },
      {},
      {
        signal: new AbortController().signal,
        callId: ToolCallId('fg-1'),
        rootCallId: ToolCallId('fg-1'),
        token: Symbol('fg-1') as ToolExecutionToken,
        name: 'deploy',
        arguments: {},
      },
      1000,
    )).rejects.toMatchObject({ code: 'MCP_TASK_OUTCOME_UNKNOWN', taskId: 'fg-task-1' })

    const persisted = createFileUnreconciledTaskStore(file).list('fg-srv')
    expect(persisted).toHaveLength(1)
    expect(persisted[0]).toMatchObject({ serverName: 'fg-srv', rawName: 'deploy', taskId: 'fg-task-1', reason: 'disconnect' })

    // Fresh controller sharing the durable store rejects retry with zero wire tools/call.
    const ctx2 = new Context()
    onTestFinished(() => ctx2.fiber.dispose())
    const client2 = new Client({ name: 'fg-client-2', version: '1' })
    const [clientTransport2, serverTransport2] = InMemoryTransport.createLinkedPair()
    let retryWireCalls = 0
    serverTransport2.onmessage = (message) => {
      if ('method' in message && message.method === 'tools/call') retryWireCalls += 1
    }
    await serverTransport2.start()
    onTestFinished(() => serverTransport2.close())
    const controller2 = installTasks({
      ctx: ctx2,
      client: client2,
      transport: clientTransport2,
      serverName: 'fg-srv',
      policy: resolveTaskPolicy({ taskPollIntervalMs: 1 }, 'fg-srv'),
      requestTimeoutMs: 5000,
      renderResult: renderTaskToolResult,
      unreconciledStore: createFileUnreconciledTaskStore(file),
      reportCancelFailure: vi.fn(),
    })
    onTestFinished(() => controller2.dispose())

    await expect(controller2.callTool(
      { name: 'deploy', inputSchema: { type: 'object' } },
      {},
      {
        signal: new AbortController().signal,
        callId: ToolCallId('fg-2'),
        rootCallId: ToolCallId('fg-2'),
        token: Symbol('fg-2') as ToolExecutionToken,
        name: 'deploy',
        arguments: {},
      },
      5000,
    )).rejects.toMatchObject({ code: 'MCP_TASK_OUTCOME_UNKNOWN', taskId: 'fg-task-1' })
    expect(retryWireCalls).toBe(0)
  })

  it('cancels pending requests and invokes prior onclose even when ledger persistence throws ENOSPC (NOTE-MCP-ONCLOSE-FINALLY)', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const warns: string[] = []
    ctx.logger.warn = (message: unknown) => { warns.push(String(message)) }
    const client = new Client({ name: 'enospc-client', version: '1' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    serverTransport.onmessage = (message) => {
      if (!('method' in message) || !('id' in message)) return
      if (message.method === 'initialize') {
        void serverTransport.send({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: '2025-11-25',
            capabilities: { tools: {}, extensions: { [TASKS_EXTENSION]: {} } },
            serverInfo: { name: 'enospc-srv', version: '1' },
          },
        })
        return
      }
      if (message.method === 'tools/call') {
        void serverTransport.send({ jsonrpc: '2.0', id: message.id, result: { ...base, taskId: 'enospc-task', resultType: 'task' } })
        return
      }
      if (message.method === 'tasks/get') {
        void serverTransport.close()
      }
    }
    await serverTransport.start()
    await client.connect(clientTransport)
    let priorClosed = false
    const origOnclose = clientTransport.onclose
    clientTransport.onclose = () => {
      priorClosed = true
      origOnclose?.()
    }
    const controller = installTasks({
      ctx,
      client,
      transport: clientTransport,
      serverName: 'enospc-srv',
      policy: resolveTaskPolicy({ taskPollIntervalMs: 1 }, 'enospc-srv'),
      requestTimeoutMs: 1000,
      renderResult: renderTaskToolResult,
      unreconciledStore: {
        list: () => [],
        hasUnreconciled: () => undefined,
        record: () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }) },
        clear: () => false,
      },
      reportCancelFailure: vi.fn(),
    })
    onTestFinished(() => controller.dispose())

    await expect(controller.callTool(
      { name: 'deploy', inputSchema: { type: 'object' } },
      {},
      {
        signal: new AbortController().signal,
        callId: ToolCallId('enospc-1'),
        rootCallId: ToolCallId('enospc-1'),
        token: Symbol('enospc-1') as ToolExecutionToken,
        name: 'deploy',
        arguments: {},
      },
      1000,
    )).rejects.toMatchObject({ code: 'MCP_TASK_OUTCOME_UNKNOWN', taskId: 'enospc-task' })
    expect(priorClosed).toBe(true)
    expect(warns.some(message => message.includes('ENOSPC'))).toBe(true)
  })

  it('blocks reconnect redispatch via shared memoryUnreconciled even when disk persistence throws ENOSPC (Q02-R4-MCP-RECONNECT)', async () => {
    const sharedMemory = new Map<string, McpUnreconciledTask>()
    const ctx1 = new Context()
    onTestFinished(() => ctx1.fiber.dispose())
    ctx1.logger.warn = () => undefined
    const client1 = new Client({ name: 'rc-client-1', version: '1' })
    const [clientTransport1, serverTransport1] = InMemoryTransport.createLinkedPair()
    serverTransport1.onmessage = (message) => {
      if (!('method' in message) || !('id' in message)) return
      if (message.method === 'initialize') {
        void serverTransport1.send({
          jsonrpc: '2.0',
          id: message.id,
          result: { protocolVersion: '2025-11-25', capabilities: { tools: {}, extensions: { [TASKS_EXTENSION]: {} } }, serverInfo: { name: 'rc-srv', version: '1' } },
        })
        return
      }
      if (message.method === 'tools/call') {
        void serverTransport1.send({ jsonrpc: '2.0', id: message.id, result: { ...base, taskId: 'rc-task-1', resultType: 'task' } })
        return
      }
      if (message.method === 'tasks/get') void serverTransport1.close()
    }
    await serverTransport1.start()
    await client1.connect(clientTransport1)
    const failingStore = {
      list: () => [],
      hasUnreconciled: () => undefined,
      record: () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }) },
      clear: () => false,
    }
    const gen1 = installTasks({
      ctx: ctx1,
      client: client1,
      transport: clientTransport1,
      serverName: 'rc-srv',
      policy: resolveTaskPolicy({ taskPollIntervalMs: 1 }, 'rc-srv'),
      requestTimeoutMs: 1000,
      renderResult: renderTaskToolResult,
      unreconciledStore: failingStore,
      memoryUnreconciled: sharedMemory,
      reportCancelFailure: vi.fn(),
    })
    onTestFinished(() => gen1.dispose())
    await expect(gen1.callTool(
      { name: 'deploy', inputSchema: { type: 'object' } },
      {},
      { signal: new AbortController().signal, callId: ToolCallId('rc-1'), rootCallId: ToolCallId('rc-1'), token: Symbol('rc-1') as ToolExecutionToken, name: 'deploy', arguments: {} },
      1000,
    )).rejects.toMatchObject({ code: 'MCP_TASK_OUTCOME_UNKNOWN', taskId: 'rc-task-1' })

    // Reconnect generation sharing memoryUnreconciled still blocks redispatch with zero wire calls.
    const ctx2 = new Context()
    onTestFinished(() => ctx2.fiber.dispose())
    const client2 = new Client({ name: 'rc-client-2', version: '1' })
    const [clientTransport2, serverTransport2] = InMemoryTransport.createLinkedPair()
    let reconnectWireCalls = 0
    serverTransport2.onmessage = (message) => {
      if ('method' in message && message.method === 'tools/call') reconnectWireCalls += 1
    }
    await serverTransport2.start()
    onTestFinished(() => serverTransport2.close())
    const gen2 = installTasks({
      ctx: ctx2,
      client: client2,
      transport: clientTransport2,
      serverName: 'rc-srv',
      policy: resolveTaskPolicy({ taskPollIntervalMs: 1 }, 'rc-srv'),
      requestTimeoutMs: 1000,
      renderResult: renderTaskToolResult,
      unreconciledStore: failingStore,
      memoryUnreconciled: sharedMemory,
      reportCancelFailure: vi.fn(),
    })
    onTestFinished(() => gen2.dispose())
    await expect(gen2.callTool(
      { name: 'deploy', inputSchema: { type: 'object' } },
      {},
      { signal: new AbortController().signal, callId: ToolCallId('rc-2'), rootCallId: ToolCallId('rc-2'), token: Symbol('rc-2') as ToolExecutionToken, name: 'deploy', arguments: {} },
      1000,
    )).rejects.toMatchObject({ code: 'MCP_TASK_OUTCOME_UNKNOWN', taskId: 'rc-task-1' })
    expect(reconnectWireCalls).toBe(0)
  })

  it('contains ENOSPC per foreground task during concurrent close without unhandled rejections (Q02-R4-MCP-CONCURRENT-CLOSE)', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    onTestFinished(() => { process.off('unhandledRejection', onUnhandled) })

    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const warns: string[] = []
    ctx.logger.warn = (message: unknown) => { warns.push(String(message)) }
    const client = new Client({ name: 'cc-client', version: '1' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    let getCount = 0
    serverTransport.onmessage = (message) => {
      if (!('method' in message) || !('id' in message)) return
      if (message.method === 'initialize') {
        void serverTransport.send({
          jsonrpc: '2.0',
          id: message.id,
          result: { protocolVersion: '2025-11-25', capabilities: { tools: {}, extensions: { [TASKS_EXTENSION]: {} } }, serverInfo: { name: 'cc-srv', version: '1' } },
        })
        return
      }
      if (message.method === 'tools/call') {
        const taskId = `cc-task-${String(message.id)}`
        void serverTransport.send({ jsonrpc: '2.0', id: message.id, result: { ...base, taskId, resultType: 'task' } })
        return
      }
      if (message.method === 'tasks/get') {
        getCount += 1
        if (getCount === 2) void serverTransport.close()
      }
    }
    await serverTransport.start()
    await client.connect(clientTransport)
    let priorClosed = false
    const origOnclose = clientTransport.onclose
    clientTransport.onclose = () => {
      priorClosed = true
      origOnclose?.()
    }
    const controller = installTasks({
      ctx,
      client,
      transport: clientTransport,
      serverName: 'cc-srv',
      policy: resolveTaskPolicy({ taskPollIntervalMs: 1 }, 'cc-srv'),
      requestTimeoutMs: 1000,
      renderResult: renderTaskToolResult,
      unreconciledStore: {
        list: () => [],
        hasUnreconciled: () => undefined,
        record: () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }) },
        clear: () => false,
      },
      reportCancelFailure: vi.fn(),
    })
    onTestFinished(() => controller.dispose())

    const results = await Promise.allSettled([
      controller.callTool(
        { name: 'deploy-a', inputSchema: { type: 'object' } },
        {},
        { signal: new AbortController().signal, callId: ToolCallId('cc-a'), rootCallId: ToolCallId('cc-a'), token: Symbol('cc-a') as ToolExecutionToken, name: 'deploy-a', arguments: {} },
        1000,
      ),
      controller.callTool(
        { name: 'deploy-b', inputSchema: { type: 'object' } },
        {},
        { signal: new AbortController().signal, callId: ToolCallId('cc-b'), rootCallId: ToolCallId('cc-b'), token: Symbol('cc-b') as ToolExecutionToken, name: 'deploy-b', arguments: {} },
        1000,
      ),
    ])
    await new Promise((resolve) => { setTimeout(resolve, 25) })

    expect(results.every(result => result.status === 'rejected')).toBe(true)
    for (const result of results) {
      if (result.status === 'rejected') {
        expect(result.reason).toMatchObject({ code: 'MCP_TASK_OUTCOME_UNKNOWN' })
      }
    }
    expect(priorClosed).toBe(true)
    expect(controller.listUnreconciledTasks()).toHaveLength(2)
    expect(warns.filter(message => message.includes('ENOSPC')).length).toBe(2)
    expect(unhandled).toEqual([])
  })

  it('keeps persisted records out of supervisor memory so clearing durable state unblocks reconnect (Q02-R5-MCP-RECONCILED-RECONNECT)', async () => {
    const sharedMemory = new Map<string, McpUnreconciledTask>()
    const persisted = new Map<string, McpUnreconciledTask>()
    const durableStore = {
      list: (serverName: string) => [...persisted.values()].filter(entry => entry.serverName === serverName),
      hasUnreconciled: (serverName: string, rawName: string) => (
        [...persisted.values()].find(entry => entry.serverName === serverName && entry.rawName === rawName)
      ),
      record: (record: McpUnreconciledTask) => { persisted.set(record.taskId, record) },
      clear: (_serverName: string, taskId: string) => persisted.delete(taskId),
    }
    const ctx1 = new Context()
    onTestFinished(() => ctx1.fiber.dispose())
    const client1 = new Client({ name: 'rc-clear-1', version: '1' })
    const [ct1, st1] = InMemoryTransport.createLinkedPair()
    st1.onmessage = (message) => {
      if (!('method' in message) || !('id' in message)) return
      if (message.method === 'initialize') {
        void st1.send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {}, extensions: { [TASKS_EXTENSION]: {} } }, serverInfo: { name: 'rc-clear', version: '1' } } })
        return
      }
      if (message.method === 'tools/call') {
        void st1.send({ jsonrpc: '2.0', id: message.id, result: { ...base, taskId: 'rc-clear-task-1', resultType: 'task' } })
        return
      }
      if (message.method === 'tasks/get') void st1.close()
    }
    await st1.start()
    await client1.connect(ct1)
    const gen1 = installTasks({
      ctx: ctx1, client: client1, transport: ct1, serverName: 'rc-clear',
      policy: resolveTaskPolicy({ taskPollIntervalMs: 1 }, 'rc-clear'),
      requestTimeoutMs: 1000, renderResult: renderTaskToolResult,
      unreconciledStore: durableStore, memoryUnreconciled: sharedMemory,
      reportCancelFailure: vi.fn(),
    })
    onTestFinished(() => gen1.dispose())
    await expect(gen1.callTool(
      { name: 'deploy', inputSchema: { type: 'object' } }, {},
      { signal: new AbortController().signal, callId: ToolCallId('rc-c1'), rootCallId: ToolCallId('rc-c1'), token: Symbol('rc-c1') as ToolExecutionToken, name: 'deploy', arguments: {} },
      1000,
    )).rejects.toMatchObject({ code: 'MCP_TASK_OUTCOME_UNKNOWN', taskId: 'rc-clear-task-1' })

    expect(persisted.size).toBe(1)
    expect(sharedMemory.size).toBe(0)
    // Public store clears reconciled durable record; reconnect generation must dispatch normally.
    expect(durableStore.clear('rc-clear', 'rc-clear-task-1')).toBe(true)

    const ctx2 = new Context()
    onTestFinished(() => ctx2.fiber.dispose())
    const client2 = new Client({ name: 'rc-clear-2', version: '1' })
    const [ct2, st2] = InMemoryTransport.createLinkedPair()
    let wireCalls = 0
    st2.onmessage = (message) => {
      if (!('method' in message) || !('id' in message)) return
      if (message.method === 'initialize') {
        void st2.send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {}, extensions: { [TASKS_EXTENSION]: {} } }, serverInfo: { name: 'rc-clear', version: '1' } } })
        return
      }
      if (message.method === 'tools/call') {
        wireCalls += 1
        void st2.send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'reconciled-ok' }] } })
      }
    }
    await st2.start()
    await client2.connect(ct2)
    const gen2 = installTasks({
      ctx: ctx2, client: client2, transport: ct2, serverName: 'rc-clear',
      policy: resolveTaskPolicy({ taskPollIntervalMs: 1 }, 'rc-clear'),
      requestTimeoutMs: 1000, renderResult: renderTaskToolResult,
      unreconciledStore: durableStore, memoryUnreconciled: sharedMemory,
      reportCancelFailure: vi.fn(),
    })
    onTestFinished(() => gen2.dispose())
    const outcome = await gen2.callTool(
      { name: 'deploy', inputSchema: { type: 'object' } }, {},
      { signal: new AbortController().signal, callId: ToolCallId('rc-c2'), rootCallId: ToolCallId('rc-c2'), token: Symbol('rc-c2') as ToolExecutionToken, name: 'deploy', arguments: {} },
      1000,
    )
    expect(outcome.kind).toBe('complete')
    expect(wireCalls).toBe(1)
  })

  it('fails closed on inaccessible ledger parent (EACCES) and rejects malformed ledger on connect without copying healthy records (Q02-R6-MCP-LEDGER-ACCESS, Q02-R6-MCP-RECONNECT-VALIDATION)', async () => {
    const { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const pathMod = await import('node:path')
    const { createFileUnreconciledTaskStore } = await import('../src/tasks.ts')
    const dir = mkdtempSync(pathMod.join(tmpdir(), 'mcp-ledger-r6-'))
    const lockedDir = pathMod.join(dir, 'locked')
    onTestFinished(() => {
      try { chmodSync(lockedDir, 0o700) } catch { /* absent or already readable */ }
      rmSync(dir, { recursive: true, force: true })
    })

    // 1. EACCES on ledger parent must NOT be treated as ENOENT/empty.
    mkdirSync(lockedDir, { mode: 0o700 })
    const lockedLedger = pathMod.join(lockedDir, 'tasks.json')
    const lockedStore = createFileUnreconciledTaskStore(lockedLedger)
    lockedStore.record({
      serverName: 'lock-srv', rawName: 'deploy', taskId: 'lk-1',
      createdAt: new Date(0).toISOString(), ttlMs: 60_000, reason: 'disconnect', recordedAt: 1,
    })
    chmodSync(lockedDir, 0o000)
    // Skip EACCES assertion only when running as root (uid 0 bypasses POSIX mode 000).
    if (process.getuid?.() !== 0) {
      expect(() => lockedStore.list('lock-srv')).toThrow(/Failed to read unreconciled MCP task ledger/i)
      expect(() => lockedStore.hasUnreconciled('lock-srv', 'deploy')).toThrow(/Failed to read unreconciled MCP task ledger/i)
    }
    chmodSync(lockedDir, 0o700)
    expect(lockedStore.list('lock-srv')).toHaveLength(1)

    // 2. Malformed durable ledger must fail installTasks connect-time validation immediately.
    const badLedger = pathMod.join(dir, 'bad.json')
    writeFileSync(badLedger, '{corrupt', 'utf8')
    const badStore = createFileUnreconciledTaskStore(badLedger)
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const client = new Client({ name: 'bad-ledger', version: '1' })
    const [ct, st] = InMemoryTransport.createLinkedPair()
    st.onmessage = (message) => {
      if (!('method' in message) || !('id' in message)) return
      if (message.method === 'initialize') {
        void st.send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {}, extensions: { [TASKS_EXTENSION]: {} } }, serverInfo: { name: 'bad-srv', version: '1' } } })
      }
    }
    await st.start()
    await client.connect(ct)
    expect(() => installTasks({
      ctx, client, transport: ct, serverName: 'bad-srv',
      policy: resolveTaskPolicy({ taskPollIntervalMs: 1 }, 'bad-srv'),
      requestTimeoutMs: 1000, renderResult: renderTaskToolResult,
      unreconciledStore: badStore, memoryUnreconciled: new Map(),
      reportCancelFailure: vi.fn(),
    })).toThrow(/Failed to read unreconciled MCP task ledger/i)
  })
})
