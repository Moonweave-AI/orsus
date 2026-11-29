/** Shared fixtures and a scripted Remote port for the chat page specs. */
import { vi } from 'vitest'
import { RemoteError, type RemoteFailure, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { SpaceChatPort } from '../src/chat/port.ts'
import type {
  ChatCardView, ChatChannelList, ChatChannelView, ChatMemberView, ChatMessageView, ChatTimeline,
} from '../src/chat/types.ts'

/** A patch whose `undefined` values remove the default field. */
type Patch<T> = { [K in keyof T]?: T[K] | undefined }

function withoutUndefined<T extends object>(value: Patch<T>): T {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T
}

export const GENERATED_AT = 1_700_000_000_000
export const VIEWER = 'principal-me'

export const ME: ChatMemberView = { kind: 'human', id: VIEWER, name: 'Mika' }
export const ANALYST: ChatMemberView = { kind: 'agent', id: 'res-analyst', name: 'Analyst' }
export const BUILDER: ChatMemberView = { kind: 'agent', id: 'res-builder', name: 'Builder' }

export function channel(patch: Patch<ChatChannelView> = {}): ChatChannelView {
  return withoutUndefined<ChatChannelView>({
    id: 'chan-1',
    name: 'Product engineering',
    scopeKind: 'space',
    kind: 'channel',
    members: [ME, ANALYST, BUILDER],
    projection: true,
    canConvert: true,
    unreadCount: 0,
    pinned: false,
    hidden: false,
    muted: false,
    readOnly: false,
    ...patch,
  })
}

export function card(patch: Patch<ChatCardView> = {}): ChatCardView {
  return withoutUndefined<ChatCardView>({ act: 'cfp', to: 'Product engineering', threadId: 'thread-1', threadState: 'open', ...patch })
}

export function message(patch: Patch<ChatMessageView> = {}): ChatMessageView {
  return withoutUndefined<ChatMessageView>({
    id: 'msg-1',
    author: ANALYST,
    content: 'Plain text',
    createdAt: GENERATED_AT - 60_000,
    refs: [],
    ...patch,
  })
}

export function list(patch: Partial<ChatChannelList> = {}): ChatChannelList {
  return {
    generatedAt: GENERATED_AT, viewerId: VIEWER, candidates: [], maxGroupRecipients: 6, maxHandoffHops: 8, agentStepPollMs: 4000,
    groupRetentionDays: 30, deleted: [], contacts: [], channels: [channel()], ...patch,
  }
}

export function timeline(patch: Partial<ChatTimeline> = {}): ChatTimeline {
  return { generatedAt: GENERATED_AT, channel: channel(), messages: [message()], truncated: false, handoffs: [], sessions: [],
    attention: [], ...patch }
}

export function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

export function fail(error: RemoteFailure): RemoteResult<never> {
  return { ok: false, error }
}

export const unauthenticated = (): RemoteResult<never> => fail(new RemoteError('space-chat/unauthenticated', 'sign in', { reason: 'no peer' }))
export const invalid = (): RemoteResult<never> => fail(new RemoteError('space-chat/invalid-request', 'bad', { reason: 'content' }))
export const rejected = (code: string, source: 'chat' | 'bus' = 'chat'): RemoteResult<never> =>
  fail(new RemoteError('space-chat/rejected', 'refused', { source, code }))
export const internal = (): RemoteResult<never> => fail(new RemoteError('gateway/internal', 'boom', {}))

type Port = { [K in keyof SpaceChatPort]-?: ReturnType<typeof vi.fn<NonNullable<SpaceChatPort[K]>>> }

/** A port whose methods are spies; an override replaces the default answer and stays a spy. */
export function port(patch: Partial<SpaceChatPort> = {}): Port {
  return {
    listChannels: vi.fn<SpaceChatPort['listChannels']>(patch.listChannels ?? (() => Promise.resolve(ok(list())))),
    createChannel: vi.fn<SpaceChatPort['createChannel']>(patch.createChannel ?? (() => Promise.resolve(ok(channel({ id: 'chan-new' }))))),
    openDirect: vi.fn<SpaceChatPort['openDirect']>(patch.openDirect
      ?? (() => Promise.resolve(ok(channel({ id: 'chan-dm', name: ANALYST.name, kind: 'dm', scopeKind: 'dm', members: [ME, ANALYST] }))))),
    createGroup: vi.fn<SpaceChatPort['createGroup']>(patch.createGroup
      ?? (() => Promise.resolve(ok(channel({ id: 'chan-group', kind: 'group', scopeKind: 'group', group: { outcome: 'Ship', leadId: ANALYST.id, replyMode: 'lead', maxHops: 8, createdById: VIEWER } }))))),
    updateGroup: vi.fn<SpaceChatPort['updateGroup']>(patch.updateGroup ?? (() => Promise.resolve(ok(channel({ kind: 'group', scopeKind: 'group' }))))),
    addMember: vi.fn<SpaceChatPort['addMember']>(patch.addMember ?? (() => Promise.resolve(ok(channel({ kind: 'group', scopeKind: 'group' }))))),
    removeMember: vi.fn<SpaceChatPort['removeMember']>(patch.removeMember ?? (() => Promise.resolve(ok({ channel: channel({ kind: 'group', scopeKind: 'group' }), cancelledHandoffs: 0 })))),
    setPreference: vi.fn<SpaceChatPort['setPreference']>(patch.setPreference ?? (() => Promise.resolve(ok({ pinned: true, hidden: false, muted: false })))),
    linkSession: vi.fn<SpaceChatPort['linkSession']>(patch.linkSession
      ?? (() => Promise.resolve(ok({ sessionId: 'sess-new', linkedAt: GENERATED_AT, by: ME })))),
    stopAgents: vi.fn<SpaceChatPort['stopAgents']>(patch.stopAgents ?? (() => Promise.resolve(ok({ stopped: [] })))),
    stopHandoff: vi.fn<SpaceChatPort['stopHandoff']>(patch.stopHandoff ?? (() => Promise.resolve(ok({ threadId: 'thread-1', threadState: 'frozen' as const })))),
    searchMessages: vi.fn<SpaceChatPort['searchMessages']>(patch.searchMessages ?? (() => Promise.resolve(ok({ items: [], hasMore: false })))),
    workContext: vi.fn<SpaceChatPort['workContext']>(patch.workContext ?? (() => Promise.resolve(ok({ prompt: '[CHAT CONTEXT]\n\n' })))),
    leaveGroup: vi.fn<SpaceChatPort['leaveGroup']>(patch.leaveGroup
      ?? (() => Promise.resolve(ok({ channel: channel({ kind: 'group', scopeKind: 'group', readOnly: true }), cancelledHandoffs: 0 })))),
    deleteGroup: vi.fn<SpaceChatPort['deleteGroup']>(patch.deleteGroup ?? (() => Promise.resolve(ok({ deletedAt: GENERATED_AT })))),
    restoreGroup: vi.fn<SpaceChatPort['restoreGroup']>(patch.restoreGroup ?? (() => Promise.resolve(ok(channel({ kind: 'group', scopeKind: 'group' }))))),
    editMessage: vi.fn<SpaceChatPort['editMessage']>(patch.editMessage ?? (() => Promise.resolve(ok(message())))),
    deleteMessage: vi.fn<SpaceChatPort['deleteMessage']>(patch.deleteMessage ?? (() => Promise.resolve(ok(message({ deleted: { by: ME, at: GENERATED_AT } }))))),
    restoreMessage: vi.fn<SpaceChatPort['restoreMessage']>(patch.restoreMessage ?? (() => Promise.resolve(ok(message())))),
    reactMessage: vi.fn<SpaceChatPort['reactMessage']>(patch.reactMessage ?? (() => Promise.resolve(ok(message())))),
    pinMessage: vi.fn<SpaceChatPort['pinMessage']>(patch.pinMessage ?? (() => Promise.resolve(ok(message({ pinned: { by: ME, at: GENERATED_AT } }))))),
    markRead: vi.fn<SpaceChatPort['markRead']>(patch.markRead ?? (() => Promise.resolve(ok({ unreadCount: 0 })))),
    listReferences: vi.fn<SpaceChatPort['listReferences']>(patch.listReferences ?? (() => Promise.resolve(ok({ items: [], agents: [] })))),
    getAttachment: vi.fn<SpaceChatPort['getAttachment']>(patch.getAttachment ?? (() => Promise.resolve(invalid()))),
    getTimeline: vi.fn<SpaceChatPort['getTimeline']>(patch.getTimeline ?? (() => Promise.resolve(ok(timeline())))),
    getRunReply: vi.fn<NonNullable<SpaceChatPort['getRunReply']>>(patch.getRunReply
      ?? (() => Promise.resolve(ok({ status: 'unavailable' as const })))),
    post: vi.fn<SpaceChatPort['post']>(patch.post ?? (() => Promise.resolve(ok({ message: message({ id: 'msg-new', author: ME, content: 'hi' }), deliveries: [] })))),
    convertToTask: vi.fn<SpaceChatPort['convertToTask']>(patch.convertToTask ?? (() => Promise.resolve(ok({ taskId: 'task-1', backlink: 'written' as const })))),
    reassign: vi.fn<SpaceChatPort['reassign']>(patch.reassign ?? (() => Promise.resolve(ok({ taskWrite: 'not-linked' as const })))),
    freeze: vi.fn<SpaceChatPort['freeze']>(patch.freeze ?? (() => Promise.resolve(ok({ threadId: 'thread-1', threadState: 'frozen' as const })))),
    escalate: vi.fn<SpaceChatPort['escalate']>(patch.escalate ?? (() => Promise.resolve(ok({ threadId: 'thread-1', threadState: 'open' as const, target: 'Lead' })))),
  }
}
