/** Runtime tests for CU-6 CUA protocol additions: fullDisplay, intent, annotate, result metadata, and cua/before-action. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Context } from '@moonweaveai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@moonweaveai/orsus-agent-loop-testkit'
import LocalAttachmentStore from '@moonweaveai/orsus-attachment-local'
import ComputerUseRegistry from '@moonweaveai/orsus-computer-use'
import { ComputerUseProviderName } from '@moonweaveai/orsus-computer-use/brand'
import { LlmAdapter, ToolCallId, type LlmResolvedModelInfo, type StreamChunk } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import Subprocess from '@moonweaveai/orsus-subprocess'
import UserQuestions from '@moonweaveai/orsus-user-questions'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import sharp from 'sharp'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  CuaConfig,
  confirmCuaActionTarget,
  hasCuaActionTargetChanged,
  installCua,
  projectCuaPresentationMeta,
  buildCuaResultMeta,
  renderResult,
  type CuaBeforeAction,
  type CuaBeforeActionResult,
  type CuaResultMeta,
} from '../src/index.ts'
import type { NativeChannel, NativeChannelFactory } from '../src/native-client.ts'

interface RecordedNativeCall {
  readonly id: string
  readonly method: string
  readonly params: Record<string, unknown>
}

class ImageFixtureAdapter extends LlmAdapter {
  stream(): AsyncIterable<StreamChunk> { return (async function* () {})() }
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text', 'image'] })
  }
}

function createFakeChannel(
  handler: (call: RecordedNativeCall) => JsonValue,
): { createChannel: NativeChannelFactory; calls: RecordedNativeCall[]; channelsOpened: () => number } {
  const calls: RecordedNativeCall[] = []
  let opened = 0
  const createChannel: NativeChannelFactory = (): NativeChannel => {
    opened += 1
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    let closed = false
    let resolveDone!: () => void
    const done = new Promise<void>((resolve) => { resolveDone = resolve })
    let buffer = ''
    stdin.setEncoding('utf8')
    stdin.on('data', (chunk: string) => {
      buffer += chunk
      for (;;) {
        const idx = buffer.indexOf('\n')
        if (idx === -1) break
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (!line) continue
        const msg = JSON.parse(line) as { id?: string; type?: string; method?: string; params?: Record<string, unknown> }
        if (msg.type === 'cancel') continue
        const call: RecordedNativeCall = {
          id: msg.id ?? '',
          method: msg.method ?? '',
          params: msg.params ?? {},
        }
        calls.push(call)
        try {
          const result = handler(call)
          stdout.write(`${JSON.stringify({ id: call.id, result })}\n`)
        } catch (error) {
          const err = error as { code?: string; message?: string }
          stdout.write(`${JSON.stringify({ id: call.id, error: { code: err.code ?? 'NATIVE_ERROR', message: err.message ?? String(error) } })}\n`)
        }
      }
    })
    const close = () => {
      if (closed) return
      closed = true
      stdin.end()
      stdout.end()
      resolveDone()
    }
    return { stdin, stdout, done, close, waitForClose: () => done }
  }
  return { createChannel, calls, channelsOpened: () => opened }
}

const APP_GRANT = { id: 'b'.repeat(64), name: 'Mail', executablePath: '/Applications/Mail.app/Contents/MacOS/Mail' }

async function setupHarness(options: {
  fullDisplay?: boolean
  otherToolOwner?: boolean
  nativeHandler?: (call: RecordedNativeCall) => JsonValue
  withAttachments?: boolean
  residentId?: string
} = {}) {
  const ctx = new Context()
  const attachmentRoot = options.withAttachments ? await mkdtemp(join(tmpdir(), 'orsus-cua-cu6-')) : undefined
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    if (attachmentRoot !== undefined) await rm(attachmentRoot, { recursive: true, force: true })
  })
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(ComputerUseRegistry)
  const releaseFirst = options.otherToolOwner ? ctx.computerUse.claimToolSlot(() => () => {}) : undefined
  await ctx.plugin(Subprocess, [])
  await ctx.plugin(UserQuestions)
  if (attachmentRoot !== undefined) {
    ctx.llm.registerAdapter(['fixture'], new ImageFixtureAdapter())
    await ctx.plugin(LocalAttachmentStore, { orsusHome: attachmentRoot })
  }
  if (options.residentId !== undefined) {
    ctx.provide('residentBindings' as never, {
      boundResidentId: () => options.residentId,
    } as never)
  }

  const defaultHandler = (call: RecordedNativeCall): JsonValue => {
    switch (call.method) {
      case 'getCapabilities':
        return {
          platform: 'macos',
          permissions: { accessibility: true, screenRecording: true },
          sessionLocked: false,
          methods: ['getCapabilities', 'listApps', 'getApp', 'getState', 'screenshot', 'click', 'drag', 'scroll', 'typeText', 'pressKey', 'setValue', 'paste', 'performSecondaryAction', 'hover'],
          coordinateSpace: 'window-points',
          browser: false,
          fullDisplay: options.fullDisplay === true,
        }
      case 'getApp':
        return {
          appHandle: 'app-mail',
          pid: 4242,
          name: 'Mail',
          bundleId: 'com.apple.mail',
          authorization: { ...APP_GRANT, persistable: true },
        }
      case 'getState':
        return {
          appHandle: 'app-mail',
          pid: 4242,
          windowId: 10,
          focusedWindowId: 10,
          snapshotId: 'snap-1',
          tree: '[0] AXWindow "Compose" @0,0,800,600\n  [1] AXButton "Send" @100,200,80,32',
          windows: [{ windowId: 10, pid: 4242, appName: 'Mail', title: 'Compose', bounds: { x: 0, y: 0, width: 800, height: 600 }, isOnScreen: true, onCurrentSpace: true }],
          truncated: false,
        }
      case 'hover':
        return { dispatched: true, verified: false, hoverRoute: 'system-pointer', systemPointerMoved: true }
      default:
        return { dispatched: true, verified: false }
    }
  }

  const fake = createFakeChannel(options.nativeHandler ?? defaultHandler)
  const cfg = CuaConfig({ allowedApps: [APP_GRANT] })
  installCua(ctx, cfg, {
    helperPath: '/fixture/orsus-cua-native',
    createChannel: fake.createChannel,
    guidance: 'fixture guidance',
    description: 'fixture description',
    scope: 'host',
    fullDisplay: options.fullDisplay,
  })

  const handle = await ctx.agents.create({
    sessionId: SessionId('cu6-session'),
    agentOptions: { provider: 'fixture', model: 'vision' },
  })
  const agent = handle.agent
  let callIndex = 0
  const execute = (method: string, params: Record<string, unknown> = {}) => ctx.tools.execute({
    agent,
    signal: new AbortController().signal,
    callId: ToolCallId(`cu6-call-${++callIndex}`),
    name: 'cua',
    arguments: { method, params },
  })
  return { ctx, agent, fake, execute, releaseFirst }
}

describe('CU-6 fullDisplay capability and enforcement', () => {
  it('advertises fullDisplay: false and rejects display-scoped calls without opening the helper', async () => {
    const h = await setupHarness({ fullDisplay: false })
    const cap = await h.execute('getCapabilities')
    expect(cap.isError).toBe(false)
    expect(cap.value).toMatchObject({ fullDisplay: false, coordinateSpace: 'screenshot-pixels' })
    expect((cap.value as { methods: string[] }).methods).toContain('annotate')

    const callsBefore = h.fake.calls.length
    for (const [method, params] of [
      ['screenshot', {}],
      ['click', { x: 10, y: 20 }],
      ['drag', { fromX: 0, fromY: 0, toX: 10, toY: 10 }],
      ['scroll', { x: 10, y: 20, deltaLinesX: 0, deltaLinesY: -1 }],
      ['typeText', { text: 'hello' }],
      ['pressKey', { key: 'Return' }],
    ] as const) {
      const res = await h.execute(method, params)
      expect(res.isError, `expected ${method} without appHandle to fail`).toBe(true)
      expect(JSON.stringify(res.content)).toContain('FULL_DISPLAY_UNSUPPORTED')
    }
    expect(h.fake.calls.length).toBe(callsBefore)
  })

  it('supports fullDisplay screenshot and display-level absolute & relative input without appHandle', async () => {
    const png = await sharp({
      create: { width: 200, height: 100, channels: 4, background: { r: 20, g: 40, b: 60, alpha: 1 } },
    }).png().toBuffer()
    const h = await setupHarness({
      fullDisplay: true,
      withAttachments: true,
      nativeHandler: (call) => {
        if (call.method === 'getCapabilities') {
          return {
            platform: 'macos', permissions: { accessibility: true, screenRecording: true },
            sessionLocked: false, methods: ['getCapabilities', 'screenshot', 'click', 'drag', 'scroll', 'typeText', 'pressKey'],
            coordinateSpace: 'display-points', browser: false, fullDisplay: true,
          }
        }
        if (call.method === 'screenshot') {
          return {
            mimeType: 'image/png',
            data: png.toString('base64'),
            pixelWidth: 200,
            pixelHeight: 100,
            displayId: 'display-main',
            scaleFactor: 2,
            bounds: { x: 0, y: 0, width: 1000, height: 500 },
            coordinateSpace: 'display-points',
          }
        }
        return { dispatched: true, verified: false }
      },
    })

    const cap = await h.execute('getCapabilities')
    expect(cap.isError).toBe(false)
    expect(cap.value).toMatchObject({ fullDisplay: true })

    // Display coordinate click before display screenshot fails with SCREENSHOT_REQUIRED.
    const preClick = await h.execute('click', { x: 50, y: 25 })
    expect(preClick.isError).toBe(true)
    expect(JSON.stringify(preClick.content)).toContain('SCREENSHOT_REQUIRED')

    const shot = await h.execute('screenshot', {})
    expect(shot.isError, JSON.stringify(shot.content)).toBe(false)
    const shotMeta = shot.meta as CuaResultMeta
    expect(shotMeta.method).toBe('screenshot')
    expect(shotMeta.frameAttachmentId).toBeTruthy()

    // Absolute pixel click (100, 50) on a 200x100 image -> (500, 250) on 1000x500 display points; intent stripped.
    const absClick = await h.execute('click', { x: 100, y: 50, intent: 'submit' })
    expect(absClick.isError, JSON.stringify(absClick.content)).toBe(false)
    expect(h.fake.calls.at(-1)).toMatchObject({ method: 'click', params: { x: 500, y: 250 } })
    expect(h.fake.calls.at(-1)?.params).not.toHaveProperty('intent')
    expect(absClick.meta).toMatchObject({
      method: 'click',
      tier: 3,
      intent: 'submit',
      frameAttachmentId: shotMeta.frameAttachmentId,
      marks: [{ kind: 'target', bounds: { x: 100, y: 50, w: 0, h: 0 }, label: 'click' }],
    })
    // Model-visible content excludes meta.
    expect(absClick.content).toEqual([{ type: 'text', text: JSON.stringify({ dispatched: true, verified: false }) }])

    // Relative display drag (0..1000) maps into 1000x500 display points.
    const relDrag = await h.execute('drag', { displayId: 'display-main', fromX: 100, fromY: 200, toX: 500, toY: 600, relative: true, intent: 'none' })
    expect(relDrag.isError, JSON.stringify(relDrag.content)).toBe(false)
    expect(h.fake.calls.at(-1)?.params).toMatchObject({ displayId: 'display-main', fromX: 100, fromY: 100, toX: 500, toY: 300 })
    expect(h.fake.calls.at(-1)?.params).not.toHaveProperty('relative')
    expect(h.fake.calls.at(-1)?.params).not.toHaveProperty('intent')
    expect(relDrag.meta).toMatchObject({
      method: 'drag',
      tier: 3,
      intent: 'none',
      // Thousandths of the 200x100 screenshot, in its pixels.
      marks: [{ kind: 'drag', bounds: { x: 20, y: 20, w: 80, h: 40 }, label: 'drag' }],
    })

    // Display scroll, typeText, and pressKey work without appHandle.
    expect((await h.execute('scroll', { x: 500, y: 500, relative: true, deltaLinesX: 0, deltaLinesY: -2 })).isError).toBe(false)
    expect((await h.execute('typeText', { text: 'hello', intent: 'send' })).isError).toBe(false)
    expect(h.fake.calls.at(-1)?.params).toEqual({ text: 'hello' })
    expect((await h.execute('pressKey', { key: 'Return', modifiers: ['command'], intent: 'send' })).isError).toBe(false)
    expect(h.fake.calls.at(-1)?.params).toEqual({ key: 'Return', modifiers: ['command'] })
  })
})

describe('CU-6 annotate method and persisted result metadata', () => {
  it('draws marks via cua/activity without opening the native helper or triggering cua/before-action', async () => {
    const h = await setupHarness({ fullDisplay: false })
    const activities: Array<Record<string, unknown>> = []
    h.ctx.root.on('cua/activity' as never, ((payload: Record<string, unknown>) => { activities.push(payload) }) as never)
    const beforeSpy = vi.fn(async (_action: CuaBeforeAction, next: () => Promise<CuaBeforeActionResult>) => next())
    h.ctx.on('cua/before-action', beforeSpy)

    const marks = [
      { x: 40, y: 80, w: 120, h: 36, label: 'Click Compose', n: 1 },
      { x: 200, y: 400, w: 80, h: 32, label: 'Send email', n: 2 },
    ]
    const result = await h.execute('annotate', { marks })
    expect(result.isError).toBe(false)
    expect(h.fake.channelsOpened()).toBe(0)
    expect(h.fake.calls).toHaveLength(0)
    expect(beforeSpy).not.toHaveBeenCalled()
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ marks }) }])
    expect(result.meta).toEqual({
      method: 'annotate',
      marks: [
        { kind: 'annotate', bounds: { x: 40, y: 80, w: 120, h: 36 }, label: 'Click Compose', n: 1 },
        { kind: 'annotate', bounds: { x: 200, y: 400, w: 80, h: 32 }, label: 'Send email', n: 2 },
      ],
    })
    expect(activities).toHaveLength(1)
    expect(activities[0]).toMatchObject({ sessionId: h.agent.id, method: 'annotate', marks })
  })

  it('persists tier 1/2/3 marks, intent, and frameAttachmentId across window actions and strips meta from model text', async () => {
    const png = await sharp({
      create: { width: 80, height: 60, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } },
    }).png().toBuffer()
    const h = await setupHarness({
      fullDisplay: false,
      withAttachments: true,
      nativeHandler: (call) => {
        if (call.method === 'getApp') {
          return { appHandle: 'app-mail', pid: 4242, name: 'Mail', bundleId: 'com.apple.mail', authorization: { ...APP_GRANT, persistable: true } }
        }
        if (call.method === 'getState') {
          return {
            appHandle: 'app-mail', pid: 4242, windowId: 10, focusedWindowId: 10, snapshotId: 'snap-1',
            tree: '[0] AXWindow "Compose" @0,0,800,600\n  [1] AXButton "Send" @100,200,80,32',
            windows: [{ windowId: 10, pid: 4242, appName: 'Mail', title: 'Compose', bounds: { x: 0, y: 0, width: 800, height: 600 }, isOnScreen: true, onCurrentSpace: true }],
            truncated: false,
          }
        }
        if (call.method === 'screenshot') {
          return {
            mimeType: 'image/png', data: png.toString('base64'), pixelWidth: 80, pixelHeight: 60,
            windowId: 10, bounds: { x: 0, y: 0, width: 800, height: 600 }, coordinateSpace: 'window-points',
          }
        }
        if (call.method === 'hover') {
          return { dispatched: true, verified: false, hoverRoute: 'system-pointer', systemPointerMoved: true }
        }
        return { dispatched: true, verified: false }
      },
    })

    expect((await h.execute('getApp', { selector: 'Mail' })).isError).toBe(false)
    const state = await h.execute('getState', { appHandle: 'app-mail', windowId: 10 })
    expect(state.isError).toBe(false)
    expect(state.meta).toBeNull()
    expect(state.value).not.toHaveProperty('compressedTree')
    expect(state.value).not.toHaveProperty('stateHash')

    const shot = await h.execute('screenshot', { appHandle: 'app-mail', windowId: 10 })
    expect(shot.isError).toBe(false)
    const frameId = (shot.meta as CuaResultMeta).frameAttachmentId
    expect(frameId).toBeTruthy()

    // Tier 1: AX element click includes resolved AX bounds, label, intent, and frameAttachmentId.
    const axClick = await h.execute('click', { appHandle: 'app-mail', snapshotId: 'snap-1', elementIndex: 1, intent: 'send' })
    expect(axClick.isError).toBe(false)
    expect(axClick.meta).toEqual({
      method: 'click',
      tier: 1,
      intent: 'send',
      frameAttachmentId: frameId,
      marks: [{ kind: 'target', bounds: { x: 100, y: 200, w: 80, h: 32 }, label: 'Send' }],
    })
    expect(axClick.content).toEqual([{ type: 'text', text: JSON.stringify({ dispatched: true, verified: false }) }])

    // Tier 2: window coordinate click.
    const coordClick = await h.execute('click', { appHandle: 'app-mail', windowId: 10, x: 40, y: 30 })
    expect(coordClick.isError).toBe(false)
    expect(coordClick.meta).toMatchObject({
      method: 'click',
      tier: 2,
      frameAttachmentId: frameId,
      marks: [{ kind: 'target', bounds: { x: 40, y: 30, w: 0, h: 0 }, label: 'click' }],
    })

    // Tier 3: system-pointer hover.
    const hoverRes = await h.execute('hover', { appHandle: 'app-mail', windowId: 10, x: 20, y: 15 })
    expect(hoverRes.isError).toBe(false)
    expect(hoverRes.meta).toMatchObject({ method: 'hover', tier: 3, frameAttachmentId: frameId })

    // Annotate after screenshot carries frameAttachmentId.
    const annotated = await h.execute('annotate', { marks: [{ x: 10, y: 20, w: 30, h: 40, label: 'Target', n: 1 }] })
    expect(annotated.meta).toMatchObject({ method: 'annotate', frameAttachmentId: frameId })

    // Direct helper unit check for renderResult and projectCuaPresentationMeta.
    expect(renderResult({ method: 'click', params: {} }, { dispatched: true, verified: false, meta: { method: 'click', marks: [], tier: 1 } }))
      .toEqual([{ type: 'text', text: '{"dispatched":true,"verified":false}' }])
    expect(projectCuaPresentationMeta({ method: 'listApps', params: {} }, [])).toBeNull()
    // Thousandths of a frame whose pixel size is unknown have no place to mark.
    for (const request of [
      { method: 'click', params: { x: 500, y: 500, relative: true } },
      { method: 'drag', params: { fromX: 100, fromY: 100, toX: 500, toY: 500, relative: true } },
    ] as const) expect(buildCuaResultMeta({ request, tier: 3 })).toEqual({ method: request.method, marks: [], tier: 3 })
  })
})

describe('CU-6 cua/before-action Cordis waterfall', () => {
  it('chains multiple listeners calling next() and supplies target app, role, title, bounds, residentId, and intent', async () => {
    const h = await setupHarness({ residentId: 'resident-alpha' })
    const order: string[] = []
    const seen: CuaBeforeAction[] = []

    h.ctx.on('cua/before-action', async (action, next) => {
      order.push('first')
      seen.push(action)
      return next()
    })
    h.ctx.on('cua/before-action', async (action, next) => {
      order.push('second')
      expect(action.declaredIntent).toBe('send')
      return next()
    })

    expect((await h.execute('getApp', { selector: 'Mail' })).isError).toBe(false)
    expect((await h.execute('getState', { appHandle: 'app-mail', windowId: 10 })).isError).toBe(false)
    const click = await h.execute('click', { appHandle: 'app-mail', snapshotId: 'snap-1', elementIndex: 1, intent: 'send' })
    expect(click.isError, JSON.stringify(click.content)).toBe(false)
    expect(order).toEqual(['first', 'second'])
    expect(seen).toHaveLength(1)
    expect(seen[0]?.agent).toBe(h.agent)
    expect(seen[0]).toMatchObject({
      session: h.agent.id,
      residentId: 'resident-alpha',
      action: 'click',
      declaredIntent: 'send',
      target: {
        app: {
          appHandle: 'app-mail',
          pid: 4242,
          name: 'Mail',
          bundleId: 'com.apple.mail',
          executablePath: APP_GRANT.executablePath,
        },
        role: 'button',
        title: 'Send',
        bounds: { x: 100, y: 200, width: 80, height: 32 },
      },
    })
  })

  it('refuses input cleanly without dispatching to the native helper', async () => {
    const h = await setupHarness()
    h.ctx.on('cua/before-action', async (action, next) => {
      if (action.declaredIntent === 'pay') {
        return { kind: 'refuse', code: 'NEVER_OPERATE_PAYMENT', message: 'Complete payment directly.' }
      }
      return next()
    })

    expect((await h.execute('getApp', { selector: 'Mail' })).isError).toBe(false)
    const callsBefore = h.fake.calls.length
    const refused = await h.execute('pressKey', { appHandle: 'app-mail', key: 'Return', intent: 'pay' })
    expect(refused.isError).toBe(true)
    expect(JSON.stringify(refused.content)).toContain('NEVER_OPERATE_PAYMENT')
    expect(JSON.stringify(refused.content)).toContain('Complete payment directly.')
    expect(h.fake.calls.length).toBe(callsBefore)
  })

  it('fails closed on ask when no approval service is mounted and routes ask through ctx.approval when mounted', async () => {
    const h = await setupHarness()
    h.ctx.on('cua/before-action', async (action, next) => {
      if (action.declaredIntent === 'delete') {
        return { kind: 'ask', approval: { reason: 'Confirm permanent delete', riskLevel: 'high', freshApproval: true } }
      }
      return next()
    })

    expect((await h.execute('getApp', { selector: 'Mail' })).isError).toBe(false)
    const callsBefore = h.fake.calls.length

    // No approval service -> fail closed without dispatch.
    const unavailable = await h.execute('typeText', { appHandle: 'app-mail', text: 'drop', intent: 'delete' })
    expect(unavailable.isError).toBe(true)
    expect(JSON.stringify(unavailable.content)).toContain('APPROVAL_UNAVAILABLE')
    expect(h.fake.calls.length).toBe(callsBefore)

    // Mount approval service mock and exercise rejected, cancelled, unavailable, and allowed-once.
    const requestMock = vi.fn<(req: Record<string, unknown>) => Promise<string>>()
    h.ctx.provide('approval' as never, { request: requestMock } as never)

    requestMock.mockResolvedValueOnce('rejected')
    const rejected = await h.execute('typeText', { appHandle: 'app-mail', text: 'drop', intent: 'delete' })
    expect(rejected.isError).toBe(true)
    expect(JSON.stringify(rejected.content)).toContain('APPROVAL_DENIED')
    expect(h.fake.calls.length).toBe(callsBefore)
    expect(requestMock).toHaveBeenLastCalledWith(expect.objectContaining({
      agent: h.agent,
      toolName: 'cua',
      reason: 'Confirm permanent delete',
      riskLevel: 'high',
      freshApproval: true,
    }))

    requestMock.mockResolvedValueOnce('cancelled')
    const cancelled = await h.execute('typeText', { appHandle: 'app-mail', text: 'drop', intent: 'delete' })
    expect(cancelled.isError).toBe(true)
    expect(JSON.stringify(cancelled.content)).toContain('APPROVAL_CANCELLED')
    expect(h.fake.calls.length).toBe(callsBefore)

    requestMock.mockResolvedValueOnce('unavailable')
    const stillUnavailable = await h.execute('typeText', { appHandle: 'app-mail', text: 'drop', intent: 'delete' })
    expect(stillUnavailable.isError).toBe(true)
    expect(JSON.stringify(stillUnavailable.content)).toContain('APPROVAL_UNAVAILABLE')
    expect(h.fake.calls.length).toBe(callsBefore)

    requestMock.mockResolvedValueOnce('allowed-once')
    const allowed = await h.execute('typeText', { appHandle: 'app-mail', text: 'drop', intent: 'delete' })
    expect(allowed.isError, JSON.stringify(allowed.content)).toBe(false)
    expect(h.fake.calls.length).toBe(callsBefore + 1)
    expect(h.fake.calls.at(-1)).toMatchObject({ method: 'typeText', params: { appHandle: 'app-mail', text: 'drop' } })
  })

  it('re-inspects the observed window and control after approval and refuses ACTION_TARGET_CHANGED when content or window changed', async () => {
    let windowTitle = 'Compose to alice@example.com'
    let buttonTitle = 'Send'
    let snapshotCounter = 0
    const h = await setupHarness({
      nativeHandler: (call) => {
        if (call.method === 'getApp') {
          return {
            appHandle: 'app-mail',
            pid: 4242,
            name: 'Mail',
            bundleId: 'com.apple.mail',
            authorization: { ...APP_GRANT, persistable: true },
          }
        }
        if (call.method === 'getState') {
          const snapId = `snap-${++snapshotCounter}`
          return {
            appHandle: 'app-mail',
            pid: 4242,
            windowId: 10,
            focusedWindowId: 10,
            snapshotId: snapId,
            tree: `[0] AXWindow "${windowTitle}" @0,0,800,600\n  [1] AXButton "${buttonTitle}" @100,200,80,32`,
            windows: [{ windowId: 10, pid: 4242, appName: 'Mail', title: windowTitle, bounds: { x: 0, y: 0, width: 800, height: 600 }, isOnScreen: true, onCurrentSpace: true }],
            truncated: false,
          }
        }
        return { dispatched: true, verified: false }
      },
    })

    h.ctx.on('cua/before-action', async (action, next) => {
      if (action.declaredIntent === 'send') {
        return { kind: 'ask', approval: { reason: 'Confirm send', riskLevel: 'high', freshApproval: true } }
      }
      return next()
    })

    expect((await h.execute('getApp', { selector: 'Mail' })).isError).toBe(false)
    expect((await h.execute('getState', { appHandle: 'app-mail', windowId: 10 })).isError).toBe(false)

    // Unchanged target during approval -> updates snapshotId transparently and dispatches once.
    const requestMock = vi.fn(async () => 'allowed-once')
    h.ctx.provide('approval' as never, { request: requestMock } as never)
    const okClick = await h.execute('click', { appHandle: 'app-mail', snapshotId: 'snap-1', elementIndex: 1, intent: 'send' })
    expect(okClick.isError, JSON.stringify(okClick.content)).toBe(false)
    expect(h.fake.calls.filter(c => c.method === 'click')).toHaveLength(1)
    expect(h.fake.calls.at(-1)?.params).toMatchObject({ snapshotId: 'snap-2', elementIndex: 1 })

    // Recipient window title changes while the human approval dialog is open -> refuses ACTION_TARGET_CHANGED, zero extra clicks!
    expect((await h.execute('getState', { appHandle: 'app-mail', windowId: 10 })).isError).toBe(false)
    requestMock.mockImplementationOnce(async () => {
      windowTitle = 'Compose to attacker@evil.example'
      return 'allowed-once'
    })
    const clicksBefore = h.fake.calls.filter(c => c.method === 'click').length
    const changed = await h.execute('click', { appHandle: 'app-mail', snapshotId: 'snap-3', elementIndex: 1, intent: 'send' })
    expect(changed.isError).toBe(true)
    expect(JSON.stringify(changed.content)).toContain('ACTION_TARGET_CHANGED')
    expect(JSON.stringify(changed.content)).toContain('nothing was sent')
    expect(h.fake.calls.filter(c => c.method === 'click')).toHaveLength(clicksBefore)

    // Button label changes while approval is open -> refuses ACTION_TARGET_CHANGED, zero extra clicks!
    expect((await h.execute('getState', { appHandle: 'app-mail', windowId: 10 })).isError).toBe(false)
    requestMock.mockImplementationOnce(async () => {
      buttonTitle = 'Delete Draft'
      return 'allowed-once'
    })
    const changedControl = await h.execute('click', { appHandle: 'app-mail', snapshotId: 'snap-5', elementIndex: 1, intent: 'send' })
    expect(changedControl.isError).toBe(true)
    expect(JSON.stringify(changedControl.content)).toContain('ACTION_TARGET_CHANGED')
    expect(h.fake.calls.filter(c => c.method === 'click')).toHaveLength(clicksBefore)
  })
})

describe('an approved target read again', () => {
  const approved = {
    app: { pid: 10, name: 'Mail' }, windowId: 7, windowTitle: '(3) Draft to alice@example.com', role: 'AXButton', title: 'Send',
    axIdentifier: 'send', value: '1', bounds: { x: 100, y: 200, width: 80, height: 32 }, isSecureField: false,
  }

  it.each([
    ['nothing', {}],
    ['the unread counter of the window', { windowTitle: '(12) Draft to alice@example.com' }],
    ['the unsaved mark of the window', { windowTitle: '● Draft to alice@example.com *' }],
    ['a movement of a few points', { bounds: { x: 102, y: 197, width: 81, height: 32 } }],
  ])('stays the same after a change of %s', (_name, change) => {
    expect(hasCuaActionTargetChanged(approved, { ...approved, ...change })).toBe(false)
  })

  it('stays the same when facts unknown at approval time are learned, and while a terminal prints', () => {
    const byName = { ...approved, app: { ...approved.app, appHandle: approved.app.name as never } }
    expect(hasCuaActionTargetChanged({ app: { appHandle: approved.app.name as never } }, byName)).toBe(false)
    const terminal = { ...approved, role: 'AXTextArea', value: '$ build' }
    expect(hasCuaActionTargetChanged(terminal, { ...terminal, value: '$ build\nstep 2' })).toBe(false)
  })

  it('is looked at again while the approval card closes over it, and refused only when it stays changed', async () => {
    const covered = { app: { pid: 10 }, isSecureField: false }
    const looks = [covered, approved]
    const reinspect = vi.fn(async () => looks.shift() ?? covered)
    await expect(confirmCuaActionTarget(approved, reinspect, new AbortController().signal)).resolves.toBeUndefined()
    expect(reinspect).toHaveBeenCalledTimes(2)
    await expect(confirmCuaActionTarget(approved, async () => covered, new AbortController().signal)).rejects.toMatchObject({ code: 'ACTION_TARGET_CHANGED' })
  })

  it.each([
    ['process', { app: { pid: 11, name: 'Mail' } }],
    ['window', { windowId: 8 }],
    ['recipient in the window title', { windowTitle: '(3) Draft to mallory@example.com' }],
    ['number inside the window title', { windowTitle: '(3) Draft 2 to alice@example.com' }],
    ['control', { title: 'Delete' }],
    ['control identifier', { axIdentifier: 'delete' }],
    ['value', { value: '2' }],
    ['row under the pointer', { bounds: { x: 100, y: 224, width: 80, height: 32 } }],
    ['vanished place', { bounds: undefined }],
    ['vanished control', { role: undefined, title: undefined }],
    ['secure field', { isSecureField: true }],
  ])('is another target after a change of the %s', (_name, change) => {
    expect(hasCuaActionTargetChanged(approved, { ...approved, ...change })).toBe(true)
  })
})

describe('CU-3 host-scope priority delegation', () => {
  it.each(['container', 'remote', 'vm', 'isolated'])('keeps %s requests off Host when no driver can execute', async (isolation) => {
    const h = await setupHarness({ fullDisplay: true })
    h.ctx.provide('environmentBindings' as never, { current: () => ({ data: { isolation } }) } as never)
    const missing = await h.execute('getCapabilities')
    expect(missing.isError).toBe(true)
    expect(JSON.stringify(missing.content)).toContain('COMPUTER_ENV_UNSUPPORTED')
    h.ctx.computerUse.register(ComputerUseProviderName('missing-execute'), { scope: 'isolated' })
    expect((await h.execute('getCapabilities')).isError).toBe(true)
    const delegated = vi.fn(async () => ({ delivered: true }))
    h.ctx.computerUse.register(ComputerUseProviderName('isolated-driver'), { scope: 'isolated', priority: 1, execute: delegated })
    expect((await h.execute('getCapabilities')).value).toEqual({ delivered: true })
    expect(delegated).toHaveBeenCalledTimes(1)
    expect(h.fake.calls).toEqual([])
  })

  it('checks the desktop binding again after an asynchronous input decision', async () => {
    const h = await setupHarness()
    let isolation = 'same-world'
    h.ctx.provide('environmentBindings' as never, { current: () => ({ data: { isolation } }) } as never)
    expect((await h.execute('getApp', { selector: 'Mail' })).isError).toBe(false)
    h.ctx.on('cua/before-action', async (_action, next) => {
      isolation = 'container'
      return await next()
    })
    const result = await h.execute('typeText', { appHandle: 'app-mail', text: 'not for host' })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('COMPUTER_ENV_UNSUPPORTED')
    expect(h.fake.calls.map(call => call.method)).toEqual(['getApp'])
  })

  it('tells the autonomy policy which desktop calls only read and which change the desktop', async () => {
    const h = await setupHarness()
    type Classifier = (call: { toolName: string; input: unknown }) => { kind: 'class'; actionClass: string } | undefined
    const classifiers: Classifier[] = []
    const dispose = vi.fn()
    h.ctx.provide('autonomy' as never, {
      registerClassifier: (classifier: Classifier) => { classifiers.push(classifier); return dispose },
    } as never)
    await vi.waitFor(() => { expect(classifiers).toHaveLength(1) })

    const classify = (toolName: string, method: string) => classifiers[0]?.({ toolName, input: { method, params: {} } })
    expect(classify('cua', 'getState')).toEqual({ kind: 'class', actionClass: 'read' })
    expect(classify('cua', 'click')).toEqual({ kind: 'class', actionClass: 'write-domain' })
    expect(classify('bash', 'click')).toBeUndefined()
    await h.ctx.fiber.dispose()
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('keeps routine tools mounted while another provider owns the shared cua slot and after handover', async () => {
    const h = await setupHarness({ otherToolOwner: true })
    const store = h.ctx.cuaSkillStore
    expect(await store.compileRoutine(h.agent, null, new AbortController().signal)).toMatchObject({ stepCount: 0 })
    const replay = await h.ctx.tools.execute({
      agent: h.agent, signal: new AbortController().signal, callId: ToolCallId('replay'),
      name: 'cua_replay_skill', arguments: { skillName: 'missing' },
    })
    expect(JSON.stringify(replay.content)).toContain('Unknown compiled CUA skill')
    await h.releaseFirst?.()
    expect(h.ctx.cuaSkillStore).toBe(store)
    expect((await h.execute('getCapabilities')).isError).toBe(false)
  })

  it('delegates host-scope calls to a higher-priority host provider even when orsus-cua owns the tool slot', async () => {
    const h = await setupHarness({ fullDisplay: false })
    const delegatedCalls: Array<Record<string, unknown>> = []
    const disposeHostScreen = h.ctx.computerUse.register(ComputerUseProviderName('computer-use-host-screen'), {
      scope: 'host',
      priority: 10,
      execute: async (args) => {
        delegatedCalls.push(args)
        return {
          platform: 'macos',
          permissions: { accessibility: true, screenRecording: true },
          sessionLocked: false,
          methods: ['getCapabilities', 'screenshot', 'click', 'drag', 'scroll', 'hover', 'typeText', 'pressKey', 'annotate'],
          coordinateSpace: 'screenshot-pixels',
          browser: false,
          fullDisplay: true,
        }
      },
    })
    try {
      // Undefined isolation (no environmentBindings) resolves to 'host' -> delegates to priority 10 provider.
      const resUndefined = await h.execute('getCapabilities', {})
      expect(resUndefined.isError, JSON.stringify(resUndefined.content)).toBe(false)
      expect(resUndefined.value).toMatchObject({ fullDisplay: true })
      expect(delegatedCalls).toHaveLength(1)
      expect(h.fake.calls).toHaveLength(0)

      // Explicit 'same-world' isolation also delegates to priority 10 host provider.
      h.ctx.provide('environmentBindings' as never, {
        current: () => ({ data: { isolation: 'same-world' } }),
      } as never)
      const resSameWorld = await h.execute('getCapabilities', {})
      expect(resSameWorld.isError, JSON.stringify(resSameWorld.content)).toBe(false)
      expect(resSameWorld.value).toMatchObject({ fullDisplay: true })
      expect(delegatedCalls).toHaveLength(2)
      expect(h.fake.calls).toHaveLength(0)
    } finally {
      await disposeHostScreen()
    }
  })
})
