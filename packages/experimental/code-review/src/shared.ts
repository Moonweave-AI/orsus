/**
 * Facts every provider derives the same way: abilities, check totals, reviewer verdicts, and linked issues.
 * @module
 */

import { asReviewError, CodeReviewError } from './errors.ts'
import type { Ability, ChecksSummary, ReviewCheck, Reviewer, ReviewLink, Verdict } from './views.ts'

/** An available action. */
export const able: Ability = { able: true }

/**
 * Construct an unavailable ability with bilingual explanation text.
 * @param en - why the action is off, in English.
 * @param zh - the same in Chinese.
 * @returns an unavailable action.
 */
export function off(en: string, zh: string): Ability {
  return { able: false, reason: { en, zh } }
}

/**
 * Return {@link able} when a condition holds, or the fallback ability otherwise.
 * @param condition - whether the action is available.
 * @param otherwise - ability returned when it is not.
 * @returns the ability.
 */
export function when(condition: boolean, otherwise: Ability): Ability {
  return condition ? able : otherwise
}

/** Why nothing can be changed on a finished review. */
export const FINISHED = off('This review is already merged or closed.', '该评审已合并或已关闭。')
/** Why an author cannot give a verdict on their own review. */
export const OWN_REVIEW = off('The server does not let the author approve or reject their own changes.', '服务器不允许作者批准或驳回自己的改动。')
/** Why a draft cannot be merged. */
export const DRAFT = off('This is a draft. Mark it as ready on the server first.', '该评审仍是草稿。请先在服务器上标记为可评审。')

/**
 * Tally check outcomes and derive the overall check status of a head commit.
 * @param checks - checks of one head commit.
 * @returns their totals; failed outweighs running, which outweighs passed.
 */
export function summarize(checks: readonly ReviewCheck[]): ChecksSummary {
  const count = (state: ReviewCheck['state']): number => checks.filter(check => check.state === state).length
  const [passed, failed, running] = [count('passed'), count('failed'), count('running')]
  const state = failed > 0 ? 'failed' : running > 0 ? 'running' : passed > 0 ? 'passed' : checks.length > 0 ? 'skipped' : 'none'
  return { state, passed, failed, running, total: checks.length }
}

/** One verdict in time order. */
export interface GivenVerdict {
  /** Reviewer. */
  readonly name: string
  /** Verdict. */
  readonly verdict: Verdict
  /** Unix milliseconds. */
  readonly at: number
  /** Given for an older head commit. */
  readonly stale?: boolean
}

/**
 * Combine verdicts and open requests. A later comment does not replace an approval or a request for changes.
 * @param given - verdicts, oldest first.
 * @param requested - accounts asked and not yet answering.
 * @param asked - accounts on the review's list of requested reviewers, when a verdict does not take them off it.
 * @returns one entry for each person.
 */
export function reviewers(given: readonly GivenVerdict[], requested: readonly string[], asked = requested): Reviewer[] {
  const out = new Map<string, Reviewer>()
  for (const item of given) {
    const held = out.get(item.name)
    if (item.verdict === 'comment' && held !== undefined && held.verdict !== 'commented') continue
    out.set(item.name, {
      name: item.name,
      verdict: item.verdict === 'approve' ? 'approved' : item.verdict === 'request-changes' ? 'changes-requested' : 'commented',
      at: item.at,
      ...item.stale === true ? { stale: true } : {},
    })
  }
  // A request after a verdict asks for another look.
  for (const name of requested) out.set(name, { name, verdict: 'requested' })
  return [...out.values()].map(reviewer => asked.includes(reviewer.name) ? { ...reviewer, asked: true } : reviewer)
}

/**
 * Extract unique `#<number>` issue references preceded by closing or reference keywords in review text.
 * @param description - text of a review.
 * @returns the issues it says it closes or references.
 */
export function linkedIssues(description: string): ReviewLink[] {
  const found = new Set<string>()
  for (const match of description.matchAll(/(?:^|[\s(])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?|related to)\s+#(\d+)\b/giu)) {
    if (match[1] !== undefined) found.add(match[1])
  }
  return [...found].map(id => ({ kind: 'issue', id, label: `#${id}` }))
}

/**
 * Parse a server date string into Unix milliseconds, returning `0` when absent or unreadable.
 * @param value - date text of a server.
 * @returns Unix milliseconds, 0 when absent or unreadable.
 */
export function time(value: string | null | undefined): number {
  const at = Date.parse(value ?? '')
  return Number.isNaN(at) ? 0 : at
}

/**
 * Read something a server or account may not offer.
 * @param work - the read.
 * @param empty - value when the server says it does not exist or is not allowed.
 * @returns the answer or `empty`; every other failure is thrown.
 */
export async function optional<T>(work: Promise<T>, empty: T): Promise<T> {
  try {
    return await work
  } catch (error: unknown) {
    const failure = asReviewError(error)
    if (failure instanceof CodeReviewError && (failure.problem === 'not-found' || failure.problem === 'forbidden')) return empty
    throw error
  }
}
