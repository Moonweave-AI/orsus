/** State and commands of the WeChat page: loading, paging, live following and connecting. */
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type {
  WechatAccount, WechatChangeMarker, WechatContact, WechatContactKind, WechatConversation, WechatGroupMember,
  WechatGroupPage, WechatMessage,
} from '@moonweaveai/orsus-experimental-messages/capture-types'
import type { WechatSetupCandidateId, WechatSetupState } from '@moonweaveai/orsus-feed-collector/types'
import type { WechatRemote } from './remote.ts'
import {
  appendEntries, contactOf, imageDataUrl, mergeConversations, mergeMessages, parseWechatRoute, reconnectDelay, wechatHash,
  type WechatTab,
} from './model.ts'

/** Page sizes and timing chosen by the deployment. */
export interface WechatLimits {
  /** Conversations or contacts in one list page. */
  readonly listPageSize: number
  /** Messages in one conversation page. */
  readonly messagePageSize: number
  /** Group members in one page. */
  readonly memberPageSize: number
  /** Older pages read after a change to reach the messages already shown. */
  readonly catchUpPages: number
  readonly reconnectInitialMs: number
  readonly reconnectMaxMs: number
  readonly searchDebounceMs: number
  /** Pictures kept in memory besides those of the open conversation. */
  readonly imageCacheEntries: number
}

/** Browser address the page reads and writes. */
export interface WechatAddress {
  read(): string
  write(hash: string): void
  subscribe(listener: () => void): () => void
}

/** One paged list of the left column. */
export interface Listing<T> {
  readonly status: 'idle' | 'loading' | 'ready' | 'failed'
  readonly items: readonly T[]
  readonly cursor: string | null
  readonly more: 'idle' | 'loading' | 'failed'
  /** Search text the entries answer. */
  readonly search: string
}

/** The open conversation. */
export interface OpenConversation {
  readonly conversationId: string
  readonly status: 'loading' | 'ready' | 'failed'
  /** Oldest first. */
  readonly messages: readonly WechatMessage[]
  readonly cursor: string | null
  readonly older: 'idle' | 'loading' | 'failed'
  /** Messages of others that arrived while the reader was scrolled up. */
  readonly unseen: number
}

/** Details of the open group. */
export interface GroupView {
  readonly conversationId: string
  readonly status: 'loading' | 'ready' | 'failed'
  /** Null when the conversation is no known group. */
  readonly group: WechatGroupPage['group']
  readonly members: readonly WechatGroupMember[]
  readonly cursor: string | null
  readonly more: 'idle' | 'loading' | 'failed'
}

/** Account discovery and connection. */
export interface SetupView {
  readonly busy: 'idle' | 'discovering' | 'connecting'
  /** Accounts of the last successful discovery; kept when a later step is refused. */
  readonly candidates: readonly { readonly id: WechatSetupCandidateId; readonly label: string }[]
  /** Why the last step could not proceed. */
  readonly reason: Extract<WechatSetupState, { status: 'unavailable' }>['reason'] | undefined
  /** A step answered at least once. */
  readonly answered: boolean
  /** The connection succeeded and no account is readable yet. */
  readonly connected: boolean
  readonly selected: WechatSetupCandidateId | undefined
  /** The request itself failed. */
  readonly failed: boolean
}

/** Everything the page renders. */
export interface WechatState {
  /** `connect` shows the setup view; `failed` means the account list could not be read. */
  readonly phase: 'loading' | 'connect' | 'ready' | 'failed'
  readonly accounts: readonly WechatAccount[]
  readonly account: string
  readonly tab: WechatTab
  readonly search: string
  readonly chats: Listing<WechatConversation>
  readonly groups: Listing<WechatContact>
  readonly friends: Listing<WechatContact>
  readonly counts: Readonly<Record<WechatContactKind, number>> | undefined
  readonly open: OpenConversation | undefined
  readonly details: boolean
  readonly group: GroupView | undefined
  /** Friend facts of the open conversation, once found. */
  readonly friend: WechatContact | undefined
  readonly live: 'checking' | 'live' | 'problem'
  readonly updatedAt: number | undefined
  /** Data URL per attachment; null when it cannot be shown. */
  readonly images: Readonly<Record<string, string | null>>
  readonly setup: SetupView
}

