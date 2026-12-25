import { describe, expect, it } from 'vitest'
import { parseGitDiffStat } from '../src/git-diff-stat.ts'

describe('parseGitDiffStat', () => {
  it('joins line counts with change kinds and sums them', () => {
    const numstat = '2\t0\tnew.ts\r\n0\t3\tgone.ts\n-\t-\timage.png\n1\t1\tkept.ts\nbroken line\n\n'
    const nameStatus = 'A\tnew.ts\nD\tgone.ts\nR100\told.png\timage.png\nM\tkept.ts\n\n'
    expect(parseGitDiffStat(numstat, nameStatus)).toEqual({
      files: [
        { path: 'new.ts', insertions: 2, deletions: 0, status: 'added' },
        { path: 'gone.ts', insertions: 0, deletions: 3, status: 'deleted' },
        { path: 'image.png', insertions: 0, deletions: 0, status: 'renamed' },
        { path: 'kept.ts', insertions: 1, deletions: 1, status: 'modified' },
      ],
      insertions: 3,
      deletions: 4,
    })
  })

  it('counts a file without a status line as modified', () => {
    expect(parseGitDiffStat('1\t0\tonly.ts', '').files[0]?.status).toBe('modified')
  })
})
