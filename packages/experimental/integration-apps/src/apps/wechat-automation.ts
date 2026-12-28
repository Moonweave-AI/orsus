/**
 * Desktop WeChat automation helpers: cross-platform install/process/DPI diagnostics (`wxauto-ocr-xiaoli`),
 * `wechatauto-replica` CLI/HTTP JSON adapter with safe `wxid` display-name resolution, Moments reading,
 * and `wechat-ai-companion` reply routing, multi-bubble splitting, and anti-ban rate limiting.
 * @module @moonweaveai/orsus-experimental-integration-apps/wechat-automation
 */

import { execFile } from 'node:child_process'
import { accessSync, constants as fsConstants } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, LocalText } from '@moonweaveai/orsus-experimental-integrations/types'
import { parseTimestampMs } from './messaging-protocol.ts'

const execFileAsync = promisify(execFile)

/** Minimum desktop WeChat window width (px) required for reliable UI/OCR message automation (`wxauto-ocr-xiaoli`). */
export const WECHAT_MIN_WINDOW_WIDTH_PX = 540

/** Default anti-ban daily outbound message cap per WeChat connection (`wechat-ai-companion`). */
export const DEFAULT_WECHAT_DAILY_SEND_LIMIT = 200

/** Default minimum delay (ms) between consecutive outbound group messages per chat (`wechat-ai-companion`). */
export const DEFAULT_WECHAT_GROUP_COOLDOWN_MS = 3_000

/** Reply trigger mode for one WeChat conversation (`wechat-ai-companion`). */
export type WechatReplyMode = 'always' | 'wake' | 'off'

/** Contact display record used to map raw `wxid_*` / `@chatroom` identifiers to human-searchable names. */
export interface WechatNamedContact {
  readonly id: string
  readonly name: string
  readonly nickname?: string
  readonly remark?: string
}

/** Observed desktop window and DPI health reported by a local UI/OCR automation bridge. */
export interface WechatWindowHealth {
  readonly visible: boolean
  readonly widthPx?: number
  readonly dpiScale?: number
  readonly ocrReady?: boolean
}

/** Structured diagnostic report from {@link inspectDesktopWechat}. */
export interface DesktopWechatDoctorReport {
  readonly platform: NodeJS.Platform
  readonly appInstalled: boolean
  readonly appPath?: string
  readonly dataDirFound: boolean
  readonly dataDir?: string
  readonly processRunning: boolean
  readonly hookBridgeReachable: boolean
  readonly wxautoBridgeReachable: boolean
  readonly cliAvailable: boolean
  readonly cliPath?: string
  readonly windowOk: boolean
  readonly issues: readonly string[]
  readonly summary: LocalText
}

/** Options to inject deterministic environment probes into {@link inspectDesktopWechat}. */
export interface InspectDesktopWechatOptions {
  readonly platform?: NodeJS.Platform
  readonly env?: NodeJS.ProcessEnv
  readonly homeDir?: string
  readonly pathExists?: (path: string) => boolean
  readonly isProcessRunning?: () => Promise<boolean>
  readonly probeHttp?: (url: string) => Promise<boolean>
  readonly windowHealth?: WechatWindowHealth
  readonly cliPath?: string
}

/** One normalized WeChat Moments (朋友圈) entry. */
export type WechatMomentEntry = {
  readonly id: string
  readonly author: string
  readonly text: string
  readonly mediaCount: number
  readonly likes: number
  readonly comments: number
  readonly at: string
}

/** Options controlling {@link WechatSendPolicyGuard}. */
export interface WechatSendPolicyOptions {
  readonly dailySendLimit?: number
  readonly groupCooldownMs?: number
}

/** Options for {@link shouldReplyWechatMessage}. */
export interface WechatReplyDecisionInput {
  readonly mode: WechatReplyMode
  readonly text: string
  readonly isGroup: boolean
  readonly botNames?: readonly string[]
  readonly wakePrefixes?: readonly string[]
}

/** Options for invoking a local `wechatauto-replica` CLI or HTTP JSON bridge. */
export interface WechatAutoCallOptions {
  readonly cliBin?: string
  readonly execCli?: (file: string, args: readonly string[], signal: AbortSignal) => Promise<string>
  readonly fallbackHttpBaseUrl?: string
}

