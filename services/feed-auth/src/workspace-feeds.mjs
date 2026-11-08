/** Selected Google, Slack and Microsoft reads under the broker's existing OAuth grants. */
import { invalidWorkspaceResponse, workspaceItem, workspaceRequest, workspaceRows, workspaceUrl } from './workspace-request.mjs'

const CALENDAR = 'https://www.googleapis.com/calendar/v3/'
const DRIVE = 'https://www.googleapis.com/drive/v3/files'
const GRAPH = 'https://graph.microsoft.com/v1.0/'
const SLACK = 'https://slack.com/api/'
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const CHANNEL = '(?:19:[A-Za-z0-9_-]{8,128}@thread[.]tacv2|' + UUID + ')'
const TEAMS_CHANNEL = new RegExp(`^${UUID}/${CHANNEL}$`, 'i')
const TEAMS_AUTHOR = new RegExp(`^${UUID}/${CHANNEL}/${UUID}$`, 'i')
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}$/
const DRIVE_ID = /^[A-Za-z0-9_-]{1,128}$/
const DRIVE_SELECTOR = /^[A-Za-z0-9_-]{10,80}(?:\/folder)?$/
const DRIVE_AUTHOR = /^[A-Za-z0-9_-]{10,80}(?:\/folder)?\|people\/[A-Za-z0-9_-]{1,128}$/
const DRIVE_PERSON = /^people\/[A-Za-z0-9_-]{1,128}$/
const SLACK_CHANNEL = /^[CG][A-Z0-9]{8,14}$/
const SLACK_AUTHOR = /^[CG][A-Z0-9]{8,14}\/[UW][A-Z0-9]{8,14}$/
const SLACK_TIME = /^\d{1,12}\.\d{6}$/
const GRAPH_ID = /^[A-Za-z0-9_+=/-]{1,1024}$/
const CALENDAR_ID = /^(?=.*[A-Za-z0-9])[A-Za-z0-9_.@#+-]{1,512}$/
const EVENT_ID = /^[A-Za-z0-9_-]{1,1024}$/
const MAIL_HEADERS = { prefer: 'IdType="ImmutableId"' }

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value)
}

function badSelector() {
  return new Response(null, { status: 400 })
}

/**
 * Match an existing read to its exact platform source and selector.
 * Legacy Hosts omit the source key. Valid selectors distinguish the two Microsoft F5 routes.
 * @param {string} provider - Broker provider id.
 * @param {string} flow - Requested feed flow.
 * @param {string | undefined} resource - Catalog resource selector.
 * @param {string | undefined} source - Explicit source key.
 * @returns {string | undefined} Resolved workspace source key.
 */
export function resolveWorkspaceRead(provider, flow, resource, source) {
  let resolved
  if (provider === 'google') {
    if ((flow === 'F2' && resource === undefined)
      || (flow === 'F6' && source === 'google-calendar' && matches(resource, CALENDAR_ID))) resolved = 'google-calendar'
    if (((flow === 'F2' || flow === 'F5') && matches(resource, DRIVE_SELECTOR)) || (flow === 'F5' && matches(resource, DRIVE_AUTHOR))
      || (flow === 'F6' && resource === undefined)) resolved = 'google-drive'
  } else if (provider === 'microsoft') {
    if (((flow === 'F2' || flow === 'F3') && matches(resource, TEAMS_CHANNEL)) || (flow === 'F5' && matches(resource, TEAMS_AUTHOR))) resolved = 'teams'
    if (((flow === 'F2' || flow === 'F5') && matches(resource, EMAIL)) || (flow === 'F6' && resource === undefined)) resolved = 'exchange'
  } else if (provider === 'outlook') {
    if (((flow === 'F2' || flow === 'F5') && matches(resource, EMAIL)) || (flow === 'F6' && resource === undefined)) resolved = 'outlook'
  } else if (provider === 'slack') {
    if (((flow === 'F2' || flow === 'F3') && matches(resource, SLACK_CHANNEL)) || (flow === 'F5' && matches(resource, SLACK_AUTHOR))) resolved = 'slack'
  } else {
    return undefined
  }
  if (!resolved || (source !== undefined && source !== resolved)
    || (flow === 'F2' && resolved !== 'google-calendar' && source === undefined)) throw badSelector()
  return resolved
}

