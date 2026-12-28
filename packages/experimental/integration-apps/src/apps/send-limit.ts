/**
 * Sending limit of WeChat connections that send through a bridge: a number of sends per day and a pause between
 * text messages to one group. Both are counted in memory, so a restart of Orsus starts the count again.
 * @module @moonweaveai/orsus-experimental-integration-apps/send-limit
 */

import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'

/** Messages one connection may send per UTC day. */
export const WECHAT_DAILY_SEND_LIMIT = 200

/** Shortest pause in milliseconds between two text messages to the same group. */
export const WECHAT_GROUP_PAUSE_MS = 3_000

/** Counts sends per connection and refuses the ones over the sending limit. */
export class WechatSendLimit {
  private readonly days = new Map<string, { readonly day: string; readonly count: number }>()
  private readonly groups = new Map<string, number>()

  /**
   * Count one send, or refuse it.
   * @param connectionId - sending connection.
   * @param chat - target conversation; ids ending in `@chatroom` are groups.
   * @param kind - the group pause applies to text messages only, so a file may follow its text.
   * @param now - current Unix milliseconds.
   * @throws {IntegrationError} `INTEGRATION_NOT_ALLOWED` when the sending limit is reached.
   */
  take(connectionId: string, chat: string, kind: 'text' | 'other', now = Date.now()): void {
    const day = new Date(now).toISOString().slice(0, 10)
    const entry = this.days.get(connectionId)
    const count = entry?.day === day ? entry.count : 0
    if (count >= WECHAT_DAILY_SEND_LIMIT) {
      throw new IntegrationError('The WeChat sending limit for today is reached.', 'INTEGRATION_NOT_ALLOWED', {
        local: {
          en: `The sending limit of ${WECHAT_DAILY_SEND_LIMIT} WeChat messages a day is reached. Try again tomorrow.`,
          zh: `今天的微信发送上限（${WECHAT_DAILY_SEND_LIMIT} 条）已用完，请明天再发。`,
        },
      })
    }
    if (kind === 'text' && chat.endsWith('@chatroom')) {
      const key = `${connectionId}\0${chat}`
      const last = this.groups.get(key)
      if (last !== undefined && now - last < WECHAT_GROUP_PAUSE_MS) {
        const seconds = Math.ceil((WECHAT_GROUP_PAUSE_MS - (now - last)) / 1000)
        throw new IntegrationError('The sending limit for this WeChat group asks for a pause.', 'INTEGRATION_NOT_ALLOWED', {
          local: {
            en: `Wait ${seconds} seconds before sending to this group again.`,
            zh: `请等 ${seconds} 秒后再向这个群发送。`,
          },
        })
      }
      this.groups.set(key, now)
    }
    this.days.set(connectionId, { day, count: count + 1 })
  }

  /** Forget all counts; called when the plugin unloads. */
  reset(): void {
    this.days.clear()
    this.groups.clear()
  }
}
