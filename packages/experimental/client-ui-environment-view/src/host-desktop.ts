/**
 * Live Host-mode desktop (CUA) frame stream for the Environment view on macOS/desktop hosts without Docker VNC.
 * Streams real CUA screenshot frames (`cua/preview-frame`), periodic macOS screen captures when Screen Recording
 * permission is active, and a crisp live macOS app/CUA HUD frame when TCC Screen Recording is not yet enabled —
 * ensuring the Environment Desktop view never shows a blank black screen.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/host-desktop
 */

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { FrameMailbox } from './mailbox.ts'

const execFileAsync = promisify(execFile)

const CAPTURE_INTERVAL_MS = 2000
const CAPTURE_TIMEOUT_MS = 3500
const DEFAULT_WIDTH = 1280
const DEFAULT_HEIGHT = 800

interface CuaPreviewFramePayload {
  readonly sessionId?: string
  readonly mimeType?: string
  readonly data?: string
  readonly width?: number
  readonly height?: number
}

interface CuaActivityPayload {
  readonly sessionId?: string
  readonly method?: string
  readonly at?: number
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

/**
 * Parse pixel dimensions from a JPEG SOF0/SOF2 marker; falls back to `1280x800`.
 * @param bytes - raw JPEG file bytes.
 * @returns pixel width and height.
 */
function parseJpegDimensions(bytes: Buffer): { readonly width: number; readonly height: number } {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT }
  }
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) break
    const marker = bytes[offset + 1]
    if (marker === undefined) break
    if (marker === 0xc0 || marker === 0xc2) {
      const height = bytes.readUInt16BE(offset + 5)
      const width = bytes.readUInt16BE(offset + 7)
      if (width > 0 && height > 0) return { width, height }
      break
    }
    const segmentLen = bytes.readUInt16BE(offset + 2)
    if (segmentLen < 2) break
    offset += 2 + segmentLen
  }
  return { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT }
}

async function captureMacOsScreen(): Promise<{ readonly data: string; readonly width: number; readonly height: number } | undefined> {
  if (process.platform !== 'darwin') return undefined
  const outPath = join(tmpdir(), `dsh-env-desktop-${randomUUID()}.jpg`)
  try {
    await execFileAsync('/usr/sbin/screencapture', ['-x', '-C', '-t', 'jpg', outPath], { timeout: CAPTURE_TIMEOUT_MS })
    const raw = await readFile(outPath)
    if (raw.length < 2048) return undefined
    const dims = parseJpegDimensions(raw)
    return { data: raw.toString('base64'), width: dims.width, height: dims.height }
  } catch (_captureUnavailable) {
    // Screen Recording permission may not yet be granted; fall back to the live macOS HUD.
    return undefined
  } finally {
    await unlink(outPath).catch(() => undefined)
  }
}

async function listForegroundApps(): Promise<readonly string[]> {
  if (process.platform !== 'darwin') return ['Orsus']
  try {
    const { stdout } = await execFileAsync(
      '/usr/bin/osascript',
      ['-e', 'tell application "System Events" to get name of every application process whose background only is false'],
      { timeout: 1500 },
    )
    const names = stdout.split(',').map(item => item.trim()).filter(Boolean)
    return names.length > 0 ? names.slice(0, 10) : ['Orsus', 'Finder']
  } catch (_osaUnavailable) {
    // System Events automation permission may be restricted; return safe default list.
    return ['Orsus', 'Finder']
  }
}

interface ActiveWindowInfo {
  readonly appName: string
  readonly windowTitle?: string | undefined
}

async function getFrontmostAppWindow(): Promise<ActiveWindowInfo | undefined> {
  if (process.platform !== 'darwin') return undefined
  try {
    const { stdout } = await execFileAsync(
      '/usr/bin/osascript',
      [
        '-e',
        'tell application "System Events" to set p to first application process whose frontmost is true',
        '-e',
        'set appName to name of p',
        '-e',
        'try',
        '-e',
        'set winName to name of front window of p',
        '-e',
        'on error',
        '-e',
        'set winName to ""',
        '-e',
        'end try',
        '-e',
        'return appName & "\t" & winName',
      ],
      { timeout: 1500 },
    )
    const [appRaw = '', winRaw = ''] = stdout.trim().split('\t')
    const appName = appRaw.trim()
    if (appName === '') return undefined
    const windowTitle = winRaw.trim()
    return { appName, ...(windowTitle === '' ? {} : { windowTitle }) }
  } catch (_frontmostUnavailable) {
    // System Events automation permission may be restricted; omit frontmost window detail.
    return undefined
  }
}

