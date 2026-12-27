/** Send-time task routing for explicitly mentioned human and AI members. */
import { IconUserOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { InputTriggerSource } from '@moonweaveai/orsus-client-ui-input-trigger/client'
import type { ConversationSendRequest, SubmitOutcome } from '@moonweaveai/orsus-client-ui-conversation/client'
import type { TeamMember, TeamDispatchRecord, TeamMessageRequest } from '@moonweaveai/orsus-space/types'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import { mentionedTeamMembers, parseTeamMemberReference, parseTeamMemberReferences, teamMemberMention } from './team-mentions.ts'

/** Live, authorized directory selected for the composer. */
export interface TeamConversationScope {
  readonly spaceId: string
  readonly actorId: string
  readonly members: readonly TeamMember[]
}

/** Dependencies owned by the workspace plugin, including its durable browser send journal. */
export interface TeamConversationOptions {
  readonly current: () => TeamConversationScope | null
  readonly send: (request: TeamMessageRequest) => Promise<TeamDispatchRecord & { id: string }>
  readonly journal: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  readonly section: string
  readonly invalid: string
  readonly sent: string
  readonly failed: string
  readonly onSent: (receipts: readonly (TeamDispatchRecord & { id: string })[]) => void
}

/** Candidate discovery is read-only; the route is called only from the committed composer Send. */
export interface TeamConversation {
  readonly source: InputTriggerSource
  route(request: ConversationSendRequest): Promise<SubmitOutcome> | undefined
  /** Stop new routing and await admitted sends without stopping their native executions. */
  dispose(): Promise<void>
}

/**
 * Registerable member discovery and Send routing over existing native task execution.
 * A batch journal survives lost responses and page reloads; a partial batch reuses every recipient's original request id.
 * @param options - live actor/directory, Teams Remote, browser journal, and localized reports.
 * @returns the source and event listener to register for the plugin's effect lifetime.
 */
export function createTeamConversation(options: TeamConversationOptions): TeamConversation {
  const pending = new Map<string, Promise<SubmitOutcome>>()
  let closed = false
  const isClosed = () => closed
  const clipboardText = (ref: string): string => {
    const identity = parseTeamMemberReference(ref)
    const scope = options.current()
    const member = scope?.members.find(member => member.id === identity?.memberId)
    if (scope === null || identity?.spaceId !== scope.spaceId || member === undefined) {
      throw new Error(options.invalid)
    }
    return teamMemberMention(scope.spaceId, member)
  }
  const source: InputTriggerSource = {
    name: 'team-member', trigger: '@', order: -10, showGroupTitle: false,
    async candidates(_session, request) {
      request.signal.throwIfAborted()
      const scope = options.current()
      const needle = request.query.trim().toLowerCase()
      // Members that do not match the typed name stay out, so Enter cannot pick one over another source's match.
      return Promise.resolve(scope?.members.filter(member => member.status === 'active'
        && member.name.toLowerCase().includes(needle)).map(member => ({ name: member.name,
        description: member.responsibility, value: `${scope.spaceId}\0${member.id}`, section: options.section, icon: IconUserOutlineRegular })) ?? [])
    },
    onPick({ candidate }) {
      const scope = options.current()
      if (scope === null || candidate.value === undefined) return undefined
      const member = scope.members.find(member => candidate.value === `${scope.spaceId}\0${member.id}`)
      if (member === undefined) return undefined
      const text = teamMemberMention(scope.spaceId, member)
      const ref = parseTeamMemberReferences(text)[0]
      if (ref === undefined) throw new Error(options.invalid)
      return { insert: { source: 'team-member', ref: ref.ref, label: member.name, appearance: 'session', clipboardText: text } }
    },
    codec: {
      parse: parseTeamMemberReferences,
      clipboardText,
      async serialize(ref, signal) {
        signal.throwIfAborted()
        return Promise.resolve(clipboardText(ref))
      },
    },
  }
  return {
    source,
    async dispose() { closed = true; await Promise.allSettled(pending.values()) },
    route(request) {
      if (isClosed()) return undefined
      const scope = options.current()
      if (scope === null) return undefined
      let members: readonly TeamMember[]
      try { members = mentionedTeamMembers(request.text, scope.spaceId, scope.members, options.invalid) }
      catch (error) { return Promise.reject(error instanceof Error ? error : new Error(options.invalid, { cause: error })) }
      if (members.length === 0) return undefined
      const payload = JSON.stringify([scope.spaceId, scope.actorId, request.sessionId, request.text, members.map(member => member.id)])
      const existing = pending.get(payload)
      if (existing !== undefined) return existing
      const send = (async (): Promise<SubmitOutcome> => {
        request.signal?.throwIfAborted()
        const attachments = await request.serializeAttachments()
        const key = `orsus.team-send.${bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([payload, attachments]))))}`
        const requestId = options.journal.getItem(key) ?? randomUUID()
        options.journal.setItem(key, requestId)
        const receipts: (TeamDispatchRecord & { id: string })[] = []
        for (const member of members) {
          request.signal?.throwIfAborted()
          const receipt = await options.send({ spaceId: scope.spaceId, actorId: scope.actorId,
            requestId: `${requestId}:${member.id}`, targetPrincipalId: member.id, text: request.text,
            sourceSessionId: request.sessionId, attachments })
          if (receipt.state !== 'sent') throw new Error(`${options.failed} ${receipt.error ?? ''}`.trim())
          receipts.push(receipt)
        }
        if (!isClosed()) options.onSent(receipts)
        options.journal.removeItem(key)
        return { kind: 'success', text: options.sent }
      })()
      pending.set(payload, send)
      void send.finally(() => { if (pending.get(payload) === send) pending.delete(payload) }).catch(() => undefined)
      return send
    },
  }
}
