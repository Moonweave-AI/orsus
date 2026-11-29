/** Host fixtures for the chat controller specs: a Context with scripted services and a verified Space member. */
import { afterEach, beforeEach, expect, vi, type Mock } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import * as peerAuth from '@moonweaveai/dsh-experimental-space-peer-auth'
import { Config, SpaceChatController, type SpaceChatControllerConfigInput } from '../src/chat/controller.ts'

/** The frozen clock of every controller spec. */
export const NOW = new Date('2026-11-12T15:00:00.000Z')
/** The Space of the verified member. */
export const SPACE = 'space-1'
/** The verified member's principal id. */
export const ME = 'principal-me'
const roots: Context[] = []

/**
 * Freeze the clock, bind the mocked Peer verification to the member, and dispose fixtures after each test. The calling
 * spec mocks `@moonweaveai/dsh-experimental-space-peer-auth` with a `verifiedSpaceMember` spy.
 */
export function useHostLifecycle(): void {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    vi.mocked(peerAuth.verifiedSpaceMember).mockReturnValue({ kind: 'space-member', spaceId: SPACE, principalId: ME } as never)
  })
  afterEach(async () => {
    vi.useRealTimers()
    await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
    vi.mocked(peerAuth.verifiedSpaceMember).mockReset()
  })
}

/** A human chat member reference. */
export const human = (principal: string) => ({ kind: 'human' as const, principal })
/** An agent chat member reference. */
export const agent = (resident: string) => ({ kind: 'agent' as const, resident })

/** A stored space channel with the viewer and two agents; the patch overrides fields. */
export function chatChannel(patch: Record<string, unknown> = {}) {
  return {
    id: 'chan-1', scope: { kind: 'space', ref: SPACE }, members: [human(ME), agent('r1'), agent('r2')], projectionOf: 'circ-1', ...patch,
  }
}

/** A stored message by the first agent; the patch overrides fields. */
export function stored(id: string, patch: Record<string, unknown> = {}) {
  return { id, channelId: 'chan-1', author: agent('r1'), content: `text ${id}`, refs: [], createdAt: 10, ...patch }
}

/** A bus envelope addressed to the projected circle; the patch overrides fields. */
export function envelope(id: string, patch: Record<string, unknown> = {}) {
  return { id, threadId: 'thread-1', act: 'cfp', to: { kind: 'circle', id: 'circ-1' }, ...patch }
}

/** Scripted state behind one controller fixture. */
export interface Options {
  readonly channels?: readonly object[]
  readonly channel?: object | undefined
  readonly messages?: readonly object[]
  readonly threads?: readonly object[]
  readonly envelopes?: readonly object[]
  readonly config?: SpaceChatControllerConfigInput
  readonly invocation?: object | undefined
  readonly principals?: Readonly<Record<string, string>>
  readonly brokenPrincipal?: boolean
  readonly spaceMembers?: readonly { readonly principalId: string; readonly status: string }[]
  readonly directs?: readonly object[]
  readonly residents?: Readonly<Record<string, string>>
  readonly residentThreads?: readonly { readonly residentId: string; readonly sessionId: string; readonly topicKey: string }[]
  readonly approvals?: readonly object[]
}

/** Scripted `spaceChat` service methods. */
type SpaceChatMethod =
  | 'channels'
  | 'channel'
  | 'messages'
  | 'unreadCounts'
  | 'directs'
  | 'preferences'
  | 'latestMessages'
  | 'handoffs'
  | 'sessionLinks'
  | 'linkSession'
  | 'groupLimits'
  | 'deletedGroups'
  | 'leaveGroup'
  | 'deleteGroup'
  | 'restoreGroup'
  | 'editMessage'
  | 'deleteMessage'
  | 'restoreMessage'
  | 'toggleReaction'
  | 'setPinned'
  | 'createGroup'
  | 'updateGroup'
  | 'addMember'
  | 'removeMember'
  | 'setPreference'
  | 'stopHandoff'
  | 'stopAgents'
  | 'openDirect'
  | 'markRead'
  | 'postMessage'
  | 'convertToTask'
  | 'reassign'
  | 'freeze'
  | 'escalate'