const emptyListing = { status: 'idle', items: [], cursor: null, more: 'idle', search: '' } as const
const idleSetup: SetupView = { busy: 'idle', candidates: [], reason: undefined, answered: false, connected: false, selected: undefined, failed: false }
const accountData = {
  search: '', chats: emptyListing, groups: emptyListing, friends: emptyListing, counts: undefined, open: undefined,
  group: undefined, friend: undefined, live: 'checking', updatedAt: undefined, images: {},
} as const

/** Read through a call, so control flow analysis does not assume the flag is unchanged after an await. */
function aborted(signal: AbortSignal): boolean { return signal.aborted }

/** Largest page the Host accepts. */
const PAGE_CEILING = 1000

/** Owns one page's observation of one account. Commands never reject; failures become state. */
export class WechatController {
  readonly store = createSnapshotStore<WechatState>({
    phase: 'loading', accounts: [], account: '', tab: 'chats', details: false, setup: idleSetup, ...accountData,
  })

  private generation = 0
  private running: AbortController | undefined
  private following: AbortController | undefined
  private searchTimer: ReturnType<typeof setTimeout> | undefined
  private atBottom = true
  private seen: WechatChangeMarker | undefined
  private stopAddress: (() => void) | undefined
  private readonly requestedImages = new Set<string>()
  /** A change arrived while the open conversation or a list was still loading. */
  private readonly stale = new Set<'list' | 'conversation'>()

  constructor(
    private readonly remote: WechatRemote,
    private readonly address: WechatAddress,
    private readonly limits: WechatLimits,
    private readonly now: () => number = Date.now,
  ) {}

  private get state(): WechatState { return this.store.getSnapshot() }
  private patch(next: Partial<WechatState>): void { this.store.set({ ...this.state, ...next }) }
  private conversation(): OpenConversation | undefined { return this.state.open }
  private groupView(): GroupView | undefined { return this.state.group }

  /** Begin observing while the page is shown. */
  start(): void {
    if (this.running) return
    this.running = new AbortController()
    this.stopAddress = this.address.subscribe(() => { this.route() })
    this.patch({ phase: 'loading', ...accountData })
    void this.loadAccounts()
  }

  /** Release the stream and timers when the page is left. */
  stop(): void {
    this.generation++
    this.running?.abort()
    this.running = undefined
    this.following?.abort()
    this.following = undefined
    this.stopAddress?.()
    this.stopAddress = undefined
    clearTimeout(this.searchTimer)
    this.patch({ setup: idleSetup })
  }

  /** Read the accounts again after a failure or from the connect view. */
  async loadAccounts(): Promise<void> {
    const signal = this.running?.signal
    if (!signal) return
    if (this.state.phase === 'failed') this.patch({ phase: 'loading' })
    try {
      const accounts = await this.remote.accounts()
      if (signal.aborted) return
      const current = accounts.find(row => row.accountId === this.state.account) ?? accounts[0]
      if (!current) {
        this.following?.abort()
        this.patch({ phase: 'connect', accounts, account: '' })
        if (!this.state.setup.answered) await this.discover()
        return
      }
      this.patch({ accounts })
      this.selectAccount(current.accountId)
    } catch (error) {
      void error // The failed phase shows the retry and the other ways out.
      if (!signal.aborted) this.patch({ phase: 'failed' })
    }
  }

  /**
   * Show one account and follow its changes.
   * @param account - account id from {@link WechatState.accounts}.
   */
  selectAccount(account: string): void {
    // A conversation address belongs to the account it was opened under.
    if (this.state.account !== '' && this.state.account !== account) this.address.write(wechatHash({ tab: this.state.tab, conversationId: '' }))
    this.generation++
    this.following?.abort()
    this.following = new AbortController()
    this.seen = undefined
    this.requestedImages.clear()
    this.patch({ ...accountData, account, phase: 'ready' })
    void this.loadList('chats')
    void this.loadList('groups')
    this.route()
    void this.follow(account, this.following.signal)
  }

  /** Apply the current address to the tab and the open conversation. */
  private route(): void {
    const route = parseWechatRoute(this.address.read())
    if (!route || this.state.phase !== 'ready') return
    if (route.conversationId === '') {
      if (this.state.open) this.patch({ open: undefined, group: undefined, friend: undefined })
      this.showTab(route.tab)
      return
    }
    if (this.state.open?.conversationId !== route.conversationId) void this.openConversation(route.conversationId)
  }

  /**
   * Switch the left column.
   * @param tab - list to show.
   */
  selectTab(tab: WechatTab): void {
    const open = this.state.open?.conversationId ?? ''
    this.showTab(tab)
    if (open === '') this.address.write(wechatHash({ tab, conversationId: '' }))
  }

