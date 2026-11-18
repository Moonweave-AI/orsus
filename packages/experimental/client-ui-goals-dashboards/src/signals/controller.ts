/**
 * Host controller of the signal radar: this week's stories with their relevance components, the residents they were
 * routed to, and the state of the proposal addressed to the viewer, under the `signalsPage` Remote namespace. It
 * adapts `ctx.signals`, `ctx.humanInbox`, and `ctx.residents` to the signed-in Space member and keeps no state.
 * @module @moonweaveai/dsh-experimental-client-ui-goals-dashboards/signals/controller
 */

import { Context } from '@moonweaveai/cordis'
import type { HumanInboxItem, InboxItemState } from '@moonweaveai/dsh-experimental-human-inbox'
import type { SignalRecord, SignalStory } from '@moonweaveai/dsh-experimental-signals'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import { systemClock } from '@moonweaveai/dsh-util-time'
import z from '@moonweaveai/schemastery'
import type {
  SignalsListRequest, SignalsProposal, SignalsProposalState, SignalsRadarView, SignalsSignalView,
  SignalsStoryView,
} from './types.ts'
import { SignalVisibility } from './visibility.ts'

const DAY_MS = 86_400_000
const PROPOSAL_TRIGGER = /^signal:(.+)$/

/** Tunables of the signal radar, set under `signals` in the plugin configuration. */
export interface SignalsConfig {
  /** Space whose active human members may read this Host's signal stories. */
  spaceId: string
  /** Length of the radar window in days, counted back from now by a story's last activity. */
  windowDays: number
  /** Most stories returned by one call. */
  storyLimit: number
  /** Most signals previewed under one story. */
  signalPreviewLimit: number
  /** Most inbox items scanned per call to find proposals that cite stories. */
  inboxScanLimit: number
}

/** Plugin configuration of this controller after defaults are applied. */
export interface SignalsControllerConfig {
  /** Signal radar tunables. */
  readonly signals: SignalsConfig
}

/** Configuration as written in cordis.yml. Only `spaceId` is required. */
export interface SignalsControllerConfigInput {
  readonly signals: {
    readonly spaceId: string
    readonly windowDays?: number | null
    readonly storyLimit?: number | null
    readonly signalPreviewLimit?: number | null
    readonly inboxScanLimit?: number | null
  }
}

/**
 * Loader config validator of this controller. The signal store has no per-record Space identity, so the deployment
 * binds the whole Host store to one Space; a missing or blank `spaceId` fails at load.
 */
export const Config = z.object({
  signals: z.object({
    spaceId: z.string().pattern(/^\S+$/).required(),
    windowDays: z.number().step(1).min(1).max(366).default(7),
    storyLimit: z.number().step(1).min(1).max(1000).default(100),
    signalPreviewLimit: z.number().step(1).min(0).max(50).default(3),
    inboxScanLimit: z.number().step(1).min(1).max(10_000).default(500),
  }).required(),
})

/** Host services the controller reads. */
export const inject = ['signals', 'humanInbox', 'residents', 'verifiedSpaceMember', 'spaceRegistry']

/** Inbox states a proposal can be in, and the radar state each shows. `done` never applies to a proposal. */
const PROPOSAL_STATES: Readonly<Partial<Record<InboxItemState, SignalsProposalState>>> = {
  open: 'pending',
  approved: 'accepted',
  rejected: 'declined',
  expired: 'expired',
}

interface FoundProposal {
  readonly item: HumanInboxItem
  readonly state: SignalsProposalState
}

/**
 * Remote controller serving the signal radar. Every call needs an active human member of the configured Space.
 * Stories derived from messages, or whose signals can no longer be read, are counted but not shown, so message
 * content never reaches a viewer through a story title.
 */
export class SignalsController extends TypertRemoteService {
  static readonly inject = inject
  private readonly visibility: SignalVisibility

  /**
   * @param ctx - Host context carrying the services in {@link inject}.
   * @param config - validated radar tunables.
   */
  constructor(ctx: Context, private readonly config: SignalsControllerConfig) {
    super(ctx, 'signalsPage')
    this.visibility = new SignalVisibility(ctx, config.signals.spaceId)
  }

