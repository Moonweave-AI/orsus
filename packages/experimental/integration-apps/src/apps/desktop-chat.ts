/** Windows previews are a separate, read-only source for a member's local QQ or WeChat connection. */
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppEvent, EventSource, OperationResult } from '@moonweaveai/orsus-experimental-integrations/types'
import { watchPosition } from './watch-position.ts'
import { inferStructuredMessageType, type LocalMessageHost } from './local-message-bridge.ts'
import type { WindowsNotificationApp, WindowsNotificationMessage } from './windows-notification-reader.ts'

/**
 * Resolve the QQ number recorded by either the local bridge or an already running OneBot.
 * @param account - saved account label.
 * @returns the QQ number when the label identifies it.
 */
export function savedQqNumber(account: string): string | undefined {
  return /^(?:QQ )?([1-9]\d{4,15})$/u.exec(account)?.[1] ?? /\(([1-9]\d{4,15})\)$/u.exec(account)?.[1]
}

/**
 * Observe only a local QQ or WeChat account. The host rechecks access before reading any changed content.
 * @param host - local readers owned by this plugin.
 * @param app - Windows desktop product.
 * @returns an optional change subscription for the local method.
 */
export function desktopObserver(host: LocalMessageHost, app: WindowsNotificationApp): Pick<EventSource, 'observe'> {
  const previews = host.windowsPreviews
  if (!previews?.profiles) return {}
  return {
    observe({ method, account }, changed) {
      if (method !== (app === 'qq' ? 'local-qq' : 'local-db')) return undefined
      const id = app === 'qq' ? savedQqNumber(account) : account
      return id ? previews.observe(app, id, changed) : undefined
    },
  }
}

/** Only the local account that owns the connection may use this snapshot. */
export interface DesktopSnapshot {
  readonly account: string
  readonly rows: readonly WindowsNotificationMessage[]
}

/**
 * A directory alone never authorizes a read. Prefer a fully connected reader and bind a preview to a single account.
 * @param host - host instance that owns the reader.
 * @param app - local product.
 * @param context - current connection, including preview permission.
 * @param refresh - bypass the previous watch snapshot.
 * @returns a preview snapshot, or undefined when a native reader owns this connection.
 */
export async function desktopSnapshot(
  host: LocalMessageHost, app: WindowsNotificationApp, context: AppContext, refresh = false,
): Promise<DesktopSnapshot | undefined> {
  if (context.secret('desktopPreview') !== 'enabled' || !host.windowsPreviews) return undefined
  context.signal.throwIfAborted()
  const qq = app === 'qq'
  const saved = context.connection.account
  const requested = context.secret(qq ? 'localQqAccount' : 'localAccount')?.trim()
    || (qq ? savedQqNumber(saved) : saved)
  const status = host.discovered?.()
  if (qq) {
    if (status?.qqLiveSync === 'active-bridge' || status?.qqLiveSync === 'history-only'
      || (await host.runtime?.health())?.qq?.online) return undefined
  } else {
    const accounts = await host.runtime?.wechatAccounts()
    if (accounts?.some(({ accountId, health }) => (!requested || requested === accountId)
      && health.enabled && !health.error && !(health.lockedDatabases ?? 0)
      && ['ready', 'waiting', 'scanning', 'starting'].includes(health.state))) return undefined
  }
  const profiles = await host.windowsPreviews.profiles?.(app)
  context.signal.throwIfAborted()
  const available = profiles ? [...profiles.keys()] : (qq ? status?.qqAccounts : status?.wechatAccounts) ?? []
  if (available.length !== 1 || !available[0] || (requested && requested !== available[0]) || (qq && saved && !requested)) {
    const name = qq ? 'QQ' : 'WeChat'
    const local = {
      en: `Cannot identify one local ${name} account. Check the signed-in account and reconnect.`,
      zh: `无法确定唯一的本机${qq ? ' QQ ' : '微信'}账号。请核对当前登录账号后重新连接。`,
    }
    throw new IntegrationError(local.en, 'INTEGRATION_FAILED', { problem: 'unreachable', local })
  }
  const account = available[0]
  if (!qq && !saved && host.onboarding && host.runtime) {
    const discovery = await host.onboarding.discover(context.signal)
    const candidate = discovery.status === 'ready' && discovery.candidates.length === 1 ? discovery.candidates[0] : undefined
    if (candidate?.label === account) {
      const result = await host.onboarding.connect(candidate.id, context.signal)
      context.signal.throwIfAborted()
      if (result.status === 'ready') return undefined
    }
  }
  const rows = await host.windowsPreviews.read(app, account, refresh, context.connection.id)
  context.signal.throwIfAborted()
  return { account: qq ? `QQ ${account}` : account, rows }
}

/**
 * Return the newest preview per conversation, or all observed previews for one selected conversation.
 * @param snapshot - local account's bounded history.
 * @param limit - caller's item budget.
 * @param chat - conversation ID for a history request, absent for a conversation list.
 * @returns notification text with source and arrival time. No attachments are synthesized.
 */
export function desktopRows(snapshot: DesktopSnapshot, limit: number, chat?: string): OperationResult {
  const seen = new Set<string>()
  const rows = snapshot.rows.filter((row) => {
    if (chat !== undefined) return row.conversationId === chat
    if (seen.has(row.conversationId)) return false
    seen.add(row.conversationId)
    return true
  })
  return {
    data: rows.slice(0, limit).map((row) => {
      const messageType = inferStructuredMessageType(row.text)
      const meta = { at: row.occurredAt, source: row.source, previewOnly: true, messageType }
      return chat !== undefined
        ? { ...meta, id: row.id, author: row.senderName, text: row.text }
        : { ...meta, id: row.conversationId, name: row.conversationName, preview: row.text }
    }),
    more: rows.length > limit,
  }
}

/**
 * A notification can summarize several messages. It cannot trigger an inbound message action.
 * @param snapshot - local previews to compare.
 * @param cursor - last watch position, absent on first connection.
 * @returns new notification events without replaying history.
 */
export function desktopUpdates(snapshot: DesktopSnapshot, cursor?: string): { events: AppEvent[]; cursor: string } {
  const position = watchPosition(cursor, `desktop:${snapshot.account}`)
  const events: AppEvent[] = []
  for (const row of snapshot.rows) {
    const at = Date.parse(row.occurredAt)
    if (!Number.isFinite(at) || !position.isNew('notifications', row.id, at)) continue
    events.push({
      id: row.id, trigger: 'preview.updated', title: row.conversationName, subject: row.conversationId, at,
      data: { chat: row.conversationId, chatName: row.conversationName, text: row.text, author: row.senderName,
        messageType: inferStructuredMessageType(row.text), messageId: row.id },
    })
  }
  return { events: events.reverse(), cursor: position.cursor() }
}
