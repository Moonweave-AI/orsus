/** Heartbeat agenda providers of the literature funnel. */

import { describe, expect, it } from 'vitest'
import { digestItems, failureItems, literatureCheckAgenda, literatureLearnAgenda } from '../src/literature/agenda.ts'
import { literatureWatchId, paperKey } from '../src/literature/ids.ts'
import type { PaperRecord, PollReport } from '../src/literature/types.ts'
import { ADA, rsaCandidate } from './support/literature-harness.ts'

const EMPTY: PollReport = { polled: 1, fresh: 0, notified: 0, digest: 0, indexed: 0, failures: [], paperFailures: [] }

function record(title: string, takeaway: string): PaperRecord {
  const candidate = rsaCandidate({ title })
  return { key: candidate.key, resident: ADA, watch: literatureWatchId('w-1'), candidate, score: 0.4, matches: [], takeaway, triage: 'digest', firstSeenAt: 1 }
}

describe('literature agenda', () => {
  it('reports failed watches and failed paper stages', () => {
    const report: PollReport = {
      ...EMPTY,
      failures: [{ watch: literatureWatchId('w-1'), code: 'LITERATURE_SOURCE_FAILED' }],
      paperFailures: [{ paper: paperKey('arxiv:1'), stage: 'index', code: 'LITERATURE_NO_FULL_TEXT' }],
    }
    expect(failureItems(report)).toEqual([
      { kind: 'literature-source-failed', summary: 'Literature watch w-1 failed with LITERATURE_SOURCE_FAILED', ref: 'literature-watch:w-1' },
      { kind: 'literature-paper-failed', summary: 'Literature paper arxiv:1 index failed with LITERATURE_NO_FULL_TEXT', ref: 'literature-paper:arxiv:1' },
    ])
  })

  it('numbers digest items, flattens line breaks and clips long text', () => {
    const items = digestItems([record('First', 'line one\n\nline two'), record('Second', 'x'.repeat(900))])
    expect(items[0]?.summary).toBe('1. First (relevance 0.4): line one line two')
    expect(items[1]?.summary).toHaveLength(400)
    expect(items[1]?.summary.endsWith('…')).toBe(true)
    expect(items[1]?.ref).toBe(`literature-paper:${record('Second', '').key}`)
  })

  it('check provider polls and lists failures only', async () => {
    const polled: string[] = []
    const provider = literatureCheckAgenda({ poll: (resident) => { polled.push(resident); return Promise.resolve({ ...EMPTY, failures: [{ watch: literatureWatchId('w-2'), code: 'X' }] }) } })
    expect(provider.name).toBe('literature-check')
    const items = await provider.collect(ADA, new Date(0))
    expect(polled).toEqual([ADA])
    expect(items.map(item => item.kind)).toEqual(['literature-source-failed'])
  })

  it('learn provider lists failures then the digest', async () => {
    const provider = literatureLearnAgenda({
      poll: () => Promise.resolve({ ...EMPTY, failures: [{ watch: literatureWatchId('w-2'), code: 'X' }] }),
      takeDigest: () => Promise.resolve([record('First', 'why')]),
    })
    expect(provider.name).toBe('literature-learn')
    const items = await provider.collect(ADA, new Date(0))
    expect(items.map(item => item.kind)).toEqual(['literature-source-failed', 'literature-digest'])
  })
})