  /**
   * List this window's stories for the viewer.
   * @param request - optional relevance floor.
   * @param signal - cancels the call when the page unmounts.
   * @returns visible stories by relevance, the number withheld, and whether the list was cut short.
   */
  @Remote
  async listStories(request: SignalsListRequest, signal: AbortSignal): Promise<SignalsRadarView> {
    signal.throwIfAborted()
    const member = this.authenticate()
    const floor = minRelevance(request)
    const { windowDays, storyLimit } = this.config.signals
    const now = systemClock.now().getTime()
    const since = now - windowDays * DAY_MS
    const today = new Date(now).setHours(0, 0, 0, 0)
    const proposals = this.proposals(member)
    const rows: SignalsStoryView[] = []
    let withheld = 0
    let newToday = 0
    for (const story of this.ctx.signals.stories()) {
      signal.throwIfAborted()
      if (story.lastSeen < since) continue
      const records = this.visibility.readable(story)
      if (records === undefined) {
        withheld += 1
        continue
      }
      if (story.score.relevance < floor) continue
      if (story.firstSeen >= today && story.firstSeen <= now) newToday += 1
      rows.push(this.view(story, records, member, proposals.get(story.id)))
    }
    rows.sort((a, b) => b.score.relevance - a.score.relevance || b.lastSeen - a.lastSeen || compare(a.id, b.id))
    return { stories: rows.slice(0, storyLimit), newToday, withheld, truncated: rows.length > storyLimit, since }
  }

  private authenticate(): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw unauthenticated('invocation context is missing')
    const member = this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw unauthenticated('authenticated Space member peer is required')
    const denial = this.visibility.denial(member)
    if (denial !== undefined) throw forbidden(denial)
    return member
  }

  /**
   * The newest proposal item addressed to the member for each story it cites through `basis.trigger`
   * (`signal:<storyId>`). The inbox lists newest first, so the first item seen for a story wins.
   */
  private proposals(member: VerifiedSpaceMember): ReadonlyMap<string, FoundProposal> {
    const page = this.ctx.humanInbox.list(member.principalId, undefined, {
      limit: this.config.signals.inboxScanLimit,
      states: ['open', 'approved', 'rejected', 'expired'],
    })
    const found = new Map<string, FoundProposal>()
    for (const item of page.items) {
      const storyId = item.kind === 'proposal' ? PROPOSAL_TRIGGER.exec(item.basis.trigger ?? '')?.[1] : undefined
      const state = PROPOSAL_STATES[item.state]
      if (storyId === undefined || state === undefined || found.has(storyId)) continue
      found.set(storyId, { item, state })
    }
    return found
  }

  private view(
    story: SignalStory,
    records: readonly SignalRecord[],
    member: VerifiedSpaceMember,
    proposal: FoundProposal | undefined,
  ): SignalsStoryView {
    const { score } = story
    return {
      id: story.id,
      title: story.title,
      firstSeen: story.firstSeen,
      lastSeen: story.lastSeen,
      signalCount: story.signals.length + story.overflow,
      sources: [...story.sources],
      trust: story.trust,
      score: {
        relevance: score.relevance, cosine: score.cosine, credibility: score.credibility, novelty: score.novelty,
        scoredAt: score.scoredAt,
      },
      matched: [...score.matchedDescriptionIds],
      routes: this.visibility.routes(story, member),
      proposal: proposalView(proposal),
      signals: records.slice(0, this.config.signals.signalPreviewLimit).map(signalView),
    }
  }
}

function minRelevance(request: SignalsListRequest): number {
  const value = request.minRelevance
  if (value === undefined) return 0
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new RemoteError('gateway/bad-request', 'minRelevance must be a number between 0 and 1', {})
  }
  return value
}

function proposalView(found: FoundProposal | undefined): SignalsProposal {
  return found === undefined ? { state: 'none' } : { state: found.state, inboxItemId: found.item.id, title: found.item.title }
}

function signalView(record: SignalRecord): SignalsSignalView {
  return { source: record.source, title: record.title, publishedAt: record.publishedAt }
}

/** Orders distinct story ids; the store keeps ids unique, so equality never occurs. */
function compare(a: string, b: string): number {
  return a < b ? -1 : 1
}

function unauthenticated(reason: string): RemoteError<'signalsPage/unauthenticated'> {
  return new RemoteError('signalsPage/unauthenticated', `Space peer authentication required: ${reason}`, { reason })
}

function forbidden(reason: string): RemoteError<'signalsPage/forbidden'> {
  return new RemoteError('signalsPage/forbidden', `Signal radar access forbidden: ${reason}`, { reason })
}

export default SignalsController
