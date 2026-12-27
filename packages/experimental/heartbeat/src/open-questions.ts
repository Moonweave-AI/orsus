/**
 * Reads what an agent already asked in the Inbox, so that a look names it instead of asking again.
 * @module @moonweaveai/orsus-experimental-heartbeat/open-questions
 */

import type { MemberRef, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'

/** The part of the Inbox service that lists the items of one recipient. */
export interface OwnInboxReader {
  list(principal: string, section: undefined, page: { readonly limit: number; readonly states: readonly ('done' | 'open')[] }): {
    readonly items: readonly {
      readonly id: string
      readonly kind: string
      readonly title: string
      readonly body: string
      readonly from: { readonly kind: string; readonly resident?: string }
      readonly basis: { readonly trigger?: string | undefined }
      readonly question?: { readonly answer?: unknown } | undefined
    }[]
  }
}

const MOST_QUESTIONS = 8
const LONGEST_QUESTION = 300

/**
 * List the questions and approvals of one agent that no person has answered. Items of other agents are left out.
 * @param inbox - the Inbox service.
 * @param resident - the agent that asked.
 * @param reportsTo - the people the agent reports to; their Inboxes are read.
 * @returns the texts, each once, cut to a readable length.
 */
function clipQuestion(text: string): string {
  if (text.length <= LONGEST_QUESTION) return text
  const high = text.charCodeAt(LONGEST_QUESTION - 1)
  const end = high >= 0xd800 && high <= 0xdbff ? LONGEST_QUESTION - 1 : LONGEST_QUESTION
  return `${text.slice(0, end)}…`
}

export function openQuestionsOf(inbox: OwnInboxReader, resident: ResidentId, reportsTo: readonly MemberRef[]): readonly string[] {
  const own = new Map<string, string>()
  const seen = new Set<string>()
  for (const member of reportsTo) {
    if (member.kind !== 'human' || seen.has(member.principal)) continue
    seen.add(member.principal)
    for (const item of inbox.list(member.principal, undefined, { limit: 200, states: ['open'] }).items) {
      if (item.from.kind !== 'agent' || item.from.resident !== resident) continue
      if (item.kind !== 'question' && item.kind !== 'approval') continue
      const text = item.kind === 'question' ? item.body : item.title
      if (text.trim() === '') continue
      own.set(item.id, text)
    }
  }
  return [...own.values()].slice(0, MOST_QUESTIONS).map(clipQuestion)
}