function buildHudSvgFrame(
  apps: readonly string[],
  activeWindow: ActiveWindowInfo | undefined,
  lastActivity: { readonly method: string; readonly at: number } | undefined,
): string {
  const chips = apps.slice(0, 8).map((app, index) => {
    const col = index % 4
    const row = Math.floor(index / 4)
    const x = 96 + col * 276
    const y = 344 + row * 72
    return [
      `<rect x="${x}" y="${y}" width="256" height="52" rx="10" fill="#1e293b" stroke="#334155" stroke-width="1"/>`,
      `<circle cx="${x + 22}" cy="${y + 26}" r="5" fill="#38bdf8"/>`,
      `<text x="${x + 38}" y="${y + 31}" fill="#e2e8f0" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="16">${escapeXml(app.slice(0, 22))}</text>`,
    ].join('')
  }).join('')
  const activeLine = activeWindow === undefined
    ? ''
    : activeWindow.windowTitle !== undefined
      ? `当前聚焦窗口：${activeWindow.appName} — ${activeWindow.windowTitle.slice(0, 48)}`
      : `当前聚焦应用：${activeWindow.appName}`
  const activityLine = lastActivity === undefined
    ? (activeLine || '原生 CUA 通道就绪 · 等待智能体执行桌面操作或截屏')
    : `最近 CUA 动作：${lastActivity.method}（${new Date(lastActivity.at).toLocaleTimeString()}）${activeLine === '' ? '' : ` · ${activeLine}`}`
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800">',
    '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">',
    '<stop offset="0%" stop-color="#0f172a"/><stop offset="100%" stop-color="#1e293b"/>',
    '</linearGradient></defs>',
    '<rect width="1280" height="800" fill="url(#bg)"/>',
    '<rect x="56" y="56" width="1168" height="688" rx="20" fill="#0b1220" stroke="#334155" stroke-width="1.5"/>',
    '<rect x="96" y="102" width="276" height="34" rx="17" fill="#064e3b" stroke="#10b981" stroke-width="1"/>',
    '<circle cx="118" cy="119" r="5" fill="#34d399"/>',
    '<text x="134" y="124" fill="#a7f3d0" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="14" font-weight="600">macOS NATIVE CUA · LIVE READY</text>',
    '<text x="96" y="186" fill="#f8fafc" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="34" font-weight="600">macOS 桌面操控视图（Host 模式）</text>',
    `<text x="96" y="230" fill="#94a3b8" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="18">${escapeXml(activityLine)}</text>`,
    '<text x="96" y="314" fill="#cbd5e1" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="16" font-weight="600">当前运行中的前景应用</text>',
    chips,
    '<rect x="96" y="536" width="1088" height="148" rx="14" fill="#172033" stroke="#475569" stroke-width="1"/>',
    '<text x="124" y="578" fill="#fbbf24" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="18" font-weight="600">如需在此处显示完整 macOS 屏幕像素画面：</text>',
    '<text x="124" y="616" fill="#e2e8f0" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="16">1. 打开 macOS「系统设置 → 隐私与安全性 → 录屏与系统录音」，开启 Orsus / 终端权限。</text>',
    '<text x="124" y="650" fill="#cbd5e1" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="16">2. 开启后无需重启页面，本视图会自动切换为实时全像素桌面画面；CUA 工具调用截屏时也会自动同步。</text>',
    '</svg>',
  ].join('')
  return Buffer.from(svg, 'utf8').toString('base64')
}

/**
 * Connect the Host-mode desktop view stream (`cua-macos` + periodic macOS capture with live HUD fallback).
 * @param ctx - Host Cordis context.
 * @param agent - Session owner being viewed.
 * @param mailbox - outgoing frame mailbox for this stream.
 * @param signal - aborts capture when the viewer closes.
 * @param cleanups - cleanup hooks owned by the stream.
 * @returns no-op input sink (native macOS desktop input happens directly on the host display).
 */
export async function connectHostDesktop(
  ctx: Context,
  agent: Agent,
  mailbox: FrameMailbox,
  signal: AbortSignal,
  cleanups: Array<() => void | Promise<void>>,
): Promise<{ apply(): Promise<boolean> }> {
  let lastCuaFrameAt = 0
  let lastActivity: { readonly method: string; readonly at: number } | undefined

  const rootBus = ctx.root as Context & {
    on(name: string, listener: (payload: unknown) => void): () => void
  }

  const offFrame = rootBus.on('cua/preview-frame', (raw) => {
    if (signal.aborted || typeof raw !== 'object' || raw === null) return
    const payload = raw as CuaPreviewFramePayload
    if (typeof payload.data !== 'string' || payload.data.length === 0) return
    if (payload.sessionId !== undefined && payload.sessionId !== agent.id) return
    lastCuaFrameAt = Date.now()
    mailbox.push({
      type: 'frame',
      data: payload.data,
      width: typeof payload.width === 'number' && payload.width > 0 ? payload.width : DEFAULT_WIDTH,
      height: typeof payload.height === 'number' && payload.height > 0 ? payload.height : DEFAULT_HEIGHT,
    })
  })
  const offActivity = rootBus.on('cua/activity', (raw) => {
    if (signal.aborted || typeof raw !== 'object' || raw === null) return
    const payload = raw as CuaActivityPayload
    if (typeof payload.method === 'string') {
      lastActivity = { method: payload.method, at: typeof payload.at === 'number' ? payload.at : Date.now() }
    }
  })

  let inflight = false
  const isAborted = (): boolean => signal.aborted
  const pushLiveFrame = async (): Promise<void> => {
    if (isAborted() || inflight) return
    // Yield to a fresh CUA window screenshot pushed within the last 4 seconds.
    if (Date.now() - lastCuaFrameAt < 4000) return
    inflight = true
    try {
      const captured = await captureMacOsScreen()
      if (isAborted()) return
      if (captured !== undefined) {
        mailbox.push({ type: 'frame', data: captured.data, width: captured.width, height: captured.height })
        return
      }
      const [apps, activeWindow] = await Promise.all([listForegroundApps(), getFrontmostAppWindow()])
      if (isAborted()) return
      mailbox.push({
        type: 'frame',
        data: buildHudSvgFrame(apps, activeWindow, lastActivity),
        width: DEFAULT_WIDTH,
        height: DEFAULT_HEIGHT,
      })
    } finally {
      inflight = false
    }
  }

  await pushLiveFrame()
  const timer = setInterval(() => { void pushLiveFrame() }, CAPTURE_INTERVAL_MS)
  timer.unref()

  cleanups.push(() => {
    clearInterval(timer)
    offFrame()
    offActivity()
  })

  return {
    apply: () => Promise.resolve(true),
  }
}
