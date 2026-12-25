/** One connected server with two reviews, and a Remote double that records what the page sends. */
import { vi } from 'vitest'
import type {
  Abilities, ReviewDetail, ReviewFiles, ReviewItem, ReviewList,
} from '@moonweaveai/orsus-experimental-code-review/types'
import type { CodeReviewApi } from '../src/client/controller.ts'
import { en, type CodeReviewKey } from '../src/client/locales.ts'
import type { Translate } from '../src/client/shared.tsx'

/** English translator with placeholder filling. */
export const t = ((key: CodeReviewKey, params?: Record<string, string>) =>
  Object.entries(params ?? {}).reduce<string>((text, [name, value]) => text.replace(`{${name}}`, value), en[key])) as Translate

export const item = (number: string, title: string, group: ReviewItem['group']): ReviewItem => ({
  key: { provider: 'acme', repository: 'team/web', number }, kind: 'forgejo', source: 'git.acme.test', repository: 'web',
  reference: `#${number}`, title, author: 'Atlas', state: 'open', from: 'fix/login', into: 'main', head: 'abc123456789',
  updatedAt: Date.now() - 7_200_000, counts: { additions: 3, deletions: 1 }, mine: group === 'yours',
  needsMe: group === 'needs-you', group,
})

export const list: ReviewList = {
  items: [item('40', 'Cache the search index', 'needs-you'), item('41', 'Fix login timeout', 'yours'), item('9', 'Team chore', 'team')],
  totals: { 'needs-you': 1, 'yours': 1, 'team': 1 },
  providers: [{ id: 'acme', kind: 'forgejo', source: 'git.acme.test', account: 'chika' }],
  notices: [],
  hasServer: true,
}

const yes = { able: true }
export const abilities: Abilities = {
  comment: yes, lineComment: yes, rangeComment: yes, reply: yes, resolve: yes,
  approve: { able: false, reason: { en: 'You opened this pull request.', zh: '这是你发起的。' } },
  requestChanges: { able: false, reason: { en: 'You opened this pull request.', zh: '这是你发起的。' } },
  merge: yes, labels: yes, reviewers: yes, askAgent: yes, methods: ['squash', 'merge'],
}

export const detail: ReviewDetail = {
  item: list.items[1] as ReviewItem,
  description: 'Retries requests. ![diagram](https://evil.test/pixel.png)',
  reviewers: [{ name: 'Ren', verdict: 'commented' }, { name: 'Io', verdict: 'requested', asked: true }],
  labels: [{ name: 'bug' }],
  checks: [{ name: 'Unit tests', state: 'passed', durationMs: 180_000 }, { name: 'Browser tests', state: 'running' }],
  linked: [{ kind: 'session', id: 's1', label: 'Fix login' }, { kind: 'issue', id: '7', label: 'Login fails', url: 'https://git.acme.test/7' }],
  activity: [
    { id: 'c', kind: 'commit', author: 'Atlas', body: 'Retry', at: Date.now() - 7_200_000 },
    { id: 'm', kind: 'comment', author: 'Ren', body: 'Does it cover refresh?', at: Date.now() - 60_000 },
  ],
  abilities, labelChoices: [{ name: 'bug' }, { name: 'chore' }], reviewerChoices: ['Ren', 'Mio'], conflicts: [],
}

export const files: ReviewFiles = {
  head: 'abc123456789',
  more: false,
  files: [
    {
      path: 'src/session.ts', status: 'modified', additions: 2, deletions: 1, generated: false,
      diff: {
        kind: 'text', path: 'src/session.ts', display: 'src/session.ts', before: true, after: true, coarse: false,
        hunks: [{
          oldStart: 41, oldLines: 3, newStart: 41, newLines: 4,
          lines: [' export function restore() {', '-  fetch(url)', '+  withRetry(fetch)', '+  check()', ' }'],
        }],
      },
    },
    {
      path: 'pnpm-lock.yaml', status: 'modified', additions: 900, deletions: 0, generated: true,
      diff: {
        kind: 'text', path: 'pnpm-lock.yaml', display: 'pnpm-lock.yaml', before: true, after: true, coarse: false,
        hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: ['+x'] }],
      },
    },
  ],
  threads: [{
    id: 'th', path: 'src/session.ts', side: 'new', line: 42, resolved: false, outdated: false,
    comments: [{ id: 'c1', author: 'Atlas', body: 'A 401 is retried too.', at: Date.now() - 300_000 }],
  }],
}

/** A Remote double; override single methods per test. */
export function fakeApi(): { [Method in keyof CodeReviewApi]: ReturnType<typeof vi.fn> } {
  const ok = <T>(value: T) => vi.fn(async () => ({ ok: true as const, value }))
  return {
    list: ok(list), resolveLink: ok(null), detail: ok(detail), files: ok(files), comment: ok(null), reply: ok(null),
    resolve: ok(null), submit: ok(null), merge: ok({ commit: 'def' }), setLabels: ok(null), setReviewers: ok(null),
    askAgent: ok({ sessionId: 's9' }),
  }
}
