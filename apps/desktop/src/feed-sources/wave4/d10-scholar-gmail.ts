/** Collect authenticated publisher alert mail from one saved Gmail browser session. */
import type { IPage } from '@jackwener/opencli/types'
import { decodeGmailOriginal } from '@moonweaveai/cantilune-feed-collector/collection'
import { FeedAuthRequiredError, FeedUnavailableError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://mail.google.com'
const ACCOUNT_PATH = '/mail/u/0'
const HOME = `${ORIGIN}${ACCOUNT_PATH}/?hl=en#inbox`
const BATCH_PATH = '/sync/u/0/i/bv'
const MAX_ORIGINALS = 20

type Session = { actor: string; key: string | undefined }
type Candidate = { id: string; legacy: string; publishedAt: string; sender: string }
type Alert = Candidate & { title: string; content: string }

function array(value: unknown): value is unknown[] { return Array.isArray(value) }

async function session(page: Pick<IPage, 'evaluate'>, includeKey = false): Promise<Session | null> {
  return page.evaluate(({ origin, path, includeKey }) => {
    if (location.origin === 'https://accounts.google.com') return null
    if (location.origin !== origin || (location.pathname !== path && location.pathname !== path + '/')) {
      throw new Error('Gmail opened a different mailbox')
    }
    const globals: unknown = Reflect.get(globalThis, 'GLOBALS')
    const actor: unknown = Array.isArray(globals) ? globals[10] : undefined
    const key: unknown = Array.isArray(globals) ? globals[9] : undefined
    if (typeof actor !== 'string' || actor.length > 254 || !/^[^\s<>@]+@[^\s<>@]+\.[a-z]{2,}$/i.test(actor)
      || typeof key !== 'string' || !/^[a-z0-9]{8,64}$/i.test(key)) throw new Error('Gmail account identity is unavailable')
    return { actor: actor.toLowerCase(), key: includeKey ? key : undefined }
  }, { origin: ORIGIN, path: ACCOUNT_PATH, includeKey })
}

const authPage: FeedPageActor = { url: HOME, verifyActor: async page => (await session(page))?.actor ?? null }

/** Build a fixed-publisher delivered-alert reader using the normal Gmail browser login.
 * @param spec - Exact publisher mailbox or official sender domain, with optional native message and recipient requirements.
 * @returns A read-only command retaining only authenticated delivered messages from that publisher.
 */
export function publisherGmailCommand(spec: ({ readonly sender: string; readonly senderDomain?: never }
  | { readonly sender?: never; readonly senderDomain: string }) & {
    readonly label: string
    readonly subject?: RegExp
    readonly body?: RegExp
    readonly requireNonempty?: true
    readonly mailboxInput?: false
    readonly accept?: NonNullable<Parameters<typeof decodeGmailOriginal>[4]>
    readonly requireDirectRecipient?: true
  }): FeedCommand {
  const QUERY = spec.sender ? `from:${spec.sender}` : `from:(@${spec.senderDomain})`
  const SEARCH_HASH = `#search/${encodeURIComponent(QUERY)}`
  const SEARCH = `${ORIGIN}${ACCOUNT_PATH}/?hl=en${SEARCH_HASH}`

  function batch(entry: unknown): readonly unknown[] | undefined {
    if (!entry || typeof entry !== 'object') return undefined
    const fields: Record<string, unknown> = Object.fromEntries(Object.entries(entry))
    const url = typeof fields.url === 'string' ? URL.parse(fields.url) : null
    if (url?.origin !== ORIGIN || url.pathname !== BATCH_PATH || fields.method !== 'POST' || fields.captureComplete !== true
      || fields.requestBodyTruncated !== false || typeof fields.requestBodyPreview !== 'string') return undefined
    const request: unknown = JSON.parse(fields.requestBodyPreview)
    if (!array(request) || !array(request[0]) || request[0][3] !== QUERY) return undefined
    if (fields.responseStatus === 401) throw new FeedAuthRequiredError()
    if (fields.responseStatus !== 200 || fields.responseBodyTruncated !== false || typeof fields.responsePreview !== 'string') {
      throw new FeedUnavailableError(`Gmail did not return the complete ${spec.label} alert search page`)
    }
    const data: unknown = JSON.parse(fields.responsePreview.replace(/^\)\]\}'\s*/, ''))
    if (!array(data) || data.length !== 19 || (data[2] != null && !array(data[2]))) {
      throw new FeedUnavailableError(`Gmail returned an unrecognized ${spec.label} alert search page`)
    }
    return data[2] ?? []
  }

  function candidates(threads: readonly unknown[]): Candidate[] {
    const messages = new Map<string, Candidate>()
    for (const thread of threads) {
      const rows: unknown = array(thread) && array(thread[0]) ? thread[0][4] : undefined
      if (!array(rows) || rows.length === 0) throw new FeedUnavailableError(`Gmail returned an incomplete ${spec.label} alert search page`)
      for (const row of rows) {
        if (!array(row)) throw new FeedUnavailableError(`Gmail returned an incomplete ${spec.label} alert message`)
        const address: unknown = array(row[1]) ? row[1][1] : undefined
        if (typeof address !== 'string') continue
        const sender = address.toLowerCase()
        if (spec.sender ? sender !== spec.sender : !/^[^\s<>@]+@[^\s<>@]+$/.test(sender) || sender.split('@')[1] !== spec.senderDomain) continue
        const raw: unknown = row[0]
        const id = typeof raw === 'string' ? /^#?(msg-f:(\d{1,20}))$/.exec(raw) : null
        const nativeId = id?.[1]
        const decimal = id?.[2]
        const legacy = typeof row[55] === 'string' && /^[0-9a-f]{1,16}$/i.test(row[55])
          ? row[55].toLowerCase() : decimal && BigInt(decimal).toString(16)
        const millis = typeof row[6] === 'string' || typeof row[6] === 'number' ? Number(row[6]) : NaN
        if (!nativeId || !legacy || !Number.isSafeInteger(millis) || millis <= 0 || millis > 8_640_000_000_000_000) {
          throw new FeedUnavailableError(`Gmail returned an incomplete ${spec.label} alert message identity`)
        }
        messages.set(nativeId, { id: nativeId, legacy, publishedAt: new Date(millis).toISOString(), sender })
      }
    }
    return [...messages.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
  }

  const read: LocalFeedReader = async ({ page, args, sessionFetch }) => {
    if (!page || !sessionFetch) throw new FeedUnavailableError('Gmail browser collection is unavailable')
    const browser = page
    const original = await session(browser, true)
    if (!original?.key) throw new FeedAuthRequiredError()
    const { actor, key } = original
    async function verify() {
      const current = await session(browser, true)
      if (current?.actor !== actor || current.key !== key) throw new FeedAuthRequiredError()
    }
    const capture = page.readNetworkCapture?.bind(page)
    if (!capture || !await page.startNetworkCapture?.(BATCH_PATH)) throw new FeedUnavailableError('Gmail search capture is unavailable')
    await capture()
    await page.goto(SEARCH)
    let threads: readonly unknown[] | undefined
    // The browser worker owns the operation deadline and closes this capture on completion or cancellation.
    while (threads === undefined) {
      for (const entry of await capture({ retainIncomplete: true })) {
        threads = batch(entry)
        if (threads !== undefined) break
      }
      if (threads === undefined) {
        await verify()
        await page.wait(0.25)
      }
    }
    await verify()
    if (!await page.evaluate(query => location.hash.startsWith('#search/')
      && decodeURIComponent(location.hash.slice('#search/'.length)).replace(/\+/g, ' ') === query
      && document.querySelector<HTMLInputElement>('input[name="q"]')?.value === query, QUERY)) {
      throw new FeedUnavailableError(`Gmail did not show the selected ${spec.label} alert search`)
    }

    const limit = Math.min(typeof args.limit === 'number' ? args.limit : MAX_ORIGINALS, MAX_ORIGINALS)
    const alerts: Alert[] = []
    for (const candidate of candidates(threads).slice(0, MAX_ORIGINALS)) {
      await verify()
      const url = new URL(ACCOUNT_PATH, ORIGIN)
      url.search = new URLSearchParams({ ik: key, view: 'om', permmsgid: candidate.id, hl: 'en' }).toString()
      const response = await sessionFetch(url)
      if (response.status === 401) throw new FeedAuthRequiredError()
      if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) {
        throw new FeedUnavailableError(`Gmail could not supply the selected ${spec.label} alert message`)
      }
      const alert = await decodeGmailOriginal(await response.text(), new URL(ACCOUNT_PATH, ORIGIN),
        candidate.legacy, candidate.sender, message => (!spec.requireDirectRecipient || message.recipients.includes(actor))
          && (!spec.accept || spec.accept(message)))
      if (alert && (!spec.subject || spec.subject.test(alert.title)) && (!spec.body || spec.body.test(alert.content))) {
        alerts.push({ ...candidate, ...alert })
      }
      if (alerts.length >= limit) break
    }
    await verify()
    if (spec.requireNonempty && !alerts.length) throw new FeedUnavailableError(`${spec.label} returned no authenticated delivered alerts`)
    return alerts.map(({ id, title, publishedAt, content }) => ({ id, title, publishedAt, content }))
  }

  return {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: HOME, authPage,
    ...(spec.mailboxInput === false ? {} : { input: { kind: 'account' as const, argument: 'mailbox', pattern: 'gmail' } }),
    networkOrigins: [ORIGIN], maxRequests: MAX_ORIGINALS,
    parameters: [...(spec.mailboxInput === false ? [] : [{ name: 'mailbox', required: true }]), { name: 'limit' }], read,
  }
}

/** Fixed Gmail browser command for the Scholar F2 alert delivery channel. */
export const scholarGmailCommand = publisherGmailCommand({ sender: 'scholaralerts-noreply@google.com', label: 'Google Scholar' })
