/** An invented WeChat account served from memory, with a change stream the test drives. */
import { vi } from 'vitest'
import { render } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type {
  WechatChangeMarker, WechatContact, WechatConversation, WechatGroupMember, WechatMessage,
} from '@moonweaveai/orsus-experimental-messages/capture-types'
import type { WechatSetupCandidateId, WechatSetupState } from '@moonweaveai/orsus-feed-collector/types'
import { WechatController, type WechatLimits } from '../src/client/wechat/controller.ts'
import type { WechatListOptions, WechatRemote } from '../src/client/wechat/remote.ts'
import { WeChatPage } from '../src/client/wechat/WeChatPage.tsx'
import { en, zh } from '../src/client/wechat/locales.ts'

export const limits: WechatLimits = {
  listPageSize: 2, messagePageSize: 3, memberPageSize: 2, catchUpPages: 3, reconnectInitialMs: 100, reconnectMaxMs: 400,
  searchDebounceMs: 0, imageCacheEntries: 1,
}

export const candidate = 'candidate-1' as WechatSetupCandidateId

export function message(n: number, patch: Partial<WechatMessage> = {}): WechatMessage {
  return {
    messageId: `m${String(n).padStart(3, '0')}`, conversationId: 'room@chatroom', senderId: 'ada', senderName: 'Ada',
    fromSelf: false, text: `line ${n}`, occurredAt: new Date(Date.UTC(2026, 0, 5, 10, n)).toISOString(), attachments: [], ...patch,
  }
}

export function contact(id: string, name: string, patch: Partial<WechatContact> = {}): WechatContact {
  return {
    contactId: id, conversationId: id, kind: 'friend', name, nickname: null, remark: null, alias: null, memberCount: null, ...patch,
  }
}

const member = (id: string, patch: Partial<WechatGroupMember> = {}): WechatGroupMember =>
  ({ contactId: id, name: id, memberName: null, nickname: null, remark: null, friend: false, owner: false, ...patch })

function page<T>(items: readonly T[], options: { cursor?: string; limit: number }): { items: T[]; nextCursor: string | null } {
  const start = Number(options.cursor ?? 0)
  const end = start + options.limit
  return { items: items.slice(start, end), nextCursor: end < items.length ? String(end) : null }
}

/** A change stream fed by the test; `fail` ends the current connection with an error. */
function channel() {
  let waiting: ((value: WechatChangeMarker | Error) => void) | undefined
  const queued: (WechatChangeMarker | Error)[] = []
  const send = (value: WechatChangeMarker | Error): void => {
    if (waiting) { waiting(value); waiting = undefined } else queued.push(value)
  }
  return {
    push: (messages: string, contacts = 'c1') => { send({ messages, contacts }) },
    fail: () => { send(new Error('lost')) },
    async *open(signal: AbortSignal): AsyncIterable<WechatChangeMarker> {
      while (!signal.aborted) {
        const value = queued.shift() ?? await new Promise<WechatChangeMarker | Error>((resolve) => {
          waiting = resolve
          signal.addEventListener('abort', () => { resolve(new Error('aborted')) }, { once: true })
        })
        if (value instanceof Error) throw value
        yield value
      }
    },
  }
}

export function fakeAccount() {
  const changes = channel()
  const data = {
    locked: 0,
    accounts: ['wxid_invented'],
    messages: {
      'room@chatroom': [message(1), message(2), message(3), message(4, { fromSelf: true, senderName: null })],
    } as Record<string, WechatMessage[]>,
    friends: [contact('bo', 'Bo', { remark: 'Bo', nickname: 'Robert', alias: 'bo_alias' }), contact('cy', 'Cy'), contact('dee', 'Dee')],
    groups: [contact('room@chatroom', 'Reading circle', { kind: 'group', memberCount: 3 })],
    members: [member('ada', { name: 'Ada', memberName: 'Countess', owner: true, friend: true }), member('bo'), member('cy')],
  }
  const newest = (id: string): WechatMessage[] => [...data.messages[id] ?? []].reverse()
  const conversations = (): WechatConversation[] => Object.keys(data.messages).flatMap((id) => {
    const known = [...data.groups, ...data.friends].find(row => row.conversationId === id)
    const [lastMessage] = newest(id)
    return lastMessage === undefined ? [] : [{
      conversationId: id, name: known?.name ?? id, kind: known?.kind ?? null, memberCount: known?.memberCount ?? null, lastMessage,
    }]
  })
  const match = <T extends { name: string | null }>(rows: readonly T[], options: WechatListOptions): T[] =>
    rows.filter(row => options.search === undefined || (row.name ?? '').toLowerCase().includes(options.search.toLowerCase()))
  const ready: WechatSetupState = { status: 'ready', candidates: [{ id: candidate, label: 'invented account' }] }
  const remote = {
    accounts: vi.fn(async () => data.accounts.map(accountId => ({
      accountId, sourceId: 'source', health: {
        id: 'source', enabled: true, state: 'waiting' as const, observations: 1, lastSuccessMs: null, error: null,
        lockedDatabases: data.locked,
      },
    }))),
    conversations: vi.fn(async (_account: string, options: WechatListOptions) => page(match(conversations(), options), options)),
    messages: vi.fn(async (_account: string, id: string, options: { cursor?: string; limit: number }) => page(newest(id), options)),
    contacts: vi.fn(async (_account: string, options: WechatListOptions) => ({
      ...page(match(options.kind === 'group' ? data.groups : data.friends, options), options),
      counts: { friend: data.friends.length, group: data.groups.length, official: 0, other: 0 }, version: 'c1',
    })),
    group: vi.fn(async (_account: string, id: string, options: { cursor?: string; limit: number }) => {
      const found = data.groups.find(row => row.conversationId === id)
      const members = page(found ? data.members : [], options)
      return {
        group: found ? { ...found, ownerId: 'ada', ownerName: 'Ada', announcement: 'Bring a book' } : null,
        members: members.items, nextCursor: members.nextCursor,
      }
    }),
    image: vi.fn(async (_account: string, _media: string) => ({ mediaType: 'image/png', base64: 'aGVsbG8=' })),
    follow: vi.fn((_account: string, signal: AbortSignal) => changes.open(signal)),
    discover: vi.fn(async (): Promise<WechatSetupState> => ready),
    connect: vi.fn(async (): Promise<WechatSetupState> => ready),
  } satisfies WechatRemote
  return { remote, data, changes, ready }
}

export function address() {
  let hash = '#/wechat'
  const listeners = new Set<() => void>()
  return {
    read: () => hash,
    write: (next: string) => { hash = next; for (const listener of listeners) listener() },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}

export function renderPage(account = fakeAccount(), options: { language?: 'en' | 'zh'; hash?: string } = {}) {
  const route = address()
  if (options.hash !== undefined) route.write(options.hash)
  const controller = new WechatController(account.remote, route, limits)
  const openSettings = vi.fn<() => void>()
  const view = render(<WeChatPage t={makeTranslate(options.language === 'zh' ? zh : en)} useWechat={bindSnapshotSelector(controller.store)}
    commands={controller} openSettings={openSettings} />)
  return { ...account, route, controller, openSettings, view }
}
