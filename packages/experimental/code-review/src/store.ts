/**
 * What code review keeps about local branches: comments, verdicts, reviewers, labels, linked Sessions, and merges.
 * Storage domain `code_review`, version 1.
 * @module
 */

import { defineDomain, domainTable } from '@moonweaveai/orsus-storage-domain'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import { z } from 'zod'

const comment = z.object({ id: z.string(), author: z.string(), body: z.string(), at: z.number() })

const record = z.object({
  threads: z.array(z.object({
    id: z.string(), path: z.string(), side: z.enum(['old', 'new']), line: z.number(), startLine: z.number().optional(),
    /** Text of the anchored line; the thread is outdated once the difference shows another text there. */
    text: z.string(), resolved: z.boolean(), comments: z.array(comment),
  })),
  activity: z.array(z.object({
    id: z.string(), kind: z.enum(['comment', 'review']), author: z.string(), body: z.string(), at: z.number(),
    verdict: z.enum(['approve', 'request-changes', 'comment']).optional(), commit: z.string().optional(),
  })),
  reviewers: z.array(z.string()),
  labels: z.array(z.string()),
  sessions: z.array(z.string()),
  merged: z.object({
    commit: z.string(), head: z.string(), base: z.string(), at: z.number(), by: z.string(), title: z.string(), author: z.string(),
  }).optional(),
})

/** Stored facts of one branch. */
export type BranchRecord = z.infer<typeof record>

/** The domain. */
export const codeReviewDomain = defineDomain({ name: 'code_review', version: 1, tables: { branches: domainTable(record) } })

const EMPTY: BranchRecord = { threads: [], activity: [], reviewers: [], labels: [], sessions: [] }

/** Records of the local branches. */
export interface ReviewStore {
  /** @returns the record of a branch, empty when nothing is stored. */
  read(repository: string, branch: string): BranchRecord
  /** @returns every stored branch of a repository. */
  branches(repository: string): readonly (readonly [string, BranchRecord])[]
  /** Change one record; changes of a record apply one after another. */
  change(repository: string, branch: string, apply: (current: BranchRecord) => BranchRecord): Promise<void>
}

const keyOf = (repository: string, branch: string): string => JSON.stringify([repository, branch])

/**
 * Wrap the `code_review` storage domain with transactional read and update helpers for local branches.
 * @param domain - the opened domain.
 * @returns the store.
 */
export function reviewStore(domain: Domain<typeof codeReviewDomain>): ReviewStore {
  const table = domain.table('branches')
  return {
    read: (repository, branch) => table.get(keyOf(repository, branch)) ?? EMPTY,
    branches: repository => [...table.entries()].flatMap(([key, value]) => {
      const [owner, branch] = z.tuple([z.string(), z.string()]).parse(JSON.parse(key))
      return owner === repository ? [[branch, value] as const] : []
    }),
    change: (repository, branch, apply) => domain.transaction((transaction) => {
      const rows = transaction.table('branches')
      const key = keyOf(repository, branch)
      rows.put(key, apply(rows.get(key) ?? EMPTY))
    }),
  }
}