  private showTab(tab: WechatTab): void {
    this.patch({ tab })
    const list = this.state[tab]
    if (list.status === 'idle' || list.search !== this.state.search) void this.loadList(tab)
  }

  /**
   * Open a conversation and put it in the address.
   * @param conversationId - conversation to show; an empty string returns to the list.
   */
  select(conversationId: string): void {
    this.address.write(wechatHash({ tab: this.state.tab, conversationId }))
    if (conversationId === '') this.patch({ open: undefined, group: undefined, friend: undefined })
    else if (this.state.open?.conversationId !== conversationId) void this.openConversation(conversationId)
  }

  /**
   * Search the shown list after the typing pause.
   * @param search - raw field text.
   */
  setSearch(search: string): void {
    this.patch({ search })
    clearTimeout(this.searchTimer)
    this.searchTimer = setTimeout(() => { void this.loadList(this.state.tab) }, this.limits.searchDebounceMs)
  }

  private fetchList(tab: WechatTab, options: { search: string; cursor?: string; limit: number }): Promise<{
    items: readonly (WechatConversation | WechatContact)[]
    nextCursor: string | null
    counts?: WechatState['counts']
  }> {
    const query = {
      limit: options.limit,
      ...(options.search.trim() === '' ? {} : { search: options.search.trim() }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    }
    if (tab === 'chats') return this.remote.conversations(this.state.account, query)
    return this.remote.contacts(this.state.account, { ...query, kind: tab === 'groups' ? 'group' : 'friend' })
  }

  private setList(tab: WechatTab, list: Partial<Listing<WechatConversation | WechatContact>>): void {
    this.patch({ [tab]: { ...this.state[tab], ...list } })
  }

  /**
   * Read the first page of one list.
   * @param tab - list to read.
   */
  async loadList(tab: WechatTab): Promise<void> {
    const generation = this.generation
    const search = this.state.search
    this.setList(tab, { status: 'loading', search, more: 'idle' })
    const current = (): boolean => generation === this.generation && this.state[tab].search === search
    try {
      const page = await this.fetchList(tab, { search, limit: this.limits.listPageSize })
      if (!current()) return
      this.setList(tab, { status: 'ready', items: page.items, cursor: page.nextCursor })
      if (page.counts) this.patch({ counts: page.counts })
      this.fillFriend()
      if (tab === this.state.tab && this.stale.delete('list')) {
        await this.refreshList(false)
      }
    } catch (error) {
      void error // The list shows the retry.
      if (current()) this.setList(tab, { status: 'failed', items: [], cursor: null })
    }
  }

  /** Read the next page of the shown list. */
  async loadMore(): Promise<void> {
    const tab = this.state.tab
    const list = this.state[tab]
    if (list.status !== 'ready' || list.cursor === null || list.more === 'loading') return
    const generation = this.generation
    this.setList(tab, { more: 'loading' })
    const current = (): boolean => generation === this.generation && this.state[tab].search === list.search
    try {
      const page = await this.fetchList(tab, { search: list.search, cursor: list.cursor, limit: this.limits.listPageSize })
      if (current()) this.setList(tab, { items: appendEntries(this.state[tab].items, page.items), cursor: page.nextCursor, more: 'idle' })
    } catch (error) {
      void error // The list keeps its entries and offers the page again.
      if (current()) this.setList(tab, { more: 'failed' })
    }
  }

  /** Reload the shown list after a change without losing loaded pages. */
  private async refreshList(contacts: boolean): Promise<void> {
    const tab = this.state.tab
    const list = this.state[tab]
    if (list.status !== 'ready') {
      if (list.status === 'loading') this.stale.add('list')
      else await this.loadList(tab)
      return
    }
    const generation = this.generation
    const whole = contacts && tab !== 'chats'
    const limit = whole ? Math.min(PAGE_CEILING, Math.max(this.limits.listPageSize, list.items.length)) : this.limits.listPageSize
    const page = await this.fetchList(tab, { search: list.search, limit })
    const now = this.state[tab]
    if (generation !== this.generation || now.search !== list.search) return
    if (tab === 'chats') {
      const items = mergeConversations(this.state.chats.items, page.items as readonly WechatConversation[])
      // With one page shown, the new first page also decides what follows it.
      this.setList(tab, { items, ...(now.items.length <= this.limits.listPageSize ? { cursor: page.nextCursor } : {}) })
    } else if (whole) {
      this.setList(tab, { items: page.items, cursor: page.nextCursor })
    }
  }

  private async openConversation(conversationId: string): Promise<void> {
    const generation = this.generation
    this.atBottom = true
    this.stale.delete('conversation')
    this.patch({
      open: { conversationId, status: 'loading', messages: [], cursor: null, older: 'idle', unseen: 0 },
      group: undefined, friend: undefined,
    })
    const current = (): boolean => generation === this.generation && this.state.open?.conversationId === conversationId
    void this.loadGroup(conversationId)
    this.fillFriend()
    try {
      const page = await this.remote.messages(this.state.account, conversationId, { limit: this.limits.messagePageSize })
      if (current()) this.patchOpen({ status: 'ready', messages: mergeMessages([], page.items), cursor: page.nextCursor })
      if (current() && this.stale.delete('conversation')) {
        await this.refreshConversation()
      }
      if (current()) await this.findFriend(conversationId)
    } catch (error) {
      void error // The conversation shows the retry.
      if (current()) this.patchOpen({ status: 'failed' })
    }
  }

  /** Read the open conversation again after it failed. */
  retryConversation(): void {
    const open = this.state.open
    if (open) void this.openConversation(open.conversationId)
  }

  private patchOpen(next: Partial<OpenConversation>): void {
    if (this.state.open) this.patch({ open: { ...this.state.open, ...next } })
  }

  private fillFriend(): void {
    const id = this.state.open?.conversationId
    if (id === undefined || this.state.friend) return
    const found = contactOf(this.state.friends.items, id)
    if (found) this.patch({ friend: found })
  }

  /** Look up a friend that no loaded list page holds, by the name the conversation shows. */
  private async findFriend(conversationId: string): Promise<void> {
    if (this.state.friend || this.state.group?.group) return
    const name = this.state.chats.items.find(item => item.conversationId === conversationId)?.name
      ?? this.state.open?.messages.find(message => !message.fromSelf)?.senderName
    if (!name) return
    const generation = this.generation
    try {
      const page = await this.remote.contacts(this.state.account, { kind: 'friend', search: name, limit: this.limits.listPageSize })
      const found = contactOf(page.items, conversationId)
      if (found && generation === this.generation && this.state.open?.conversationId === conversationId) this.patch({ friend: found })
    } catch (error) {
      void error // The details panel then shows only what the conversation itself records.
    }
  }

  /** Read the page before the oldest shown message. */
  async loadOlder(): Promise<void> {
    const open = this.state.open
    if (!open || open.status !== 'ready' || open.cursor === null || open.older === 'loading') return
    const generation = this.generation
    this.patchOpen({ older: 'loading' })
    const current = (): boolean => generation === this.generation && this.state.open?.conversationId === open.conversationId
    try {
      const page = await this.remote.messages(this.state.account, open.conversationId,
        { cursor: open.cursor, limit: this.limits.messagePageSize })
      const shown = this.conversation()
      if (shown && current()) {
        this.patchOpen({ messages: mergeMessages(shown.messages, page.items), cursor: page.nextCursor, older: 'idle' })
      }
    } catch (error) {
      void error // The conversation keeps its messages and offers the page again.
      if (current()) this.patchOpen({ older: 'failed' })
    }
  }

  /**
   * Record whether the reader sees the newest message.
   * @param atBottom - true when the conversation is scrolled to its end.
   */
  setAtBottom(atBottom: boolean): void {
    this.atBottom = atBottom
    if (atBottom && this.state.open && this.state.open.unseen > 0) this.patchOpen({ unseen: 0 })
  }

  private async refreshConversation(): Promise<void> {
    const open = this.state.open
    if (!open) return
    if (open.status === 'loading') { this.stale.add('conversation'); return }
    if (open.status === 'failed') { await this.openConversation(open.conversationId); return }
    const generation = this.generation
    const known = new Set(open.messages.map(message => message.messageId))
    const incoming: WechatMessage[] = []
    let cursor: string | undefined
    let next: string | null = null
    let reached = open.messages.length === 0
    for (let pages = 0; pages < this.limits.catchUpPages; pages++) {
      const page = await this.remote.messages(this.state.account, open.conversationId,
        { limit: this.limits.messagePageSize, ...(cursor === undefined ? {} : { cursor }) })
      incoming.push(...page.items)
      next = page.nextCursor
      reached ||= next === null || page.items.some(message => known.has(message.messageId))
      if (reached || next === null) break
      cursor = next
    }
    const latest = this.conversation()
    if (generation !== this.generation || latest?.conversationId !== open.conversationId) return
    const arrived = incoming.filter(message => !known.has(message.messageId) && !message.fromSelf).length
    this.patchOpen({
      // A gap that the catch-up pages did not close restarts the conversation at the newest messages.
      messages: mergeMessages(reached ? latest.messages : [], incoming),
      ...(reached && open.messages.length > 0 ? {} : { cursor: next }),
      unseen: this.atBottom ? 0 : latest.unseen + arrived,
    })
  }

  /** Show or hide the details panel. */
  toggleDetails(): void { this.patch({ details: !this.state.details }) }

  private async loadGroup(conversationId: string): Promise<void> {
    const generation = this.generation
    this.patch({ group: { conversationId, status: 'loading', group: null, members: [], cursor: null, more: 'idle' } })
    const current = (): boolean => generation === this.generation && this.state.group?.conversationId === conversationId
    try {
      const page = await this.remote.group(this.state.account, conversationId, { limit: this.limits.memberPageSize })
      const { group, members, nextCursor: cursor } = page
      if (current()) this.patch({ group: { conversationId, status: 'ready', group, members, cursor, more: 'idle' } })
    } catch (error) {
      void error // The details panel shows the retry.
      if (current()) this.patch({ group: { conversationId, status: 'failed', group: null, members: [], cursor: null, more: 'idle' } })
    }
  }

  /** Read the group of the open conversation again. */
  retryGroup(): void {
    const id = this.state.open?.conversationId
    if (id !== undefined) void this.loadGroup(id)
  }

  /** Read the next page of group members. */
  async loadMoreMembers(): Promise<void> {
    const view = this.state.group
    if (!view || view.cursor === null || view.more === 'loading') return
    const generation = this.generation
    this.patch({ group: { ...view, more: 'loading' } })
    const current = (): boolean => generation === this.generation && this.state.group?.conversationId === view.conversationId
    try {
      const page = await this.remote.group(this.state.account, view.conversationId,
        { cursor: view.cursor, limit: this.limits.memberPageSize })
      const seen = new Set(view.members.map(member => member.contactId))
      const members = [...view.members, ...page.members.filter(member => !seen.has(member.contactId))]
      if (current()) this.patch({ group: { ...view, members, cursor: page.nextCursor, more: 'idle' } })
    } catch (error) {
      void error // The member list keeps its entries and offers the page again.
      if (current()) this.patch({ group: { ...view, more: 'failed' } })
    }
  }

  private async refreshGroup(): Promise<void> {
    const view = this.state.group
    if (!view || view.status === 'loading') return
    const generation = this.generation
    const limit = Math.min(PAGE_CEILING, Math.max(this.limits.memberPageSize, view.members.length))
    const page = await this.remote.group(this.state.account, view.conversationId, { limit })
    if (generation !== this.generation || this.groupView()?.conversationId !== view.conversationId) return
    this.patch({ group: { ...view, status: 'ready', group: page.group, members: page.members, cursor: page.nextCursor, more: 'idle' } })
  }

  /**
   * Fetch one stored picture once.
   * @param mediaId - attachment id.
   */
  async loadImage(mediaId: string): Promise<void> {
    if (this.requestedImages.has(mediaId)) return
    this.requestedImages.add(mediaId)
    const generation = this.generation
    let url: string | null = null
    try {
      const bytes = await this.remote.image(this.state.account, mediaId)
      if (bytes) url = imageDataUrl(bytes.mediaType, bytes.base64)
    } catch (error) {
      void error // The attachment row then says that the picture cannot be shown.
    }
    if (generation !== this.generation) return
    const images: Record<string, string | null> = { ...this.state.images, [mediaId]: url }
    const shown = new Set(this.state.open?.messages.flatMap(message => message.attachments.map(item => item.mediaId)))
    let spare = Object.keys(images).filter(id => !shown.has(id) && id !== mediaId)
    spare = spare.slice(0, Math.max(0, spare.length - this.limits.imageCacheEntries))
    const dropped = new Set(spare)
    for (const id of dropped) this.requestedImages.delete(id)
    this.patch({ images: Object.fromEntries(Object.entries(images).filter(([id]) => !dropped.has(id))) })
  }

  private async changed(marker: WechatChangeMarker): Promise<void> {
    const messages = this.seen?.messages !== marker.messages
    const contacts = this.seen?.contacts !== marker.contacts
    if (messages || contacts) {
      this.patch({ live: 'checking' })
      const account = this.state.account
      const accounts = await this.remote.accounts()
      if (account !== this.state.account) return
      if (!accounts.some(row => row.accountId === account)) { await this.loadAccounts(); return }
      this.patch({ accounts })
      this.forgetHidden(contacts)
      await Promise.all([
        this.refreshList(contacts),
        ...(messages ? [this.refreshConversation()] : []),
        ...(contacts ? [this.refreshGroup(), this.refreshCounts()] : []),
      ])
    }
  }

  /** Hidden lists are read again when they are next shown. */
  private forgetHidden(contacts: boolean): void {
    const tab = this.state.tab
    if (tab !== 'chats') this.patch({ chats: emptyListing })
    if (contacts && tab !== 'groups') this.patch({ groups: emptyListing })
    if (contacts && tab !== 'friends') this.patch({ friends: emptyListing })
    if (contacts && this.state.friend) {
      this.patch({ friend: undefined })
      const id = this.state.open?.conversationId
      if (id !== undefined) void this.findFriend(id)
    }
  }

  private async refreshCounts(): Promise<void> {
    const generation = this.generation
    const page = await this.remote.contacts(this.state.account, { kind: 'group', limit: 1 })
    if (generation === this.generation) this.patch({ counts: page.counts })
  }

  private async follow(account: string, signal: AbortSignal): Promise<void> {
    let failures = 0
    while (!signal.aborted) {
      try {
        for await (const marker of this.remote.follow(account, signal)) {
          if (aborted(signal)) return
          await this.changed(marker)
          if (aborted(signal)) return
          this.seen = marker
          failures = 0
          this.patch({ live: 'live', updatedAt: this.now() })
        }
      } catch (error) {
        void error // Every lost or failed stream takes the same delayed reconnect below.
      }
      if (aborted(signal)) return
      this.patch({ live: 'problem' })
      await this.pause(reconnectDelay(++failures, this.limits.reconnectInitialMs, this.limits.reconnectMaxMs), signal)
    }
  }

  private pause(milliseconds: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
      const timer = setTimeout(done, milliseconds)
      signal.addEventListener('abort', done, { once: true })
    })
  }

  /** Show the connect view when the account list cannot be read. */
  async openSetup(): Promise<void> {
    this.patch({ phase: 'connect' })
    await this.discover()
  }

  /** Look again for local accounts and for an account that became readable. */
  async recheck(): Promise<void> {
    await this.discover()
    await this.loadAccounts()
  }

  /** Look for local accounts that can be connected. */
  async discover(): Promise<void> { await this.setupStep('discovering', signal => this.remote.discover(signal)) }

  /**
   * Choose the account to connect.
   * @param candidate - id from the last discovery.
   */
  chooseCandidate(candidate: WechatSetupCandidateId): void { this.patch({ setup: { ...this.state.setup, selected: candidate } }) }

  /** Connect the chosen account, then read it. */
  async connect(): Promise<void> {
    const candidate = this.state.setup.selected
    if (candidate === undefined) return
    await this.setupStep('connecting', signal => this.remote.connect(candidate, signal))
    if (this.state.setup.connected) await this.loadAccounts()
  }

  private async setupStep(
    busy: 'discovering' | 'connecting', step: (signal: AbortSignal) => Promise<WechatSetupState>,
  ): Promise<void> {
    const signal = this.running?.signal
    if (!signal || this.state.setup.busy !== 'idle') return
    this.patch({ setup: { ...this.state.setup, busy, failed: false, reason: undefined, connected: false } })
    try {
      const result = await step(signal)
      if (aborted(signal)) return
      const before = this.state.setup
      if (result.status === 'unavailable') {
        this.patch({ setup: { ...before, busy: 'idle', answered: true, reason: result.reason } })
        return
      }
      const kept = result.candidates.some(row => row.id === before.selected)
      const selected = kept ? before.selected : result.connected ?? result.candidates[0]?.id
      this.patch({ setup: {
        ...before, busy: 'idle', answered: true, candidates: result.candidates, selected,
        connected: busy === 'connecting' && result.connected !== undefined,
      } })
    } catch (error) {
      void error // The connect view says the request failed and offers it again.
      if (!aborted(signal)) this.patch({ setup: { ...this.state.setup, busy: 'idle', answered: true, failed: true } })
    }
  }
}
