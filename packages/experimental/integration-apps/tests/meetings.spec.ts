/** Exercise each protocol through the integration HTTP client with an isolated HTTPS transport. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { meetingApps } from '../src/apps/meetings.ts'
import { appContext, run } from './support/app-server.ts'

const baseUrl = 'https://127.0.0.1'
const values = { domain: 'meet.example.org', room: 'briefing', token: 'fixture', user: 'operator', password: 'fixture', resource: 'cvp.json' }
const find = (id: string) => meetingApps.find(app => app.id === id)!
const session = { id: 'aaabbccc-28d6-40c1-80e0-cafe32cab441', state: 'read', path: 'studio', peerConnectionEstablished: true,
  inboundBytes: 100, inboundRTPPacketsLost: 5, inboundRTPPacketsJitter: 0.1, remoteAddr: 'private', remoteCandidate: 'private', query: 'private' }
const person = { name: 'Member', mute: false, deaf: false, selfMute: true, selfDeaf: false, suppress: true, address: 'private' }
const server = { name: 'voice', root: { id: 0, name: 'Root', users: [], channels: [
  { id: 12, name: 'Music', channels: [], users: [person, { ...person, name: 'Guest' }] },
] } }
const examples = [
  ['jitsi', '/room-size?room=briefing&domain=meet.example.org', { participants: 3 }, { name: 'briefing', participants: 3 }],
  ['livekit', '/twirp/livekit.RoomService/ListRooms', { rooms: [
    { name: 'private', sid: 'other' }, { name: 'briefing', sid: 'room', num_participants: 2, active_recording: true },
  ] }, { name: 'briefing', participants: 2, recording: true }],
  ['webrtc', '/v3/webrtc/sessions/list?page=0&itemsPerPage=1', { items: [session], pageCount: 3 },
    { name: 'studio', connected: true, status: 'read', lostPackets: 5 }],
  ['mumble', '/cvp.json', server, { name: 'Root', users: 0 }],
] as const

afterEach(() => { vi.unstubAllGlobals() })

describe.each(examples)('%s', (id, path, body, expected) => {
  const app = find(id)
  it('checks the configured service and bounds and minimizes its live view', async () => {
    const fetch = vi.fn(async () => Response.json(body))
    vi.stubGlobal('fetch', fetch)
    const context = appContext(app, { baseUrl, values, maxItems: 1 })
    await expect(app.check(context)).resolves.toMatchObject({ account: '127.0.0.1' })
    const view = app.presentation!.views[0]!
    const result = await run(app, view.operation, view.input, context)
    expect(result.data).toMatchObject([expected])
    expect(JSON.stringify(result.data)).not.toContain('private')
    const auth = id === 'webrtc' ? 'Basic ' + Buffer.from('operator:fixture').toString('base64') : 'Bearer fixture'
    expect(fetch.mock.calls[0]).toMatchObject([baseUrl + path, {
      headers: { authorization: auth }, method: id === 'livekit' ? 'POST' : 'GET',
      ...(id === 'livekit' ? { body: '{"names":["briefing"]}' } : {}),
    }])
  })
  it('refuses HTTP and missing credentials before sending, and rejects malformed replies', async () => {
    const fetch = vi.fn(async () => Response.json({ error: 'unknown service' }))
    vi.stubGlobal('fetch', fetch)
    await expect(app.check(appContext(app, { baseUrl: 'http://127.0.0.1', values }))).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
    await expect(app.check(appContext(app, { baseUrl, values: { ...values, token: '', password: '' } }))).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
    expect(fetch).not.toHaveBeenCalled()
    await expect(app.check(appContext(app, { baseUrl, values }))).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })
})

it('reads only Jitsi display names within the configured tenant', async () => {
  const app = find('jitsi')
  const fetch = vi.fn(async () => Response.json([{ display_name: 'Lin', email: 'private', jid: 'private' }, { display_name: 'Bo' }]))
  vi.stubGlobal('fetch', fetch)
  const ctx = appContext(app, { baseUrl, values: { ...values, subdomain: 'lab' }, maxItems: 1 })
  await expect(run(app, 'participants.list', {}, ctx)).resolves.toEqual({ data: [{ name: 'Lin' }], more: true })
  expect(fetch).toHaveBeenCalledWith(baseUrl + '/room?room=briefing&domain=meet.example.org&subdomain=lab', expect.anything())
  await expect(run(app, 'participants.list', { room: 'other' }, ctx)).rejects.toThrow()
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('reads LiveKit track mute counts without returning participant metadata', async () => {
  const app = find('livekit')
  const fetch = vi.fn(async () => Response.json({ participants: [{ name: 'A', identity: 'private', metadata: 'private',
    tracks: [{ muted: true }, { muted: false }] }] }))
  vi.stubGlobal('fetch', fetch)
  const result = await run(app, 'participants.list', {}, appContext(app, { baseUrl, values }))
  expect(result.data).toEqual([{ name: 'A', tracks: 2, mutedTracks: 1 }])
  expect(fetch).toHaveBeenCalledWith(baseUrl + '/twirp/livekit.RoomService/ListParticipants', expect.objectContaining({ body: '{"room":"briefing"}' }))
})

it('previews one fixed room and reports its server capacity instead of assuming it changed', async () => {
  const app = find('livekit')
  const fetch = vi.fn(async () => Response.json({ name: 'briefing', sid: 'RM_one', maxParticipants: 12 }))
  vi.stubGlobal('fetch', fetch)
  const ctx = appContext(app, { baseUrl, values })
  const input = { name: 'briefing', maxParticipants: 5 }
  await expect(run(app, 'rooms.create', { ...input, name: 'other' }, ctx)).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
  await expect(run(app, 'rooms.create', { ...input, egress: {} }, ctx)).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
  const result = await run(app, 'rooms.create', input, ctx)
  expect(result.preview).toContain('briefing · requested limit 5')
  expect(result.data).toEqual({ name: 'briefing', sid: 'RM_one', maxParticipants: 12 })
  expect(fetch).toHaveBeenCalledWith(baseUrl + '/twirp/livekit.RoomService/CreateRoom',
    expect.objectContaining({ method: 'POST', body: '{"name":"briefing","max_participants":5}' }))
})

it('does not repeat provisioning when the gateway loses the response', async () => {
  const app = find('livekit')
  const fetch = vi.fn(async () => new Response('', { status: 504 }))
  vi.stubGlobal('fetch', fetch)
  await expect(run(app, 'rooms.create', { name: 'briefing', maxParticipants: 3 }, appContext(app, { baseUrl, values })))
    .rejects.toMatchObject({ uncertain: true })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('gets one MediaMTX session using a protected gateway and verifies its identity', async () => {
  const app = find('webrtc')
  const fetch = vi.fn(async () => Response.json(session))
  vi.stubGlobal('fetch', fetch)
  const ctx = appContext(app, { baseUrl, values, method: 'token' })
  const result = await run(app, 'sessions.get', { id: session.id }, ctx)
  expect(result.data).toMatchObject([{ inboundBytes: 100, lostPackets: 5, jitter: 0.1 }])
  expect(JSON.stringify(result.data)).not.toContain('private')
  expect(fetch.mock.calls[0]).toMatchObject([baseUrl + '/v3/webrtc/sessions/get/' + session.id, { headers: { authorization: 'Bearer fixture' } }])
  await expect(run(app, 'sessions.get', { id: 'aaabbccc-28d6-40c1-80e0-cafe32cab442' }, ctx)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
})

it('reads CVP users from nested channels, omitting addresses and honoring limits', async () => {
  const app = find('mumble')
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(server)))
  const ctx = appContext(app, { baseUrl, values, maxItems: 1 })
  await expect(run(app, 'users.list', { channelId: 12 }, ctx)).resolves.toEqual({ data: [
    { channelId: 12, channel: 'Music', name: 'Member', muted: true, deafened: false, suppressed: true },
  ], more: true })
  await expect(run(app, 'users.list', { channelId: 0 }, ctx)).resolves.toEqual({ data: [], more: false })
})

it('rejects duplicate CVP channels rather than displaying inconsistent occupancy', async () => {
  const app = find('mumble')
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...server, root: { ...server.root, id: 12 } })))
  await expect(app.check(appContext(app, { baseUrl, values }))).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
})

it('keeps missing Jitsi rooms distinct from meetings reporting zero participants', async () => {
  const app = find('jitsi')
  const fetch = vi.fn().mockResolvedValueOnce(new Response('', { status: 404 })).mockResolvedValueOnce(Response.json({ participants: 0 }))
  vi.stubGlobal('fetch', fetch)
  const ctx = appContext(app, { baseUrl, values })
  await expect(run(app, 'room.occupancy', {}, ctx)).rejects.toMatchObject({ problem: 'not-found' })
  await expect(run(app, 'room.occupancy', {}, ctx)).resolves.toMatchObject({ data: [{ participants: 0 }] })
})

it('distinguishes an expired LiveKit token from a closed room', async () => {
  const app = find('livekit')
  const fetch = vi.fn().mockResolvedValueOnce(new Response('', { status: 401 })).mockResolvedValueOnce(Response.json({ rooms: [] }))
  vi.stubGlobal('fetch', fetch)
  const ctx = appContext(app, { baseUrl, values })
  await expect(run(app, 'rooms.list', {}, ctx)).rejects.toMatchObject({ problem: 'signed-out' })
  await expect(run(app, 'rooms.list', {}, ctx)).resolves.toEqual({ data: [] })
})

it('declares a bounded view with localized columns and a preview for the only write', () => {
  for (const app of meetingApps) {
    for (const action of app.operations) {
      if (action.effect === 'read') {
        const view = app.presentation?.results[action.id]
        expect(view?.kind).toBe('table')
        if (view?.kind === 'table') expect(view.columns?.every(column => column.label.en && column.label.zh)).toBe(true)
      } else {
        expect(action.id).toBe('rooms.create')
        expect(action.effect).toBe('write')
        expect(app.presentation?.drafts?.[action.id]).toMatchObject({ title: 'name', details: ['maxParticipants'] })
      }
    }
  }
})
