/** WhatsApp Channels reads in the source's isolated linked-device browser session. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { readBundledWhatsAppSdk } from '../../feed-whatsapp-sdk.ts'

const WEB = 'https://web.whatsapp.com'
const INVITE = '(?:https://(?:www\\.)?whatsapp\\.com/channel/)?([A-Za-z0-9]{16,32})/?'
const INVITE_CODE = new RegExp(`^${INVITE}$`)
const LIMIT = 25

interface Wid {
  _serialized: string
}

interface NewsletterUpdate {
  id: { id: string; remote: Wid | string }
  t: number
  type: string
  body?: string
  caption?: string
  isNotification?: boolean
  serverId?: number
}

interface DirectoryNewsletter {
  id?: Wid
  name?: string
  newsletterMetadata?: { inviteCode?: string; description?: string }
}

interface NewsletterMetadata {
  idJid: string
  newsletterInviteLinkMetadataMixin?: { inviteCode?: string }
  newsletterNameMetadataMixin?: { nameElementValue?: string }
  newsletterDescriptionMetadataMixin?: { descriptionQueryDescriptionResponseMixin?: { elementValue?: string } }
  newsletterMembershipMetadataMixin?: { membershipType?: string }
}

interface WhatsAppModules {
  WAWebL10N: { getRegion(): string }
  WAWebNewsletterDirectorySearchAction: {
    fetchNewsletterDirectories(input: {
      searchText: ''
      countryCodes: string[]
      skipSubscribedNewsletters: false
      view: 'POPULAR'
      categories: []
      cursorToken: ''
    }): Promise<{ newsletters?: (DirectoryNewsletter | undefined)[] } | undefined>
  }
  WAWebNewsletterRoleIdentifier: { getRoleByIdentifier(inviteCode: string): string | undefined }
  WAWebNewsletterMetadataQueryJob: {
    queryNewsletterMetadataByInviteCode(code: string, role?: string): Promise<NewsletterMetadata | undefined>
    queryAllNewslettersMetadata(): Promise<{
      newsletters?: (NewsletterMetadata | undefined)[]
      deletedNewsletters?: { id: { jid: string }[] }
    } | undefined>
  }
  WAWebNewsletterValidationUtils: { toNewsletterJidOrThrow(jid: string): string }
  WAWebNewsletterGetMessagesJob: {
    getNewsletterMessages(jid: string, count: number, cursor?: { before: number }): Promise<{ msgs?: unknown[] } | undefined>
  }
  WAWebMsgModelFromData: { msgModelFromMsgData(value: unknown): Partial<NewsletterUpdate> }
}

interface WhatsAppWebWindow extends Window {
  require?<K extends keyof WhatsAppModules>(module: K): WhatsAppModules[K]
  WPP?: {
    isFullReady: boolean
    conn: { isAuthenticated(): boolean; getMyUserId(): Wid | undefined }
  }
}

type ChannelRow = {
  id: string
  title: string
  url?: string
  publishedAt?: string
  summary?: string
  content?: { text: string; format: 'text'; truncated?: true }
}

type ReadResult = { status: 'ok'; rows: ChannelRow[] } | { status: 'actor'; actor: string } | { status: 'auth-required' } | { status: 'unavailable' }
type ReadMode = 'following' | 'followedUpdates' | 'popular' | 'updates'

// This function runs in the provider's document through the Desktop feed browser bridge.
async function readChannelPage(expectedOrigin: string, mode: 'actor' | ReadMode, limit: number, invite?: string): Promise<ReadResult> {
  const scope: WhatsAppWebWindow = window
  const readyBy = Date.now() + 8_000
  while (location.origin === expectedOrigin && !scope.WPP?.isFullReady && Date.now() < readyBy) {
    if (document.querySelector('div[data-ref] canvas')) return { status: 'auth-required' }
    await new Promise(resolve => setTimeout(resolve, 150))
  }
  const sdk = scope.WPP
  if (location.origin !== expectedOrigin || !sdk?.isFullReady || !scope.require) return { status: 'unavailable' }
  const requireModule = scope.require.bind(scope)
  const before = sdk.conn.isAuthenticated() ? sdk.conn.getMyUserId()?._serialized : undefined
  if (!before) return { status: 'auth-required' }
  if (!/^[1-9]\d{4,23}@(c\.us|lid)$/.test(before)) return { status: 'unavailable' }
  const sameActor = () => sdk.conn.isAuthenticated() && sdk.conn.getMyUserId()?._serialized === before
  const samePage = () => location.origin === expectedOrigin && scope.WPP === sdk
  if (mode === 'actor') {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(before))
    const actor = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
    if (!sdk.conn.isAuthenticated() || sdk.conn.getMyUserId()?._serialized !== before) return { status: 'auth-required' }
    return location.origin === expectedOrigin && scope.WPP === sdk ? { status: 'actor', actor } : { status: 'unavailable' }
  }

  const rows = new Map<string, ChannelRow>()
  const channelPattern = /^[1-9]\d{7,23}@newsletter$/
  const link = (code: string) => `https://www.whatsapp.com/channel/${code}`
  const addChannel = (id: string | undefined, name: string | undefined, code: string | undefined, description: string | undefined) => {
    const title = typeof name === 'string' ? name.trim().slice(0, 512) : ''
    if (!id || !channelPattern.test(id) || !title || rows.has(id)) return
    rows.set(id, { id, title, ...(code && /^[A-Za-z0-9]{16,32}$/.test(code) && { url: link(code) }),
      ...(typeof description === 'string' && description.trim() && { summary: description.trim().slice(0, 512) }) })
  }
  const readUpdates = async (jid: string, name: string, count: number, url?: string, pageBack = false): Promise<ChannelRow[]> => {
    if (requireModule('WAWebNewsletterValidationUtils').toNewsletterJidOrThrow(jid) !== jid) {
      throw new Error('WhatsApp returned a mismatched channel identifier')
    }
    const job = requireModule('WAWebNewsletterGetMessagesJob')
    const messageModel = requireModule('WAWebMsgModelFromData')
    const readPage = async (cursor?: { before: number }) => {
      const page = cursor ? await job.getNewsletterMessages(jid, count, cursor) : await job.getNewsletterMessages(jid, count)
      if (!Array.isArray(page?.msgs) || page.msgs.length > count) throw new Error('WhatsApp channel history is invalid')
      return page.msgs.map(value => messageModel.msgModelFromMsgData(value))
    }
    const isVisible = (message: Partial<NewsletterUpdate>): message is NewsletterUpdate => {
      const identifier = message.id?.remote
      const remote = typeof identifier === 'string' ? identifier : identifier?._serialized
      return remote === jid && typeof message.id?.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(message.id.id) && !message.isNotification
        && ['chat', 'image', 'video', 'audio', 'ptt', 'document', 'sticker', 'poll_creation', 'gif'].includes(message.type ?? '')
        && typeof message.t === 'number' && Number.isSafeInteger(message.t) && message.t > 0 && message.t < 10_000_000_000
    }
    const unique = new Map<string, ChannelRow>()
    let cursor: { before: number } | undefined
    for (let index = 0; ; index++) {
      const messages = await readPage(cursor)
      for (const message of messages.filter(isVisible).sort((a, b) => b.t - a.t)) {
        const id = `${jid}:${message.id.id}`
        if (unique.has(id)) continue
        const value = message.type === 'chat' ? message.body : message.caption
        const body = typeof value === 'string' ? value.trim() : ''
        const content = body ? { text: body.slice(0, 8_192), format: 'text' as const, ...(body.length > 8_192 && { truncated: true as const }) } : undefined
        unique.set(id, { id, title: (body.split('\n', 1)[0] || name.trim()).slice(0, 512), ...(url && { url }),
          publishedAt: new Date(message.t * 1000).toISOString(), ...(content && { content }) })
        if (unique.size === count) break
      }
      if (!pageBack || !sameActor() || !samePage() || unique.size === count || messages.length < count
        || (mode !== 'followedUpdates' && index > 0)) break
      const earliest = Math.min(...messages.flatMap((message) => {
        const identifier = message.id?.remote
        const remote = typeof identifier === 'string' ? identifier : identifier?._serialized
        return remote === jid && typeof message.serverId === 'number' && Number.isSafeInteger(message.serverId) && message.serverId > 0
          ? [message.serverId] : []
      }))
      if (!Number.isSafeInteger(earliest) || (cursor && earliest >= cursor.before)) {
        if (mode === 'followedUpdates') throw new Error('WhatsApp channel history cursor is unavailable')
        break
      }
      cursor = { before: earliest }
    }
    return [...unique.values()]
  }
  if (mode === 'following' || mode === 'followedUpdates') {
    const roster = async () => {
      const result = await requireModule('WAWebNewsletterMetadataQueryJob').queryAllNewslettersMetadata()
      if (!Array.isArray(result?.newsletters)) throw new Error('WhatsApp channel roster is unavailable')
      const deleted = new Set(result.deletedNewsletters?.id.map(entry => entry.jid))
      return result.newsletters.filter((item): item is NewsletterMetadata => {
        const membership = item?.newsletterMembershipMetadataMixin?.membershipType
        if (item && deleted.has(item.idJid) || membership === 'guest') return false
        if (!item || !membership || !['subscriber', 'admin', 'owner'].includes(membership) || !channelPattern.test(item.idJid)) {
          throw new Error('WhatsApp channel membership is unavailable')
        }
        return true
      })
    }
    const following = await roster()
    if (mode === 'following') {
      for (const item of following) {
        addChannel(item.idJid, item.newsletterNameMetadataMixin?.nameElementValue, item.newsletterInviteLinkMetadataMixin?.inviteCode,
          item.newsletterDescriptionMetadataMixin?.descriptionQueryDescriptionResponseMixin?.elementValue)
        if (rows.size === limit) break
      }
      if (following.length && !rows.size) return { status: 'unavailable' }
    } else {
      const channels = new Set<string>()
      let updates: ChannelRow[] = []
      for (const item of following) {
        if (!sameActor()) return { status: 'auth-required' }
        if (!samePage()) return { status: 'unavailable' }
        if (channels.has(item.idJid)) continue
        channels.add(item.idJid)
        const label = item.newsletterNameMetadataMixin?.nameElementValue
        const name = typeof label === 'string' && label.trim() ? label.trim().slice(0, 512) : item.idJid
        const code = item.newsletterInviteLinkMetadataMixin?.inviteCode
        const url = typeof code === 'string' && /^[A-Za-z0-9]{16,32}$/.test(code) ? link(code) : undefined
        const channelUpdates = await readUpdates(item.idJid, name, limit, url, true)
        updates.push(...channelUpdates.map(update => ({ ...update, summary: name })))
        updates.sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '') || a.id.localeCompare(b.id))
        updates = updates.slice(0, limit)
      }
      if (!sameActor()) return { status: 'auth-required' }
      if (!samePage()) return { status: 'unavailable' }
      const current = new Set((await roster()).map(item => item.idJid))
      if (current.size !== channels.size || [...current].some(id => !channels.has(id))) return { status: 'unavailable' }
      for (const row of updates) rows.set(row.id, row)
    }
  } else if (mode === 'popular') {
    const region = scope.require('WAWebL10N').getRegion()
    if (!/^[A-Z]{2}$/.test(region)) return { status: 'unavailable' }
    const result = await scope.require('WAWebNewsletterDirectorySearchAction').fetchNewsletterDirectories({
      searchText: '', countryCodes: [region], skipSubscribedNewsletters: false, view: 'POPULAR', categories: [], cursorToken: '',
    })
    if (!Array.isArray(result?.newsletters)) return { status: 'unavailable' }
    for (const item of result.newsletters.slice(0, 100)) {
      addChannel(item?.id?._serialized, item?.name, item?.newsletterMetadata?.inviteCode, item?.newsletterMetadata?.description)
      if (rows.size === limit) break
    }
    if (result.newsletters.length && !rows.size) return { status: 'unavailable' }
  } else {
    if (!invite) return { status: 'unavailable' }
    const role = scope.require('WAWebNewsletterRoleIdentifier').getRoleByIdentifier(invite)
    const metadata = await scope.require('WAWebNewsletterMetadataQueryJob').queryNewsletterMetadataByInviteCode(invite, role)
    const jid = metadata?.idJid
    const name = metadata?.newsletterNameMetadataMixin?.nameElementValue
    if (!jid || !channelPattern.test(jid) || typeof name !== 'string' || !name.trim()
      || metadata.newsletterInviteLinkMetadataMixin?.inviteCode !== invite) return { status: 'unavailable' }
    if (!sameActor()) return { status: 'auth-required' }
    if (!samePage()) return { status: 'unavailable' }
    for (const row of await readUpdates(jid, name, limit, link(invite), true)) rows.set(row.id, row)
  }
  if (!sameActor()) return { status: 'auth-required' }
  if (!samePage()) return { status: 'unavailable' }
  return { status: 'ok', rows: [...rows.values()] }
}

function isReadResult(value: unknown): value is ReadResult {
  if (!value || typeof value !== 'object' || !('status' in value)) return false
  if (value.status === 'auth-required' || value.status === 'unavailable') return true
  if (value.status === 'actor') return 'actor' in value && typeof value.actor === 'string'
  if (value.status !== 'ok' || !('rows' in value) || !Array.isArray(value.rows)) return false
  return value.rows.every((row: unknown) => {
    if (!row || typeof row !== 'object' || !('id' in row) || typeof row.id !== 'string'
      || !('title' in row) || typeof row.title !== 'string') return false
    for (const key of ['url', 'publishedAt', 'summary']) {
      if (key in row && Reflect.get(row, key) !== undefined && typeof Reflect.get(row, key) !== 'string') return false
    }
    if (!('content' in row) || row.content === undefined) return true
    const content = row.content
    return content !== null && typeof content === 'object' && 'text' in content && typeof content.text === 'string'
      && 'format' in content && content.format === 'text'
      && (!('truncated' in content) || content.truncated === undefined || content.truncated === true)
  })
}

async function prepareSdk(page: Pick<IPage, 'evaluate'>, loadSdk: () => Promise<string>): Promise<void> {
  if (!await page.evaluate(origin => location.origin === origin, WEB)) throw new Error('WhatsApp Web is unavailable')
  const sdk = await loadSdk()
  await page.evaluate(`if (location.origin === ${JSON.stringify(WEB)} && !globalThis.WPP) {\n${sdk}\n}`)
}

function read(mode: ReadMode, loadSdk: () => Promise<string>, authPage: NonNullable<FeedCommand['authPage']>): FeedCommand {
  return {
    driver: 'local', browser: true, authentication: 'required', origin: WEB, authPage, args: { limit: LIMIT },
    parameters: [{ name: 'limit' }, ...(mode === 'updates' ? [{ name: 'channel', required: true }] : mode === 'following' ? [{ name: 'view' }] : [])],
    ...(mode === 'updates' && { input: { kind: 'community' as const, argument: 'channel', pattern: INVITE } }),
    ...(mode === 'following' && { inputChoices: { argument: 'view', values: ['followedUpdates', 'followedChannels'] as const } }),
    async read({ page, args }) {
      if (!page) throw new Error('WhatsApp Web is unavailable')
      const resource = mode === 'updates' && typeof args.channel === 'string' ? INVITE_CODE.exec(args.channel) : undefined
      const invite = resource && resource[0] === args.channel ? resource[1] : undefined
      if (mode === 'updates' && !invite) throw new Error('Invalid WhatsApp Channel invite')
      await prepareSdk(page, loadSdk)
      const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(args.limit, LIMIT)) : LIMIT
      const view = mode === 'following' && args.view !== 'followedChannels' ? 'followedUpdates' : mode
      const result: unknown = await page.evaluate(readChannelPage, WEB, view, limit, invite)
      if (isReadResult(result) && result.status === 'auth-required') throw new FeedAuthRequiredError()
      if (!isReadResult(result) || result.status !== 'ok') throw new Error('WhatsApp Channels are unavailable')
      return result.rows
    },
  }
}

/**
 * Construct the linked-device descriptor for an authorized WA-JS installation.
 * @param loadSdk - Read the pinned WA-JS browser bundle from the installed application.
 * @returns WhatsApp followed channels and updates, Popular directory, and selected channel update commands.
 */
export function whatsappChannelFeeds(loadSdk: () => Promise<string>): OpenCliFeedDescriptor {
  const authPage: NonNullable<FeedCommand['authPage']> = {
    url: WEB,
    async verifyActor(page) {
      await prepareSdk(page, loadSdk)
      const result: unknown = await page.evaluate(readChannelPage, WEB, 'actor', 0)
      if (isReadResult(result) && result.status === 'auth-required') return null
      if (!isReadResult(result) || result.status !== 'actor') throw new Error('WhatsApp actor is unavailable')
      return result.actor
    },
  }
  return defineFeedSource('WhatsApp Channels', WEB, { F2: read('following', loadSdk, authPage), F4: read('popular', loadSdk, authPage),
    F5: read('updates', loadSdk, authPage) }, { loginUrl: WEB })
}

/** WhatsApp readers available to a provider-authorized Desktop distribution. */
export const wave4D13WhatsAppFeeds: readonly OpenCliFeedDescriptor[] = [whatsappChannelFeeds(readBundledWhatsAppSdk)]