function newest(rows) {
  return [...new Map(rows.map(row => [row.id, row])).values()]
    .sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0)).slice(0, 30)
}

function calendarItem(calendar, event, includeBody) {
  if (!matches(event?.id, EVENT_ID)) throw invalidWorkspaceResponse()
  return workspaceItem(`calendar:${encodeURIComponent(calendar)}:${event.id}`, event.summary || '(Untitled event)',
    event.htmlLink, event.updated, includeBody ? event.description : undefined, 'html')
}

async function calendarEvents(request, query) {
  const list = await request(workspaceUrl(CALENDAR + 'users/me/calendarList', {
    maxResults: '20', minAccessRole: 'reader', showHidden: 'false', fields: 'items(id,primary,selected)',
  }))
  const calendars = workspaceRows(list.items ?? [], 20).filter(row => row?.primary === true || row?.selected === true).slice(0, 8)
  const events = await Promise.all(calendars.map(async calendar => {
    if (!matches(calendar.id, CALENDAR_ID)) throw invalidWorkspaceResponse()
    const data = await request(workspaceUrl(CALENDAR + 'calendars/' + encodeURIComponent(calendar.id) + '/events', {
      maxResults: '15', orderBy: 'updated', showDeleted: 'false',
      fields: 'items(id,summary,htmlLink,updated,status' + (query ? ')' : ',description)'),
      ...(query && { q: query }),
    }))
    return workspaceRows(data.items ?? [], 15).filter(row => row?.status !== 'cancelled').map(row => calendarItem(calendar.id, row, !query))
  }))
  return newest(events.flat())
}

function calendarLocalDay(now, timeZone) {
  const parts = new Intl.DateTimeFormat('en', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone })
    .formatToParts(now)
  const part = name => parts.find(value => value.type === name)?.value
  return [part('year'), part('month'), part('day')].join('-')
}

async function pastCalendarEvents(request, resource) {
  const calendar = await request(workspaceUrl(CALENDAR + 'users/me/calendarList/' + encodeURIComponent(resource), {
    fields: 'id,primary,timeZone,accessRole',
  }))
  if (!matches(calendar.id, CALENDAR_ID) || (resource === 'primary' ? calendar.primary !== true : calendar.id !== resource)) {
    throw invalidWorkspaceResponse()
  }
  if (!['owner', 'writer', 'writerWithoutPrivateAccess', 'reader'].includes(calendar.accessRole)) throw new Response(null, { status: 403 })
  if (typeof calendar.timeZone !== 'string' || !calendar.timeZone) throw invalidWorkspaceResponse()
  const now = new Date()
  const today = calendarLocalDay(now, calendar.timeZone)
  const endpoint = CALENDAR + 'calendars/' + encodeURIComponent(calendar.id) + '/events'
  const params = {
    timeMin: new Date(now.getTime() - 30 * 86400_000).toISOString(), timeMax: now.toISOString(),
    singleEvents: 'true', showDeleted: 'false', orderBy: 'startTime', maxResults: '250',
    fields: 'nextPageToken,items(id,summary,description,htmlLink,status,start,end)',
  }
  const results = []
  const seen = new Set()
  let pageToken
  for (let page = 0; page < 3; page++) {
    const data = await request(workspaceUrl(endpoint, { ...params, ...(pageToken && { pageToken }) }))
    for (const event of workspaceRows(data.items ?? [], 250)) {
      if (event?.status === 'cancelled') continue
      const end = event?.end?.dateTime
      const ended = typeof end === 'string' ? Date.parse(end) <= now.getTime()
        : /^\d{4}-\d{2}-\d{2}$/.test(event?.end?.date ?? '') && event.end.date <= today
      const start = event?.start?.dateTime ?? event?.start?.date
      if (ended && typeof start === 'string' && Number.isFinite(Date.parse(start))) {
        results.push(calendarItem(calendar.id, { ...event, updated: start }, true))
      }
    }
    pageToken = data.nextPageToken
    if (!pageToken) break
    if (typeof pageToken !== 'string' || pageToken.length > 2048 || seen.has(pageToken)) throw invalidWorkspaceResponse()
    seen.add(pageToken)
  }
  return newest(results)
}

