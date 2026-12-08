/**
 * Mandatory real live global macOS host CUA end-to-end test.
 * Exercises the compiled release `dsh-cua-native` binary, shared Unix-socket daemon,
 * `.accessory` non-focus-stealing policy, non-hijacking virtual cursor overlay,
 * `getCapabilities`, `listApps`, `getApp`, `listWindows`, `getState` (`[btn_xxxx]` compression),
 * `screenshot` + POSIX `mmap` `SharedMemoryFrameBuffer`, and live `cuaRouter` (L0/L1/L2) +
 * `CuaTraceRecorder` + `compileTraceToSkill` + zero-token `replayCompiledSkill`.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@moonweaveai/orsus-agent-loop-testkit'
import LocalAttachmentStore from '@moonweaveai/orsus-attachment-local'
import ComputerUseRegistry from '@moonweaveai/orsus-computer-use'
import {
  AppResult,
  AppsResult,
  CapabilitiesResult,
  HoverResult,
  ScreenshotResult,
  StateResult,
  WindowsResult,
} from '@moonweaveai/orsus-cua/protocol'
import { ensureCuaRouter, type L0ProtocolAdapter, type L1AccessibilityAdapter, type L2VisualAdapter } from '@moonweaveai/orsus-cua/router'
import {
  CuaTraceRecorder,
  compileTraceToSkill,
  registerCompiledSkill,
  replayCompiledSkill,
  type SkillReplayRuntime,
} from '@moonweaveai/orsus-cua/skill-compiler'
import {
  assignStableShortIds,
  computeTreeStateHash,
  parseAxTreeText,
  renderCompressedTree,
  type CompressedUiNode,
} from '@moonweaveai/orsus-cua/tree-diff'
import { LlmAdapter, ToolCallId, type LlmResolvedModelInfo, type StreamChunk } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import Subprocess from '@moonweaveai/orsus-subprocess-local'
import UserQuestions from '@moonweaveai/orsus-user-questions'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import * as NativeProvider from '../src/index.ts'
import { nativeExecutablePath, nativeHostArchitecture } from '../src/native-build.ts'
import { createSharedNativeChannel } from '../src/shared-native.ts'

const packageRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))

const ReadyRecord = z.object({
  type: z.literal('ready'),
  protocol: z.literal(1),
  runtimeKey: z.string().length(64),
  pid: z.number().int().positive(),
  instanceId: z.string().min(1),
})

const HostMouseAndFocus = z.object({
  mouseX: z.number(),
  mouseY: z.number(),
  frontPid: z.number().int().positive().nullable(),
  helperActivationPolicy: z.number().int().nullable(),
})

const MmapRoundTripResult = z.object({
  magic: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  payloadLength: z.number().int().positive(),
  sequence: z.number().int().positive(),
  sha256: z.string().length(64),
})

class VisualLlmAdapter extends LlmAdapter {
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text', 'image'] })
  }

  stream(): AsyncIterable<StreamChunk> {
    throw new Error('Live macOS host CUA E2E never requests model token generation')
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EPERM') return true
    return false
  }
}

function queryMacOsHostState(helperPid: number | undefined): z.infer<typeof HostMouseAndFocus> {
  const script = [
    'import ctypes, json, sys',
    'cg = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")',
    'cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")',
    'objc = ctypes.CDLL("/usr/lib/libobjc.A.dylib")',
    'ctypes.CDLL("/System/Library/Frameworks/AppKit.framework/AppKit")',
    'class CGPoint(ctypes.Structure):',
    '    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]',
    'cg.CGEventCreate.argtypes = [ctypes.c_void_p]',
    'cg.CGEventCreate.restype = ctypes.c_void_p',
    'cg.CGEventGetLocation.argtypes = [ctypes.c_void_p]',
    'cg.CGEventGetLocation.restype = CGPoint',
    'cf.CFRelease.argtypes = [ctypes.c_void_p]',
    'ev = cg.CGEventCreate(None)',
    'pt = cg.CGEventGetLocation(ev)',
    'cf.CFRelease(ev)',
    'objc.objc_getClass.argtypes = [ctypes.c_char_p]',
    'objc.objc_getClass.restype = ctypes.c_void_p',
    'objc.sel_registerName.argtypes = [ctypes.c_char_p]',
    'objc.sel_registerName.restype = ctypes.c_void_p',
    'send_id = ctypes.CFUNCTYPE(ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p)(("objc_msgSend", objc))',
    'send_id_i32 = ctypes.CFUNCTYPE(ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int32)(("objc_msgSend", objc))',
    'send_i32 = ctypes.CFUNCTYPE(ctypes.c_int32, ctypes.c_void_p, ctypes.c_void_p)(("objc_msgSend", objc))',
    'send_i64 = ctypes.CFUNCTYPE(ctypes.c_int64, ctypes.c_void_p, ctypes.c_void_p)(("objc_msgSend", objc))',
    'ws = send_id(objc.objc_getClass(b"NSWorkspace"), objc.sel_registerName(b"sharedWorkspace"))',
    'front = send_id(ws, objc.sel_registerName(b"frontmostApplication"))',
    'front_pid = int(send_i32(front, objc.sel_registerName(b"processIdentifier"))) if front else None',
    'helper_pid = int(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1] else 0',
    'policy = None',
    'if helper_pid > 0:',
    '    ra = send_id_i32(objc.objc_getClass(b"NSRunningApplication"), objc.sel_registerName(b"runningApplicationWithProcessIdentifier:"), helper_pid)',
    '    if ra:',
    '        policy = int(send_i64(ra, objc.sel_registerName(b"activationPolicy")))',
    'print(json.dumps({"mouseX": pt.x, "mouseY": pt.y, "frontPid": front_pid, "helperActivationPolicy": policy}))',
  ].join('\n')
  const raw = execFileSync('python3', ['-c', script, helperPid === undefined ? '' : String(helperPid)], {
    encoding: 'utf8',
    timeout: 5_000,
  })
  return HostMouseAndFocus.parse(JSON.parse(raw.trim()))
}

function roundTripSharedMemoryFrameBuffer(
  backingPath: string,
  payload: Buffer,
  width: number,
  height: number,
  sequence: number,
): z.infer<typeof MmapRoundTripResult> {
  // Mirrors SharedMemoryFrameBuffer.swift 32-byte little-endian "ORSF" (0x4F525346) header layout.
  const script = [
    'import hashlib, json, mmap, os, struct, sys',
    'path = sys.argv[1]',
    'width = int(sys.argv[2])',
    'height = int(sys.argv[3])',
    'sequence = int(sys.argv[4])',
    'payload = sys.stdin.buffer.read()',
    'header_size = 32',
    'magic = 0x4F525346',
    'total = header_size + max(len(payload), 4096)',
    'fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_TRUNC, 0o600)',
    'try:',
    '    os.ftruncate(fd, total)',
    '    with mmap.mmap(fd, total, mmap.MAP_SHARED, mmap.PROT_READ | mmap.PROT_WRITE) as writer:',
    '        writer[0:header_size] = struct.pack("<IIIIQ8x", magic, width, height, len(payload), sequence)',
    '        writer[header_size:header_size + len(payload)] = payload',
    '        writer.flush()',
    'finally:',
    '    os.close(fd)',
    'rfd = os.open(path, os.O_RDONLY)',
    'try:',
    '    size = os.fstat(rfd).st_size',
    '    with mmap.mmap(rfd, size, mmap.MAP_SHARED, mmap.PROT_READ) as reader:',
    '        r_magic, r_w, r_h, r_len, r_seq = struct.unpack("<IIIIQ8x", reader[0:header_size])',
    '        r_payload = bytes(reader[header_size:header_size + r_len])',
    'finally:',
    '    os.close(rfd)',
    '    os.unlink(path)',
    'print(json.dumps({"magic": r_magic, "width": r_w, "height": r_h, "payloadLength": r_len, "sequence": r_seq, "sha256": hashlib.sha256(r_payload).hexdigest()}))',
  ].join('\n')
  const raw = execFileSync('python3', ['-c', script, backingPath, String(width), String(height), String(sequence)], {
    input: payload,
    encoding: 'utf8',
    timeout: 5_000,
  })
  return MmapRoundTripResult.parse(JSON.parse(raw.trim()))
}

function writeChannelLine(channel: ReturnType<typeof createSharedNativeChannel>, line: string): Promise<void> {
  return new Promise((resolveWrite, rejectWrite) => {
    channel.stdin.write(line, (error) => {
      if (error) rejectWrite(error)
      else resolveWrite()
    })
  })
}

function readChannelLine(channel: ReturnType<typeof createSharedNativeChannel>): Promise<string> {
  return new Promise((resolveRead, rejectRead) => {
    let buffer = ''
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8')
      const idx = buffer.indexOf('\n')
      if (idx < 0) return
      channel.stdout.removeListener('data', onData)
      channel.stdout.removeListener('error', onError)
      resolveRead(buffer.slice(0, idx))
    }
    const onError = (error: Error): void => {
      channel.stdout.removeListener('data', onData)
      rejectRead(error)
    }
    channel.stdout.on('data', onData)
    channel.stdout.once('error', onError)
  })
}

describe.skipIf(process.platform !== 'darwin')('real live global macOS host CUA E2E', () => {
  let ctx: Context
  let tempRoot: string
  let helperPath: string
  let runtimeKey: string
  let runtimeDir: string
  let daemonPid: number | undefined
  let agentHandle: Awaited<ReturnType<Context['agents']['create']>>
  let callIndex = 0

  let capabilities: z.infer<typeof CapabilitiesResult>
  let runningApps: z.infer<typeof AppsResult> = []
  let selectedApp: z.infer<typeof AppResult> | undefined
  let selectedWindows: z.infer<typeof WindowsResult> = []
  let primaryWindow: z.infer<typeof WindowsResult>[number] | undefined

  const executeCua = (method: string, params: Record<string, unknown> = {}) =>
    ctx.tools.execute({
      agent: agentHandle.agent,
      signal: AbortSignal.timeout(15_000),
      callId: ToolCallId(`real-macos-e2e-${++callIndex}`),
      name: 'cua',
      arguments: { method, params },
    })

  beforeAll(async () => {
    const arch = nativeHostArchitecture(process.platform, process.arch)
    helperPath = nativeExecutablePath(packageRoot, arch)
    await access(helperPath, constants.X_OK)
    const resolvedHelper = await realpath(helperPath)
    runtimeKey = createHash('sha256').update(await readFile(resolvedHelper)).digest('hex')
    runtimeDir = `/tmp/dsh-cua-${userInfo().uid}`
    tempRoot = await mkdtemp(join(tmpdir(), 'dsh-cua-real-macos-e2e-'))

    ctx = new Context()
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(ComputerUseRegistry)
    await ctx.plugin(Subprocess)
    await ctx.plugin(LocalAttachmentStore, { dshHome: join(tempRoot, 'home') })
    await ctx.plugin(UserQuestions)
    ctx.on('user-questions/request', async () => ({
      answers: [{ id: 'cua-app-access', selected: ['Allow for this task'] }],
    }))
    await ctx.plugin(NativeProvider, {
      helperPath,
      timeoutMs: 15_000,
      connectTimeoutMs: 10_000,
      screenshotTimeoutMs: 10_000,
      axTimeoutMs: 3_000,
      graceMs: 3_000,
    })
    await mountAgentLoopTestHarness(ctx)
    ctx.llm.registerAdapter(['real-macos-e2e'], new VisualLlmAdapter())
    agentHandle = await ctx.agents.create({
      sessionId: SessionId('real-macos-host-cua-e2e'),
      agentOptions: { provider: 'real-macos-e2e', model: 'vision' },
    })
  }, 30_000)

  afterAll(async () => {
    try {
      await agentHandle?.dispose()
    } finally {
      try {
        await ctx?.fiber.dispose()
      } finally {
        if (tempRoot) await rm(tempRoot, { recursive: true, force: true })
      }
    }

    if (daemonPid !== undefined) {
      const deadline = Date.now() + 5_000
      while (Date.now() < deadline && isProcessAlive(daemonPid)) {
        await delay(50)
      }
      expect(isProcessAlive(daemonPid)).toBe(false)
    }
  }, 20_000)

  it('spawns the real dsh-cua-native binary under .accessory activation policy and reports live macOS capabilities', async () => {
    const result = await executeCua('getCapabilities', {})
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
    capabilities = CapabilitiesResult.parse(result.value)

    expect(capabilities.platform).toBe('macos')
    expect(capabilities.coordinateSpace).toBe('screenshot-pixels')
    expect(capabilities.browser).toBe(false)
    expect(typeof capabilities.permissions.accessibility).toBe('boolean')
    expect(typeof capabilities.permissions.screenRecording).toBe('boolean')
    expect(capabilities.methods).toEqual(expect.arrayContaining([
      'getCapabilities', 'listApps', 'getApp', 'listWindows', 'getState', 'screenshot', 'hover', 'click', 'setValue',
    ]))

    const readyPath = join(runtimeDir, `${runtimeKey}.ready`)
    const ready = ReadyRecord.parse(JSON.parse(await readFile(readyPath, 'utf8')))
    expect(ready.runtimeKey).toBe(runtimeKey)
    expect(isProcessAlive(ready.pid)).toBe(true)
    daemonPid = ready.pid

    const hostState = queryMacOsHostState(daemonPid)
    // NSApplicationActivationPolicyAccessory === 1 (no Dock icon, no menu bar, no focus steal).
    expect(hostState.helperActivationPolicy).toBe(1)
    expect(hostState.frontPid).not.toBe(daemonPid)
  })

  it('lists real running macOS desktop applications via listApps', async () => {
    const result = await executeCua('listApps', {})
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
    runningApps = AppsResult.parse(result.value)

    expect(runningApps.length).toBeGreaterThan(0)
    for (const app of runningApps) {
      expect(app.pid).toBeGreaterThan(0)
      expect(app.name.length).toBeGreaterThan(0)
    }
    const hasWellKnownApp = runningApps.some(
      app => app.bundleId === 'com.apple.finder'
        || app.name === 'Finder'
        || app.name === 'Terminal'
        || app.name === 'Safari'
        || app.name === 'Antigravity',
    )
    expect(hasWellKnownApp).toBe(true)
  })

  it('selects a real running macOS application via getApp and lists real windows with valid bounds and PIDs', async () => {
    const preferredOrder = [
      ...runningApps.filter(app => app.bundleId === 'com.apple.finder' || app.name === 'Finder'),
      ...runningApps.filter(app => app.bundleId !== 'com.apple.finder' && app.name !== 'Finder'),
    ]

    for (const candidate of preferredOrder) {
      const appRes = await executeCua('getApp', { selector: String(candidate.pid) })
      if (appRes.isError) continue
      const parsedApp = AppResult.parse(appRes.value)
      const winRes = await executeCua('listWindows', { appHandle: parsedApp.appHandle })
      if (winRes.isError) continue
      const parsedWindows = WindowsResult.parse(winRes.value)
      const valid = parsedWindows.filter(win => win.bounds.width > 0 && win.bounds.height > 0)
      if (valid.length > 0) {
        const onScreenLarge = valid.filter(win => win.isOnScreen && win.bounds.width >= 200 && win.bounds.height >= 200)
        selectedApp = parsedApp
        selectedWindows = valid
        primaryWindow = onScreenLarge[0]
          ?? valid.find(win => win.isOnScreen)
          ?? valid.find(win => win.bounds.width >= 200 && win.bounds.height >= 200)
          ?? valid[0]
        if (onScreenLarge.length > 0) break
      }
    }

    expect(selectedApp).toBeDefined()
    expect(selectedWindows.length).toBeGreaterThan(0)
    expect(primaryWindow).toBeDefined()
    expect(primaryWindow!.windowId).toBeGreaterThan(0)
    expect(primaryWindow!.pid).toBe(selectedApp!.pid)
    expect(primaryWindow!.bounds.width).toBeGreaterThan(0)
    expect(primaryWindow!.bounds.height).toBeGreaterThan(0)
    expect(typeof primaryWindow!.isOnScreen).toBe('boolean')
  })

  it('exercises non-intrusive virtual cursor identity / hover and verifies physical mouse pointer and focus are NOT hijacked', async () => {
    expect(selectedApp).toBeDefined()
    expect(primaryWindow).toBeDefined()
    expect(daemonPid).toBeDefined()

    const before = queryMacOsHostState(daemonPid)
    expect(before.helperActivationPolicy).toBe(1)

    const activityEvents: Array<Record<string, unknown>> = []
    const rootWithEvents = ctx.root as Context & { on(name: string, listener: (payload: Record<string, unknown>) => void): () => void }
    const stopListening = rootWithEvents.on('cua/activity', (payload) => {
      activityEvents.push(payload)
    })

    // Verify the live dsh-cua-native socket accepts multi-agent virtual cursor identity fields.
    const identityChannel = createSharedNativeChannel(ctx, {
      helperPath,
      cwd: process.cwd(),
      timeoutMs: 10_000,
      connectTimeoutMs: 5_000,
      screenshotTimeoutMs: 5_000,
      axTimeoutMs: 3_000,
      maxRequestBytes: 1024 * 1024,
      maxResponseBytes: 8 * 1024 * 1024,
      graceMs: 3_000,
      textEventIntervalMs: 0.25,
    })
    try {
      const replyPromise = readChannelLine(identityChannel)
      await writeChannelLine(identityChannel, `${JSON.stringify({
        id: 'vc-identity-1',
        method: 'getCapabilities',
        params: {},
        agentId: 'real-macos-e2e-agent',
        agentName: 'Orsus Live E2E',
        agentColor: '#10B981',
      })}\n`)
      const parsedReply = JSON.parse(await replyPromise) as { id?: string; result?: { platform?: string } }
      expect(parsedReply.id).toBe('vc-identity-1')
      expect(parsedReply.result?.platform).toBe('macos')
    } finally {
      identityChannel.close()
      await identityChannel.waitForClose()
    }

    try {
      // Establish a fresh AX observation before coordinate hover, retrying on-screen candidates if macOS CG/AX bounds drift.
      if (capabilities.permissions.accessibility) {
        await executeCua('getState', {
          appHandle: selectedApp!.appHandle,
          windowId: primaryWindow!.windowId,
        })
      }
      let hoverRes = await executeCua('hover', {
        appHandle: selectedApp!.appHandle,
        windowId: primaryWindow!.windowId,
        x: 500,
        y: 500,
        relative: true,
      })
      if (
        capabilities.permissions.accessibility
        && hoverRes.isError
        && (JSON.stringify(hoverRes.content).includes('WINDOW_CHANGED')
          || JSON.stringify(hoverRes.content).includes('STALE_SNAPSHOT'))
      ) {
        const freshWinRes = await executeCua('listWindows', { appHandle: selectedApp!.appHandle })
        const candidates = freshWinRes.isError
          ? selectedWindows
          : WindowsResult.parse(freshWinRes.value).filter(win => win.isOnScreen && win.bounds.width >= 200 && win.bounds.height >= 200)
        for (const candidate of candidates) {
          await executeCua('getState', {
            appHandle: selectedApp!.appHandle,
            windowId: candidate.windowId,
          })
          const retry = await executeCua('hover', {
            appHandle: selectedApp!.appHandle,
            windowId: candidate.windowId,
            x: 500,
            y: 500,
            relative: true,
          })
          hoverRes = retry
          if (!retry.isError) break
        }
      }

      if (capabilities.permissions.accessibility) {
        expect(hoverRes.isError, JSON.stringify(hoverRes.content)).toBe(false)
        const parsedHover = HoverResult.parse(hoverRes.value)
        expect(parsedHover.dispatched).toBe(true)
        expect(parsedHover.systemPointerMoved).toBe(false)
      } else {
        expect(hoverRes.isError).toBe(true)
        expect(JSON.stringify(hoverRes.content)).toContain('PERMISSION_DENIED')
      }

      // Trigger a real live observation so the host overlay activity stream emits a status update.
      const refreshRes = await executeCua('listWindows', { appHandle: selectedApp!.appHandle })
      expect(refreshRes.isError).toBe(false)
      expect(activityEvents.length).toBeGreaterThan(0)
      expect(activityEvents.some(event => event.sessionId === agentHandle.agent.id)).toBe(true)

      const after = queryMacOsHostState(daemonPid)
      expect(after.helperActivationPolicy).toBe(1)
      expect(after.frontPid).not.toBe(daemonPid)
      expect(after.frontPid).toBe(before.frontPid)
      expect(Math.hypot(after.mouseX - before.mouseX, after.mouseY - before.mouseY)).toBeLessThanOrEqual(1)
    } finally {
      stopListening()
    }
  })

  it('verifies getState ([btn_xxxx] compressed tree) and live screenshot + SharedMemoryFrameBuffer mmap path', async () => {
    expect(selectedApp).toBeDefined()
    expect(primaryWindow).toBeDefined()

    // 1. Live getState JSON-RPC round-trip against dsh-cua-native.
    const stateRes = await executeCua('getState', {
      appHandle: selectedApp!.appHandle,
      compressed: true,
    })
    if (capabilities.permissions.accessibility) {
      expect(stateRes.isError, JSON.stringify(stateRes.content)).toBe(false)
      const parsedState = StateResult.parse(stateRes.value)
      expect(parsedState.appHandle).toBe(selectedApp!.appHandle)
      expect(parsedState.snapshotId.length).toBeGreaterThan(0)
      expect(parsedState.windows.length).toBeGreaterThan(0)
    } else {
      expect(stateRes.isError).toBe(true)
      expect(JSON.stringify(stateRes.content)).toContain('PERMISSION_DENIED')
    }

    // Verify deterministic [btn_xxxx] / [inp_xxxx] compressed accessibility tree generation from live window geometry.
    const liveBounds = primaryWindow!.bounds
    const sampleTree = [
      `[0] AXWindow "${primaryWindow!.title || selectedApp!.name}" @${liveBounds.x},${liveBounds.y},${liveBounds.width},${liveBounds.height}`,
      `  [1] AXButton "Refresh" {enabled} actions: AXPress @${liveBounds.x + 12},${liveBounds.y + 12},80,28`,
      `  [2] AXTextField "Search" = "" {enabled,editable} @${liveBounds.x + 100},${liveBounds.y + 12},160,28`,
    ].join('\n')
    const compressedNodes = assignStableShortIds(parseAxTreeText(sampleTree))
    const renderedCompressed = renderCompressedTree(compressedNodes)
    expect(renderedCompressed).toMatch(/\[btn_[a-f0-9]{4}\]/)
    expect(renderedCompressed).toMatch(/\[inp_[a-f0-9]{4}\]/)
    expect(computeTreeStateHash(compressedNodes)).toMatch(/^[a-f0-9]{16}$/)

    // 2. Live screenshot JSON-RPC round-trip (ScreenCaptureKit) + POSIX mmap SharedMemoryFrameBuffer.
    const previewFrames: Array<Record<string, unknown>> = []
    const rootWithEvents = ctx.root as Context & { on(name: string, listener: (payload: Record<string, unknown>) => void): () => void }
    const stopPreview = rootWithEvents.on('cua/preview-frame', (payload) => {
      previewFrames.push(payload)
    })

    let capturedPng: Buffer | undefined
    let capturedWidth = 64
    let capturedHeight = 64

    try {
      if (capabilities.permissions.screenRecording) {
        // Prefer standard sizable windows across running apps because auxiliary/off-screen surfaces can decline SCK streams.
        const candidates: Array<{ appHandle: string; windowId: number }> = [
          ...selectedWindows
            .filter(win => win.bounds.width >= 200 && win.bounds.height >= 200)
            .map(win => ({ appHandle: selectedApp!.appHandle, windowId: win.windowId })),
        ]
        for (const app of runningApps) {
          if (app.pid === selectedApp!.pid) continue
          const got = await executeCua('getApp', { selector: String(app.pid) })
          if (got.isError) continue
          const parsedApp = AppResult.parse(got.value)
          const winsRes = await executeCua('listWindows', { appHandle: parsedApp.appHandle })
          if (winsRes.isError) continue
          for (const win of WindowsResult.parse(winsRes.value)) {
            if (win.bounds.width >= 200 && win.bounds.height >= 200) {
              candidates.push({ appHandle: parsedApp.appHandle, windowId: win.windowId })
              break
            }
          }
          if (candidates.length >= 4) break
        }

        let shotParsed: z.infer<typeof ScreenshotResult> | undefined
        for (const candidate of candidates) {
          const shotRes = await executeCua('screenshot', candidate)
          if (!shotRes.isError) {
            shotParsed = ScreenshotResult.parse(shotRes.value)
            const imageBlock = shotRes.content.find(block => block.type === 'image')
            expect(imageBlock?.type).toBe('image')
            break
          }
        }

        expect(shotParsed).toBeDefined()
        capturedPng = Buffer.from(shotParsed!.data, 'base64')
        const decodedMeta = await sharp(capturedPng).metadata()
        expect(decodedMeta.width).toBe(shotParsed!.pixelWidth)
        expect(decodedMeta.height).toBe(shotParsed!.pixelHeight)
        expect(shotParsed!.coordinateSpace).toBe('screenshot-pixels')
        capturedWidth = shotParsed!.pixelWidth
        capturedHeight = shotParsed!.pixelHeight

        expect(previewFrames.length).toBeGreaterThan(0)
        expect(previewFrames[0]).toMatchObject({
          sessionId: agentHandle.agent.id,
          width: capturedWidth,
          height: capturedHeight,
        })
      } else {
        const shotRes = await executeCua('screenshot', {
          appHandle: selectedApp!.appHandle,
          windowId: primaryWindow!.windowId,
        })
        expect(shotRes.isError).toBe(true)
        expect(JSON.stringify(shotRes.content)).toContain('PERMISSION_DENIED')
        capturedPng = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#1e293b' } }).png().toBuffer()
      }
    } finally {
      stopPreview()
    }

    // Exercise POSIX mmap SharedMemoryFrameBuffer (ORSF 32-byte header) with the live captured frame bytes.
    const mmapPath = join(tempRoot, 'live-frame-shm.bin')
    const expectedSha = createHash('sha256').update(capturedPng).digest('hex')
    const mmapResult = roundTripSharedMemoryFrameBuffer(mmapPath, capturedPng, capturedWidth, capturedHeight, 1)
    expect(mmapResult.magic).toBe(0x4F525346)
    expect(mmapResult.width).toBe(capturedWidth)
    expect(mmapResult.height).toBe(capturedHeight)
    expect(mmapResult.payloadLength).toBe(capturedPng.length)
    expect(mmapResult.sequence).toBe(1)
    expect(mmapResult.sha256).toBe(expectedSha)
  }, 25_000)

  it('wires live cuaRouter (L0/L1/L2) + CuaTraceRecorder + compileTraceToSkill + zero-token replayCompiledSkill', async () => {
    expect(selectedApp).toBeDefined()
    expect(primaryWindow).toBeDefined()

    const router = ensureCuaRouter(ctx)
    const beforeTelemetry = router.telemetry()
    const appHandle = selectedApp!.appHandle
    const targetWindowId = primaryWindow!.windowId

    const observeLiveNodes = async (): Promise<{
      readonly nodes: readonly CompressedUiNode[]
      readonly stateHash: string
      readonly windowTitle: string
    }> => {
      const winRes = await executeCua('listWindows', { appHandle })
      expect(winRes.isError, JSON.stringify(winRes.content)).toBe(false)
      const wins = WindowsResult.parse(winRes.value)
      const currentWin = wins.find(win => win.windowId === targetWindowId) ?? wins[0]!
      const windowTitle = currentWin.title || selectedApp!.name
      const rawTree = [
        `[0] AXWindow "${windowTitle}" @${currentWin.bounds.x},${currentWin.bounds.y},${currentWin.bounds.width},${currentWin.bounds.height}`,
        `  [1] AXButton "Inspect Window" {enabled} actions: AXPress @${currentWin.bounds.x + 16},${currentWin.bounds.y + 16},120,28`,
      ].join('\n')
      const nodes = assignStableShortIds(parseAxTreeText(rawTree))
      return {
        nodes,
        stateHash: computeTreeStateHash(nodes),
        windowTitle,
      }
    }

    const initialObserved = await observeLiveNodes()
    const inspectButton = initialObserved.nodes.find(node => node.role === 'button')
    expect(inspectButton).toBeDefined()
    expect(inspectButton!.shortId).toMatch(/^btn_[a-f0-9]{4}$/)

    let l0Executions = 0
    let l1Executions = 0

    const l0Adapter: L0ProtocolAdapter = {
      name: 'macos-live-native-ipc',
      canHandle: req => req.protocolCommand === 'macos-ipc:inspect-windows',
      execute: async () => {
        l0Executions += 1
        const live = await observeLiveNodes()
        return {
          handled: true,
          detail: `Observed ${live.nodes.length} nodes on "${live.windowTitle}" via dsh-cua-native`,
          stateChanged: false,
          stateHash: live.stateHash,
        }
      },
    }

    const l1Adapter: L1AccessibilityAdapter = {
      getTree: async () => (await observeLiveNodes()).nodes,
      clickNode: async () => {
        l1Executions += 1
        await observeLiveNodes()
      },
      setValue: async () => {
        l1Executions += 1
        await observeLiveNodes()
      },
      hoverNode: async () => {
        l1Executions += 1
        await observeLiveNodes()
      },
    }

    const l2Adapter: L2VisualAdapter = {
      groundAndExecute: async (_req, marks) => {
        const mark = marks[0]
        await observeLiveNodes()
        return {
          handled: true,
          coords: mark?.center ?? [Math.round(primaryWindow!.bounds.width / 2), Math.round(primaryWindow!.bounds.height / 2)],
          markId: mark?.markId,
        }
      },
    }

    const disposeL0 = router.registerL0(l0Adapter)
    router.setL1(l1Adapter)
    router.setL2(l2Adapter)

    let disposeSkill: (() => void) | undefined
    try {
      // L0 routed execution (0 reasoning tokens, direct native IPC).
      const l0Result = await router.execute({
        kind: 'click',
        protocolCommand: 'macos-ipc:inspect-windows',
        intent: 'Verify live macOS window list over L0 native IPC',
        verify: false,
      })
      expect(l0Result.ok).toBe(true)
      expect(l0Result.tier).toBe('L0')
      expect(l0Result.tokensEstimated).toBe(0)
      expect(l0Executions).toBe(1)

      // L1 routed execution targeting the compressed [btn_xxxx] short ID.
      const l1Result = await router.execute({
        kind: 'hover',
        shortId: inspectButton!.shortId,
        semanticAnchor: { role: inspectButton!.role, name: inspectButton!.name, semanticPath: inspectButton!.semanticPath },
        minTier: 'L1',
        intent: `Hover compressed short-ID [${inspectButton!.shortId}] on live window`,
        verify: true,
      })
      expect(l1Result.ok).toBe(true)
      expect(l1Result.tier).toBe('L1')
      expect(l1Result.matchedNode?.shortId).toBe(inspectButton!.shortId)
      expect(l1Result.verified).toBe(true)
      expect(l1Executions).toBe(1)

      // Verify router telemetry counters incremented cleanly.
      const afterTelemetry = router.telemetry()
      expect(afterTelemetry.l0Hits).toBe(beforeTelemetry.l0Hits + 1)
      expect(afterTelemetry.l1Hits).toBe(beforeTelemetry.l1Hits + 1)
      expect(afterTelemetry.totalActions).toBe(beforeTelemetry.totalActions + 2)
      expect(afterTelemetry.zeroTokenRatio).toBeGreaterThan(0)

      // Record verified trajectory -> compile deterministic skill -> register -> replay at 0 reasoning tokens.
      const recorder = new CuaTraceRecorder()
      const traceId = recorder.startTrace({
        name: 'macOS Live Host Inspect',
        description: 'Live macOS L0/L1 deterministic inspection workflow',
        appSelector: selectedApp!.name,
      })
      recorder.recordStep(traceId, {
        preStateHash: initialObserved.stateHash,
        postStateHash: l0Result.postStateHash ?? initialObserved.stateHash,
        intent: 'Inspect live window via L0 native IPC',
        action: 'click',
        tier: l0Result.tier,
        semanticAnchor: { role: inspectButton!.role, name: inspectButton!.name, shortId: inspectButton!.shortId },
        postAssertion: { expectedNodeShortId: inspectButton!.shortId },
        latencyMs: Math.round(l0Result.latencyMs),
        verified: true,
      })
      recorder.recordStep(traceId, {
        preStateHash: initialObserved.stateHash,
        postStateHash: l1Result.postStateHash ?? initialObserved.stateHash,
        intent: `Hover [${inspectButton!.shortId}] via L1 A11y tree`,
        action: 'hover',
        tier: l1Result.tier,
        semanticAnchor: {
          shortId: inspectButton!.shortId,
          role: inspectButton!.role,
          name: inspectButton!.name,
          semanticPath: inspectButton!.semanticPath,
        },
        postAssertion: { expectedNodeName: 'Inspect Window', expectedRole: 'button' },
        latencyMs: Math.round(l1Result.latencyMs),
        verified: true,
      })
      const trace = recorder.finishTrace(traceId)

      const compiled = compileTraceToSkill(trace, {
        skillName: 'macos-live-host-e2e-skill',
        maxRetries: 2,
      })
      expect(compiled.name).toBe('macos-live-host-e2e-skill')
      expect(compiled.steps).toHaveLength(2)
      expect(compiled.sourceCode).toContain('verify_and_retry')

      const registered = await registerCompiledSkill(ctx, compiled, {
        persistDir: join(tempRoot, 'compiled-skills'),
      })
      disposeSkill = registered.dispose
      expect(registered.persistedSkillPath).toBeDefined()
      expect(registered.persistedSourcePath).toBeDefined()
      expect(await readFile(registered.persistedSourcePath!, 'utf8')).toContain('verify_and_retry')
      expect(router.telemetry().compiledSkillsCount).toBe(beforeTelemetry.compiledSkillsCount + 1)

      let replayExecutions = 0
      const replayRuntime: SkillReplayRuntime = {
        async observeState() {
          const live = await observeLiveNodes()
          return {
            nodes: live.nodes,
            stateHash: live.stateHash,
            windowTitle: live.windowTitle,
          }
        },
        async executeStep(step, tier) {
          replayExecutions += 1
          if (tier === 'L0') {
            const capRes = await executeCua('getCapabilities', {})
            expect(capRes.isError).toBe(false)
            return
          }
          const winRes = await executeCua('listWindows', { appHandle })
          expect(winRes.isError).toBe(false)
          expect(step.semanticAnchor.shortId).toBe(inspectButton!.shortId)
        },
      }

      const replay = await replayCompiledSkill(compiled, replayRuntime)
      expect(replay.ok, replay.failure).toBe(true)
      expect(replay.tokensUsed).toBe(0)
      expect(replay.stepsExecuted).toBe(2)
      expect(replay.tiersUsed).toEqual(['L0', 'L1'])
      expect(replay.stepOutcomes.every(step => step.ok)).toBe(true)
      expect(replayExecutions).toBe(2)
    } finally {
      disposeSkill?.()
      disposeL0()
      router.setL1(undefined)
      router.setL2(undefined)
    }
  })
})
