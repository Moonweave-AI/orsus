/**
 * Read-only Windows Action Center notification reader for desktop QQ and WeChat messages.
 * Reads matching toast payloads directly through a read-only SQLite connection. No database copies are created.
 * @module @moonweaveai/orsus-experimental-integration-apps/windows-notification-reader
 */

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'

/** Platform app kind recognized from Windows Action Center notification handlers. */
export type WindowsNotificationApp = 'qq' | 'wechat'

/** One captured Windows desktop toast message from QQ or WeChat. */
export interface WindowsNotificationMessage {
  /** Only the desktop preview is available. */
  readonly source: 'notification'
  /** Stable message identifier derived from notification id and arrival time. */
  readonly id: string
  /** Target platform app (`qq` or `wechat`). */
  readonly app: WindowsNotificationApp
  /** Read-only key for the desktop conversation title. */
  readonly conversationId: string
  /** Display name of the sender or chat shown in the toast title. */
  readonly conversationName: string
  /** Sender display name shown in the toast. */
  readonly senderName: string
  /** Decoded message body text. */
  readonly text: string
  /** ISO-8601 Windows arrival time. It may differ from the time the author wrote the message. */
  readonly occurredAt: string
}

const HANDLERS = {
  qq: ['qq', 'qqnt', 'ntqq'],
  wechat: ['wechat', 'weixin'],
} as const

const FILETIME_UNIX_EPOCH_TICKS = 116_444_736_000_000_000n

function filetimeToIso(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !/^\d{17,19}$/u.test(raw)) return undefined
  const ms = Number((BigInt(raw) - FILETIME_UNIX_EPOCH_TICKS) / 10_000n)
  return ms > 0 && ms <= Date.now() ? new Date(ms).toISOString() : undefined
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'")
    .replace(/&#x([0-9a-fA-F]+);/gu, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/gu, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&amp;/gu, '&')
}

function extractToastTexts(xml: string): readonly string[] {
  const texts: string[] = []
  const pattern = /<text(?:\s[^>]*)?>([\s\S]*?)<\/text>/giu
  for (const match of xml.matchAll(pattern)) {
    const inner = match[1]
    if (inner === undefined) continue
    const cleaned = decodeXmlEntities(inner.replace(/<[^>]+>/gu, '')).trim()
    if (cleaned !== '') texts.push(cleaned)
  }
  return texts
}

/**
 * Group notification previews by their displayed conversation title.
 * @param app - local chat product.
 * @param title - conversation title on the desktop.
 * @returns a name digest prefixed for this product.
 */
function windowsConversationId(app: WindowsNotificationApp, title: string): string {
  const key = createHash('sha256').update(title.normalize('NFKC').trim()).digest('hex').slice(0, 24)
  return app === 'qq' ? `qq:preview:${key}` : `preview_${key}`
}

/**
 * Resolve the Windows Action Center notification database path for a user home directory.
 * @param osHome - user profile directory; defaults to `os.homedir()`.
 * @param env - optional environment map carrying `LOCALAPPDATA`.
 * @returns absolute path to `wpndatabase.db`.
 */
export function windowsNotificationDbPath(
  osHome: string = homedir(),
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const localAppData = env['LOCALAPPDATA']?.trim() || join(osHome, 'AppData', 'Local')
  return join(localAppData, 'Microsoft', 'Windows', 'Notifications', 'wpndatabase.db')
}

/**
 * Read recent Windows Action Center toast notifications for desktop QQ or WeChat without touching
 * or inspecting third-party application processes.
 * @param app - target desktop messaging app (`'qq'` or `'wechat'`).
 * @param options - optional platform, home directory, environment, explicit db path, and row limit.
 * @returns newest-first list of decoded chat notifications. An unreadable database fails separately from an empty one.
 */
export async function readWindowsNotificationMessages(
  app: WindowsNotificationApp,
  options?: {
    readonly platform?: NodeJS.Platform | undefined
    readonly osHome?: string | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly dbPath?: string | undefined
    readonly limit?: number | undefined
  },
): Promise<readonly WindowsNotificationMessage[]> {
  const platform = options?.platform ?? process.platform
  if (platform !== 'win32') return []
  const sourceDb = options?.dbPath ?? windowsNotificationDbPath(options?.osHome, options?.env)
  const limit = Math.min(Math.max(1, options?.limit ?? 100), 500)
  const ids = HANDLERS[app].flatMap(name => [name, `${name}.exe`, `tencent.${name}`, `tencent.${name}.exe`])
  const { DatabaseSync } = await import('node:sqlite')
  let db: InstanceType<typeof DatabaseSync> | undefined
  try {
    db = new DatabaseSync(sourceDb, { readOnly: true })
    const rows = db.prepare(`
      SELECT CAST(n.Id AS TEXT) AS id, n.Payload AS payload, CAST(n.ArrivalTime AS TEXT) AS arrivalTime
      FROM Notification n
      JOIN NotificationHandler nh ON n.HandlerId = nh.RecordId
      WHERE lower(nh.PrimaryId) IN (${ids.map(() => '?').join(',')})
      ORDER BY n.ArrivalTime DESC
      LIMIT ?
    `).all(...ids, limit)
    const out: WindowsNotificationMessage[] = []
    for (const row of rows) {
      const rawPayload = row['payload']
      const xml = rawPayload instanceof Uint8Array
        ? Buffer.from(rawPayload).toString('utf8')
        : typeof rawPayload === 'string' ? rawPayload : ''
      if (xml === '') continue
      const texts = extractToastTexts(xml)
      const title = texts[0]
      if (!title || texts.length < 2 || /^(?:新邮件来自|new mail from|QQ邮箱)/iu.test(title)) continue
      const body = texts.slice(1).join(' ').trim()
      const occurredAt = filetimeToIso(row['arrivalTime'])
      if (occurredAt === undefined) continue
      const rawId = row['id']
      if (typeof rawId !== 'string') continue
      out.push({
        source: 'notification',
        id: `wpn:${app}:${rawId}:${occurredAt}`,
        app,
        conversationId: windowsConversationId(app, title),
        conversationName: title,
        senderName: title,
        text: body,
        occurredAt,
      })
    }
    return out
  } catch (error: unknown) {
    const local = {
      en: 'Windows notifications are unavailable. Check that you are signed in to the desktop app and try again.',
      zh: '无法读取 Windows 通知。请确认电脑端已登录后重试。',
    }
    throw new IntegrationError(local.en, 'INTEGRATION_FAILED', { problem: 'unreachable', local, cause: error })
  } finally {
    db?.close()
  }
}