function driveFile(file) {
  if (!matches(file?.id, DRIVE_ID)) throw invalidWorkspaceResponse()
  const item = workspaceItem(file.id, file.name, file.webViewLink)
  if (typeof file.description === 'string' && file.description.trim()) item.summary = file.description.slice(0, 8192)
  return item
}

async function driveFiles(request, query) {
  const escaped = query?.replaceAll('\\', '\\\\').replaceAll("'", "\\'")
  const data = await request(workspaceUrl(DRIVE, {
    q: query ? `trashed = false and name contains '${escaped}'` : 'trashed = false and starred = true',
    pageSize: '30', orderBy: 'modifiedTime desc', fields: 'files(id,name,webViewLink,description)',
  }))
  return workspaceRows(data.files ?? []).map(driveFile)
}

function driveActor(actor) {
  const person = actor?.user?.knownUser?.personName
  if (matches(person, DRIVE_PERSON)) return { person, name: person }
  if (actor?.user?.knownUser?.isCurrentUser === true) return { name: 'Current user' }
  if (actor?.user?.deletedUser) return { name: 'Deleted user' }
  if (actor?.anonymous) return { name: 'Anonymous user' }
  if (actor?.administrator) return { name: 'Administrator' }
  if (actor?.system) return { name: 'System' }
  if (actor?.impersonation) return { name: 'Impersonated user' }
  return { name: 'Unknown user' }
}

function driveActivityItems(activity, id, folder, person) {
  const actions = workspaceRows(activity?.actions ?? [], 30)
  const activityActors = workspaceRows(activity?.actors ?? [], 8)
  const activityTargets = workspaceRows(activity?.targets ?? [], 8)
  const activityTime = activity?.timestamp ?? activity?.timeRange?.endTime
  return (actions.length ? actions : [{}]).flatMap(action => {
    const detail = Object.keys(action?.detail ?? activity?.primaryActionDetail ?? {})[0]
    const time = action?.timestamp ?? action?.timeRange?.endTime ?? activityTime
    if (!matches(detail, /^[a-zA-Z]{1,48}$/) || typeof time !== 'string' || !Number.isFinite(Date.parse(time))) throw invalidWorkspaceResponse()
    const actors = (action?.actor ? [action.actor] : activityActors).map(driveActor)
    const selectedActors = person ? actors.filter(actor => actor.person === person) : actors
    if (person && !selectedActors.length) return []
    const names = [...new Set(selectedActors.map(actor => actor.name))].sort()
    return (action?.target ? [action.target] : activityTargets).flatMap(target => {
      const file = target?.driveItem ?? target?.fileComment?.parent
      const fileId = typeof file?.name === 'string' ? /^items\/([A-Za-z0-9_-]{1,128})$/.exec(file.name)?.[1] : undefined
      if (!fileId || !folder && fileId !== id) return []
      const url = 'https://drive.google.com/' + (file.driveFolder ? 'drive/folders/' : 'open?id=') + fileId
      const suffix = actions.length > 1 && names.length ? ':' + names.join(',') : ''
      const body = `Action: ${detail}\nActor: ${names.join(', ') || 'Unknown user'}\nTime: ${time}`
      return [workspaceItem(`drive-activity:${fileId}:${time}:${detail}${suffix}`, `${file.title || 'Drive item'} · ${detail}`, url, time, body)]
    })
  })
}

async function driveActivity(request, resource) {
  const [target, person] = resource.split('|')
  const [id, folder] = target.split('/')
  const endpoint = new URL('https://driveactivity.googleapis.com/v2/activity:query')
  const query = { [folder ? 'ancestorName' : 'itemName']: 'items/' + id, pageSize: 30, consolidationStrategy: { none: {} } }
  const rows = []
  const seen = new Set()
  let pageToken
  for (let page = 0; page < 3; page++) {
    const data = await request(endpoint, { ...query, ...(pageToken && { pageToken }) })
    for (const activity of workspaceRows(data.activities ?? [])) rows.push(...driveActivityItems(activity, id, folder, person))
    pageToken = data.nextPageToken
    if (!pageToken) break
    if (typeof pageToken !== 'string' || pageToken.length > 2048 || seen.has(pageToken)) throw invalidWorkspaceResponse()
    seen.add(pageToken)
  }
  return newest(rows)
}

