/** Matrix: rooms, messages, and real-time sync through the Client-Server API v3. */

import { randomUUID } from 'node:crypto'
import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import type { AppContext, AppEvent, LocalText, OperationDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

const WhoAmI = z.object({ user_id: z.string(), device_id: z.string().nullish() })
const Versions = z.object({ versions: z.array(z.string()) })
const JoinedRooms = z.object({ joined_rooms: z.array(z.string()) })
const RoomIdResponse = z.object({ room_id: z.string() })
const EventIdResponse = z.object({ event_id: z.string() })

const StateEvent = z.object({
  type: z.string(),
  state_key: z.string().nullish(),
  content: z.record(z.string(), z.unknown()).default({}),
})

const EventContent = z.object({
  msgtype: z.string().nullish(),
  body: z.string().nullish(),
  name: z.string().nullish(),
  alias: z.string().nullish(),
  redacts: z.string().nullish(),
})

const RoomEvent = z.object({
  event_id: z.string(),
  type: z.string(),
  sender: z.string(),
  origin_server_ts: z.number(),
  redacts: z.string().nullish(),
  content: EventContent.default({}),
})

const MessagesPage = z.object({
  start: z.string().nullish(),
  end: z.string().nullish(),
  chunk: z.array(RoomEvent),
})

const SyncRoom = z.object({
  state: z.object({ events: z.array(StateEvent).default([]) }).nullish(),
  timeline: z.object({ events: z.array(RoomEvent).default([]) }).nullish(),
})

const SyncResponse = z.object({
  next_batch: z.string(),
  rooms: z.object({
    join: z.record(z.string(), SyncRoom).nullish(),
    leave: z.record(z.string(), z.unknown()).nullish(),
  }).nullish(),
})

const roomId = z.string().regex(/^![^\s/]+$/u).describe('Matrix room id, such as !abc:example.com')
const roomIdOrAlias = z.string().regex(/^[!#][^\s/]+$/u).describe('Matrix room id (!id:server) or room alias (#name:server)')
const eventId = z.string().regex(/^\$[^\s/]+$/u).describe('Matrix event id, such as $event1')

const MESSAGE_PAGE_SIZE = 50
const MAX_EMPTY_MESSAGE_PAGES = 10

interface RoomSnapshot {
  name: string
  alias: string
  readonly messages: Map<string, z.infer<typeof RoomEvent>>
}

function applySyncRoom(snapshot: RoomSnapshot, room: z.infer<typeof SyncRoom>): void {
  for (const stateEvent of room.state?.events ?? []) {
    if (stateEvent.type === 'm.room.name') snapshot.name = stringField(stateEvent.content, 'name')
    else if (stateEvent.type === 'm.room.canonical_alias') snapshot.alias = stringField(stateEvent.content, 'alias')
  }
  for (const event of room.timeline?.events ?? []) {
    if (event.type === 'm.room.name' && typeof event.content.name === 'string') {
      snapshot.name = event.content.name
    } else if (event.type === 'm.room.canonical_alias' && typeof event.content.alias === 'string') {
      snapshot.alias = event.content.alias
    } else if (event.type === 'm.room.message') {
      snapshot.messages.set(event.event_id, event)
    } else if (event.type === 'm.room.redaction') {
      const target = event.redacts ?? event.content.redacts
      if (target != null) {
        const existing = snapshot.messages.get(target)
        if (existing !== undefined) snapshot.messages.set(target, { ...existing, content: {} })
      }
    }
  }
}

function stringField(record: Readonly<Record<string, unknown>>, key: string): string {
  const value = record[key]
  return typeof value === 'string' ? value : ''
}

function formatMatrixBody(content: z.infer<typeof EventContent>): string {
  const body = content.body?.trim() ?? ''
  const msgtype = content.msgtype ?? 'm.text'
  if (msgtype === 'm.image') return body !== '' ? `[图片: ${body}]` : '[图片]'
  if (msgtype === 'm.audio') return body !== '' ? `[语音: ${body}]` : '[语音]'
  if (msgtype === 'm.video') return body !== '' ? `[视频: ${body}]` : '[视频]'
  if (msgtype === 'm.file') return body !== '' ? `[文件: ${body}]` : '[文件]'
  if (msgtype === 'm.location') return body !== '' ? `[位置: ${body}]` : '[位置]'
  return body
}

function formatMessage(event: z.infer<typeof RoomEvent>) {
  return {
    eventId: event.event_id,
    sender: event.sender,
    type: event.content.msgtype ?? event.type,
    body: clip(formatMatrixBody(event.content)),
    at: new Date(event.origin_server_ts).toISOString(),
  }
}

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'rooms.list',
    title: { en: 'List joined rooms', zh: '列出已加入的房间' },
    description: 'List the Matrix room ids the account has joined. Returns room ids up to the item limit.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const { joined_rooms } = await http.json(JoinedRooms, { path: '_matrix/client/v3/joined_rooms' })
      return {
        more: joined_rooms.length > maxItems,
        data: joined_rooms.slice(0, maxItems).map(id => ({ roomId: id })),
      }
    },
  }),
  operation({
    id: 'rooms.read',
    title: { en: 'Read room details', zh: '读取房间信息' },
    description: 'Read a room state summary including name, topic, canonical alias, encryption status, and joined member count.',
    effect: 'read',
    input: z.strictObject({ roomId }),
    async run({ http }, input) {
      const events = await http.json(z.array(StateEvent), { path: '_matrix/client/v3/rooms/{roomId}/state', params: { roomId: input.roomId } })
      let name = ''
      let topic = ''
      let alias = ''
      let encrypted = false
      let members = 0
      for (const event of events) {
        if (event.type === 'm.room.name') name = stringField(event.content, 'name')
        else if (event.type === 'm.room.topic') topic = stringField(event.content, 'topic')
        else if (event.type === 'm.room.canonical_alias') alias = stringField(event.content, 'alias')
        else if (event.type === 'm.room.encryption') encrypted = true
        else if (event.type === 'm.room.member' && stringField(event.content, 'membership') === 'join') members++
      }
      return {
        data: { roomId: input.roomId, name, topic: clip(topic, 500), alias, encrypted, members },
      }
    },
  }),
  operation({
    id: 'messages.recent',
    title: { en: 'Read recent messages', zh: '读取最近消息' },
    description: 'Read recent messages across joined Matrix rooms from a sync snapshot, newest first, with room names and senders.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const filter = JSON.stringify({
        room: {
          timeline: { types: ['m.room.message'], limit: 10 },
          state: { types: ['m.room.name', 'm.room.canonical_alias'], lazy_load_members: true },
          ephemeral: { types: [] },
          account_data: { types: [] },
        },
        presence: { types: [] },
        account_data: { types: [] },
      })
      const initial = await http.json(SyncResponse, {
        path: '_matrix/client/v3/sync',
        query: { timeout: 0, filter },
      })
      // Follow up with `since` to catch up past cached initial-sync snapshots (Conduit caches `since`-less /sync per device).
      const delta = await http.json(SyncResponse, {
        path: '_matrix/client/v3/sync',
        query: { timeout: 0, filter, since: initial.next_batch },
      })
      const snapshots = new Map<string, RoomSnapshot>()
      const ensureRoom = (id: string): RoomSnapshot => {
        let entry = snapshots.get(id)
        if (entry === undefined) {
          entry = { name: '', alias: '', messages: new Map() }
          snapshots.set(id, entry)
        }
        return entry
      }
      for (const [joinedRoomId, room] of Object.entries(initial.rooms?.join ?? {})) {
        applySyncRoom(ensureRoom(joinedRoomId), room)
      }
      for (const leftRoomId of Object.keys(delta.rooms?.leave ?? {})) {
        snapshots.delete(leftRoomId)
      }
      for (const [joinedRoomId, room] of Object.entries(delta.rooms?.join ?? {})) {
        applySyncRoom(ensureRoom(joinedRoomId), room)
      }
      const collected: Array<{ readonly roomId: string; readonly room: string; readonly event: z.infer<typeof RoomEvent> }> = []
      for (const [joinedRoomId, snapshot] of snapshots) {
        const label = snapshot.name || snapshot.alias || joinedRoomId
        for (const event of snapshot.messages.values()) {
          collected.push({ roomId: joinedRoomId, room: label, event })
        }
      }
      collected.sort((left, right) => right.event.origin_server_ts - left.event.origin_server_ts)
      return {
        more: collected.length > maxItems,
        data: collected.slice(0, maxItems).map(item => ({
          ...formatMessage(item.event),
          roomId: item.roomId,
          room: item.room,
        })),
      }
    },
  }),
  operation({
    id: 'messages.list',
    title: { en: 'Read room messages', zh: '读取房间消息' },
    description: 'Read messages from a Matrix room in backwards or forwards order. Returns event ids, senders, timestamps, and message text.',
    effect: 'read',
    input: z.strictObject({
      roomId,
      direction: z.enum(['b', 'f']).default('b').describe('Pagination direction: b for backwards (newest first) or f for forwards'),
      from: z.string().min(1).optional().describe('Pagination token from an earlier call or sync'),
    }),
    async run({ http, maxItems }, input) {
      const filter = JSON.stringify({ types: ['m.room.message'] })
      const items: z.infer<typeof RoomEvent>[] = []
      let from = input.from
      let more = false
      let emptyFilteredPages = 0
      // Paginate raw chunks directly so servers that ignore the `filter` parameter (such as Conduit) still skip state-event pages.
      for (;;) {
        const page = await http.json(MessagesPage, {
          path: '_matrix/client/v3/rooms/{roomId}/messages',
          params: { roomId: input.roomId },
          query: { dir: input.direction, limit: MESSAGE_PAGE_SIZE, from, filter },
        })
        const messages = page.chunk.filter(event => event.type === 'm.room.message')
        items.push(...messages)
        const next = page.end != null && page.end !== '' && page.end !== page.start && page.end !== from ? page.end : undefined
        if (items.length > maxItems) {
          more = true
          break
        }
        if (next === undefined || page.chunk.length === 0) break
        emptyFilteredPages = messages.length === 0 ? emptyFilteredPages + 1 : 0
        if (emptyFilteredPages >= MAX_EMPTY_MESSAGE_PAGES) {
          more = true
          break
        }
        from = next
      }
      return { more, data: items.slice(0, maxItems).map(formatMessage) }
    },
  }),
  operation({
    id: 'messages.send',
    title: { en: 'Send a message', zh: '发送消息' },
    description: 'Send a plain text or notice message to a Matrix room (accepts `roomId`/`body` or `chat`/`text`), optionally replying to an earlier event. Returns the new event id.',
    effect: 'send',
    input: z.strictObject({
      roomId: roomId.optional(),
      chat: roomId.optional().describe('Alias for roomId used by automated chat bridges'),
      body: z.string().min(1).optional().describe('Plain text message body'),
      text: z.string().min(1).optional().describe('Alias for body used by automated chat bridges'),
      msgtype: z.enum(['m.text', 'm.notice']).default('m.text').describe('Matrix message type: m.text or m.notice'),
      replyTo: eventId.optional().describe('Event id to reply to'),
    })
      .refine(input => (input.roomId !== undefined || input.chat !== undefined) && (input.body !== undefined || input.text !== undefined), 'Provide roomId/chat and body/text')
      .transform(input => ({ ...input, roomId: input.roomId ?? input.chat ?? '', body: input.body ?? input.text ?? '' })),
    preview: input => [
      `Send ${input.msgtype === 'm.notice' ? 'notice' : 'message'} to ${input.roomId}`,
      ...input.replyTo === undefined ? [] : [`Reply to: ${input.replyTo}`],
      '',
      input.body,
    ].join('\n'),
    async run({ http }, input) {
      const targetRoom = input.roomId
      const contentBody = input.body
      const payload = {
        msgtype: input.msgtype,
        body: contentBody,
        ...input.replyTo === undefined ? {} : { 'm.relates_to': { 'm.in_reply_to': { event_id: input.replyTo } } },
      }
      const { event_id } = await http.json(EventIdResponse, {
        method: 'PUT',
        path: '_matrix/client/v3/rooms/{roomId}/send/{eventType}/{txnId}',
        params: { roomId: targetRoom, eventType: 'm.room.message', txnId: randomUUID() },
        json: payload,
      })
      return { data: { roomId: targetRoom, eventId: event_id } }
    },
  }),
  operation({
    id: 'messages.redact',
    title: { en: 'Redact a message', zh: '撤回消息' },
    description: 'Redact a message or event in a Matrix room so its content is removed. Returns the redaction event id.',
    effect: 'delete',
    input: z.strictObject({
      roomId,
      eventId,
      reason: z.string().max(500).optional().describe('Optional reason shown with the redaction'),
    }),
    preview: input => [
      `Redact event ${input.eventId} in ${input.roomId}`,
      ...input.reason === undefined ? [] : [`Reason: ${input.reason}`],
    ].join('\n'),
    // An event id is valid across the server, so the event itself says which room it is in.
    async locate({ http }, input) {
      const event = await http.json(z.object({ room_id: z.string() }), {
        path: '_matrix/client/v3/rooms/{roomId}/event/{eventId}', params: { roomId: input.roomId, eventId: input.eventId },
      })
      return [event.room_id]
    },
    async run({ http }, input) {
      const { event_id } = await http.json(EventIdResponse, {
        method: 'PUT',
        path: '_matrix/client/v3/rooms/{roomId}/redact/{eventId}/{txnId}',
        params: { roomId: input.roomId, eventId: input.eventId, txnId: randomUUID() },
        json: input.reason === undefined ? {} : { reason: input.reason },
      })
      return { data: { roomId: input.roomId, redactedEventId: input.eventId, eventId: event_id } }
    },
  }),
  operation({
    id: 'rooms.create',
    title: { en: 'Create a room', zh: '创建房间' },
    description: 'Create a new Matrix room with an optional topic, visibility, and invite list. Returns the new room id.',
    effect: 'write',
    input: z.strictObject({
      name: z.string().min(1).max(255).describe('Display name of the new room'),
      topic: z.string().max(1000).optional().describe('Short room topic'),
      visibility: z.enum(['private', 'public']).default('private').describe('Whether the room appears in the public directory'),
      invite: z.array(z.string().regex(/^@[^\s:]+:[^\s]+$/u)).max(50).optional().describe('Matrix user ids to invite'),
    }),
    preview: input => [
      `Create ${input.visibility} Matrix room "${input.name}"`,
      ...input.topic === undefined ? [] : [`Topic: ${input.topic}`],
      ...input.invite === undefined || input.invite.length === 0 ? [] : [`Invite: ${input.invite.join(', ')}`],
    ].join('\n'),
    async run({ http }, input) {
      const { room_id } = await http.json(RoomIdResponse, {
        method: 'POST',
        path: '_matrix/client/v3/createRoom',
        json: {
          name: input.name,
          visibility: input.visibility,
          ...input.topic === undefined ? {} : { topic: input.topic },
          ...input.invite === undefined ? {} : { invite: input.invite },
        },
      })
      return { data: { roomId: room_id, name: input.name } }
    },
  }),
  operation({
    id: 'rooms.join',
    title: { en: 'Join a room', zh: '加入房间' },
    description: 'Join a Matrix room by its room id or alias. Returns the joined room id.',
    effect: 'write',
    input: z.strictObject({ roomIdOrAlias }),
    preview: input => `Join Matrix room ${input.roomIdOrAlias}`,
    async run({ http }, input) {
      const { room_id } = await http.json(RoomIdResponse, {
        method: 'POST',
        path: '_matrix/client/v3/join/{roomIdOrAlias}',
        params: { roomIdOrAlias: input.roomIdOrAlias },
        json: {},
      })
      return { data: { roomId: room_id } }
    },
  }),
  operation({
    id: 'rooms.leave',
    title: { en: 'Leave a room', zh: '退出房间' },
    description: 'Leave a joined Matrix room. Returns the room id.',
    effect: 'write',
    input: z.strictObject({ roomId }),
    preview: input => `Leave Matrix room ${input.roomId}`,
    async run({ http }, input) {
      await http.send({
        method: 'POST',
        path: '_matrix/client/v3/rooms/{roomId}/leave',
        params: { roomId: input.roomId },
        json: {},
      })
      return { data: { roomId: input.roomId, left: true } }
    },
  }),
]

