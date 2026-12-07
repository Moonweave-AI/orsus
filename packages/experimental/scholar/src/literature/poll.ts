/**
 * Polling of one watch: dispatch to the scholar service or the feed reader and normalize every record to a {@link Candidate}.
 * @module @moonweaveai/cantilune-experimental-scholar/literature/poll
 */

import type { DutyFeedItem, FeedReader } from '@moonweaveai/cantilune-experimental-duty'
import { assertNever } from '@moonweaveai/cantilune-util-values'
import { LiteratureError, failureCode } from './errors.ts'
import { paperKeyOf } from './ids.ts'
import type { ScholarPaper, ScholarService } from '../types.ts'
import type { Candidate, WatchRecord } from './types.ts'

const ARXIV_URL = /arxiv\.org\/(?:abs|pdf)\/((?:[a-z-]+(?:\.[A-Za-z]{2})?\/\d{7})|(?:\d{4}\.\d{4,5}))(?:v\d+)?/u
const DOI_IN_URL = /\b(10\.\d{4,9}\/[^\s?#]+)/u

/** Ports a poll reads from. */
export interface PollPorts {
  /** Scholarly sources. */
  readonly scholar: Pick<ScholarService, 'search' | 'venuePapers' | 'authorPapers' | 'citations' | 'dailyPapers'>
  /** The feed collector's subscriptions; absent when none is installed. */
  readonly feeds?: FeedReader | undefined
}

/**
 * Normalize a scholar record.
 * @param paper - record from `ctx.scholar`.
 * @returns the candidate.
 */
export function candidateFromScholar(paper: ScholarPaper): Candidate {
  return {
    key: paperKeyOf({ arxivId: paper.arxivId, doi: paper.doi, origin: paper.source, id: paper.id }),
    origin: paper.source,
    id: paper.id,
    title: paper.title,
    authors: paper.authors,
    abstract: paper.abstract,
    url: paper.url,
    doi: paper.doi,
    arxivId: paper.arxivId,
    pmid: paper.pmid,
    pmcid: paper.pmcid,
    venue: paper.venue,
    publishedAt: paper.publishedAt,
    openAccessUrl: paper.openAccessUrl,
  }
}

/**
 * Normalize a feed item. An item whose link names an arXiv paper or a DOI shares the key of that paper.
 * @param item - item from the feed collector; its text is untrusted publisher content.
 * @returns the candidate.
 */
export function candidateFromFeed(item: DutyFeedItem): Candidate {
  const arxivId = ARXIV_URL.exec(item.url)?.[1]
  const doi = DOI_IN_URL.exec(item.url)?.[1]?.toLowerCase()
  return {
    key: paperKeyOf({ arxivId, doi, origin: 'feed', id: item.id }),
    origin: 'feed',
    id: item.id,
    title: item.title,
    authors: [],
    abstract: item.summary,
    url: item.url,
    doi,
    arxivId,
    venue: item.outlet,
    publishedAt: new Date(item.publishedAt).toISOString(),
  }
}

async function readWatch(ports: PollPorts, watch: WatchRecord, limit: number, signal: AbortSignal): Promise<readonly Candidate[]> {
  const { spec } = watch
  switch (spec.kind) {
    case 'arxiv':
      return (await ports.scholar.search({
        source: 'arxiv', query: spec.query ?? '', categories: spec.categories, sort: 'submitted', limit,
      }, signal)).papers.map(candidateFromScholar)
    case 'openreview':
      return (await ports.scholar.venuePapers({ venueId: spec.venueId, limit }, signal)).papers.map(candidateFromScholar)
    case 'author':
      return (await ports.scholar.authorPapers({ authorId: spec.authorId, limit }, signal)).papers.map(candidateFromScholar)
    case 'citations':
      return (await ports.scholar.citations({ paperId: spec.paperId, limit }, signal)).papers.map(candidateFromScholar)
    case 'daily-papers':
      return (await ports.scholar.dailyPapers({ limit }, signal)).papers.map(candidateFromScholar)
    case 'feed': {
      if (ports.feeds === undefined) throw new LiteratureError('no feed reader is installed for a feed watch', 'LITERATURE_SOURCE_FAILED')
      const ref = { source: spec.source, flow: spec.flow, resource: spec.resource }
      if (!await ports.feeds.owns(ref)) throw new LiteratureError('the owner holds no enabled feed subscription for the watch', 'LITERATURE_SOURCE_FAILED')
      return (await ports.feeds.read(ref, signal)).slice(0, limit).map(candidateFromFeed)
    }
    /* v8 ignore next 2 -- closed union checked by the compiler. */
    default:
      return assertNever(spec)
  }
}

/**
 * Read one watch's source.
 * @param ports - scholar service and feed reader.
 * @param watch - the watch.
 * @param limit - most records to take.
 * @param signal - aborts the read.
 * @returns the reported papers, newest first as the source orders them.
 * @throws {LiteratureError} `LITERATURE_SOURCE_FAILED` with the source failure as cause; the message carries its code.
 */
export async function pollWatch(ports: PollPorts, watch: WatchRecord, limit: number, signal: AbortSignal): Promise<readonly Candidate[]> {
  try {
    return await readWatch(ports, watch, limit, signal)
  } catch (error: unknown) {
    if (error instanceof LiteratureError || signal.aborted) throw error
    throw new LiteratureError(`watch source failed with ${failureCode(error)}`, 'LITERATURE_SOURCE_FAILED', { cause: error })
  }
}
