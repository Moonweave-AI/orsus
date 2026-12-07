/**
 * Heartbeat agenda providers of the literature funnel: the `check` provider polls and reports failures, the `learn`
 * provider polls and hands out the reading digest.
 * @module @moonweaveai/cantilune-experimental-scholar/literature/agenda
 */

import type { AgendaItem, AgendaProvider } from '@moonweaveai/cantilune-experimental-duty'
import type { LiteratureService, PaperRecord, PollReport } from './types.ts'

const SUMMARY_CHARS = 400

/** Collapse line breaks and cap length: agenda summaries are one line and carry untrusted publisher text. */
function oneLine(text: string): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length <= SUMMARY_CHARS ? flat : `${flat.slice(0, SUMMARY_CHARS - 1).trimEnd()}…`
}

/**
 * Describe the failures of a poll as agenda items.
 * @param report - poll outcome.
 * @returns one item per failed watch and per failed paper stage.
 */
export function failureItems(report: PollReport): readonly AgendaItem[] {
  return [
    ...report.failures.map(failure => ({
      kind: 'literature-source-failed', summary: `Literature watch ${failure.watch} failed with ${failure.code}`, ref: `literature-watch:${failure.watch}`,
    })),
    ...report.paperFailures.map(failure => ({
      kind: 'literature-paper-failed', summary: `Literature paper ${failure.paper} ${failure.stage} failed with ${failure.code}`, ref: `literature-paper:${failure.paper}`,
    })),
  ]
}

/**
 * Describe the digest as agenda items, best first.
 * @param papers - papers `takeDigest` handed out.
 * @returns one item per paper with its score and takeaway.
 */
export function digestItems(papers: readonly PaperRecord[]): readonly AgendaItem[] {
  return papers.map((paper, index) => ({
    kind: 'literature-digest',
    summary: oneLine(`${index + 1}. ${paper.candidate.title} (relevance ${paper.score}): ${paper.takeaway}`),
    ref: `literature-paper:${paper.key}`,
  }))
}

/**
 * Build the `check` provider.
 * @param service - the funnel.
 * @returns a provider for `ctx.heartbeat.registerAgenda('check', provider)`; a poll that throws fails the tick loudly.
 */
export function literatureCheckAgenda(service: Pick<LiteratureService, 'poll'>): AgendaProvider {
  return { name: 'literature-check', collect: async resident => failureItems(await service.poll(resident)) }
}

/**
 * Build the `learn` provider.
 * @param service - the funnel.
 * @returns a provider for `ctx.heartbeat.registerAgenda('learn', provider)`; it lists poll failures, then the digest when one is due.
 */
export function literatureLearnAgenda(service: Pick<LiteratureService, 'poll' | 'takeDigest'>): AgendaProvider {
  return {
    name: 'literature-learn',
    collect: async (resident) => {
      const failures = failureItems(await service.poll(resident))
      return [...failures, ...digestItems(await service.takeDigest(resident))]
    },
  }
}