const MESSAGE_FIELDS = {
  roomId: { en: 'Room', zh: '房间' },
  eventId: { en: 'Event', zh: '事件' },
  sender: { en: 'Sender', zh: '发送者' },
  body: { en: 'Message', zh: '消息内容' },
  msgtype: { en: 'Type', zh: '消息类型' },
} as const satisfies Record<string, LocalText>

async function pollMatrix(
  context: AppContext, cursor: string | undefined,
): Promise<{ readonly events: readonly AppEvent[]; readonly cursor: string }> {
  const filter = JSON.stringify({
    room: {
      timeline: { types: ['m.room.message'], limit: cursor === undefined ? 0 : 50 },
      state: { types: [] },
      ephemeral: { types: [] },
      account_data: { types: [] },
    },
    presence: { types: [] },
    account_data: { types: [] },
  })
  const sync = await context.http.json(SyncResponse, {
    path: '_matrix/client/v3/sync',
    query: { timeout: 0, filter, since: cursor },
  })
  if (cursor === undefined) {
    const head = await context.http.json(SyncResponse, {
      path: '_matrix/client/v3/sync',
      query: { timeout: 0, filter, since: sync.next_batch },
    })
    return { events: [], cursor: head.next_batch }
  }
  const events: AppEvent[] = []
  for (const [joinedRoomId, room] of Object.entries(sync.rooms?.join ?? {})) {
    for (const item of room.timeline?.events ?? []) {
      if (item.type !== 'm.room.message') continue
      const body = formatMatrixBody(item.content)
      const msgtype = item.content.msgtype ?? 'm.text'
      events.push({
        id: `message.received/${item.event_id}`,
        trigger: 'message.received',
        title: clip(body, 120) || joinedRoomId,
        subject: joinedRoomId,
        at: item.origin_server_ts,
        actor: item.sender,
        data: {
          roomId: joinedRoomId, chat: joinedRoomId, eventId: item.event_id, sender: item.sender,
          body: clip(body), text: clip(body), msgtype,
        },
      })
    }
  }
  events.sort((left, right) => left.at - right.at)
  return { events, cursor: sync.next_batch }
}