function defaultPathExists(filePath: string): boolean {
  try {
    accessSync(filePath, fsConstants.F_OK)
    return true
  } catch (_missing: unknown) {
    // Missing candidate install path simply means desktop WeChat is not located there.
    return false
  }
}

async function defaultIsWechatProcessRunning(platform: NodeJS.Platform): Promise<boolean> {
  try {
    if (platform === 'darwin') {
      const { stdout } = await execFileAsync('pgrep', ['-x', 'WeChat'], { timeout: 2_000 })
      return stdout.trim() !== ''
    }
    if (platform === 'win32') {
      const { stdout } = await execFileAsync('tasklist', ['/FI', 'IMAGENAME eq WeChat.exe', '/NH'], { timeout: 2_000 })
      return /WeChat\.exe/i.test(stdout)
    }
    const { stdout } = await execFileAsync('pgrep', ['-fi', 'wechat'], { timeout: 2_000 })
    return stdout.trim() !== ''
  } catch (_probeErr: unknown) {
    // Non-zero exit from pgrep/tasklist means no matching WeChat process is currently running.
    return false
  }
}

async function defaultProbeHttp(url: string): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, 800)
  timer.unref()
  try {
    const res = await fetch(url, { method: 'GET', signal: controller.signal })
    return res.status >= 200 && res.status < 500
  } catch (_netErr: unknown) {
    // Refused or timed-out loopback port means the optional local bridge is not running.
    return false
  } finally {
    clearTimeout(timer)
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function candidateAppPaths(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): readonly string[] {
  if (platform === 'darwin') {
    return ['/Applications/微信.app', '/Applications/WeChat.app']
  }
  if (platform === 'win32') {
    const pf = env['ProgramFiles'] ?? 'C:\\Program Files'
    const pf86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
    return [
      join(pf, 'Tencent', 'WeChat', 'WeChat.exe'),
      join(pf86, 'Tencent', 'WeChat', 'WeChat.exe'),
      join(pf, 'Tencent', 'Weixin', 'Weixin.exe'),
    ]
  }
  return ['/usr/bin/wechat', '/opt/wechat/wechat', '/usr/local/bin/wechat']
}

function candidateDataDirs(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv): readonly string[] {
  if (platform === 'darwin') {
    return [
      join(home, 'Library', 'Containers', 'com.tencent.xinWeChat', 'Data', 'Documents', 'xwechat_files'),
      join(home, 'Library', 'Containers', 'com.tencent.xinWeChat', 'Data', 'Library', 'Application Support', 'com.tencent.xinWeChat'),
    ]
  }
  if (platform === 'win32') {
    const profile = env['USERPROFILE'] ?? home
    return [
      join(profile, 'Documents', 'WeChat Files'),
      join(profile, 'Documents', 'xwechat_files'),
    ]
  }
  return [join(home, '.xwechat'), join(home, 'Documents', 'xwechat_files')]
}

function candidateWechatAutoCliPaths(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv): readonly string[] {
  const fromEnv = env['WECHATAUTO_BIN']?.trim()
  const base = fromEnv ? [fromEnv] : []
  if (platform === 'win32') {
    const profile = env['USERPROFILE'] ?? home
    const localAppData = env['LOCALAPPDATA'] ?? join(profile, 'AppData', 'Local')
    return [...base, join(profile, '.local', 'bin', 'wechatauto.exe'), join(localAppData, 'Programs', 'wechatauto', 'wechatauto.exe')]
  }
  return [...base, join(home, '.local', 'bin', 'wechatauto'), '/opt/homebrew/bin/wechatauto', '/usr/local/bin/wechatauto']
}

/**
 * Inspect desktop WeChat installation, running state, local automation bridges, and UI/OCR window readiness
 * across macOS, Windows, and Linux.
 * @param options - optional probe overrides for deterministic testing.
 * @returns structured diagnostic report with bilingual plain-sentence summary.
 */
export async function inspectDesktopWechat(options: InspectDesktopWechatOptions = {}): Promise<DesktopWechatDoctorReport> {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const home = options.homeDir ?? homedir()
  const exists = options.pathExists ?? defaultPathExists
  const checkRunning = options.isProcessRunning ?? (() => defaultIsWechatProcessRunning(platform))
  const probeHttp = options.probeHttp ?? defaultProbeHttp

  const appPath = candidateAppPaths(platform, env).find(exists)
  const dataDir = candidateDataDirs(platform, home, env).find(exists)
  const cliPath = options.cliPath ?? candidateWechatAutoCliPaths(platform, home, env).find(exists)
  const [processRunning, hookBridgeReachable, wxautoBridgeReachable] = await Promise.all([
    checkRunning(),
    probeHttp('http://127.0.0.1:30001/status'),
    probeHttp('http://127.0.0.1:19088/doctor'),
  ])

  const issues: string[] = []
  if (appPath === undefined) issues.push('wechat-not-installed')
  if (!processRunning) issues.push('wechat-not-running')
  if (dataDir === undefined) issues.push('wechat-data-missing')

  let windowOk = true
  const win = options.windowHealth
  if (win !== undefined) {
    if (!win.visible) {
      windowOk = false
      issues.push('window-minimized')
    }
    if (win.widthPx !== undefined && win.widthPx < WECHAT_MIN_WINDOW_WIDTH_PX) {
      windowOk = false
      issues.push('window-too-narrow')
    }
    if (win.dpiScale !== undefined && (!Number.isFinite(win.dpiScale) || win.dpiScale <= 0)) {
      windowOk = false
      issues.push('dpi-invalid')
    }
  }

  let summary: LocalText
  if (appPath === undefined && !hookBridgeReachable && !wxautoBridgeReachable) {
    summary = {
      en: 'Desktop WeChat was not found on this computer. Install and sign in to WeChat, or connect a local WeChat bridge.',
      zh: '本机未检测到桌面版微信。请安装并登录电脑版微信，或连接本地微信桥接服务。',
    }
  } else if (!windowOk && issues.includes('window-too-narrow')) {
    summary = {
      en: `The WeChat window is narrower than ${WECHAT_MIN_WINDOW_WIDTH_PX} px; widen it before running UI or OCR automation.`,
      zh: `微信窗口宽度小于 ${WECHAT_MIN_WINDOW_WIDTH_PX} 像素，请拉宽窗口后再启用界面与 OCR 自动化。`,
    }
  } else if (!windowOk && issues.includes('window-minimized')) {
    summary = {
      en: 'Desktop WeChat is minimized or hidden; bring the main window to the desktop for UI automation.',
      zh: '桌面版微信当前处于最小化或隐藏状态，请恢复主窗口后再执行界面自动化。',
    }
  } else if (!processRunning && !hookBridgeReachable && !wxautoBridgeReachable) {
    summary = {
      en: 'Desktop WeChat is installed but not running. Open and sign in to WeChat to start real-time sync.',
      zh: '本机已安装桌面版微信但尚未运行。请打开并登录微信以开始实时同步。',
    }
  } else {
    summary = {
      en: 'Desktop WeChat environment is ready for Orsus sync and automation.',
      zh: '本机桌面版微信环境已就绪，可用于 Orsus 实时同步与自动化。',
    }
  }

  return {
    platform,
    appInstalled: appPath !== undefined,
    ...(appPath === undefined ? {} : { appPath }),
    dataDirFound: dataDir !== undefined,
    ...(dataDir === undefined ? {} : { dataDir }),
    processRunning,
    hookBridgeReachable,
    wxautoBridgeReachable,
    cliAvailable: cliPath !== undefined,
    ...(cliPath === undefined ? {} : { cliPath }),
    windowOk,
    issues,
    summary,
  }
}

/**
 * Resolve a WeChat recipient identifier (`wxid_*`, `*@chatroom`, or display name) to a human-searchable contact or
 * group name before UI/wxauto sending so raw `wxid_*` identifiers are never typed into desktop WeChat search.
 * @param rawTarget - wxid, chatroom id, or already human-readable name.
 * @param contacts - known local WeChat friends and groups.
 * @returns resolved remark, display name, or nickname safe for desktop WeChat search.
 * @throws {IntegrationError} when `rawTarget` is an internal `wxid_*` or `@chatroom` ID with no matching contact name.
 */
export function resolveWechatTargetDisplayName(
  rawTarget: string,
  contacts: readonly WechatNamedContact[],
): string {
  const trimmed = rawTarget.trim()
  if (trimmed === '') {
    throw new IntegrationError('WeChat recipient cannot be empty.', 'INTEGRATION_INVALID_INPUT', {
      local: {
        en: 'Enter a WeChat friend or group name before sending.',
        zh: '发送前请填写微信好友或群聊名称。',
      },
    })
  }
  const byId = contacts.find(contact => contact.id === trimmed)
  if (byId !== undefined) {
    const resolved = byId.remark?.trim() || byId.name.trim() || byId.nickname?.trim() || ''
    if (resolved !== '' && !isRawWechatInternalId(resolved)) return resolved
  }
  const byName = contacts.find(contact =>
    contact.remark?.trim() === trimmed || contact.name.trim() === trimmed || contact.nickname?.trim() === trimmed,
  )
  if (byName !== undefined) {
    return byName.remark?.trim() || byName.name.trim() || byName.nickname?.trim() || trimmed
  }
  if (isRawWechatInternalId(trimmed)) {
    throw new IntegrationError(
      `Cannot send via desktop UI automation using raw internal WeChat ID "${trimmed}" without a resolved contact or group name.`,
      'INTEGRATION_INVALID_INPUT',
      {
        local: {
          en: 'Desktop UI automation needs a contact remark or group name instead of a raw wxid or chatroom ID.',
          zh: '桌面界面自动化无法直接搜索原始 wxid 或群 ID，请先同步通讯录或填写联系人备注/群聊名称。',
        },
      },
    )
  }
  return trimmed
}

/**
 * Determine whether a string is a raw internal WeChat identifier (`wxid_*` or `*@chatroom`).
 * @param value - candidate identifier.
 * @returns true when the string is an internal WeChat ID unsuitable for desktop UI search.
 */
export function isRawWechatInternalId(value: string): boolean {
  const trimmed = value.trim()
  return /^wxid_[a-zA-Z0-9_-]+$/u.test(trimmed) || /@chatroom$/u.test(trimmed)
}

/**
 * Evaluate whether an inbound WeChat message should trigger an automated AI reply under `always`, `wake`, or `off`
 * conversation policy (`wechat-ai-companion`).
 * @param input - policy mode, message text, group flag, and optional bot names or wake prefixes.
 * @returns true when an automated reply is permitted for this message.
 */
export function shouldReplyWechatMessage(input: WechatReplyDecisionInput): boolean {
  if (input.mode === 'off') return false
  const text = input.text.trim()
  if (text === '') return false
  if (input.mode === 'always') return true
  const lower = text.toLowerCase()
  const prefixes = input.wakePrefixes ?? ['/ai', 'orsus', '@orsus']
  for (const prefix of prefixes) {
    const clean = prefix.trim().toLowerCase()
    if (clean !== '' && lower.startsWith(clean)) return true
  }
  for (const name of input.botNames ?? []) {
    const clean = name.trim().toLowerCase()
    if (clean === '') continue
    if (lower.includes(`@${clean}`)) return true
  }
  return !input.isGroup && lower.startsWith('@')
}

/**
 * Split a long WeChat response into natural multi-bubble segments without tearing apart fenced code blocks or URLs
 * (`wechat-ai-companion`).
 * @param text - full outbound message text.
 * @param maxSegments - maximum number of bubbles (clamped to `1..8`, default `4`).
 * @returns non-empty array of message bubbles.
 */
export function splitWechatBubbles(text: string, maxSegments = 4): readonly string[] {
  const trimmed = text.trim()
  if (trimmed === '') return []
  const cap = Math.max(1, Math.min(8, Math.trunc(maxSegments)))
  if (cap === 1 || trimmed.includes('```')) return [trimmed]

  const paragraphs = trimmed.split(/\n{2,}/u).map(part => part.trim()).filter(Boolean)
  if (paragraphs.length > 1) {
    if (paragraphs.length <= cap) return paragraphs
    return [...paragraphs.slice(0, cap - 1), paragraphs.slice(cap - 1).join('\n\n')]
  }

  const lines = trimmed.split(/\n+/u).map(part => part.trim()).filter(Boolean)
  if (lines.length > 1) {
    if (lines.length <= cap) return lines
    return [...lines.slice(0, cap - 1), lines.slice(cap - 1).join('\n')]
  }

  if (trimmed.length <= 120) return [trimmed]
  const sentences = trimmed.match(/[^。！？!?]+[。！？!?]?/gu)?.map(item => item.trim()).filter(Boolean) ?? [trimmed]
  if (sentences.length <= 1) return [trimmed]
  if (sentences.length <= cap) return sentences
  return [...sentences.slice(0, cap - 1), sentences.slice(cap - 1).join(' ')]
}

/**
 * Effect-scoped per-connection anti-ban rate guard enforcing daily outbound caps and per-group cooldown spacing
 * (`wechat-ai-companion`).
 */
export class WechatSendPolicyGuard {
  private readonly dailyLimit: number
  private readonly groupCooldownMs: number
  private readonly dailyCounts = new Map<string, { day: string; count: number }>()
  private readonly lastGroupSend = new Map<string, number>()

  /**
   * Create a new WeChat outbound rate guard.
   * @param options - optional daily cap and group cooldown overrides.
   */
  constructor(options: WechatSendPolicyOptions = {}) {
    this.dailyLimit = Math.max(1, options.dailySendLimit ?? DEFAULT_WECHAT_DAILY_SEND_LIMIT)
    this.groupCooldownMs = Math.max(0, options.groupCooldownMs ?? DEFAULT_WECHAT_GROUP_COOLDOWN_MS)
  }

  /**
   * Verify that sending to `chat` does not violate the daily cap or group cooldown, and record the send when allowed.
   * @param connectionId - owning Orsus connection identifier.
   * @param chat - target conversation id or name.
   * @param isGroup - whether the target is a group chat.
   * @param nowMs - current Unix milliseconds timestamp.
   * @throws {IntegrationError} `INTEGRATION_NOT_ALLOWED` when rate limits are exceeded.
   */
  checkAndRecord(connectionId: string, chat: string, isGroup: boolean, nowMs = Date.now()): void {
    const day = new Date(nowMs).toISOString().slice(0, 10)
    const entry = this.dailyCounts.get(connectionId)
    const count = entry !== undefined && entry.day === day ? entry.count : 0
    if (count >= this.dailyLimit) {
      throw new IntegrationError(
        `WeChat daily outbound safety limit (${this.dailyLimit}) reached for this connection.`,
        'INTEGRATION_NOT_ALLOWED',
        {
          local: {
            en: `Today's WeChat outbound safety limit (${this.dailyLimit} messages) has been reached to protect your account.`,
            zh: `为保护账号安全，今日微信自动发送已达上限（${this.dailyLimit} 条），请明日再试或调整频率。`,
          },
        },
      )
    }
    if (isGroup && this.groupCooldownMs > 0) {
      const groupKey = `${connectionId}\0${chat}`
      const last = this.lastGroupSend.get(groupKey)
      if (last !== undefined && nowMs - last < this.groupCooldownMs) {
        const waitSec = Math.max(1, Math.ceil((this.groupCooldownMs - (nowMs - last)) / 1000))
        throw new IntegrationError(
          `WeChat group cooldown active for ${chat}; retry in ${waitSec}s.`,
          'INTEGRATION_NOT_ALLOWED',
          {
            local: {
              en: `Please wait ${waitSec}s before sending another message to this WeChat group.`,
              zh: `群聊发送过于频繁，请 ${waitSec} 秒后再向该微信群发送消息。`,
            },
          },
        )
      }
      this.lastGroupSend.set(groupKey, nowMs)
    }
    this.dailyCounts.set(connectionId, { day, count: count + 1 })
  }

  /**
   * Read the current recorded daily outbound count for one connection.
   * @param connectionId - owning Orsus connection identifier.
   * @param nowMs - current Unix milliseconds timestamp.
   * @returns number of sends recorded today.
   */
  todayCount(connectionId: string, nowMs = Date.now()): number {
    const day = new Date(nowMs).toISOString().slice(0, 10)
    const entry = this.dailyCounts.get(connectionId)
    return entry !== undefined && entry.day === day ? entry.count : 0
  }

  /** Clear all tracked rate-limit counters (used during plugin disposal). */
  reset(): void {
    this.dailyCounts.clear()
    this.lastGroupSend.clear()
  }
}

async function defaultExecCli(file: string, args: readonly string[], signal: AbortSignal): Promise<string> {
  const { stdout } = await execFileAsync(file, [...args], { signal, timeout: 15_000, maxBuffer: 4_000_000 })
  return stdout
}

/**
 * Invoke a `wechatauto-replica` / `wxauto-ocr-xiaoli` local desktop bridge either over HTTP JSON (`context.http`)
 * or via an explicit local CLI binary (`execFile` without shell interpolation).
 * @param context - integration call context.
 * @param request - HTTP path/body plus equivalent `wechatauto` CLI argv.
 * @param options - optional CLI binary path or test runner override.
 * @returns parsed JSON payload from the automation bridge.
 */
export async function runWechatAutoBridge(
  context: AppContext,
  request: {
    readonly method: 'GET' | 'POST'
    readonly path: string
    readonly json?: Record<string, string | number | boolean>
    readonly cliArgs: readonly string[]
  },
  options: WechatAutoCallOptions = {},
): Promise<unknown> {
  const cliBin = options.cliBin?.trim() || context.secret('cliPath')?.trim() || ''
  if (cliBin !== '') {
    const runner = options.execCli ?? defaultExecCli
    try {
      const raw = await runner(cliBin, request.cliArgs, context.signal)
      const trimmed = raw.trim()
      return trimmed === '' ? {} : JSON.parse(trimmed)
    } catch (error: unknown) {
      throw new IntegrationError(
        `WeChat desktop automation CLI failed: ${error instanceof Error ? error.message : String(error)}`,
        'INTEGRATION_FAILED',
        {
          problem: 'unreachable',
          cause: error,
          local: {
            en: 'The local WeChat automation command did not respond. Make sure desktop WeChat is open and signed in.',
            zh: '本地微信桌面自动化命令未响应，请确认电脑版微信已打开并保持登录。',
          },
        },
      )
    }
  }

  const res = await context.http.send({
    method: request.method,
    path: request.path,
    ...(request.json === undefined ? {} : { json: request.json }),
  })
  const text = res.text().trim()
  if (text === '') return {}
  try {
    return JSON.parse(text) as unknown
  } catch (error: unknown) {
    throw new IntegrationError('WeChat desktop automation bridge returned invalid JSON.', 'INTEGRATION_BAD_ANSWER', {
      cause: error,
    })
  }
}

/**
 * Normalize raw WeChat Moments (朋友圈) JSON records from `wechatauto-replica` (`moments --json`) or WeChat Hook.
 * @param raw - raw parsed JSON payload.
 * @returns normalized list of Moments entries.
 */
export function normalizeWechatMoments(raw: unknown): readonly WechatMomentEntry[] {
  const rec = asRecord(raw)
  const list = Array.isArray(raw) ? raw
    : Array.isArray(rec?.['moments']) ? rec['moments']
      : Array.isArray(rec?.['items']) ? rec['items']
        : Array.isArray(rec?.['data']) ? rec['data']
          : []
  const out: WechatMomentEntry[] = []
  for (const item of list) {
    const row = asRecord(item)
    if (row === undefined) continue
    const author = asText(row['author'] ?? row['nickName'] ?? row['nickname'] ?? row['sender']) || 'WeChat'
    const text = asText(row['text'] ?? row['content'] ?? row['desc'] ?? row['caption'])
    const media = Array.isArray(row['media']) ? row['media'].length
      : Array.isArray(row['images']) ? row['images'].length
        : Number(row['mediaCount'] ?? 0) || 0
    const likes = Array.isArray(row['likes']) ? row['likes'].length : Number(row['likeCount'] ?? row['likes'] ?? 0) || 0
    const comments = Array.isArray(row['comments']) ? row['comments'].length : Number(row['commentCount'] ?? row['comments'] ?? 0) || 0
    const atMs = parseTimestampMs(row['timestamp'] ?? row['createdAt'] ?? row['time'] ?? row['at'])
    const id = asText(row['id'] ?? row['momentId']) || `${author}-${atMs}`
    out.push({
      id,
      author,
      text: text || (media > 0 ? `[朋友圈媒体 ×${media}]` : '[朋友圈动态]'),
      mediaCount: media,
      likes,
      comments,
      at: new Date(atMs).toISOString(),
    })
  }
  return out
}