function graphMessage(row, includeBody) {
  if (!matches(row?.id, GRAPH_ID)) throw invalidWorkspaceResponse()
  const content = includeBody ? row.body : undefined
  const item = workspaceItem('exchange:' + row.id, row.subject || '(No subject)', row.webLink, row.receivedDateTime,
    content?.content, content?.contentType === 'html' ? 'html' : 'text')
  if (typeof row.bodyPreview === 'string' && row.bodyPreview.trim()) item.summary = row.bodyPreview.slice(0, 1024)
  return item
}

async function exchangeRead(request, flow, resource) {
  const sender = flow === 'F6' ? undefined : resource.toLowerCase()
  const filter = sender ? `from/emailAddress/address eq '${resource}'` : "flag/flagStatus eq 'flagged'"
  const data = await request(workspaceUrl(GRAPH + 'me/messages', {
    $filter: filter, $top: '30', $select: 'id,subject,webLink,receivedDateTime,bodyPreview,' + (sender ? 'from' : 'flag'),
  }))
  return workspaceRows(data.value).filter(row => sender
    ? row?.from?.emailAddress?.address?.toLowerCase() === sender
    : row?.flag?.flagStatus === 'flagged').map(row => graphMessage(row, false))
}

async function teamsRead(request, resource) {
  const [team, channel, author] = resource.split('/')
  const endpoint = GRAPH + 'teams/' + team + '/channels/' + encodeURIComponent(channel) + '/messages'
  const data = await request(workspaceUrl(endpoint, { $top: '20', $expand: 'replies' }))
  return newest(workspaceRows(data.value, 20).flatMap(row => [row, ...workspaceRows(row?.replies ?? [], 30)])
    .filter(row => !row?.deletedDateTime && (!author || row?.from?.user?.id?.toLowerCase() === author.toLowerCase()))
    .map(row => {
      const body = row?.body?.content
      return workspaceItem(row?.id, row?.subject || row?.summary || 'Teams channel message', row?.webUrl, row?.createdDateTime,
        body, row?.body?.contentType === 'html' ? 'html' : 'text')
    }))
}

async function slackMessages(request, method, params) {
  const data = await request(workspaceUrl(SLACK + method, params))
  if (data?.ok === true) return workspaceRows(data.messages, 15)
  if (['invalid_auth', 'token_revoked', 'token_expired'].includes(data?.error)) throw new Response(null, { status: 401 })
  if (['channel_not_found', 'not_in_channel', 'missing_scope'].includes(data?.error)) throw new Response(null, { status: 403 })
  throw invalidWorkspaceResponse()
}

async function slackRead(request, resource) {
  const [channel, author] = resource.split('/')
  const roots = await slackMessages(request, 'conversations.history', { channel, limit: '15' })
  const threads = roots.filter(row => Number.isSafeInteger(row?.reply_count) && row.reply_count > 0 && matches(row.ts, SLACK_TIME)).slice(0, 3)
  const replies = await Promise.all(threads.map(row =>
    slackMessages(request, 'conversations.replies', { channel, ts: row.ts, limit: '15' })))
  return newest([...roots, ...replies.flat()].filter(row => !author || row?.user === author).map(row => {
    if (!matches(row?.ts, SLACK_TIME)) throw invalidWorkspaceResponse()
    return workspaceItem(row.ts, row.text || 'Slack message',
      'https://slack.com/archives/' + channel + '/p' + row.ts.replace('.', ''),
      new Date(Number(row.ts) * 1000).toISOString(), row.text)
  }))
}

/**
 * Read the exact workspace source selected by the broker.
 * @param {string} source - Resolved workspace source key.
 * @param {string} flow - Feed flow.
 * @param {string | undefined} resource - Validated resource selector.
 * @param {string} token - Existing OAuth access token.
 * @param {typeof fetch} fetcher - Redirect-blocking broker transport.
 * @returns {Promise<object[]>} Recent platform items or a provider failure.
 */
