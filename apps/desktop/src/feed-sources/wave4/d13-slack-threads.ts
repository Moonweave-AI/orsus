/** Read followed Slack threads from public channels in the signed-in workspace. */
import type { IPage } from '@jackwener/opencli/types'
import type { ParsedFeedItem } from '@moonweaveai/orsus-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const SLACK = 'https://app.slack.com'
const CLIENT = `${SLACK}/client`
const LIMIT = 15
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const DEADLINE_MS = 9_000
type Snapshot = { actor: string; items: ParsedFeedItem[] } | { actor: null }

async function slackThreads(page: Pick<IPage, 'evaluate'>, collect: boolean): Promise<Snapshot> {
  return page.evaluate(async ({ origin, collect, limit, maxBytes, timeout }): Promise<Snapshot> => {
    if (location.origin !== origin) return { actor: null }
    const signedOut = new Error('Slack account signed out')
    const signal = AbortSignal.timeout(timeout)
    const teamPattern = /^T[A-Z0-9]{4,24}$/
    const channelPattern = /^C[A-Z0-9]{4,24}$/
    const tsPattern = /^[1-9][0-9]{8,10}\.[0-9]{6}$/

    function record(value: unknown): Record<string, unknown> | undefined {
      if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value))
    }

    function workspace(): { team: string; token: string } | undefined {
      let raw: string | null
      let parsed: unknown
      try {
        raw = localStorage.getItem('localConfig_v2')
        if (!raw || raw.length > maxBytes) return undefined
        parsed = JSON.parse(raw)
      } catch (_storageError) {
        // Blocked storage or malformed Slack workspace JSON resolves to signed-out state.
        return undefined
      }
      const teams = record(record(parsed)?.teams)
      if (!teams) return undefined
      const configured = Object.keys(teams).filter(id => teamPattern.test(id))
      const active = /^\/client\/(T[A-Z0-9]{4,24})(?:\/|$)/.exec(location.pathname)?.[1]
      const team = active ?? (location.pathname === '/client' && configured.length === 1 ? configured[0] : undefined)
      const entry = team && record(teams[team])
      if (!team || !entry || entry.id !== team || typeof entry.token !== 'string'
        || !/^xoxc-[A-Za-z0-9-]{20,4096}$/.test(entry.token)) return undefined
      return { team, token: entry.token }
    }

    const current = workspace()
    if (!current) return { actor: null }
    const { team, token } = current
    type Method = 'auth.test' | 'subscriptions.thread.getView' | 'conversations.info'
    async function request(method: Method, params: Record<string, string> = {}): Promise<Record<string, unknown>> {
      const response = await fetch(`${origin}/api/${method}`, {
        method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal,
        body: new URLSearchParams({ ...params, token }),
      })
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 401) throw signedOut
        throw new Error('Slack rejected the account read')
      }
      const reader = response.body?.getReader()
      if (!reader) throw new Error('Missing Slack response')
      const decoder = new TextDecoder()
      let bytes = 0
      let raw = ''
      try {
        for (;;) {
          const part = await reader.read()
          if (part.done) break
          bytes += part.value.byteLength
          if (bytes > maxBytes) throw new Error('Slack response exceeded the read limit')
          raw += decoder.decode(part.value, { stream: true })
        }
      } finally {
        await reader.cancel()
        reader.releaseLock()
      }
      const value = record(JSON.parse(raw + decoder.decode()))
      if (value?.ok === false && ['not_authed', 'invalid_auth', 'token_revoked', 'account_inactive', 'session_expired'].includes(String(value.error))) {
        throw signedOut
      }
      if (value?.ok !== true) throw new Error('Invalid Slack account response')
      return value
    }

    async function verify(): Promise<{ actor: string; workspaceOrigin: string }> {
      const auth = await request('auth.test')
      const live = workspace()
      if (live?.team !== team || live.token !== token || auth.team_id !== team) throw signedOut
      const workspaceUrl = typeof auth.url === 'string' ? URL.parse(auth.url) : null
      if (auth.bot_id || typeof auth.user_id !== 'string' || !/^[UW][A-Z0-9]{4,24}$/.test(auth.user_id)
        || !workspaceUrl || workspaceUrl.protocol !== 'https:' || workspaceUrl.username || workspaceUrl.password || workspaceUrl.port
        || !/^(?:[a-z0-9-]{1,63}\.){1,2}slack\.com$/.test(workspaceUrl.hostname)) {
        throw new Error('Invalid Slack workspace actor')
      }
      return { actor: `${team}:${auth.user_id}`, workspaceOrigin: workspaceUrl.origin }
    }

    function messageText(value: unknown): string {
      if (typeof value !== 'string') return ''
      return value.replace(/<[^<>|]+\|([^<>]+)>/g, '$1').replace(/<[^<>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 2_000)
    }

    try {
      const { actor, workspaceOrigin } = await verify()
      if (!collect) return { actor, items: [] }
      const items = new Map<string, ParsedFeedItem>()
      const channels = new Map<string, boolean>()
      let cursor: string | undefined
      for (let page = 0; page < 2 && items.size < limit; page++) {
        const response = await request('subscriptions.thread.getView', cursor ? { current_ts: cursor } : {})
        if (!Array.isArray(response.threads)) throw new Error('Invalid Slack followed threads')
        for (const row of response.threads.slice(0, 10)) {
          const entry = record(row)
          const root = record(entry?.root_msg)
          const id = root?.thread_ts ?? root?.ts
          const channel = root?.channel
          if (root?.subscribed === false || root?.hidden === true || typeof channel !== 'string' || !channelPattern.test(channel)
            || typeof id !== 'string' || !tsPattern.test(id)) continue
          if (!channels.has(channel)) {
            const info = record((await request('conversations.info', { channel })).channel)
            if (!info || info.id !== channel) throw new Error('Invalid Slack thread channel')
            channels.set(channel, info.is_channel === true && info.is_private === false && info.is_im !== true && info.is_mpim !== true)
          }
          if (!channels.get(channel)) continue
          const rootText = messageText(root?.text)
          const replies = entry?.unread_replies
          const reply = Array.isArray(replies) ? replies.slice(0, 10).flatMap((value) => {
            const message = record(value)
            return message?.thread_ts === id ? [messageText(message.text)] : []
          }) : []
          const text = [rootText, ...reply].filter(Boolean).join('\n').slice(0, 4_000)
          const idKey = `${team}:${channel}:${id}`
          if (!text || items.has(idKey)) continue
          const url = `${workspaceOrigin}/archives/${channel}/p${id.replace('.', '')}`
          const latest = root?.latest_reply
          const stamp = new Date(Number(typeof latest === 'string' && tsPattern.test(latest) ? latest : id) * 1000).toISOString()
          items.set(idKey, { id: idKey, title: (rootText || text).slice(0, 250), url, publishedAt: stamp, content: { format: 'text', text } })
          if (items.size === limit) break
        }
        if (response.has_more !== true) break
        const tail = record(record(response.threads.at(-1))?.root_msg)?.latest_reply
        if (typeof tail !== 'string' || !tsPattern.test(tail) || tail === cursor) throw new Error('Invalid Slack followed thread cursor')
        cursor = tail
      }
      const verified = await verify()
      if (verified.actor !== actor || verified.workspaceOrigin !== workspaceOrigin) throw signedOut
      return { actor, items: [...items.values()] }
    } catch (error) {
      if (error === signedOut) return { actor: null }
      throw error
    }
  }, { origin: SLACK, collect, limit: LIMIT, maxBytes: MAX_RESPONSE_BYTES, timeout: DEADLINE_MS })
}

/** Current workspace's public-channel followed threads, using its saved Slack sign-in. */
export const slackThreadFeeds: readonly OpenCliFeedDescriptor[] = [defineFeedSource('Slack公开工作区公告', SLACK, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: CLIENT,
    authPage: { url: CLIENT, verifyActor: async page => (await slackThreads(page, false)).actor },
    async read({ page }) {
      if (!page) throw new FeedAuthRequiredError()
      const snapshot = await slackThreads(page, true)
      if (!snapshot.actor) throw new FeedAuthRequiredError()
      return snapshot.items
    },
  },
}, { loginUrl: 'https://slack.com/signin' })]