const presentation: AppPresentation = {
  accent: '#000000',
  views: [
    {
      id: 'recent',
      title: { en: 'Recent messages', zh: '最近消息' },
      operation: 'messages.recent',
      input: {},
      empty: { en: 'No recent messages', zh: '暂无最近消息' },
    },
    {
      id: 'rooms',
      title: { en: 'Rooms', zh: '房间' },
      operation: 'rooms.list',
      input: {},
      empty: { en: 'No joined rooms', zh: '尚未加入房间' },
    },
  ],
  results: {
    'rooms.list': { kind: 'items', title: 'roomId' },
    'rooms.read': {
      kind: 'table',
      columns: [
        { field: 'name', label: { en: 'Name', zh: '名称' } },
        { field: 'alias', label: { en: 'Alias', zh: '别名' } },
        { field: 'topic', label: { en: 'Topic', zh: '主题' } },
        { field: 'encrypted', label: { en: 'Encrypted', zh: '加密' } },
        { field: 'members', label: { en: 'Members', zh: '成员数' } },
      ],
    },
    'messages.recent': { kind: 'messages', author: 'sender', text: 'body', at: 'at', place: 'room' },
    'messages.list': { kind: 'messages', author: 'sender', text: 'body', at: 'at' },
  },
  drafts: {
    'messages.send': { kind: 'message', to: ['roomId'], text: 'body' },
    'rooms.create': { kind: 'entry', title: 'name', text: 'topic', details: ['visibility'] },
  },
  scope: {
    title: { en: 'Rooms', zh: '房间' },
    operation: 'rooms.list',
    input: {},
    value: 'roomId',
    parameter: 'roomId',
  },
}

