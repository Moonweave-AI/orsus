/** Authenticated conference occupancy, participant status and WebRTC media diagnostics. */
import { basicAuth, defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppDefinition, AuthField, AuthMethod, LocalText, OperationDefinition, OperationResult,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

const label = (en: string, zh: string): LocalText => ({ en, zh })
const none = z.strictObject({})
const count = z.number().int().nonnegative()
const roomName = z.string().trim().min(1).max(256).regex(/^[^\p{Cc}\p{Cf}]+$/u)
const roomField: AuthField = { key: 'room', kind: 'text', label: label('Meeting room', '会议室') }

function invalid(local: LocalText): never {
  throw new IntegrationError(local.en, 'INTEGRATION_INVALID_INPUT', { local })
}

function secure(auth: AuthMethod, extra: AuthField[] = []): AuthMethod {
  const fields = [...auth.fields, ...extra]
  return {
    ...auth, fields,
    authorize(request, values) {
      if (new URL(request.url).protocol !== 'https:') invalid(label('Use an HTTPS server address.', '请使用 HTTPS 服务地址。'))
      if (fields.some(field => field.required !== false && !values[field.key]?.trim())) {
        invalid(label('Complete the meeting connection settings.', '请补全会议连接设置。'))
      }
      return auth.authorize(request, values)
    },
  }
}

function room(context: AppContext): string {
  const parsed = roomName.safeParse(context.secret('room'))
  if (!parsed.success || Buffer.byteLength(parsed.data) > 256) invalid(label('Check the meeting room name.', '请检查会议室名称。'))
  return parsed.data
}

function read(id: string, title: LocalText, description: string, run: (context: AppContext) => Promise<OperationResult>) {
  return operation({ id, title, description, input: none, effect: 'read', run })
}

const fields = {
  name: label('Name', '名称'), participants: label('Participants', '参会人数'), recording: label('Recording', '录制中'),
  tracks: label('Tracks', '轨道数'), mutedTracks: label('Muted tracks', '静音轨道数'), status: label('Mode', '模式'),
  connected: label('Connected', '已连接'), lostPackets: label('Lost packets', '丢包数'), jitter: label('Jitter', '抖动'),
  inboundBytes: label('Inbound bytes', '接收字节'), outboundBytes: label('Outbound bytes', '发送字节'),
  discardedFrames: label('Discarded frames', '丢弃帧数'), channel: label('Channel', '频道'), users: label('Users', '用户数'),
  muted: label('Muted', '已静音'), deafened: label('Deafened', '已闭听'), suppressed: label('Suppressed', '禁止发言'),
}

function table(...keys: (keyof typeof fields)[]) {
  return { kind: 'table' as const, columns: keys.map(field => ({ field, label: fields[field] })) }
}

function meeting(
  id: string, name: string, accent: string, summary: LocalText, placeholder: string, auth: AuthMethod[],
  first: OperationDefinition, second: OperationDefinition, views: [ReturnType<typeof table>, ReturnType<typeof table>],
  examples: LocalText[], create?: OperationDefinition,
): AppDefinition {
  const actions = [first, second]
  return defineApp({
    id, name, mark: id, family: 'messages', cost: create ? 'metered' : 'free', summary, auth,
    server: { kind: 'self-hosted', placeholder }, operations: create ? [...actions, create] : actions,
    examples, tested: `${name} · HTTPS protocol fixtures`,
    presentation: {
      accent, views: [{ id: 'status', title: first.title, operation: first.id, input: {}, empty: label('No active entries', '暂无活动记录') }],
      results: { [first.id]: views[0], [second.id]: views[1] },
      ...create ? { drafts: { [create.id]: { kind: 'entry' as const, title: 'name', details: ['maxParticipants'] } } } : {},
    },
    async check(context) {
      await first.run({ ...context, maxItems: 1 }, first.input.parse({}))
      return { account: new URL(context.connection.baseUrl).host }
    },
  })
}

function jitsiQuery(context: AppContext) {
  const domain = z.hostname().safeParse(context.secret('domain'))
  if (!domain.success) invalid(label('Enter the Jitsi base domain without a URL scheme.', '请填写不含协议的 Jitsi 基础域名。'))
  return { room: room(context), domain: domain.data, subdomain: context.secret('subdomain') || undefined }
}

const jitsi = meeting('jitsi', 'Jitsi Meet', '#165ecc',
  label('Check room occupancy and attendee names', '查看会议室人数和参会者显示名'), 'https://meet.example.org/muc',
  [secure(tokenAuth({ help: label('Use a protected mod_muc_size gateway, its bearer token, and an active Jitsi room.',
    '使用受保护的 mod_muc_size 网关、网关访问令牌和正在使用的 Jitsi 会议室。') }), [
    { key: 'domain', kind: 'text', label: label('Jitsi base domain', 'Jitsi 基础域名'), placeholder: 'meet.example.org' },
    { key: 'subdomain', kind: 'text', label: label('Tenant subdomain', '租户子域名'), required: false }, roomField,
  ])],
  read('room.occupancy', label('Room occupancy', '会议室人数'), 'Read the participant count for the Jitsi room configured on this connection.', async (context) => {
    const query = jitsiQuery(context)
    const { participants } = await context.http.json(z.object({ participants: count }), { path: 'room-size', query })
    return { data: [{ name: query.room, participants }] }
  }),
  read('participants.list', label('Attendees', '参会者'), 'List Jitsi display names for the configured room without email addresses or XMPP addresses.', async (context) => {
    const rows = await context.http.json(z.array(z.object({ display_name: z.string() })), { path: 'room', query: jitsiQuery(context) })
    return { data: rows.slice(0, context.maxItems).map(row => ({ name: row.display_name })), more: rows.length > context.maxItems }
  }),
  [table('name', 'participants'), table('name')],
  [label('How many people are in our meeting?', '本次会议有多少人？'), label('List the attendees in this room.', '列出此会议室的参会者。')])

const roomResponse = z.object({
  name: z.string().min(1), sid: z.string().min(1), num_participants: count.optional(), numParticipants: count.optional(),
  active_recording: z.boolean().optional(), activeRecording: z.boolean().optional(),
})
const twirp = 'twirp/livekit.RoomService/'
const create = operation({
  id: 'rooms.create', title: label('Create configured room', '创建指定会议室'), effect: 'write',
  description: 'Provision only the room named in this connection. Existing rooms may be reused. Does not invite anyone or start recording. Charges may apply.',
  input: z.strictObject({ name: roomName, maxParticipants: count.positive().max(4294967295) }),
  preview: ({ name, maxParticipants }) => `LiveKit · create or reuse ${name} · requested limit ${maxParticipants} · charges may apply`,
  async run(context, { name, maxParticipants }) {
    if (name !== room(context)) {
      const local = label('Select the room configured on this connection.', '请选择此连接指定的会议室。')
      throw new IntegrationError(local.en, 'INTEGRATION_NOT_ALLOWED', { local })
    }
    const result = await context.http.json(roomResponse.extend({
      name: z.literal(name), max_participants: count.optional(), maxParticipants: count.optional(),
    }),
    { method: 'POST', path: twirp + 'CreateRoom', json: { name, max_participants: maxParticipants } })
    return { data: { name: result.name, sid: result.sid, maxParticipants: result.max_participants ?? result.maxParticipants ?? 0 } }
  },
})

const livekit = meeting('livekit', 'LiveKit', '#1a8b85',
  label('Provision a room and inspect participants and tracks', '创建会议室，查看成员和媒体轨道'), 'https://project.livekit.cloud',
  [secure(tokenAuth({ help: label('Use a server-issued JWT with roomList. Add roomAdmin for this room to list attendees and roomCreate to provision it.',
    '使用服务器签发、含 roomList 授权的 JWT。查看成员需要此房间的 roomAdmin 权限，创建会议室需要 roomCreate 权限。') }), [roomField])],
  read('rooms.list', label('Meeting status', '会议状态'), 'Check whether the configured LiveKit room is active, with attendee count and recording state.', async (context) => {
    const name = room(context)
    const result = await context.http.json(z.object({ rooms: z.array(roomResponse) }),
      { method: 'POST', path: twirp + 'ListRooms', json: { names: [name] } })
    return { data: result.rooms.filter(row => row.name === name).slice(0, context.maxItems).map((row) => {
      const participants = row.num_participants ?? row.numParticipants ?? 0
      return { name, participants, recording: row.active_recording ?? row.activeRecording ?? false }
    }) }
  }),
  read('participants.list', label('Participants and tracks', '成员和媒体轨道'), 'Read participant display names and published track counts, including muted tracks, for the configured room.', async (context) => {
    const participant = z.object({
      name: z.string().optional(), identity: z.string(), tracks: z.array(z.object({ muted: z.boolean().optional() })).default([]),
    })
    const { participants } = await context.http.json(z.object({ participants: z.array(participant) }),
      { method: 'POST', path: twirp + 'ListParticipants', json: { room: room(context) } })
    return { data: participants.slice(0, context.maxItems).map(row => ({
      name: row.name || row.identity, tracks: row.tracks.length, mutedTracks: row.tracks.filter(track => track.muted).length,
    })), more: participants.length > context.maxItems }
  }),
  [table('name', 'participants', 'recording'), table('name', 'tracks', 'mutedTracks')],
  [label('Is our room recording?', '当前会议室是否正在录制？'), label('Who has muted tracks?', '谁有已静音的媒体轨道？')], create)

const session = z.object({
  id: z.uuid(), path: z.string(), state: z.enum(['read', 'publish']), peerConnectionEstablished: z.boolean(),
  inboundBytes: count.optional(), outboundBytes: count.optional(), inboundRTPPacketsLost: count.optional(),
  inboundRTPPacketsJitter: z.number().optional(), outboundFramesDiscarded: count.optional(),
})
function diagnostics(value: z.infer<typeof session>) {
  return { name: value.path, id: value.id, status: value.state, connected: value.peerConnectionEstablished,
    inboundBytes: value.inboundBytes ?? null, outboundBytes: value.outboundBytes ?? null,
    lostPackets: value.inboundRTPPacketsLost ?? null, jitter: value.inboundRTPPacketsJitter ?? null,
    discardedFrames: value.outboundFramesDiscarded ?? null }
}
const controlHelp = label('Use a MediaMTX account with API permission or a bearer token for a read-only HTTPS gateway.',
  '使用具有 API 权限的 MediaMTX 账号或只读 HTTPS 网关的访问令牌。')
const webrtc = meeting('webrtc', 'WebRTC · MediaMTX', '#0b7898',
  label('Inspect WebRTC connectivity, traffic and loss', '检查 WebRTC 连接、流量和丢包'), 'https://media.example.org',
  [secure(basicAuth({ help: controlHelp })), secure(tokenAuth({ help: controlHelp }))],
  operation({
    id: 'sessions.list', title: label('WebRTC sessions', 'WebRTC 会话'), effect: 'read',
    description: 'List MediaMTX WebRTC readers and publishers and their connection state. Pages start at zero.',
    input: z.strictObject({ page: count.default(0) }),
    async run({ http, maxItems }, { page }) {
      const result = await http.json(z.object({ pageCount: count, items: z.array(session) }),
        { path: 'v3/webrtc/sessions/list', query: { page, itemsPerPage: maxItems } })
      return { data: result.items.slice(0, maxItems).map(diagnostics), more: result.pageCount > page + 1 || result.items.length > maxItems }
    },
  }),
  operation({
    id: 'sessions.get', title: label('WebRTC diagnostics', 'WebRTC 诊断'), effect: 'read',
    description: 'Read traffic, packet loss and jitter for one active session by UUID from sessions.list.',
    input: z.strictObject({ id: z.uuid() }),
    async run({ http }, { id }) {
      const result = await http.json(session.extend({ id: z.literal(id) }), { path: 'v3/webrtc/sessions/get/{id}', params: { id } })
      return { data: [diagnostics(result)] }
    },
  }),
  [table('name', 'status', 'connected', 'lostPackets'), table('name', 'inboundBytes', 'outboundBytes', 'lostPackets', 'jitter', 'discardedFrames')],
  [label('Which publishers are connected?', '哪些推流端已经连接？'), label('Check packet loss for the current viewer.', '查看当前观看端的丢包情况。')])

const channel = z.object({
  id: count, name: z.string(), users: z.array(z.object({
    name: z.string(), mute: z.boolean(), selfMute: z.boolean(), deaf: z.boolean(), selfDeaf: z.boolean(), suppress: z.boolean(),
  })), channels: z.array(z.unknown()),
})
async function channels(context: AppContext) {
  const file = context.secret('resource')
  if (!file || !/^[a-z0-9][a-z0-9._-]*$/iu.test(file)) invalid(label('Enter the CVP resource name only.', '只需填写 CVP 资源文件名。'))
  const server = await context.http.json(z.object({ name: z.string(), root: channel }), { path: '{file}', params: { file } })
  const rows = [server.root]
  const seen = new Set([server.root.id])
  for (const parent of rows) {
    for (const child of parent.channels) {
      const item = channel.safeParse(child)
      if (!item.success || seen.has(item.data.id)) {
        const local = label('Check the nested JSON channel tree exported by the CVP provider.', '请检查 CVP 服务导出的嵌套 JSON 频道树。')
        throw new IntegrationError(local.en, 'INTEGRATION_BAD_ANSWER', { local, problem: 'bad-answer' })
      }
      seen.add(item.data.id)
      rows.push(item.data)
    }
  }
  return rows
}

const mumble = meeting('mumble', 'Mumble', '#315f94',
  label('Check channel occupancy and voice status', '查看频道人数和语音状态'), 'https://voice.example.org',
  [secure(tokenAuth({ help: label('Use an authenticated HTTPS gateway serving a nested Mumble Channel Viewer Protocol JSON export.',
    '通过要求身份验证的 HTTPS 网关读取 Mumble Channel Viewer Protocol 嵌套 JSON。') }),
  [{ key: 'resource', kind: 'text', label: label('CVP resource', 'CVP 资源文件名'), placeholder: 'cvp.json' }])],
  read('channels.list', label('Voice channels', '语音频道'), 'List Mumble channel IDs, names and direct user counts, including nested channels.', async (context) => {
    const rows = await channels(context)
    return {
      data: rows.slice(0, context.maxItems).map(row => ({ id: row.id, name: row.name, users: row.users.length })),
      more: rows.length > context.maxItems,
    }
  }),
  operation({
    id: 'users.list', title: label('Voice status', '语音状态'), effect: 'read',
    description: 'List users and mute, deafen and suppression flags, optionally for one Mumble channel ID.',
    input: z.strictObject({ channelId: count.optional() }),
    async run(context, { channelId }) {
      const rows = (await channels(context)).filter(row => channelId === undefined || row.id === channelId)
        .flatMap(row => row.users.map(user => ({ name: user.name, channelId: row.id, channel: row.name,
          muted: user.mute || user.selfMute, deafened: user.deaf || user.selfDeaf, suppressed: user.suppress })))
      return { data: rows.slice(0, context.maxItems), more: rows.length > context.maxItems }
    },
  }),
  [table('name', 'users'), table('name', 'channel', 'muted', 'deafened', 'suppressed')],
  [label('Which voice channels are occupied?', '哪些语音频道有人？'), label('List muted users in this channel.', '列出此频道中已静音的用户。')])

/** Authenticated meeting, voice and WebRTC server operations. */
export const meetingApps: AppDefinition[] = [jitsi, livekit, webrtc, mumble]