export async function readWorkspaceFeed(source, flow, resource, token, fetcher) {
  const request = workspaceRequest(token, fetcher, source === 'exchange' || source === 'outlook' ? MAIL_HEADERS : undefined)
  if (source === 'google-calendar') return flow === 'F6' ? pastCalendarEvents(request, resource) : calendarEvents(request)
  if (source === 'google-drive') return flow === 'F6' ? driveFiles(request) : driveActivity(request, resource)
  if (source === 'exchange' || source === 'outlook') return exchangeRead(request, flow, resource)
  if (source === 'teams') return teamsRead(request, resource)
  if (source === 'slack') return slackRead(request, resource)
  throw badSelector()
}


async function calendarDetail(request, value) {
  const parts = /^calendar:([^:]+):([^:]+)$/.exec(value)
  if (!parts) throw badSelector()
  let calendar
  try {
    calendar = decodeURIComponent(parts[1])
  } catch (error) {
    if (error instanceof URIError) throw badSelector()
    throw error
  }
  if (!matches(calendar, CALENDAR_ID) || !matches(parts[2], EVENT_ID) || encodeURIComponent(calendar) !== parts[1]) throw badSelector()
  const data = await request(workspaceUrl(CALENDAR + 'calendars/' + parts[1] + '/events/' + parts[2], {
    fields: 'id,summary,description,htmlLink,updated,status',
  }))
  if (data.id !== parts[2]) throw invalidWorkspaceResponse()
  if (data.status === 'cancelled') throw new Response(null, { status: 404 })
  return [calendarItem(calendar, data, true)]
}

async function driveDetail(request, id) {
  if (!matches(id, DRIVE_ID)) throw badSelector()
  const file = await request(workspaceUrl(DRIVE + '/' + id, { fields: 'id,name,webViewLink,description,trashed' }))
  if (file.id !== id) throw invalidWorkspaceResponse()
  if (file.trashed === true) throw new Response(null, { status: 404 })
  return [driveFile(file)]
}

async function exchangeSearch(request, query) {
  const escaped = query.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
  const data = await request(workspaceUrl(GRAPH + 'me/messages', {
    $search: '"' + escaped + '"', $top: '30', $select: 'id,subject,webLink,receivedDateTime,bodyPreview',
  }))
  return workspaceRows(data.value).map(row => graphMessage(row, false))
}

async function exchangeDetail(request, value) {
  const id = value.startsWith('exchange:') ? value.slice('exchange:'.length) : ''
  if (!matches(id, GRAPH_ID)) throw badSelector()
  const row = await request(workspaceUrl(GRAPH + 'me/messages/' + encodeURIComponent(id), {
    $select: 'id,subject,webLink,receivedDateTime,body,bodyPreview',
  }))
  if (row.id !== id) throw invalidWorkspaceResponse()
  return [graphMessage(row, true)]
}

/**
 * Search or open a provider item under the broker's current read grant.
 * @param {string} source - Exact source selected by the broker.
 * @param {'search'|'detail'} operation - Read operation.
 * @param {string} value - Search text or retained native ID.
 * @param {string} token - Existing provider access token.
 * @param {typeof fetch} fetcher - Redirect-blocking broker transport.
 * @returns {Promise<object[]>} Search items or exact item detail.
 */
export function readNativeWorkspace(source, operation, value, token, fetcher) {
  const mailHeaders = source === 'outlook' ? { prefer: 'IdType="ImmutableId", outlook.body-content-type="text"' }
    : source === 'exchange' ? MAIL_HEADERS : undefined
  const request = workspaceRequest(token, fetcher, mailHeaders)
  if (source === 'google-calendar') return operation === 'search' ? calendarEvents(request, value) : calendarDetail(request, value)
  if (source === 'google-drive') return operation === 'search' ? driveFiles(request, value) : driveDetail(request, value)
  if (source === 'exchange' || source === 'outlook') return operation === 'search' ? exchangeSearch(request, value) : exchangeDetail(request, value)
  throw badSelector()
}