/** The Matrix app. */
export const matrix = defineApp({
  id: 'matrix',
  name: 'Matrix',
  summary: { en: 'Open federated chat rooms and messages on your homeserver', zh: '自有服务器上的开放联邦聊天室与消息' },
  family: 'messages',
  cost: 'free',
  mark: 'matrix',
  server: { kind: 'self-hosted', placeholder: 'https://matrix.example.com' },
  auth: [tokenAuth({
    help: {
      en: '1. Sign in to your Matrix homeserver (Element, Cinny, Synapse, Conduit).\n2. Open Settings -> Help & About -> Access Token (or create a bot account token) and paste it below.\n3. Orsus syncs all joined rooms, all message types (text, image, audio, video, file, location), and sends replies in real time.',
      zh: '1. 登录你的 Matrix 服务器（Element、Synapse、Conduit 等）。\n2. 在「设置 -> 帮助与关于 -> 访问令牌」复制账号或机器人令牌并粘贴下方。\n3. Orsus 将实时同步全部房间、全类型消息（文字/图片/语音/视频/文件/位置）并支持自动回复。',
    },
  })],
  operations,
  events: {
    triggers: [
      { id: 'message.received', title: { en: 'A message is received', zh: '收到新消息' }, fields: MESSAGE_FIELDS },
    ],
    poll: pollMatrix,
  },
  presentation,
  examples: [
    { en: 'Summarize the latest discussion in !eng:example.com since yesterday', zh: '总结 !eng:example.com 房间昨天以来的讨论' },
    { en: 'Post the release checklist to our Matrix engineering room', zh: '将发布检查清单发送到 Matrix 工程房间' },
    { en: 'Create a private incident room and invite the on-call engineers', zh: '创建私有故障处理房间并邀请值班工程师' },
  ],
  tested: 'Conduit 0.10.18',
  async check({ http }) {
    const whoami = await http.json(WhoAmI, { path: '_matrix/client/v3/account/whoami' })
    const versions = await http.json(Versions, { path: '_matrix/client/versions' })
    const latest = versions.versions.at(-1)
    return { account: whoami.user_id, ...latest === undefined ? {} : { version: latest } }
  },
})
