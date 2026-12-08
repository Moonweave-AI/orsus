/** CUA 2.0 standard MCP JSON-RPC server, short-ID targetId resolution, and live L5 compile/replay wiring. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Context } from '@moonweaveai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@moonweaveai/orsus-agent-loop-testkit'
import ComputerUseRegistry from '@moonweaveai/orsus-computer-use'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import Subprocess from '@moonweaveai/orsus-subprocess'
import UserQuestions from '@moonweaveai/orsus-user-questions'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  assignStableShortIds,
  CUA_MCP_PROTOCOL_VERSION,
  createCuaMcpServer,
  DeterministicActionRouter,
  installCua,
  parseAxTreeText,
  runCuaMcpStdioServer,
} from '../src/index.ts'
import type { NativeChannel } from '../src/native-client.ts'
import { Request } from '../src/protocol.ts'

describe('CUA 2.0 MCP server and short-ID protocol', () => {
  it('accepts stable short-ID targetId in Request admission for interactive actions', () => {
    expect(Request.safeParse({ method: 'click', params: { appHandle: 'app-1', targetId: 'btn_a1b2' } }).success).toBe(true)
    expect(Request.safeParse({ method: 'hover', params: { appHandle: 'app-1', targetId: 'btn_a1b2' } }).success).toBe(true)
    expect(Request.safeParse({ method: 'setValue', params: { appHandle: 'app-1', targetId: 'inp_c3d4', value: 'hello' } }).success).toBe(true)
    expect(Request.safeParse({ method: 'performSecondaryAction', params: { appHandle: 'app-1', targetId: 'btn_a1b2', action: 'AXShowMenu' } }).success).toBe(true)
    expect(Request.safeParse({ method: 'getState', params: { appHandle: 'app-1', compressed: true } }).success).toBe(true)
  })

  it('serves MCP JSON-RPC initialize, ping, tools/list, tools/call, and stdio transport', async () => {
    const router = new DeterministicActionRouter()
    const executeCua = vi.fn(async (args: Record<string, unknown>) => ({ ok: true, echoed: args.method as string }))
    const server = createCuaMcpServer({
      executeCua,
      router,
      compileSkill: async input => ({
        registeredInCatalog: true,
        skill: {
          name: input.skillName ?? 'demo-skill',
          description: 'Demo compiled skill',
          traceId: input.traceId ?? 'trace-1',
          version: 1,
          parameters: [],
          steps: [],
          maxRetries: 2,
          sourceCode: 'export const SKILL_NAME = "demo-skill"\n',
          skillMarkdown: '# demo-skill\n',
          compiledAt: 1,
        },
      }),
      replaySkill: async input => ({
        ok: true,
        skillName: input.skillName,
        stepsExecuted: 2,
        retries: 0,
        tiersUsed: ['L0', 'L1'],
        totalLatencyMs: 12,
        tokensUsed: 0,
        stepOutcomes: [],
      }),
    })

    const init = await server.handleRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' })
    expect(init?.result).toMatchObject({ protocolVersion: CUA_MCP_PROTOCOL_VERSION, serverInfo: { name: 'orsus-cua' } })

    const list = await server.handleRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const toolNames = ((list?.result as { tools: Array<{ name: string }> }).tools).map(tool => tool.name)
    expect(toolNames).toEqual(['cua', 'cua_compile_skill', 'cua_replay_skill', 'cua_router_telemetry'])

    const cuaCall = await server.handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'cua', arguments: { method: 'listApps', params: {} } },
    })
    expect((cuaCall?.result as { isError?: boolean; structuredContent: unknown }).isError).toBeUndefined()
    expect(executeCua).toHaveBeenCalledWith({ method: 'listApps', params: {} }, undefined)

    const replayCall = await server.handleRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'cua_replay_skill', arguments: { skillName: 'demo-skill' } },
    })
    expect((replayCall?.result as { structuredContent: { tokensUsed: number } }).structuredContent.tokensUsed).toBe(0)

    const telemetryCall = await server.handleRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'cua_router_telemetry', arguments: {} },
    })
    expect((telemetryCall?.result as { structuredContent: { totalActions: number } }).structuredContent.totalActions).toBe(0)

    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const frames: string[] = []
    stdout.on('data', (chunk: Buffer | string) => {
      frames.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
    })
    const stop = runCuaMcpStdioServer({ executeCua, router }, stdin, stdout)
    try {
      stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'ping' })}\n`)
      stdin.write('not-json\n')
      await new Promise(resolve => setTimeout(resolve, 25))
      const joined = frames.join('')
      expect(joined).toContain('"id":10')
      expect(joined).toContain('-32700')
    } finally {
      stop()
    }
  })

  it('resolves short targetId, records L4 router telemetry, compiles skills to disk, and replays at 0 tokens', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(ComputerUseRegistry)
    await ctx.plugin(Subprocess, [])
    await ctx.plugin(UserQuestions)
    ctx.on('user-questions/request', async () => ({ answers: [{ id: 'cua-app-access', selected: ['Allow for this task'] }] }))

    const persistDir = await mkdtemp(join(tmpdir(), 'cua-skill-persist-'))
    onTestFinished(() => rm(persistDir, { recursive: true, force: true }))

    const rawTree = '[0] AXWindow "Composer"\n  [1] AXTextField "Subject" = "" {editable} @10,20,200,30\n  [2] AXButton "Send" {enabled} actions: AXPress @10,70,80,32'
    const nativeCalls: Array<{ method: string; params: Record<string, unknown> }> = []

    const createChannel = (): NativeChannel => {
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      let resolveClosed = (): void => {}
      const closedPromise = new Promise<undefined>((resolve) => {
        resolveClosed = () => { resolve(undefined) }
      }).then(() => {})
      let buf = ''
      stdin.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8')
        let nl = buf.indexOf('\n')
        while (nl >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (line.length > 0) {
            const req = JSON.parse(line) as { id: string; method: string; params: Record<string, unknown> }
            nativeCalls.push({ method: req.method, params: req.params })
            let result: unknown = { dispatched: true, verified: false }
            if (req.method === 'getApp') {
              result = {
                appHandle: 'app-mail',
                pid: 51,
                name: 'Mail',
                authorization: { id: 'a'.repeat(64), name: 'Mail', executablePath: '/Applications/Mail.app', persistable: true },
              }
            } else if (req.method === 'getState') {
              result = {
                appHandle: 'app-mail',
                pid: 51,
                windowId: null,
                focusedWindowId: 9,
                snapshotId: 'snap-1',
                tree: rawTree,
                windows: [{ windowId: 9, pid: 51, appName: 'Mail', title: 'Composer', bounds: { x: 0, y: 0, width: 800, height: 600 }, isOnScreen: true, onCurrentSpace: true }],
                truncated: false,
              }
            }
            stdout.write(`${JSON.stringify({ id: req.id, result })}\n`)
          }
          nl = buf.indexOf('\n')
        }
      })
      const close = () => {
        stdin.end()
        stdout.end()
        resolveClosed()
      }
      return {
        stdin,
        stdout,
        done: closedPromise,
        close,
        waitForClose: () => closedPromise,
      }
    }

    installCua(ctx, {
      allowedApps: { get: () => [] },
      helperPath: '/fake/helper',
      buildTimeoutMs: 1000,
      timeoutMs: 5000,
      connectTimeoutMs: 5000,
      screenshotTimeoutMs: 5000,
      axTimeoutMs: 3000,
      maxResponseBytes: 1024 * 1024,
      maxAppMatches: 20,
      maxClipboardBytes: 1024 * 1024,
      pasteReadTimeoutMs: 1000,
      maxRequestBytes: 1024 * 1024,
      dragDurationMs: 200,
      dragSteps: 10,
      textEventIntervalMs: 1,
      graceMs: 100,
      maxElements: 100,
      maxDepth: 10,
    }, {
      helperPath: '/fake/helper',
      createChannel,
      guidance: 'test guidance',
      description: 'test description',
    })

    await mountAgentLoopTestHarness(ctx)
    const handle = await ctx.agents.create({ sessionId: SessionId('cua-e2e-skill') })
    let callNum = 0
    const runTool = (name: string, args: Record<string, unknown>) => ctx.tools.execute({
      agent: handle.agent,
      signal: new AbortController().signal,
      callId: ToolCallId(`call-${++callNum}`),
      name,
      arguments: args,
    })

    expect((await runTool('cua', { method: 'getApp', params: { selector: 'Mail' } })).isError).toBe(false)
    const stateRes = await runTool('cua', { method: 'getState', params: { appHandle: 'app-mail', compressed: true } })
    expect(stateRes.isError).toBe(false)

    const nodes = assignStableShortIds(parseAxTreeText(rawTree))
    const inputNode = nodes.find(node => node.name === 'Subject')!
    const sendNode = nodes.find(node => node.name === 'Send')!
    expect((stateRes.value as { tree: string; stateHash: string }).tree).toContain(`[${sendNode.shortId}]`)

    const setRes = await runTool('cua', {
      method: 'setValue',
      params: { appHandle: 'app-mail', targetId: inputNode.shortId, value: 'Quarterly Report' },
    })
    expect(setRes.isError).toBe(false)
    const clickRes = await runTool('cua', {
      method: 'click',
      params: { appHandle: 'app-mail', targetId: sendNode.shortId },
    })
    expect(clickRes.isError).toBe(false)

    // Verify native layer received resolved elementIndex + snapshotId (never raw targetId).
    const nativeClick = nativeCalls.find(call => call.method === 'click')
    expect(nativeClick?.params).toMatchObject({ appHandle: 'app-mail', snapshotId: 'snap-1', elementIndex: 2 })
    expect(nativeClick?.params).not.toHaveProperty('targetId')

    // Router telemetry tracked both L1 actions live.
    expect(ctx.cuaRouter.l1Hits).toBeGreaterThanOrEqual(2)

    // Compile the recorded trace into a persistent verify_and_retry skill.
    const compiled = await runTool('cua_compile_skill', {
      skillName: 'send-report',
      description: 'Fill subject and send report',
      persistDir,
    })
    expect(compiled.isError).toBe(false)
    const compiledVal = compiled.value as { name: string; steps: number; persistedSkillPath: string; persistedSourcePath: string }
    expect(compiledVal.name).toBe('send-report')
    expect(compiledVal.steps).toBe(2)
    expect(await readFile(compiledVal.persistedSkillPath, 'utf8')).toContain('# send-report')
    expect(await readFile(compiledVal.persistedSourcePath, 'utf8')).toContain('verify_and_retry')

    // Replay the compiled skill at 0 reasoning tokens.
    const replayed = await runTool('cua_replay_skill', {
      skillName: 'send-report',
      params: { subject: 'Q4 Final' },
    })
    expect(replayed.isError).toBe(false)
    expect(replayed.value).toMatchObject({ ok: true, skillName: 'send-report', stepsExecuted: 2, tokensUsed: 0 })
  })
})
