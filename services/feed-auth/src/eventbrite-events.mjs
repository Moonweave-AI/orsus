/** Eventbrite organizer reads under the connected user’s App Partner OAuth grant. */
import { invalidWorkspaceResponse, workspaceItem, workspaceRequest, workspaceRows, workspaceUrl } from './workspace-request.mjs'

const API = 'https://www.eventbriteapi.com/v3'
const ID = /^[1-9]\d{0,19}$/
const PUBLISHED = ['live', 'started', 'ended', 'completed']
const PAGE_SIZE = 30
const PAGE_LIMIT = 2

/** Identify the user who granted the Eventbrite account connection.
 * @param token - Connected account grant.
 * @param fetcher - Redirect-blocking broker transport.
 * @returns Stable Eventbrite account ID and display name.
 */
export async function eventbriteProfile(token, fetcher) {
  const get = workspaceRequest(token, fetcher)
  const profile = await get(new URL(API + '/users/me/'))
  if (typeof profile?.id !== 'string' || !ID.test(profile.id)) throw invalidWorkspaceResponse()
  const name = typeof profile.name === 'string' && profile.name.trim() || profile.id
  return { id: profile.id, name: name.slice(0, 128) }
}

/**
 * Parse the organization and organizer IDs required by the Eventbrite F5 reader.
 * @param {string} flow - Requested Eventbrite flow.
 * @param {string | undefined} resource - Organization ID and organizer ID separated by a slash.
 * @returns {{organization: string, organizer: string} | undefined} Validated selector.
 */
export function eventbriteSelector(flow, resource) {
  const match = /^([1-9]\d{0,19})\/([1-9]\d{0,19})$/.exec(resource ?? '')
  return flow === 'F5' && match?.[0] === resource ? { organization: match[1], organizer: match[2] } : undefined
}

async function* pages(get, path, key, params = {}) {
  let continuation
  const seen = new Set()
  for (let page = 0; page < PAGE_LIMIT; page++) {
    const result = await get(workspaceUrl(`${API}${path}`, {
      ...params, page_size: String(PAGE_SIZE), ...(continuation && { continuation }),
    }))
    if (typeof result?.pagination?.has_more_items !== 'boolean') throw invalidWorkspaceResponse()
    yield workspaceRows(result[key], key === 'organizations' ? 100 : PAGE_SIZE)
    if (!result.pagination.has_more_items) return
    continuation = result.pagination.continuation
    if (typeof continuation !== 'string' || !continuation || continuation.length > 2048 || seen.has(continuation)) throw invalidWorkspaceResponse()
    seen.add(continuation)
  }
}

function eventLink(value, id) {
  if (typeof value !== 'string' || value.length > 2048) return undefined
  const url = URL.parse(value)
  if (!url || url.origin !== 'https://www.eventbrite.com' || url.username || url.password
    || !new RegExp(`^/e/(?:[a-z0-9-]+-tickets-)?${id}/?$`, 'i').test(url.pathname)) return undefined
  url.search = ''
  url.hash = ''
  return url.href
}

function eventItem(event, selection) {
  if (event?.organizer_id !== selection.organizer || (event.organization_id !== undefined && event.organization_id !== selection.organization)
    || event.listed !== true || event.invite_only === true || event.password || !PUBLISHED.includes(event.status)) return undefined
  if (typeof event.id !== 'string' || !ID.test(event.id)) throw invalidWorkspaceResponse()
  const published = Date.parse(event.published)
  const changed = Date.parse(event.changed)
  if (!Number.isFinite(published)) throw invalidWorkspaceResponse()
  const time = Number.isFinite(changed) && changed >= published ? event.changed : event.published
  const summary = typeof event.summary === 'string' ? event.summary.trim().slice(0, 4096) : undefined
  const item = workspaceItem(event.id, event.name?.text, eventLink(event.url, event.id), time)
  return { ...item, ...(summary && { summary }) }
}

async function requireOrganization(get, organization) {
  for await (const rows of pages(get, '/users/me/organizations/', 'organizations')) {
    if (rows.some(row => row?.id === organization)) return
  }
  throw new Response(null, { status: 403 })
}

/**
 * Read published, publicly listed events of one organizer in an entitled organization.
 * @param {NonNullable<ReturnType<typeof eventbriteSelector>>} selection - Selected organization and organizer.
 * @param {string} token - Connected Eventbrite user OAuth token.
 * @param {typeof fetch} [fetcher] - Fixed-origin broker transport.
 * @returns {Promise<object[]>} Bounded distinct events ordered by publisher update time.
 */
export async function readEventbriteEvents(selection, token, fetcher = fetch) {
  const get = workspaceRequest(token, (url, init) => fetcher(url, { ...init, redirect: 'error' }))
  await requireOrganization(get, selection.organization)

  const items = new Map()
  for await (const rows of pages(get, `/organizations/${selection.organization}/events/`, 'events', {
    organizer_filter: selection.organizer, status: PUBLISHED.join(','),
  })) {
    for (const row of rows) {
      const item = eventItem(row, selection)
      if (item && (!items.has(item.id) || Date.parse(item.publishedAt) > Date.parse(items.get(item.id).publishedAt))) items.set(item.id, item)
    }
  }
  return [...items.values()].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)).slice(0, PAGE_SIZE)
}

/** Read the full HTML description of one retained and still-published Eventbrite event.
 * @param {NonNullable<ReturnType<typeof eventbriteSelector>>} selection - Original organization and organizer.
 * @param {string} id - Retained native event ID.
 * @param {string} token - Connected Eventbrite user OAuth token.
 * @param {typeof fetch} fetcher - Redirect-blocking broker transport.
 * @returns {Promise<object[]>} One verified event with its bounded native description.
 */
export async function readEventbriteDetail(selection, id, token, fetcher) {
  if (!ID.test(id)) throw new Response(null, { status: 400 })
  const get = workspaceRequest(token, fetcher)
  await requireOrganization(get, selection.organization)
  const endpoint = `${API}/events/${id}/`
  const event = await get(new URL(endpoint))
  if (event?.id !== id || event.organization_id !== selection.organization) throw new Response(null, { status: 404 })
  const item = eventItem(event, selection)
  if (!item) throw new Response(null, { status: 404 })
  const payload = await get(new URL(endpoint + 'description/'))
  if (typeof payload?.description !== 'string' || !payload.description.trim()) throw invalidWorkspaceResponse()
  return [workspaceItem(id, item.title, item.url, item.publishedAt, payload.description, 'html')]
}
