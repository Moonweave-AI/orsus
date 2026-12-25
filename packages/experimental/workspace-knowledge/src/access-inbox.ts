/**
 * Carries Space access requests through the Inbox: the people who can grant one decide it there, and the requester is
 * told the outcome. The Space ledger stays the record; an Inbox item only mirrors one request.
 * @module @moonweaveai/orsus-experimental-workspace-knowledge/access-inbox
 */

import type { Context } from '@moonweaveai/cordis'
import type { HumanInboxItem, HumanInboxService } from '@moonweaveai/orsus-experimental-human-inbox'
import type SpaceRegistry from '@moonweaveai/orsus-space'
import { DocsStateError } from '@moonweaveai/orsus-space'

type AccessRequest = ReturnType<SpaceRegistry['accessRequests']>[number]

const REQUEST_TRIGGER = 'access-request:'
const OUTCOME_TRIGGER = 'access-outcome:'
const REQUEST_SECTION = 'access-requests'
const OUTCOME_SECTION = 'access-outcomes'
/** Items of one section read per recipient; older requests stay decidable from the Space's member page. */
const PAGE_SIZE = 500
const REASONS: ReadonlySet<string> = new Set(['access-requested', 'access-decided', 'access-withdrawn'])
/** The Inbox item's English text for a Session without a title; its activity keeps the title empty for localized readers. */
const UNTITLED_IN_ENGLISH = 'an untitled Session'

/**
 * Mirror the Space's access requests into the Inbox until the returned disposer runs.
 * @param ctx - scope that owns the listeners.
 * @param space - authoritative request ledger.
 * @param inbox - Inbox that shows and settles the mirrored items.
 */
export function bridgeAccessRequests(ctx: Context, space: SpaceRegistry, inbox: HumanInboxService): void {
  let disposed = false
  let chain: Promise<void> = Promise.resolve()
  const run = (work: () => Promise<void>): void => {
    chain = chain.then(async () => {
      if (!disposed) await work()
    }).catch((error: unknown) => {
      // The request stays decidable on the Space's member page; only its Inbox copy is missing.
      ctx.logger.warn('an access request was not mirrored to the Inbox: %o', error)
    })
  }

  const person = (id: string): boolean => {
    const kind = space.getPrincipal(id)?.kind
    return kind === 'local-user' || kind === 'account'
  }
  const nameOf = (id: string): string => space.getPrincipal(id)?.displayName ?? id
  const itemsOf = (recipient: string, section: string): readonly HumanInboxItem[] =>
    inbox.list(recipient, section, { limit: PAGE_SIZE }).items

  const titleOf = (row: AccessRequest, reader: string): string | undefined =>
    space.accessTargetTitle(row.spaceId, row.kind, row.pageId, row.kind === 'session' ? row.requesterId : reader)

  const reconcile = async (spaceId: string): Promise<void> => {
    const deciders = space.listMembers(spaceId)
      .filter(member => member.status === 'active' && (member.role === 'owner' || member.role === 'admin') && person(member.principalId))
      .map(member => member.principalId)
    const mirrored = new Map<string, HumanInboxItem>()
    for (const decider of deciders) {
      for (const item of itemsOf(decider, REQUEST_SECTION)) mirrored.set(item.basis.trigger ?? '', item)
    }
    for (const row of space.accessRequests(spaceId)) {
      const trigger = `${REQUEST_TRIGGER}${row.id}`
      const item = mirrored.get(trigger)
      if (row.state === 'open') {
        const to = deciders.filter(decider => decider !== row.requesterId)
        const first = to[0]
        if (item !== undefined || first === undefined || !person(row.requesterId)) continue
        const title = titleOf(row, first)
        if (title === undefined) continue
        const name = nameOf(row.requesterId)
        const named = title === '' ? UNTITLED_IN_ENGLISH : title
        await inbox.post({
          kind: 'proposal', to: to, from: { kind: 'human', principal: row.requesterId },
          title: `${name} asks for access to ${named}`, body: row.note === '' ? `${name} asks for access to ${named}.` : row.note,
          section: REQUEST_SECTION, spaceId, basis: { trigger },
          activity: { verb: 'accessRequested', actor: name, title, ...row.note === '' ? {} : { meta: { summary: row.note } } },
        })
        continue
      }
      if (item === undefined) continue
      if (item.state === 'open') await inbox.expireRetiredRequests(trigger, 'the request was closed outside the Inbox')
      if (row.decidedBy === null || (row.state !== 'approved' && row.state !== 'denied') || !person(row.requesterId)) continue
      const outcome = `${OUTCOME_TRIGGER}${row.id}`
      if (itemsOf(row.requesterId, OUTCOME_SECTION).some(entry => entry.basis.trigger === outcome)) continue
      const title = titleOf(row, row.decidedBy)
      if (title === undefined) continue
      const approved = row.state === 'approved'
      const actor = nameOf(row.decidedBy)
      const line = `${actor} ${approved ? 'approved' : 'declined'} your request for access to ${title === '' ? UNTITLED_IN_ENGLISH : title}`
      await inbox.post({
        kind: 'brief', to: [row.requesterId], from: { kind: 'human', principal: row.decidedBy },
        title: line, body: `${line}.`, section: OUTCOME_SECTION, spaceId, basis: { trigger: outcome },
        activity: { verb: approved ? 'accessApproved' : 'accessDeclined', actor, title },
      })
    }
  }

  ctx.on('space/changed', ({ spaceId, reason }) => {
    if (REASONS.has(reason)) run(() => reconcile(spaceId))
  })
  ctx.effect(() => inbox.onChange(({ item }) => {
    const trigger = item.basis.trigger
    const by = item.decision?.by
    if (trigger?.startsWith(REQUEST_TRIGGER) !== true || by?.kind !== 'human'
      || (item.state !== 'approved' && item.state !== 'rejected')) return
    run(async () => {
      try {
        await space.decideAccessRequest({ requestId: trigger.slice(REQUEST_TRIGGER.length), actorId: by.principal,
          decision: item.state === 'approved' ? 'approved' : 'denied' })
      } catch (error) {
        // Already decided on the member page, or the decider may not decide this one: the ledger stands.
        if (!(error instanceof DocsStateError)) throw error
      }
    })
  }), 'workspace-knowledge: access decisions from the Inbox')
  ctx.effect(() => () => { disposed = true }, 'workspace-knowledge: access Inbox mirror')
  for (const row of space.listSpaces()) if (!row.deleted) run(() => reconcile(row.id))
}