/** A controller over a Context whose services are scripted from the options. */
export function fixture(options: Options = {}): {
  readonly controller: SpaceChatController
  readonly ctx: Context
  readonly spaceChat: Record<SpaceChatMethod, Mock>
  readonly agentBus: Record<'threads' | 'read', Mock>
} {
  const ctx = new Context()
  roots.push(ctx)
  const invocation = 'invocation' in options ? options.invocation : { peer: {} }
  ctx.root.accessor('invocation', { get: () => invocation })
  const agentBus = {
    threads: vi.fn(() => options.threads ?? [{ id: 'thread-1', state: 'open' }]),
    read: vi.fn(() => ({ envelopes: options.envelopes ?? [] })),
  }
  const spaceChat = {
    channels: vi.fn(() => options.channels ?? [chatChannel()]),
    channel: vi.fn(() => 'channel' in options ? options.channel : chatChannel()),
    messages: vi.fn((_channelId: string): readonly object[] => options.messages ?? []),
    unreadCounts: vi.fn(() => new Map([['chan-1', 3]])),
    directs: vi.fn(() => options.directs ?? []),
    preferences: vi.fn(() => new Map()),
    latestMessages: vi.fn(() => new Map()),
    handoffs: vi.fn((_channelId: string): readonly object[] => []),
    sessionLinks: vi.fn((): readonly object[] => []),
    linkSession: vi.fn(),
    groupLimits: vi.fn(() => ({ maxGroupRecipients: 6, maxHandoffHops: 4, groupRetentionDays: 30 })),
    deletedGroups: vi.fn((): readonly object[] => []),
    leaveGroup: vi.fn(),
    deleteGroup: vi.fn(),
    restoreGroup: vi.fn(),
    editMessage: vi.fn(),
    deleteMessage: vi.fn(),
    restoreMessage: vi.fn(),
    toggleReaction: vi.fn(),
    setPinned: vi.fn(),
    createGroup: vi.fn(),
    updateGroup: vi.fn(),
    addMember: vi.fn(),
    removeMember: vi.fn(),
    setPreference: vi.fn(),
    stopHandoff: vi.fn(),
    stopAgents: vi.fn(),
    openDirect: vi.fn(),
    markRead: vi.fn(async (_channelId: string, _through: string, _actor: ReturnType<typeof human>, authorize: () => void) => {
      authorize()
      return 1
    }),
    postMessage: vi.fn(),
    convertToTask: vi.fn(),
    reassign: vi.fn(),
    freeze: vi.fn(),
    escalate: vi.fn(),
  }
  if (options.approvals !== undefined) ctx.provide('humanInbox', { list: vi.fn(() => ({ items: options.approvals, total: options.approvals?.length })) } as never)
  ctx.provide('spaceChat', spaceChat as never)
  ctx.provide('agentBus', agentBus as never)
  const residents = options.residents ?? { r1: 'Analyst', r2: '  ' }
  ctx.provide('residents', {
    get: (id: string) => id in residents
      ? { id, name: residents[id], charter: { personaPage: { spaceId: SPACE } } } : undefined,
    threads: (id: string) => options.residentThreads?.filter(thread => thread.residentId === id) ?? [],
    list: () => Object.entries(residents).map(([id, name]) => ({ id, name, state: 'active',
      charter: { personaPage: { spaceId: SPACE } } })),
  } as never)
  ctx.provide('org', { circle: (id: string) => id === 'circ-1' ? { id, name: 'Product engineering' } : undefined } as never)
  ctx.provide('spaceRegistry', {
    getSpace: (id: string) => id === SPACE ? { title: 'Launch Space' } : undefined,
    listMembers: () => options.spaceMembers ?? [],
    getPrincipal: (id: string) => {
      if (options.brokenPrincipal === true) throw new Error('registry offline')
      if (id === 'gone') {
        const error = new Error('gone')
        error.name = 'SpaceStateError'
        throw error
      }
      const name = options.principals?.[id]
      return name === undefined ? undefined : { id, kind: id.startsWith('bot') ? 'service' : 'account', displayName: name }
    },
  } as never)
  ctx.provide('verifiedSpaceMember', peerAuth.verifiedSpaceMember)
  const controller = new SpaceChatController(ctx, Config({ ...options.config }))
  return { controller, ctx, spaceChat, agentBus }
}

/** An abort signal that never fires. */
export const signal = (): AbortSignal => new AbortController().signal
/** Matcher for a typed chat rejection from one source. */
export const rejectedWith = (source: string, code: string): unknown => expect.objectContaining({ code: 'space-chat/rejected', details: { source, code } })
