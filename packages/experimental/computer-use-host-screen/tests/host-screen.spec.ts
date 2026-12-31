/**
 * Unit tests for `@moonweaveai/orsus-experimental-computer-use-host-screen`:
 * Orsus 0-pixel capture exclusion, synthetic vs person monitor filtering, pre-dispatch
 * AXSecureTextField refusal, 3-tier routing, `cua/before-action` waterfall with target
 * inspection, zero-recapture zoom crops, helper crash restart-once + no-replay, display
 * reconfiguration pause, host-scope priority delegation, macOS IPC driver, and placeholders.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@moonweaveai/orsus-agent-loop-testkit'
import LocalAttachmentStore from '@moonweaveai/orsus-attachment-local'
import ComputerUseRegistry from '@moonweaveai/orsus-computer-use'
import { ComputerUseProviderName } from '@moonweaveai/orsus-computer-use/brand'
import {
  CuaConfig,
  installCua,
  type CuaBeforeAction,
  type CuaResultMeta,
} from '@moonweaveai/orsus-cua'
import type { NativeChannel, NativeChannelFactory } from '@moonweaveai/orsus-cua/native-client'
import * as ScreenSessionPlugin from '@moonweaveai/orsus-experimental-screen-session'
import { DisplayId, type PersonInput } from '@moonweaveai/orsus-experimental-screen-session/types'
import { createUserMessage, LlmAdapter, ToolCallId, type LlmResolvedModelInfo, type StreamChunk } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import Subprocess from '@moonweaveai/orsus-subprocess'
import UserQuestions from '@moonweaveai/orsus-user-questions'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import sharp from 'sharp'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  createHostScreenPlugin,
  createLinuxHostScreenDriver,
  createMacosHostScreenDriver,
  createWindowsHostScreenDriver,
  FakeHostScreenDriver,
  HostScreenFrameCache,
  resolveConfig,
  type ConfigInput,
  type DisplayChangeEvent,
} from '../src/index.ts'
import { endStepAsideAfterInput } from '../src/drivers/step-aside.ts'

class VisionAdapter extends LlmAdapter {
  stream(): AsyncIterable<StreamChunk> { return (async function* () {})() }
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text', 'image'] })
  }
}

function createFakeJsonlChannel(
  onMessage: (msg: { id?: string; method?: string; params?: Record<string, unknown> }) => JsonValue | undefined,
): NativeChannel {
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
      const msg = JSON.parse(line) as { id?: string; method?: string; params?: Record<string, unknown> }
      try {
        const result = onMessage(msg)
        if (result !== undefined) {
          stdout.write(`${JSON.stringify({ id: msg.id, result })}\n`)
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err)
        stdout.write(`${JSON.stringify({ id: msg.id, error: { code: 'NATIVE_RPC_ERROR', message } })}\n`)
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

async function setupHarness(options: {
  driver?: FakeHostScreenDriver
  config?: ConfigInput
  withAttachments?: boolean
  withScreenSession?: boolean
  residentId?: string
  mountOrsusCuaFirst?: boolean
} = {}) {
  const ctx = new Context()
  const clock = createFakeClock(new Date(1_700_000_000_000))
  const attachmentRoot = options.withAttachments ? await mkdtemp(join(tmpdir(), 'orsus-host-screen-')) : undefined
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    if (attachmentRoot !== undefined) await rm(attachmentRoot, { recursive: true, force: true })
  })

  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(ComputerUseRegistry)
  await ctx.plugin(Subprocess, [])
  await ctx.plugin(UserQuestions)
  if (attachmentRoot !== undefined) {
    ctx.llm.registerAdapter(['fixture'], new VisionAdapter())
    await ctx.plugin(LocalAttachmentStore, { orsusHome: attachmentRoot })
  }
  if (options.residentId !== undefined) {
    ctx.provide('residentBindings' as never, { boundResidentId: () => options.residentId } as never)
  }
  if (options.withScreenSession) {
    await ctx.plugin(ScreenSessionPlugin.createScreenSessionPlugin({ clock }), {})
  }

  const orsusCuaCalls: Array<{ method: string; params: Record<string, unknown> }> = []
  if (options.mountOrsusCuaFirst) {
    const fakeChannel: NativeChannelFactory = () => createFakeJsonlChannel((msg) => {
      if (msg.method === undefined) return undefined
      orsusCuaCalls.push({ method: msg.method, params: msg.params ?? {} })
      return msg.method === 'listApps'
        ? [{ pid: 99, name: 'Notes', bundleId: 'com.apple.Notes' }]
        : { dispatched: true, verified: false }
    })
    installCua(ctx, CuaConfig({}), {
      helperPath: '/fixture/orsus-cua-native',
      createChannel: fakeChannel,
      guidance: 'orsus-cua',
      description: 'orsus-cua',
      scope: 'host',
      fullDisplay: false,
    })
  }

  const driver = options.driver ?? new FakeHostScreenDriver({ now: () => clock.now().getTime() })
  await ctx.plugin(createHostScreenPlugin({ driver, clock }), options.config ?? {})

  const handle = await ctx.agents.create({
    sessionId: SessionId('host-screen-session'),
    agentOptions: { provider: 'fixture', model: 'vision' },
  })
  let callIndex = 0
  const execute = (method: string, params: Record<string, unknown> = {}) => ctx.tools.execute({
    agent: handle.agent,
    signal: new AbortController().signal,
    callId: ToolCallId(`hs-call-${++callIndex}`),
    name: 'cua',
    arguments: { method, params },
  })
  return { ctx, clock, driver, agent: handle.agent, execute, orsusCuaCalls }
}

describe('causes other than a missing permission', () => {
  it('tells the model the cause in getCapabilities', async () => {
    const problem = { code: 'DISPLAY_UNAVAILABLE' as const, message: 'Connect a monitor.', stopsCapture: true }
    const driver = Object.assign(new FakeHostScreenDriver({}), {
      checkPermissions: async () => ({ screenRecording: false, accessibility: true, listenEvent: true, sessionLocked: false, problem }),
    })
    const h = await setupHarness({ driver })
    expect(JSON.stringify((await h.execute('getCapabilities')).content)).toContain('Connect a monitor.')
  })

  it('reports a silent macOS helper as too slow', async () => {
    const driver = await createMacosHostScreenDriver({
      subprocess: { spawn: () => { throw new Error('unused in channel test') } },
      config: resolveConfig({ helperPath: '/fixture/orsus-cua-native', requestTimeoutMs: 100, graceMs: 1000 }),
      createChannel: () => createFakeJsonlChannel(msg => msg.method === undefined ? { cancelled: true } : undefined),
    })
    onTestFinished(() => driver.dispose())
    await expect(driver.listDisplays()).rejects.toMatchObject({ code: 'HELPER_TIMEOUT' })
  })
})

describe('a platform that cannot capture', () => {
  it('still answers why through ctx.hostScreen', async () => {
    const problem = { code: 'CAPTURE_UNSUPPORTED' as const, message: 'Update Windows.', stopsCapture: true }
    const fake = new FakeHostScreenDriver({})
    const driver = Object.assign(fake, {
      capabilities: { ...fake.capabilities, fullDisplay: false },
      checkPermissions: async () => ({ screenRecording: false, accessibility: false, listenEvent: false, sessionLocked: null, problem }),
    })
    const h = await setupHarness({ driver })
    expect((await h.ctx.hostScreen.checkPermissions()).problem).toEqual(problem)
    await expect(h.ctx.hostScreen.listDisplays()).rejects.toMatchObject({ code: 'CAPTURE_UNSUPPORTED' })
  })
})

describe('a job whose model cannot read pictures', () => {
  class Models extends LlmAdapter {
    constructor(private readonly models: Readonly<Record<string, readonly ('text' | 'image')[]>>) { super() }
    stream(): AsyncIterable<StreamChunk> { return (async function* () {})() }
    override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
      return Promise.resolve({ provider, id: model, name: model, inputModalities: [...this.models[model] ?? ['text']] })
    }

    override listModels(provider: string) {
      return Promise.resolve(Object.entries(this.models).map(([id, inputModalities]) => ({ provider, id, name: id, inputModalities })))
    }
  }

  async function blindHarness(models: Readonly<Record<string, readonly ('text' | 'image')[]>>, driver?: FakeHostScreenDriver) {
    const h = await setupHarness({ ...driver === undefined ? {} : { driver }, withAttachments: true })
    h.ctx.llm.registerAdapter(['blind'], new Models(models))
    const handle = await h.ctx.agents.create({
      sessionId: SessionId('blind-session'),
      agentOptions: { provider: 'blind', model: 'text-only' },
    })
    let calls = 0
    const execute = (method: string, params: Record<string, unknown> = {}) => h.ctx.tools.execute({
      agent: handle.agent,
      signal: new AbortController().signal,
      callId: ToolCallId(`blind-${++calls}`),
      name: 'cua',
      arguments: { method, params },
    })
    return { ...h, execute }
  }

  it('borrows a configured model that can and says so', async () => {
    const h = await blindHarness({ 'text-only': ['text'], seeing: ['text', 'image'] })
    const result = JSON.stringify((await h.execute('screenshot')).content)
    expect(result).toContain('text-only cannot see pictures, so seeing continues')
    expect(result).toContain('"type":"image"')
  })

  it('works from the text of the front window when no configured model can, and clicks by number', async () => {
    const driver = new FakeHostScreenDriver({})
    const displayId = DisplayId('display-1')
    const dispatched: unknown[] = []
    const inner = driver.dispatchInput.bind(driver)
    const texts = Object.assign(driver, {
      readFrontWindow: async () => ({ displayId, elements: [{ role: 'button', name: 'Send', x: 10, y: 20, width: 30, height: 10 }] }),
      dispatchInput: async (...args: Parameters<typeof inner>) => {
        dispatched.push(args[1])
        return await inner(...args)
      },
    })
    const h = await blindHarness({ 'text-only': ['text'] }, texts)
    // The fixture adapter of the harness reads pictures; a person without it has only these models.
    vi.spyOn(h.ctx.llm, 'listProviders').mockReturnValue([{ id: 'blind' }] as ReturnType<typeof h.ctx.llm.listProviders>)
    const screen = JSON.stringify((await h.execute('screenshot')).content)
    expect(screen).toContain('a model with image input would do better')
    expect(screen).toContain('0 button')
    const snapshotId = /window-text-\d+/u.exec(screen)?.[0]
    const clicked = await h.execute('click', { appHandle: 'screen', snapshotId, elementIndex: 0 })
    expect(clicked.isError).toBeFalsy()
    expect(dispatched).toMatchObject([{ kind: 'click', x: 25, y: 25 }])
    const stale = JSON.stringify((await h.execute('click', { appHandle: 'screen', snapshotId: 'old', elementIndex: 0 })).content)
    expect(stale).toContain('Take a new screenshot')
  })
})

describe('the computer-use check', () => {
  it('tries every part without sending input and names the one that fails', async () => {
    const driver = new FakeHostScreenDriver({})
    const h = await setupHarness({ driver })
    const good = await h.ctx.hostScreen.selfTest()
    expect(good.map(step => step.id)).toEqual(['load', 'displays', 'picture', 'pointer', 'input'])
    expect(good.filter(step => !step.ok)).toEqual([])
    expect(driver.dispatchedInputs).toEqual([])
    driver.captureDisplay = () => Promise.reject(Object.assign(new Error('no picture'), { code: 'X' }))
    const bad = await h.ctx.hostScreen.selfTest()
    expect(bad.filter(step => !step.ok)).toEqual([{ id: 'picture', ok: false, code: 'HELPER_UNAVAILABLE', detail: 'no picture' }])
    expect(bad).toHaveLength(5)
  })
})

describe('CU-3 host-screen capture exclusion', () => {
  it('excludes Orsus Electron PID tree windows so 0 Orsus pixels appear in captured frames', async () => {
    const displayId = DisplayId('display-1')
    const driver = new FakeHostScreenDriver({
      displays: [{ id: displayId, name: 'Main', bounds: { x: 0, y: 0, width: 64, height: 64 }, scaleFactor: 1, primary: true }],
      layers: [
        // User app window (green #20A040)
        { windowId: 1, ownerPid: 1001, displayId, rect: { x: 8, y: 8, width: 20, height: 20 }, color: { r: 32, g: 160, b: 64 } },
        // Orsus Electron main bar (magenta #FF00FF)
        { windowId: 2, ownerPid: 5000, displayId, rect: { x: 0, y: 0, width: 64, height: 10 }, color: { r: 255, g: 0, b: 255 } },
        // Orsus renderer overlay (yellow #FFFF00)
        { windowId: 3, ownerPid: 5002, displayId, rect: { x: 32, y: 20, width: 24, height: 24 }, color: { r: 255, g: 255, b: 0 } },
      ],
    })

    // Sanity check: without exclusion, Orsus pixels ARE present.
    const unexcluded = await driver.captureDisplay({ displayId, excludedPids: [], format: 'png' })
    const rawWithOrsus = await sharp(unexcluded.bytes).ensureAlpha().raw().toBuffer()
    let orsusBefore = 0
    for (let i = 0; i < rawWithOrsus.length; i += 4) {
      if ((rawWithOrsus[i] === 255 && rawWithOrsus[i + 1] === 0 && rawWithOrsus[i + 2] === 255)
        || (rawWithOrsus[i] === 255 && rawWithOrsus[i + 1] === 255 && rawWithOrsus[i + 2] === 0)) {
        orsusBefore += 1
      }
    }
    expect(orsusBefore).toBeGreaterThan(0)

    // With configured orsusProcessPids, 0 Orsus pixels appear through ScreenDisplayProvider.capture.
    const h = await setupHarness({
      driver,
      withScreenSession: true,
      config: { orsusProcessPids: [5000, 5001, 5002], captureFormat: 'png' },
    })
    const displayProvider = h.ctx.screenSession.displayProvider()
    expect(displayProvider).toBeDefined()
    const frame = await displayProvider!.capture(displayId)
    expect(frame.mimeType).toBe('image/png')
    const rawExcluded = await sharp(Buffer.from(frame.dataBase64, 'base64')).ensureAlpha().raw().toBuffer()

    let orsusPixels = 0
    let userAppPixels = 0
    for (let i = 0; i < rawExcluded.length; i += 4) {
      const r = rawExcluded[i]
      const g = rawExcluded[i + 1]
      const b = rawExcluded[i + 2]
      if ((r === 255 && g === 0 && b === 255) || (r === 255 && g === 255 && b === 0)) orsusPixels += 1
      if (r === 32 && g === 160 && b === 64) userAppPixels += 1
    }
    expect(orsusPixels).toBe(0)
    expect(userAppPixels).toBe(20 * 20)
  })
})

describe('CU-3 person-input monitor filtering', () => {
  it('ignores synthetic-tagged events and delivers genuine untagged person events', async () => {
    const tag = '0x4f525355535f4355'
    const driver = new FakeHostScreenDriver({ syntheticEventTag: tag })
    const h = await setupHarness({ driver, config: { syntheticEventTag: tag } })

    const received: PersonInput[] = []
    const unsub = h.ctx.hostScreen.subscribePersonInput((event) => { received.push(event) })
    try {
      // Synthetic agent events carrying syntheticEventTag are ignored.
      expect(driver.emitRawMonitorEvent({ kind: 'pointer-move', dx: 80, dy: 40, x: 200, y: 150 }, tag)).toBe(false)
      expect(driver.emitRawMonitorEvent({ kind: 'pointer-button', button: 'left', pressed: true }, tag)).toBe(false)
      expect(driver.emitRawMonitorEvent({ kind: 'key', key: 'Return', pressed: true }, tag)).toBe(false)
      expect(received).toHaveLength(0)
      expect(driver.ignoredSyntheticEventCount).toBe(3)

      // Genuine untagged person events are delivered intact.
      expect(driver.emitRawMonitorEvent({ kind: 'pointer-move', dx: 12, dy: -8, x: 300, y: 200 }, '0x0')).toBe(true)
      expect(driver.emitRawMonitorEvent({ kind: 'pointer-button', button: 'left', pressed: true, x: 300, y: 200 }, '0x0')).toBe(true)
      expect(driver.emitRawMonitorEvent({ kind: 'key', key: 'Escape', pressed: true }, '0x0')).toBe(true)
      expect(received).toEqual([
        { kind: 'pointer-move', dx: 12, dy: -8, x: 300, y: 200 },
        { kind: 'pointer-button', button: 'left', pressed: true, x: 300, y: 200 },
        { kind: 'key', key: 'Escape', pressed: true },
      ])
    } finally {
      unsub()
    }
  })
})

describe('CU-3 secure-field refusal, 3-tier routing, and cua/before-action waterfall', () => {
  it('refuses typeText into AXSecureTextField before dispatch and passes isSecureField to cua/before-action', async () => {
    const displayId = DisplayId('display-1')
    const driver = new FakeHostScreenDriver({
      displays: [{ id: displayId, name: 'Main', bounds: { x: 0, y: 0, width: 200, height: 100 }, scaleFactor: 1, primary: true }],
      targets: [
        {
          displayId,
          bounds: { x: 20, y: 20, width: 100, height: 30 },
          inspection: {
            app: { pid: 404, name: 'Keychain', bundleId: 'com.apple.keychainaccess', executablePath: '/System/Applications/Keychain.app' },
            role: 'AXSecureTextField',
            title: 'Password',
            bounds: { x: 20, y: 20, width: 100, height: 30 },
            isSecureField: true,
          },
          supportsTier1AX: true,
        },
      ],
      focusedTarget: {
        app: { pid: 404, name: 'Keychain', bundleId: 'com.apple.keychainaccess' },
        role: 'AXSecureTextField',
        title: 'Password',
        isSecureField: true,
      },
    })
    const h = await setupHarness({ driver, withAttachments: true, residentId: 'resident-1' })

    const seenActions: CuaBeforeAction[] = []
    h.ctx.on('cua/before-action', async (action, next) => {
      seenActions.push(action)
      return next()
    })

    // First capture display to establish coordinate space.
    expect((await h.execute('screenshot', {})).isError).toBe(false)

    // Clicking the secure field passes target.isSecureField === true to cua/before-action.
    const clickRes = await h.execute('click', { x: 40, y: 30, intent: 'none' })
    expect(clickRes.isError).toBe(false)
    expect(seenActions).toHaveLength(1)
    expect(seenActions[0]).toMatchObject({
      residentId: 'resident-1',
      action: 'click',
      target: {
        app: { pid: 404, name: 'Keychain', bundleId: 'com.apple.keychainaccess' },
        role: 'AXSecureTextField',
        title: 'Password',
        isSecureField: true,
      },
    })

    // Typing into the focused secure field is refused with SECURE_FIELD_REFUSED and NEVER dispatched.
    const beforeCount = driver.dispatchedInputs.length
    const typeRes = await h.execute('typeText', { text: 'super-secret', intent: 'none' })
    expect(typeRes.isError).toBe(true)
    expect(JSON.stringify(typeRes.content)).toContain('SECURE_FIELD_REFUSED')
    expect(seenActions[1]).toMatchObject({
      action: 'typeText',
      target: { app: { pid: 404 }, isSecureField: true, role: 'AXSecureTextField' },
    })
    expect(driver.dispatchedInputs).toHaveLength(beforeCount)
  })

  it('routes across Tier 1 AX, Tier 2 PID, and Tier 3 tagged HID, persists CuaResultMeta, and enforces cua/before-action', async () => {
    const displayId = DisplayId('display-1')
    const driver = new FakeHostScreenDriver({
      displays: [{ id: displayId, name: 'Main', bounds: { x: 0, y: 0, width: 300, height: 100 }, scaleFactor: 1, primary: true }],
      targets: [
        {
          displayId,
          bounds: { x: 0, y: 0, width: 100, height: 100 },
          inspection: { app: { pid: 10, name: 'Mail' }, role: 'AXButton', title: 'Send', bounds: { x: 10, y: 10, width: 80, height: 30 }, isSecureField: false },
          supportsTier1AX: true,
        },
        {
          displayId,
          bounds: { x: 100, y: 0, width: 100, height: 100 },
          inspection: { app: { pid: 20, name: 'Canvas' }, role: 'AXGroup', title: 'Drawing', bounds: { x: 100, y: 0, width: 100, height: 100 }, isSecureField: false },
          supportsTier2PID: true,
        },
      ],
    })
    const h = await setupHarness({ driver, withAttachments: true })
    const activities: Array<Record<string, unknown>> = []
    h.ctx.root.on('cua/activity' as never, ((ev: Record<string, unknown>) => { activities.push(ev) }) as never)

    h.ctx.on('cua/before-action', async (action, next) => {
      if (action.declaredIntent === 'pay') {
        return { kind: 'refuse', code: 'NEVER_OPERATE_PAYMENT', message: 'Complete payment directly.' }
      }
      if (action.declaredIntent === 'delete') {
        return { kind: 'ask', approval: { reason: 'Confirm delete', riskLevel: 'high', freshApproval: true } }
      }
      return next()
    })

    const cap = await h.execute('getCapabilities')
    expect(cap.isError).toBe(false)
    expect(cap.value).toMatchObject({ fullDisplay: true, coordinateSpace: 'screenshot-pixels', browser: false })

    const shot = await h.execute('screenshot', {})
    expect(shot.isError).toBe(false)
    const frameAttachmentId = (shot.meta as CuaResultMeta).frameAttachmentId
    expect(frameAttachmentId).toBeTruthy()
    // A screenshot is announced like an input, so the bar and overlay can show it.
    expect(activities.at(-1)).toMatchObject({ method: 'screenshot', displayOrigin: { x: 0, y: 0 } })

    // Tier 1 AX click
    const t1 = await h.execute('click', { x: 50, y: 50, intent: 'send' })
    expect(t1.isError).toBe(false)
    expect(t1.meta).toMatchObject({ method: 'click', tier: 1, intent: 'send', frameAttachmentId })
    // Model text strips meta.
    expect(t1.content).toEqual([{ type: 'text', text: JSON.stringify({ dispatched: true, verified: false }) }])

    // Tier 2 PID click
    const t2 = await h.execute('click', { x: 150, y: 50 })
    expect(t2.isError).toBe(false)
    expect(t2.meta).toMatchObject({ method: 'click', tier: 2, frameAttachmentId })

    // Tier 3 tagged HID click + hover + drag + scroll + pressKey + annotate
    const t3 = await h.execute('click', { x: 250, y: 50 })
    expect(t3.isError).toBe(false)
    expect(t3.meta).toMatchObject({ method: 'click', tier: 3, frameAttachmentId })
    expect(driver.ignoredSyntheticEventCount).toBeGreaterThan(0)

    const hoverRes = await h.execute('hover', { x: 240, y: 40 })
    expect(hoverRes.isError).toBe(false)
    expect(hoverRes.meta).toMatchObject({ method: 'hover', tier: 3, frameAttachmentId })

    const dragRes = await h.execute('drag', { fromX: 220, fromY: 10, toX: 280, toY: 80 })
    expect(dragRes.isError).toBe(false)
    expect(dragRes.meta).toMatchObject({ method: 'drag', tier: 3, frameAttachmentId })

    const scrollRes = await h.execute('scroll', { x: 250, y: 50, deltaLinesX: 0, deltaLinesY: -3 })
    expect(scrollRes.isError).toBe(false)

    const annotateRes = await h.execute('annotate', { marks: [{ x: 10, y: 10, w: 50, h: 20, label: 'Send', n: 1 }] })
    expect(annotateRes.isError).toBe(false)
    expect(annotateRes.meta).toMatchObject({ method: 'annotate', frameAttachmentId })
    expect(activities.some(a => a.method === 'annotate')).toBe(true)

    // Refuse via cua/before-action blocks dispatch.
    const countBeforeRefuse = driver.dispatchedInputs.length
    const refused = await h.execute('pressKey', { key: 'Return', intent: 'pay' })
    expect(refused.isError).toBe(true)
    expect(JSON.stringify(refused.content)).toContain('NEVER_OPERATE_PAYMENT')
    expect(driver.dispatchedInputs).toHaveLength(countBeforeRefuse)

    // Ask routes through ctx.approval.
    const requestMock = vi.fn(async () => 'allowed-once')
    h.ctx.provide('approval' as never, { request: requestMock } as never)
    const approved = await h.execute('pressKey', { key: 'Delete', intent: 'delete' })
    expect(approved.isError).toBe(false)
    expect(requestMock).toHaveBeenCalledTimes(1)
  })
})

describe('CU-3 zero-recapture zoom crop from cached frame', () => {
  it('retains each session’s own captured frame and evicts all keys for the oldest frame', async () => {
    const cache = new HostScreenFrameCache(2, 'png', 82)
    const driver = new FakeHostScreenDriver()
    onTestFinished(() => driver.dispose())
    const first = await driver.captureDisplay({ format: 'png' })
    const second = { ...first, capturedAt: first.capturedAt + 1 }
    cache.put(first, ['a'])
    cache.put(second, ['b'])
    expect(cache.get('a')).toBe(first)
    expect(cache.get('b')).toBe(second)
    expect(cache.get(String(first.displayId))).toBe(second)
    const preview = { ...second, capturedAt: second.capturedAt + 1 }
    cache.put(preview)
    expect(cache.size).toBe(2)
    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('b')).toBe(second)
    expect(cache.get('')).toBe(preview)
    expect(cache.get(String(first.displayId))).toBe(preview)
    cache.clear()
    expect(cache.get('b')).toBeUndefined()
  })

  it('crops cached full-resolution frame by displayId and session key without triggering a new capture', async () => {
    const displayId = DisplayId('display-1')
    const driver = new FakeHostScreenDriver({
      displays: [{ id: displayId, name: 'Main', bounds: { x: 0, y: 0, width: 100, height: 80 }, scaleFactor: 2, primary: true }],
      layers: [
        // Right half in logical points (x: 50..100 -> pixels 100..200) is bright red (#E02020)
        { windowId: 1, ownerPid: 100, displayId, rect: { x: 50, y: 0, width: 50, height: 80 }, color: { r: 224, g: 32, b: 32 } },
      ],
    })
    const h = await setupHarness({ driver, withAttachments: true, config: { captureFormat: 'png' } })

    const shot = await h.execute('screenshot', {})
    expect(shot.isError).toBe(false)
    expect(driver.captureCount).toBe(1)

    // Crop by displayId in display-points (x: 60, y: 10, w: 20, h: 20) -> 40x40 pixels inside red half.
    const cropByDisplay = await h.ctx.hostScreen.cropLatestFrame(
      String(displayId),
      { x: 60, y: 10, width: 20, height: 20, coordinateSpace: 'display-points' },
      { format: 'png' },
    )
    expect(driver.captureCount).toBe(1)
    expect(cropByDisplay.pixelWidth).toBe(40)
    expect(cropByDisplay.pixelHeight).toBe(40)
    const raw = await sharp(cropByDisplay.bytes).ensureAlpha().raw().toBuffer()
    expect(raw[0]).toBe(224)
    expect(raw[1]).toBe(32)
    expect(raw[2]).toBe(32)

    // Crop by agent/session key in pixel coordinates encoded as WebP without recapturing!
    const cropBySession = await h.ctx.hostScreen.cropLatestFrame(
      h.agent.id,
      { x: 0, y: 0, width: 40, height: 30, coordinateSpace: 'pixels' },
      { format: 'webp', quality: 80 },
    )
    expect(driver.captureCount).toBe(1)
    expect(cropBySession.mimeType).toBe('image/webp')
    expect(cropBySession.pixelWidth).toBe(40)
    expect(cropBySession.pixelHeight).toBe(30)
  })
})

describe('CU-3 helper crash recovery and display reconfiguration pause', () => {
  it('restarts helper once on crash, pauses active screen session, NEVER replays unverified input, and stops on exhausted restarts', async () => {
    const driver = new FakeHostScreenDriver()
    const h = await setupHarness({
      driver,
      withAttachments: true,
      withScreenSession: true,
      config: { helperRestartLimit: 1 },
    })

    // Open a live working screen session bound to the agent's Session.
    const spec = h.ctx.screenSession.resolve({ session: h.agent.id })
    const screenHandle = await h.ctx.screenSession.open(spec, { kind: 'human', id: 'tester' })
    h.ctx.screenSession.startWorking(screenHandle.id, { label: 'Clicking button' })

    expect((await h.execute('screenshot', {})).isError).toBe(false)

    // Schedule helper crash on next input dispatch.
    driver.scheduleHelperCrash(1, true)
    const inputsBefore = driver.dispatchedInputs.length
    const crashed = await h.execute('click', { x: 20, y: 20, intent: 'submit' })
    expect(crashed.isError).toBe(true)
    expect(JSON.stringify(crashed.content)).toContain('HELPER_CRASHED')
    expect(JSON.stringify(crashed.content)).toContain('nothing is retried')
    expect(driver.restartCount).toBe(1)
    // Unverified input MUST NOT be replayed!
    expect(driver.dispatchedInputs).toHaveLength(inputsBefore)
    // Active screen session MUST be paused (pinned).
    expect(screenHandle.snapshot()?.state).toMatchObject({ kind: 'paused', by: 'manual', pinned: true })

    // Resume after person review; after the single restart, fresh operations work again.
    h.ctx.screenSession.pin(screenHandle.id, false)
    expect(screenHandle.snapshot()?.state.kind).toBe('working')
    expect((await h.execute('screenshot', {})).isError).toBe(false)

    // Second crash exceeds helperRestartLimit (1) -> no second restart, active session stops with helper-crashed.
    driver.scheduleHelperCrash(1, true)
    const exhausted = await h.execute('click', { x: 20, y: 20 })
    expect(exhausted.isError).toBe(true)
    expect(JSON.stringify(exhausted.content)).toContain('HELPER_RESTART_EXHAUSTED')
    expect(driver.restartCount).toBe(1)
    expect(screenHandle.snapshot()?.state).toMatchObject({ kind: 'finished', outcome: 'stopped' })

    // The next job gets the full restart budget again.
    await h.ctx.screenSession.close(screenHandle.id)
    await h.ctx.screenSession.resolveWithModelCheck({ session: h.agent.id })
    driver.scheduleHelperCrash(1, false)
    expect(JSON.stringify((await h.execute('screenshot', {})).content)).not.toContain('HELPER_RESTART_EXHAUSTED')
    expect(driver.restartCount).toBe(2)
  })

  it('pauses active screen session and invalidates geometry on display hotplug/resolution change', async () => {
    const driver = new FakeHostScreenDriver()
    const h = await setupHarness({ driver, withAttachments: true, withScreenSession: true })

    const spec = h.ctx.screenSession.resolve({ session: h.agent.id })
    const screenHandle = await h.ctx.screenSession.open(spec, { kind: 'human', id: 'tester' })
    h.ctx.screenSession.startWorking(screenHandle.id, { label: 'Working' })

    expect((await h.execute('screenshot', {})).isError).toBe(false)

    const changeEvents: DisplayChangeEvent[] = []
    const unsub = h.ctx.hostScreen.subscribeDisplayChanges((ev) => { changeEvents.push(ev) })
    try {
      driver.triggerDisplayChange([
        { id: DisplayId('display-1'), name: 'Main Resized', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 2, primary: true },
        { id: DisplayId('display-2'), name: 'External 4K', bounds: { x: 1920, y: 0, width: 2560, height: 1440 }, scaleFactor: 2, primary: false },
      ])

      expect(changeEvents).toHaveLength(1)
      expect(h.ctx.screenSession.displayProvider()?.listDisplays()).toHaveLength(2)
      expect(screenHandle.snapshot()?.state).toMatchObject({ kind: 'paused', by: 'manual', pinned: true })

      // Cached display coordinates were invalidated so clicking before fresh screenshot fails loudly.
      const staleClick = await h.execute('click', { x: 10, y: 10 })
      expect(staleClick.isError).toBe(true)
      expect(JSON.stringify(staleClick.content)).toContain('SCREENSHOT_REQUIRED')
    } finally {
      unsub()
    }
  })
})

describe('CU-3 host-scope priority coexistence and app delegation', () => {
  it('refuses an isolated tool call when no matching provider can execute', async () => {
    const h = await setupHarness({ withAttachments: true })
    h.ctx.provide('environmentBindings' as never, { current: () => ({ data: { isolation: 'container' } }) } as never)
    const blocked = await h.execute('screenshot')
    expect(blocked.isError).toBe(true)
    expect(JSON.stringify(blocked.content)).toContain('COMPUTER_ENV_UNSUPPORTED')
    expect(h.driver.captureCount).toBe(0)
  })

  it('requires fresh coordinates after the display changes during review', async () => {
    const h = await setupHarness({ withAttachments: true })
    expect((await h.execute('screenshot')).isError).toBe(false)
    h.ctx.on('cua/before-action', async (_action, next) => {
      h.driver.triggerDisplayChange([])
      return next()
    })
    const blocked = await h.execute('click', { x: 10, y: 10 })
    expect(JSON.stringify(blocked.content)).toContain('DISPLAY_UNAVAILABLE')
    expect(h.driver.dispatchedInputs).toHaveLength(0)
  })

  it('wins host-scope cua dispatch over orsus-cua even when orsus-cua mounted first, and delegates app-scoped calls back cleanly', async () => {
    const h = await setupHarness({ mountOrsusCuaFirst: true, withAttachments: true })

    expect(h.ctx.computerUse.resolveFor('same-world')?.name).toBe(ComputerUseProviderName('computer-use-host-screen'))

    // Display-scoped getCapabilities & screenshot go to computer-use-host-screen (fullDisplay: true).
    const cap = await h.execute('getCapabilities')
    expect(cap.isError).toBe(false)
    expect(cap.value).toMatchObject({ fullDisplay: true })
    expect(h.orsusCuaCalls).toHaveLength(0)

    const shot = await h.execute('screenshot', {})
    expect(shot.isError).toBe(false)
    expect(h.orsusCuaCalls).toHaveLength(0)

    // App-scoped listApps delegates cleanly to orsus-cua with zero recursion.
    const apps = await h.execute('listApps', {})
    expect(apps.isError, JSON.stringify(apps.content)).toBe(false)
    expect(apps.value).toEqual([{ pid: 99, name: 'Notes', bundleId: 'com.apple.Notes' }])
    expect(h.orsusCuaCalls).toHaveLength(1)
  })
})

describe('CU-3 config validation, macOS IPC driver, and platform placeholders', () => {
  it('validates config explicitly and rejects invalid keys, hex tags, and relative helperPath', () => {
    const defaults = resolveConfig({})
    expect(defaults.priority).toBe(10)
    expect(defaults.syntheticEventTag).toBe('0x4f525355535f4355')
    expect(defaults.captureFormat).toBe('webp')
    expect(defaults.captureQuality).toBe(82)
    expect(defaults.maxCachedFrames).toBe(2)
    expect(defaults.helperRestartLimit).toBe(1)

    expect(() => resolveConfig({ unknownKey: 1 } as ConfigInput)).toThrow('unknown config key')
    expect(() => resolveConfig({ syntheticEventTag: 'not-hex' })).toThrow()
    expect(() => resolveConfig({ helperPath: 'relative/path' })).toThrow('absolute path')
    expect(() => resolveConfig({ displayPollIntervalMs: 10 })).toThrow()
    expect(() => resolveConfig({ orsusProcessPids: [-1] })).toThrow()
  })

  it('reports incompatible Windows and headless Linux environments without touching the host desktop', () => {
    const cfg = resolveConfig({})
    expect(() => createWindowsHostScreenDriver(cfg, { platform: 'darwin' }))
      .toThrow(expect.objectContaining({ code: 'HOST_SCREEN_DRIVER_UNIMPLEMENTED' }))
    expect(() => createLinuxHostScreenDriver(cfg, { platform: 'linux', env: {} }))
      .toThrow(expect.objectContaining({ code: 'DISPLAY_UNAVAILABLE' }))
  })

  it('keeps macOS activation and display subscriptions idle and retries a failed first preparation', async () => {
    const ctx = new Context()
    const clock = createFakeClock(new Date(1000))
    const resolveExecutable = vi.fn<(_signal: AbortSignal) => Promise<string>>()
      .mockRejectedValueOnce(new Error('build interrupted'))
      .mockResolvedValue('/fixture/orsus-cua-native')
    const display = { id: '1', name: 'Main', bounds: { x: 0, y: 0, width: 1280, height: 900 }, scaleFactor: 1, primary: true }
    const createChannel = vi.fn<NativeChannelFactory>(() => createFakeJsonlChannel((msg) => {
      if (msg.method === 'listDisplays') return [display]
      if (msg.method === 'displayUnderPointer') return { display }
      return {}
    }))
    const driver = await createMacosHostScreenDriver({
      subprocess: { spawn: () => { throw new Error('unexpected native spawn') } },
      config: resolveConfig({}), resolveExecutable, createChannel, clock,
    })
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await mountAgentLoopTestDependencies(ctx)
    await mountAgentLoopTestHarness(ctx)
    await ctx.plugin(ComputerUseRegistry)
    await ctx.plugin(ScreenSessionPlugin.createScreenSessionPlugin({ clock }), {})
    await ctx.plugin(createHostScreenPlugin({ driver, clock }), {})
    await clock.advance(600_000)
    expect(resolveExecutable).not.toHaveBeenCalled()
    expect(createChannel).not.toHaveBeenCalled()
    expect(clock.pendingTimers).toBe(0)
    const provider = ctx.screenSession.displayProvider()
    expect(provider?.listDisplays()).toEqual([])
    await expect(provider?.prepareDisplays?.()).rejects.toThrow('build interrupted')
    await Promise.all([provider?.prepareDisplays?.(), ctx.hostScreen.listDisplays()])
    expect(provider?.listDisplays()).toEqual([display])
    expect(resolveExecutable).toHaveBeenCalledTimes(2)
    expect(createChannel).toHaveBeenCalledTimes(1)
  })

  it('cancels in-progress macOS preparation without opening a channel and allows retry', async () => {
    const started = Promise.withResolvers<undefined>()
    const resolveExecutable = vi.fn<(signal: AbortSignal) => Promise<string>>()
      .mockImplementationOnce(signal => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => { reject(new DOMException('Cancelled', 'AbortError')) }, { once: true })
        started.resolve(undefined)
      }))
      .mockResolvedValue('/fixture/orsus-cua-native')
    const createChannel = vi.fn<NativeChannelFactory>(() => createFakeJsonlChannel(() => []))
    const driver = await createMacosHostScreenDriver({
      subprocess: { spawn: () => { throw new Error('unexpected native spawn') } },
      config: resolveConfig({}), resolveExecutable, createChannel,
    })
    onTestFinished(() => driver.dispose())
    const controller = new AbortController()
    const list = driver.listDisplays(controller.signal)
    await started.promise
    controller.abort()
    await expect(list).rejects.toMatchObject({ name: 'AbortError' })
    expect(createChannel).not.toHaveBeenCalled()
    await expect(driver.listDisplays()).resolves.toEqual([])
    expect(resolveExecutable).toHaveBeenCalledTimes(2)
    expect(createChannel).toHaveBeenCalledTimes(1)
  })

  it('re-reads a missing macOS permission from a new helper connection', async () => {
    let granted = false
    const createChannel = vi.fn<NativeChannelFactory>(() => {
      // A helper process keeps the answer it started with.
      const answer = granted
      return createFakeJsonlChannel(msg => msg.method === 'checkScreenPermissions'
        ? { screenRecording: answer, accessibility: true, listenEvent: true, sessionLocked: false }
        : undefined)
    })
    const clock = createFakeClock(new Date(1000))
    const driver = await createMacosHostScreenDriver({
      subprocess: { spawn: () => { throw new Error('unused in channel test') } },
      config: resolveConfig({ helperPath: '/fixture/orsus-cua-native', displayPollIntervalMs: 100 }),
      createChannel,
      clock,
    })
    onTestFinished(() => driver.dispose())
    expect((await driver.checkPermissions()).screenRecording).toBe(false)
    granted = true
    await clock.advance(100)
    expect((await driver.checkPermissions()).screenRecording).toBe(true)
    expect(createChannel).toHaveBeenCalledTimes(2)
  })

  it('drives macOS Swift helper RPCs over NativeChannel including excludedPids, syntheticEventTag, and monitor polling', async () => {
    const png = await sharp({
      create: { width: 20, height: 10, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } },
    }).png().toBuffer()

    const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = []
    let pollCalls = 0
    const createChannel: NativeChannelFactory = (): NativeChannel => createFakeJsonlChannel((msg) => {
      if (msg.method === undefined) return undefined
      rpcCalls.push({ method: msg.method, params: msg.params ?? {} })
      switch (msg.method) {
        case 'listDisplays':
          return [{ id: '1', name: 'Built-in', bounds: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 2, primary: true }]
        case 'displayUnderPointer':
          return { display: { id: '1', name: 'Built-in', bounds: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 2, primary: true }, pointer: { x: 10, y: 10 }, reconfigurationCount: 0 }
        case 'captureDisplay':
          return {
            displayId: '1', mimeType: 'image/png', data: png.toString('base64'),
            pixelWidth: 20, pixelHeight: 10, scaleFactor: 2,
            bounds: { x: 0, y: 0, width: 1440, height: 900 },
            excludedWindowCount: 2, capturedAt: 1234,
          }
        case 'inspectDisplayTarget':
          return {
            app: { pid: 88, bundleId: 'com.apple.Safari', name: 'Safari' },
            role: 'AXButton', subrole: null, title: 'Go', identifier: null,
            bounds: { x: 5, y: 5, width: 40, height: 20 }, isSecureField: false,
          }
        case 'dispatchDisplayInput':
          return { dispatched: true, verified: false, tier: 3 }
        case 'releaseHeldInputs':
          return { releasedButtons: ['left'], releasedModifiers: [55] }
        case 'checkScreenPermissions':
          return { screenRecording: true, accessibility: true, listenEvent: true, sessionLocked: false }
        case 'startPersonMonitor':
          return { started: true, alreadyRunning: false, syntheticEventTag: '0x4f525355535f4355' }
        case 'pollPersonEvents':
          pollCalls += 1
          return {
            events: pollCalls === 1 ? [{ kind: 'key', key: 'Escape', pressed: true }] : [],
            droppedCount: 0,
            running: true,
            reconfigurationCount: pollCalls >= 2 ? 1 : 0,
            lastReconfiguredAt: 2000,
          }
        case 'getDisplayReconfigurationCount':
          return {
            count: 1, lastChangedAt: 2000,
            displays: [{ id: '1', name: 'Built-in', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 2, primary: true }],
          }
        case 'stopPersonMonitor':
          return { stopped: true }
        default:
          return {}
      }
    })

    const clock = createFakeClock(new Date(1000))
    const config = resolveConfig({
      helperPath: '/fixture/orsus-cua-native',
      orsusProcessPids: [4001, 4002],
      monitorPollIntervalMs: 20,
    })
    const driver = await createMacosHostScreenDriver({
      subprocess: { spawn: () => { throw new Error('unused in channel test') } },
      config,
      createChannel,
      clock,
    })
    onTestFinished(() => driver.dispose())

    const displays = await driver.listDisplays()
    expect(displays).toHaveLength(1)
    expect((await driver.displayUnderPointer())?.id).toBe(DisplayId('1'))

    const cap = await driver.captureDisplay({ displayId: DisplayId('1') })
    expect(cap.excludedWindowCount).toBe(2)
    expect(rpcCalls.find(c => c.method === 'captureDisplay')?.params).toMatchObject({ excludedPids: [4001, 4002] })

    const target = await driver.inspectTarget(10, 10, DisplayId('1'))
    expect(target.app.bundleId).toBe('com.apple.Safari')
    expect(target.isSecureField).toBe(false)
    const focused = await driver.inspectFocusedTarget?.(DisplayId('1'))
    expect(focused?.app.pid).toBe(88)
    expect(rpcCalls.at(-1)).toEqual({ method: 'inspectDisplayTarget', params: { displayId: '1' } })

    const receipt = await driver.dispatchInput(DisplayId('1'), { kind: 'click', x: 10, y: 10 })
    expect(receipt).toEqual({ dispatched: true, verified: false, tier: 3 })
    expect(rpcCalls.find(c => c.method === 'dispatchDisplayInput')?.params).toMatchObject({
      syntheticEventTag: '0x4f525355535f4355',
    })

    expect(await driver.releaseHeldInputs()).toEqual({ releasedButtons: ['left'], releasedModifiers: [55] })
    expect(await driver.checkPermissions()).toEqual({
      screenRecording: true, accessibility: true, listenEvent: true, sessionLocked: false,
    })

    // Monitor polling delivers person input and display reconfiguration events.
    const seenPerson: PersonInput[] = []
    const seenDisplayChanges: DisplayChangeEvent[] = []
    const unsubPerson = driver.subscribePersonInput((ev) => { seenPerson.push(ev) })
    const unsubDisplay = driver.subscribeDisplayChanges((ev) => { seenDisplayChanges.push(ev) })
    try {
      await clock.advance(20)
      await new Promise(resolve => setTimeout(resolve, 25))
      await clock.advance(20)
      await new Promise(resolve => setTimeout(resolve, 25))
      expect(seenPerson).toEqual([{ kind: 'key', key: 'Escape', pressed: true }])
      expect(seenDisplayChanges).toHaveLength(1)
      expect(seenDisplayChanges[0]?.count).toBe(1)
      unsubPerson()
      await new Promise(resolve => setImmediate(resolve))
      expect(rpcCalls.at(-1)?.method).toBe('stopPersonMonitor')
      const beforeIdle = pollCalls
      await clock.advance(config.displayPollIntervalMs - 1)
      expect(pollCalls).toBe(beforeIdle)
      await clock.advance(1)
      await new Promise(resolve => setImmediate(resolve))
      expect(pollCalls).toBe(beforeIdle)
      expect(clock.pendingTimers).toBe(0)
    } finally {
      unsubPerson()
      unsubDisplay()
    }
  })

  it('serializes concurrent macOS opsClient RPCs without NATIVE_BUSY and skips aborted queued calls', async () => {
    const rpcCalls: string[] = []
    const createChannel: NativeChannelFactory = (): NativeChannel => createFakeJsonlChannel((msg) => {
      if (msg.method === undefined) return undefined
      rpcCalls.push(msg.method)
      if (msg.method === 'checkScreenPermissions') {
        return { screenRecording: true, accessibility: true, listenEvent: true, sessionLocked: false }
      }
      if (msg.method === 'listDisplays') {
        return [{ id: '1', name: 'Built-in', bounds: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 2, primary: true }]
      }
      return {}
    })

    const driver = await createMacosHostScreenDriver({
      subprocess: { spawn: () => { throw new Error('unused in channel test') } },
      config: resolveConfig({ helperPath: '/fixture/orsus-cua-native' }),
      createChannel,
    })
    onTestFinished(() => driver.dispose())

    const aborted = new AbortController()
    aborted.abort()

    const [perms, displays, perms2] = await Promise.all([
      driver.checkPermissions(),
      driver.listDisplays(),
      driver.checkPermissions(),
    ])
    expect(perms.screenRecording).toBe(true)
    expect(displays).toHaveLength(1)
    expect(perms2.accessibility).toBe(true)
    expect(rpcCalls).toEqual(['checkScreenPermissions', 'listDisplays', 'checkScreenPermissions'])

    await expect(driver.listDisplays(aborted.signal)).rejects.toThrow()
    expect(rpcCalls).toEqual(['checkScreenPermissions', 'listDisplays', 'checkScreenPermissions'])
  })

  it('works in the macOS window behind Orsus and asks Orsus to make room', async () => {
    const orsusPid = 4001
    const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = []
    const target = (pid: number) => ({
      app: { pid, bundleId: pid === orsusPid ? 'ai.moonweave.orsus' : 'com.apple.Safari', name: pid === orsusPid ? 'Orsus' : 'Safari' },
      role: 'AXButton', subrole: null, title: 'Go', identifier: null, bounds: { x: 0, y: 0, width: 200, height: 200 }, isSecureField: false,
    })
    let orsusStays = true
    const createChannel: NativeChannelFactory = (): NativeChannel => createFakeJsonlChannel((msg) => {
      if (msg.method === undefined) return undefined
      rpcCalls.push({ method: msg.method, params: msg.params ?? {} })
      switch (msg.method) {
        case 'inspectDisplayTarget':
          return target(msg.params?.excludedPids === undefined && orsusStays ? orsusPid : 88)
        case 'getApp':
          return { appHandle: 'app-safari', pid: 88 }
        case 'dispatchDisplayInput':
          return { dispatched: true, verified: false, tier: 2 }
        default:
          return {}
      }
    })
    const asked: string[] = []
    const driver = await createMacosHostScreenDriver({
      subprocess: { spawn: () => { throw new Error('unused in channel test') } },
      config: resolveConfig({ helperPath: '/fixture/orsus-cua-native', orsusProcessPids: [orsusPid], windowProtectionWaitMs: 100 }),
      createChannel,
      requestStepAside: async (stepAside) => { asked.push(stepAside) },
      sleep: async () => {},
    })
    onTestFinished(() => driver.dispose())
    const lastDispatch = () => rpcCalls.filter(call => call.method === 'dispatchDisplayInput').at(-1)?.params

    expect((await driver.inspectTarget(10, 10, DisplayId('1'))).app.pid).toBe(88)

    // Accessibility still names Orsus there, so its button must not be pressed in place of the one behind.
    await expect(driver.dispatchInput(DisplayId('1'), { kind: 'click', x: 10, y: 10 })).resolves.toMatchObject({ dispatched: true })
    expect(asked).toEqual(['bar', 'all'])
    expect(lastDispatch()).toMatchObject({ preferredTier: 2 })

    asked.length = 0
    orsusStays = false
    await driver.dispatchInput(DisplayId('1'), { kind: 'click', x: 10, y: 10 })
    expect(asked).toEqual([])
    expect(lastDispatch()).not.toHaveProperty('preferredTier')
  })

  it('tells the desktop when an input that Orsus made room for was sent, also when it failed', async () => {
    const asked: string[] = []
    const { request, around } = endStepAsideAfterInput(async (stepAside) => { asked.push(stepAside) })
    const signal = new AbortController().signal
    await around(() => request('none', signal))
    expect(asked).toEqual(['none'])
    await expect(around(async () => {
      await request('bar', signal)
      await request('all', signal)
      asked.push('input')
      return 'sent'
    })).resolves.toBe('sent')
    expect(asked.splice(0)).toEqual(['none', 'bar', 'all', 'input', 'done'])
    await expect(around(async () => {
      await request('bar', signal)
      throw new Error('window closed')
    })).rejects.toThrow('window closed')
    await around(() => Promise.resolve())
    expect(asked.splice(0)).toEqual(['bar', 'done'])
    // A second agent's input that ends first does not bring the bar back under the click of the first one.
    const click = Promise.withResolvers<undefined>()
    const first = around(async () => {
      await request('bar', signal)
      await click.promise
    })
    await around(() => Promise.resolve())
    expect(asked).toEqual(['bar'])
    click.resolve(undefined)
    await first
    expect(asked).toEqual(['bar', 'done'])
  })

  it('restores the remembered target app on macOS when focus is on Orsus bar and throws WINDOW_CHANGED when closed', async () => {
    const orsusPid = 4001
    let currentFocusedPid = 88
    let currentFocusedBundle = 'com.apple.Safari'
    let safariAlive = true
    const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = []

    const createChannel: NativeChannelFactory = (): NativeChannel => createFakeJsonlChannel((msg) => {
      if (msg.method === undefined) return undefined
      rpcCalls.push({ method: msg.method, params: msg.params ?? {} })
      switch (msg.method) {
        case 'inspectDisplayTarget':
          return {
            app: { pid: currentFocusedPid, bundleId: currentFocusedBundle, name: currentFocusedPid === orsusPid ? 'Orsus' : 'Safari' },
            role: 'AXTextField',
            subrole: null,
            title: 'Address',
            identifier: null,
            bounds: { x: 10, y: 10, width: 200, height: 24 },
            isSecureField: false,
          }
        case 'getApp':
          if (!safariAlive) throw new Error('Application not running')
          return { appHandle: 'app-safari', pid: 88 }
        case 'activate':
          currentFocusedPid = 88
          currentFocusedBundle = 'com.apple.Safari'
          return { activated: true }
        case 'dispatchDisplayInput':
          return { dispatched: true, verified: false, tier: 3 }
        default:
          return {}
      }
    })

    const driver = await createMacosHostScreenDriver({
      subprocess: { spawn: () => { throw new Error('unused in channel test') } },
      config: resolveConfig({ helperPath: '/fixture/orsus-cua-native', orsusProcessPids: [orsusPid] }),
      createChannel,
    })
    onTestFinished(() => driver.dispose())

    // 1. Focus on Orsus with no other application there -> the key goes to Orsus.
    currentFocusedPid = orsusPid
    currentFocusedBundle = 'ai.moonweave.orsus'
    await expect(driver.dispatchInput(DisplayId('1'), { kind: 'typeText', text: 'hi' })).resolves.toMatchObject({ dispatched: true })

    // 2. Inspect Safari, then focus moves to Orsus bar during approval -> dispatch restores Safari and sends.
    currentFocusedPid = 88
    currentFocusedBundle = 'com.apple.Safari'
    await driver.inspectFocusedTarget?.(DisplayId('1'))
    currentFocusedPid = orsusPid
    currentFocusedBundle = 'ai.moonweave.orsus'
    const receipt = await driver.dispatchInput(DisplayId('1'), { kind: 'typeText', text: 'example.com' })
    expect(receipt).toEqual({ dispatched: true, verified: false, tier: 3 })
    expect(rpcCalls.some(c => c.method === 'activate' && c.params.appHandle === 'app-safari')).toBe(true)

    // 3. Safari closes while Orsus bar holds focus -> WINDOW_CHANGED, nothing sent.
    currentFocusedPid = orsusPid
    currentFocusedBundle = 'ai.moonweave.orsus'
    safariAlive = false
    const dispatchesBefore = rpcCalls.filter(c => c.method === 'dispatchDisplayInput').length
    await expect(driver.dispatchInput(DisplayId('1'), { kind: 'pressKey', key: 'Return' })).rejects.toMatchObject({
      code: 'WINDOW_CHANGED',
    })
    expect(rpcCalls.filter(c => c.method === 'dispatchDisplayInput')).toHaveLength(dispatchesBefore)
  })
})

describe('reply intent invalidation, target-bound approvals, and debug timings', () => {
  it('invalidates remaining reply actions on user steer (mid-reply, during approval, and pre-stream) while allowing next-turn follow-ups', async () => {
    const h = await setupHarness({ withAttachments: true })
    const emitter = h.ctx as Context & { emit(name: string, payload: unknown): void }
    expect((await h.execute('screenshot', {})).isError).toBe(false)

    // (a) Reply with two clicks; user steer inserted after the first -> second never reaches driver and reports not sent.
    const holdTurn = Promise.withResolvers<undefined>()
    const activeActivity = h.agent.runMaintenance(() => holdTurn.promise)
    try {
      emitter.emit('agent/assistant-stream', { agent: h.agent, frame: { type: 'start' } })
      const first = await h.execute('click', { x: 20, y: 20 })
      expect(first.isError).toBe(false)
      expect(h.driver.dispatchedInputs).toHaveLength(1)

      h.agent.steer(createUserMessage({
        content: [{ type: 'text', text: 'Stop, click Cancel instead' }],
        source: { kind: 'user' },
      }))
      const second = await h.execute('click', { x: 40, y: 40 })
      expect(second.isError).toBe(true)
      expect(JSON.stringify(second.content)).toContain('dispatched: false')
      expect(h.driver.dispatchedInputs).toHaveLength(1)
      h.agent.inbox.clear()

      // (b) Steer arrives while approval is pending, then approval resolves allowed-once -> zero dispatches.
      let resolveApproval: ((outcome: 'allowed-once') => void) | undefined
      h.ctx.provide('approval' as never, {
        request: () => new Promise<'allowed-once'>((resolve) => { resolveApproval = resolve }),
      } as never)
      const disposeAsk = h.ctx.on('cua/before-action', async (_action, next) => {
        await next()
        return { kind: 'ask', approval: { reason: 'Review required', riskTier: 2 } }
      })
      emitter.emit('agent/assistant-stream', { agent: h.agent, frame: { type: 'start' } })
      expect((await h.execute('screenshot', {})).isError).toBe(false)
      const pendingApprovedClick = h.execute('click', { x: 30, y: 30, intent: 'submit' })
      await vi.waitFor(() => { expect(resolveApproval).toBeDefined() })
      h.agent.steer(createUserMessage({
        content: [{ type: 'text', text: 'Wait, wrong recipient' }],
        source: { kind: 'user' },
      }))
      resolveApproval?.('allowed-once')
      const steeredApprovalRes = await pendingApprovedClick
      expect(steeredApprovalRes.isError).toBe(true)
      expect(JSON.stringify(steeredApprovalRes.content)).toContain('dispatched: false')
      expect(h.driver.dispatchedInputs).toHaveLength(1)
      disposeAsk()
      h.agent.inbox.clear()

      // (d) Steer arriving between request claim and stream start invalidates the reply immediately.
      expect((await h.execute('screenshot', {})).isError).toBe(false)
      h.agent.steer(createUserMessage({
        content: [{ type: 'text', text: 'Pre-stream steer' }],
        source: { kind: 'user' },
      }))
      emitter.emit('agent/assistant-stream', { agent: h.agent, frame: { type: 'start' } })
      const preStreamRes = await h.execute('click', { x: 25, y: 25 })
      expect(preStreamRes.isError).toBe(true)
      expect(JSON.stringify(preStreamRes.content)).toContain('dispatched: false')
      expect(h.driver.dispatchedInputs).toHaveLength(1)
      h.agent.inbox.clear()

      // (e) A queued next-turn follow-up (inbox.nextTurn) invalidates nothing.
      emitter.emit('agent/assistant-stream', { agent: h.agent, frame: { type: 'start' } })
      expect((await h.execute('screenshot', {})).isError).toBe(false)
      h.agent.followup(createUserMessage({
        content: [{ type: 'text', text: 'After you finish, summarize it' }],
        source: { kind: 'user' },
      }))
      const withFollowup = await h.execute('click', { x: 25, y: 25 })
      expect(withFollowup.isError).toBe(false)
      expect(h.driver.dispatchedInputs).toHaveLength(2)
      h.agent.inbox.clear()
    } finally {
      h.agent.inbox.clear()
      holdTurn.resolve(undefined)
      await activeActivity
    }
  })

  it('rejects a reply action across pause-then-resume and lets the next reply act after re-observing', async () => {
    const h = await setupHarness({ withAttachments: true, withScreenSession: true })
    const emitter = h.ctx as Context & { emit(name: string, payload: unknown): void }
    const spec = h.ctx.screenSession.resolve({ session: h.agent.id })
    const screenHandle = await h.ctx.screenSession.open(spec, { kind: 'human', id: 'person-1' })
    h.ctx.screenSession.startWorking(screenHandle.id, { label: 'Working' })

    expect((await h.execute('screenshot', {})).isError).toBe(false)
    emitter.emit('agent/assistant-stream', { agent: h.agent, frame: { type: 'start' } })

    // Person pauses the screen session before the reply's pending click acquires the dispatch guard.
    h.driver.emitRawMonitorEvent({ kind: 'pointer-move', dx: 55, dy: 0 }, '0x0')
    expect(h.ctx.screenSession.get(screenHandle.id)?.state.kind).toBe('paused')

    let settled = false
    const pendingClick = h.execute('click', { x: 30, y: 30 }).then((res) => {
      settled = true
      return res
    })
    await h.clock.advance(2499)
    expect(settled).toBe(false)
    expect(h.driver.dispatchedInputs).toHaveLength(0)

    // Stillness resumes working at 2500 ms, and the old reply's click is rejected as INPUT_SUPERSEDED (not sent).
    await h.clock.advance(1)
    const oldRes = await pendingClick
    expect(oldRes.isError).toBe(true)
    expect(JSON.stringify(oldRes.content)).toContain('dispatched: false')
    expect(h.driver.dispatchedInputs).toHaveLength(0)

    // A fresh reply starts, re-observes, and its click dispatches cleanly.
    emitter.emit('agent/assistant-stream', { agent: h.agent, frame: { type: 'start' } })
    expect((await h.execute('screenshot', {})).isError).toBe(false)
    const freshRes = await h.execute('click', { x: 30, y: 30 })
    expect(freshRes.isError).toBe(false)
    expect(h.driver.dispatchedInputs).toHaveLength(1)
  })

  it('binds approval to the inspected window, control, and content and logs stage debug timings', async () => {
    const h = await setupHarness({ withAttachments: true })
    const debugSpy = vi.spyOn(h.ctx.logger, 'debug')
    expect((await h.execute('screenshot', {})).isError).toBe(false)

    h.driver.setTargets([{
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      supportsTier1AX: true,
      inspection: {
        app: { pid: 501, bundleId: 'com.apple.Mail', name: 'Mail' },
        windowId: 10,
        windowTitle: 'Draft — Alice',
        role: 'AXButton',
        title: 'Send',
        value: 'Hello Alice',
        isSecureField: false,
      },
    }])

    const duringApproval: { swap?: () => void } = {}
    h.ctx.provide('approval' as never, {
      request: async () => {
        await h.clock.advance(1200)
        duringApproval.swap?.()
        return 'allowed-once'
      },
    } as never)
    h.ctx.on('cua/before-action', async (_action, next) => {
      await next()
      return { kind: 'ask', approval: { reason: 'External send', riskTier: 3 } }
    })

    // Unchanged target after approval dispatches once and logs debug timings.
    const okRes = await h.execute('click', { x: 30, y: 30, intent: 'send' })
    expect(okRes.isError).toBe(false)
    expect(h.driver.dispatchedInputs).toHaveLength(1)
    expect(debugSpy).toHaveBeenCalledWith(
      '[host-screen] timings',
      expect.objectContaining({
        method: 'click',
        inspectMs: expect.any(Number) as number,
        approvalMs: expect.any(Number) as number,
        guardWaitMs: expect.any(Number) as number,
        dispatchMs: expect.any(Number) as number,
        totalMs: expect.any(Number) as number,
      }),
    )

    // Swapping window title / recipient content during approval refuses ACTION_TARGET_CHANGED with zero dispatches.
    duringApproval.swap = () => {
      h.driver.setTargets([{
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        supportsTier1AX: true,
        inspection: {
          app: { pid: 501, bundleId: 'com.apple.Mail', name: 'Mail' },
          windowId: 10,
          windowTitle: 'Draft — Mallory',
          role: 'AXButton',
          title: 'Send',
          value: 'Hello Mallory',
          isSecureField: false,
        },
      }])
    }
    const swappedRes = await h.execute('click', { x: 30, y: 30, intent: 'send' })
    expect(swappedRes.isError).toBe(true)
    expect(JSON.stringify(swappedRes.content)).toContain('The window changed after you approved, so nothing was sent.')
    expect(h.driver.dispatchedInputs).toHaveLength(1)
  })
})
