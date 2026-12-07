/** Read the followed channel threads of the signed-in Microsoft Teams organization. */
import type { IPage } from '@jackwener/opencli/types'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const TEAMS = 'https://teams.cloud.microsoft'
const CLIENT = `${TEAMS}/v2/`
const AUTHZ = 'https://authsvc.teams.microsoft.com/v1.0/authz'
const LIMIT = 12
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const DEADLINE_MS = 9_000
type Snapshot = { actor: string; items: ParsedFeedItem[] } | { actor: null }

async function teamsThreads(page: Pick<IPage, 'evaluate'>, collect: boolean): Promise<Snapshot> {
  return page.evaluate(async ({ origin, authz, collect, limit, maxBytes, timeout }): Promise<Snapshot> => {
    if (location.origin !== origin) return { actor: null }
    const signal = AbortSignal.timeout(timeout)
    const signedOut = new Error('Teams account signed out')
    const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
    const channelPattern = /^19:[A-Za-z0-9_+=-]{8,128}@thread\.tacv2$/
    const messagePattern = /^[1-9][0-9]{9,17}$/
    const jwtPattern = /^[A-Za-z0-9_-]{1,1024}\.[A-Za-z0-9_-]{1,16384}\.[A-Za-z0-9_-]{1,4096}$/

    function record(value: unknown): Record<string, unknown> | undefined {
      if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value))
    }

    function bearerCookie(): string | undefined {
      const raw = document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith('authtoken='))?.slice(10)
      if (!raw || raw.length > 32_768) return undefined
      try {
        const token = decodeURIComponent(raw).replace(/^Bearer=/, '')
        return jwtPattern.test(token) ? token : undefined
      } catch (error) {
        if (error instanceof URIError) return undefined
        throw error
      }
    }

    function claims(token: string): Record<string, unknown> | undefined {
      const payload = token.split('.')[1]
      if (!payload || !jwtPattern.test(token)) return undefined
      try {
        const data = record(JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))))
        if (typeof data?.exp === 'number' && data.exp * 1000 > Date.now()) return data
      } catch (error) {
        if (!(error instanceof SyntaxError || error instanceof DOMException)) throw error
      }
    }

    async function json(response: Response): Promise<Record<string, unknown>> {
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 401) throw signedOut
        throw new Error('Teams rejected the account read')
      }
      const reader = response.body?.getReader()
      if (!reader) throw new Error('Missing Teams response')
      const decoder = new TextDecoder()
      let bytes = 0
      let raw = ''
      try {
        for (;;) {
          const part = await reader.read()
          if (part.done) break
          bytes += part.value.byteLength
          if (bytes > maxBytes) throw new Error('Teams response exceeded the read limit')
          raw += decoder.decode(part.value, { stream: true })
        }
      } finally {
        await reader.cancel()
        reader.releaseLock()
      }
      const value = record(JSON.parse(raw + decoder.decode()))
      if (!value) throw new Error('Invalid Teams response')
      return value
    }

    function plain(value: unknown, messageType?: unknown): string {
      if (typeof value !== 'string') return ''
      let text = value.slice(0, 32_768)
      if (messageType === 'RichText/Html') {
        const entities: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
        text = text.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
          .replace(/<(?:br|\/p|\/div|\/li|\/tr)\b[^>]*>/gi, ' ')
          .replace(/<\/?[a-z][a-z0-9:-]*(?:[^<>"']|"[^"]*"|'[^']*')*>/gi, '')
          .replace(/&(amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[a-f0-9]{1,6});/gi, (entity, code: string) => {
            if (!code.startsWith('#')) return entities[code.toLowerCase()] ?? entity
            const point = code[1]?.toLowerCase() === 'x' ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10)
            return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity
          })
      }
      return text.replace(/\bhttps?:\/\/[^\s<>]+/gi, '').replace(/\s+/g, ' ').trim().slice(0, 4_000)
    }

    const bearer = bearerCookie()
    if (!bearer) return { actor: null }
    const sourceClaims = claims(bearer)
    const tenant = sourceClaims?.tid
    const owner = sourceClaims?.oid
    if (typeof tenant !== 'string' || !idPattern.test(tenant) || typeof owner !== 'string' || !idPattern.test(owner)) return { actor: null }
    const tenantId = tenant.toLowerCase()
    function sameSession(): boolean {
      const activeTenant = new URL(location.href).searchParams.get('tenantId')
      return (!activeTenant || activeTenant.toLowerCase() === tenantId) && bearerCookie() === bearer
    }
    if (!sameSession()) return { actor: null }

    try {
      // The same authorization service used by the Web client verifies the current Spaces grant.
      const exchange = await json(await fetch(authz, {
        method: 'POST', body: '{}', credentials: 'omit', redirect: 'error', cache: 'no-store', signal,
        headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      }))
      const skype = record(exchange.tokens)?.skypeToken
      const identity = typeof skype === 'string' ? claims(skype)?.skypeid : undefined
      if (typeof skype !== 'string' || typeof identity !== 'string' || !/^(?:8:)?orgid:/i.test(identity)
        || identity.replace(/^(?:8:)?orgid:/i, '').toLowerCase() !== owner.toLowerCase()) {
        throw new Error('Teams authorization did not verify the same actor')
      }
      if (!sameSession()) throw signedOut
      const actor = `${tenantId}:${owner.toLowerCase()}`
      if (!collect) return { actor, items: [] }
      const discovery = record(exchange.regionGtms)?.chatServiceAfd
      const endpoint = typeof discovery === 'string' ? URL.parse(discovery) : null
      if (!endpoint || ![origin, 'https://teams.microsoft.com'].includes(endpoint.origin) || endpoint.username || endpoint.password
        || endpoint.search || endpoint.hash || !/^\/api\/chatsvc\/[a-z0-9-]{2,32}\/?$/.test(endpoint.pathname)) {
        throw new Error('Invalid Teams chat service discovery')
      }
      const base = `${origin}${endpoint.pathname.replace(/\/$/, '')}/v1/users/ME/conversations`
      const headers = { authorization: `Bearer ${bearer}`, authentication: `skypetoken=${skype}`, accept: 'application/json' }
      function get(path: string): Promise<Response> {
        return fetch(base + path, { method: 'GET', headers, credentials: 'omit', redirect: 'error', cache: 'no-store', signal })
      }
      const query = new URLSearchParams({ view: 'msnp24Equivalent|supportsMessageProperties', pageSize: String(limit), startTime: '1' })
      const list = await json(await get(`/48%3Athreads/messages?${query}`))
      if (!Array.isArray(list.messages)) throw new Error('Invalid Teams followed threads')
      const items = new Map<string, ParsedFeedItem>()
      for (const value of list.messages.slice(0, limit)) {
        const thread = record(value)
        const channel = thread?.clumpId
        const reference = thread?.secondaryReferenceId
        if (thread?.conversationid !== '48:threads' || typeof channel !== 'string' || !channelPattern.test(channel)
          || typeof reference !== 'string' || !reference.startsWith(`T_${channel}_P_`) || !reference.endsWith('_Threads')) continue
        const messageId = reference.slice(`T_${channel}_P_`.length, -'_Threads'.length)
        if (!messagePattern.test(messageId)) continue
        const key = `${channel}:${messageId}`
        if (items.has(key)) continue
        const message = await get(`/${encodeURIComponent(channel)}/messages/${messageId}`)
        if (message.status === 403 || message.status === 404) {
          await message.body?.cancel()
          continue
        }
        const data = await json(message)
        if (data.id !== messageId || data.conversationid !== channel) throw new Error('Invalid Teams followed thread identity')
        const text = plain(data.content, data.messagetype)
        if (!text) continue
        const title = plain(record(data.properties)?.subject) || text
        const date = thread.originalarrivaltime ?? data.originalarrivaltime
        const publishedAt = typeof date === 'string' && Number.isFinite(Date.parse(date)) ? date : undefined
        const url = `${origin}/l/message/${encodeURIComponent(channel)}/${messageId}?tenantId=${tenantId}`
        items.set(key, { id: key, title: title.slice(0, 250), url, ...(publishedAt && { publishedAt }), content: { format: 'text', text } })
      }
      if (!sameSession()) throw signedOut
      return { actor, items: [...items.values()] }
    } catch (error) {
      if (error === signedOut) return { actor: null }
      throw error
    }
  }, { origin: TEAMS, authz: AUTHZ, collect, limit: LIMIT, maxBytes: MAX_RESPONSE_BYTES, timeout: DEADLINE_MS })
}

/** Current organization's followed channel threads, using the saved Teams web sign-in. */
export const teamsThreadFeeds: readonly OpenCliFeedDescriptor[] = [defineFeedSource('Microsoft Teams频道公告', TEAMS, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: CLIENT,
    authPage: { url: CLIENT, verifyActor: async page => (await teamsThreads(page, false)).actor },
    async read({ page }) {
      if (!page) throw new FeedAuthRequiredError()
      const snapshot = await teamsThreads(page, true)
      if (!snapshot.actor) throw new FeedAuthRequiredError()
      return snapshot.items
    },
  },
}, { loginUrl: CLIENT })]
