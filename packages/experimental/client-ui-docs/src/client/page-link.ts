/** The public link of a page: the Host's publication Remote and what the share dialog shows of it. */
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'

/** Answer of a Remote call. */
type Answer<T> = Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly error?: { readonly code: string } }>

/** Days a public link opens the page; `null` for a link that stays until it is revoked. */
export type LinkDays = 7 | 30 | null

/** Publication state of one page. */
export interface PageLinkState {
  /** Whether the page's text can be published at all. */
  readonly available: boolean
  /** Whether a link opens a version of the page now. */
  readonly enabled: boolean
  /** Whether visitors of the open link may leave public comments. */
  readonly comments?: boolean
  readonly reason?: 'no-http-server' | 'unsupported-document'
  readonly reachability?: 'local-only' | 'configured'
  /** Epoch milliseconds after which the link opens nothing; absent when it does not expire. */
  readonly expiresAt?: number
}

/** A new link. The Host returns its address this one time and stores only a digest. */
export interface PublishedPageLink {
  readonly url: string
  readonly reachability: 'local-only' | 'configured'
  readonly expiresAt?: number
}

/** Host operations on the public link of a page; only a Space owner may call them. */
export interface PageLinkRemote {
  getPublicLink(request: { readonly pageId: string }): Answer<PageLinkState>
  publishPageLink(request: {
    readonly pageId: string
    readonly expectedRevisionId: string
    readonly expectedTitle: string
    readonly validDays?: 7 | 30
    readonly comments?: boolean
  }): Answer<PublishedPageLink>
  setPageLinkComments(request: { readonly pageId: string; readonly comments: boolean }): Answer<{ readonly changed: boolean }>
  revokePageLink(request: { readonly pageId: string }): Answer<{ readonly revoked: boolean }>
}

/** What the share dialog shows of a page's link. */
export interface PageLinkView {
  readonly docId: string
  /** The Host's answer; `refused` when this member may not publish, `failed` when it could not be asked. */
  readonly link: PageLinkState | 'loading' | 'refused' | 'failed'
  /** The member chose "Anyone with the link" and has not published yet. */
  readonly choosing: boolean
  /** A publication or revocation is running. */
  readonly busy: boolean
  /** Address of the link published while the dialog is open. */
  readonly url?: string
}

/** A lost Connection rejects the call; the dialog shows it as an operation that did not complete. */
const settled = <T>(call: Answer<T>): Answer<T> => call.catch((_lost: unknown) => ({ ok: false as const }))

/**
 * Link state of the page whose share dialog is open. It lives outside the dialog because a change of access renews the
 * member's access and mounts the page again, and the Host shows an address only once.
 */
export class PageLinks {
  /** Current state, or null while no share dialog is open. */
  readonly view: SnapshotStore<PageLinkView | null> = createSnapshotStore<PageLinkView | null>(null)
  private latest = 0

  /** @param remote - the publication Remote, or undefined where the Host has none. */
  constructor(private readonly remote: () => PageLinkRemote | undefined) {}

  /**
   * Read the link of a page. A read that a later call overtakes changes nothing.
   * @param docId - page id.
   */
  async open(docId: string): Promise<void> {
    if (this.view.getSnapshot()?.docId !== docId) this.view.set({ docId, link: 'loading', choosing: false, busy: false })
    if (this.view.getSnapshot()?.busy === true) return
    const call = ++this.latest
    const remote = this.remote()
    const answer = remote === undefined ? undefined : await settled(remote.getPublicLink({ pageId: docId }))
    if (call !== this.latest) return
    if (answer?.ok === true) this.patch({ link: answer.value })
    else this.patch({ link: answer === undefined || answer.error?.code === 'space-public-link/refused' ? 'refused' : 'failed' })
  }

  /** Forget the page and its address. */
  close(): void {
    this.latest++
    this.view.set(null)
  }

  /**
   * Remember whether the member wants a public link.
   * @param choosing - true to show the link settings before anything is published.
   */
  choose(choosing: boolean): void { this.patch({ choosing }) }

  /**
   * Publish a saved version, replacing an earlier link.
   * @param page - page id, title, and saved version the member sees.
   * @param days - days the link opens the page, or null for no end.
   * @param prepare - runs first; a false result stops the publication.
   * @param comments - whether visitors of the new link may comment.
   * @returns whether a link was published; undefined when `prepare` stopped it.
   */
  async publish(
    page: { readonly id: string; readonly title: string; readonly headRevisionId: string | null },
    days: LinkDays,
    prepare: () => Promise<boolean>,
    comments = false,
  ): Promise<boolean | undefined> {
    const call = ++this.latest
    this.patch({ busy: true })
    const ready = await prepare()
    const remote = this.remote()
    const answer = !ready || remote === undefined ? undefined : await settled(remote.publishPageLink({
      pageId: page.id, expectedRevisionId: page.headRevisionId ?? '', expectedTitle: page.title, ...days === null ? {} : { validDays: days },
      ...comments ? { comments } : {},
    }))
    if (call === this.latest) {
      if (answer?.ok === true) {
        const { url, reachability, expiresAt } = answer.value
        const link = { available: true, enabled: true, comments, reachability, ...expiresAt === undefined ? {} : { expiresAt } }
        this.patch({ busy: false, url, link })
      } else {
        this.patch({ busy: false })
      }
    }
    return ready ? answer?.ok === true : undefined
  }

  /**
   * Turn public comments on or off for the open link of a page.
   * @param docId - page id.
   * @param comments - whether visitors may comment.
   * @returns whether the Host changed the link.
   */
  async setComments(docId: string, comments: boolean): Promise<boolean> {
    const call = ++this.latest
    this.patch({ busy: true })
    const remote = this.remote()
    const answer = remote === undefined ? undefined : await settled(remote.setPageLinkComments({ pageId: docId, comments }))
    const changed = answer?.ok === true && answer.value.changed
    const now = this.view.getSnapshot()
    if (call === this.latest && now !== null) {
      this.view.set({ ...now, busy: false, ...changed && typeof now.link === 'object' ? { link: { ...now.link, comments } } : {} })
    }
    return changed
  }

  /**
   * Revoke the link of a page.
   * @param docId - page id.
   * @returns whether the Host confirmed that no link opens the page.
   */
  async revoke(docId: string): Promise<boolean> {
    const call = ++this.latest
    this.patch({ busy: true })
    const remote = this.remote()
    const answer = remote === undefined ? undefined : await settled(remote.revokePageLink({ pageId: docId }))
    const now = this.view.getSnapshot()
    if (call === this.latest && now !== null) {
      if (answer?.ok === true && typeof now.link === 'object') {
        const { expiresAt: _expiresAt, ...link } = now.link
        this.view.set({ docId: now.docId, busy: false, choosing: false, link: { ...link, enabled: false } })
      } else {
        this.patch({ busy: false })
      }
    }
    return answer?.ok === true
  }

  private patch(change: Partial<Omit<PageLinkView, 'docId'>>): void {
    const now = this.view.getSnapshot()
    if (now !== null) this.view.set({ ...now, ...change })
  }
}
