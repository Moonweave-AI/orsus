/** The run result collector: what it keeps from a turn's events and how it merges changed and delivered files. */
import { describe, expect, it } from 'vitest'
import { MAX_RESULT_FILES, MAX_RESULT_SUMMARY, RunResultDrafts, runResultOf, withLateChanges } from '../src/run-result.ts'

const message = (content: unknown) => ({ type: 'assistant/message', data: { message: { content } } })

describe('RunResultDrafts', () => {
  it('keeps the latest non-empty text, the change sequence, and each delivered path once', () => {
    const drafts = new RunResultDrafts()
    drafts.observe('s', message([{ type: 'text', text: 'ignored before a turn starts' }]))
    expect(drafts.take('s')).toBeUndefined()
    drafts.observe('s', { type: 'turn/start', data: {} })
    drafts.observe('s', message('not a list'))
    drafts.observe('s', message([{ type: 'text', text: 'x'.repeat(MAX_RESULT_SUMMARY + 1) }]))
    drafts.observe('s', message([{ type: 'tool-call' }, null]))
    drafts.observe('s', { type: 'workspace/changes', seq: 7 })
    drafts.observe('s', { type: 'deliverables/presented', data: { files: 'none' } })
    drafts.observe('s', { type: 'deliverables/presented', data: { files: [{ path: 'a.md' }, { path: 'a.md' }, {}] } })
    drafts.observe('s', { type: 'other' })
    expect(drafts.take('s')).toEqual({ turn: undefined, summary: 'x'.repeat(MAX_RESULT_SUMMARY), changesSeq: 7, delivered: ['a.md'] })
    drafts.observe('s', { type: 'turn/start', data: { turn: 2 } })
    drafts.clear()
    expect(drafts.take('s')).toBeUndefined()
  })
})

describe('runResultOf', () => {
  it('records nothing it was not given', () => {
    expect(runResultOf(undefined, undefined, 9)).toEqual({ endedAt: 9 })
  })

  it('omits line counts of binary and oversized files, adds unlisted deliverables, and keeps the test run', () => {
    const changes = {
      files: [
        { display: 'a.png', added: 0, deleted: 0, binary: true },
        { display: 'big.log', added: 0, deleted: 0, oversized: true },
        { display: 'a.ts', added: 2, deleted: 1 },
      ],
      total: 60,
      tests: { passed: 1, failed: 0, skipped: 0 },
    }
    const draft = { turn: 3, summary: undefined, changesSeq: 1, delivered: ['a.ts', 'out.md'] }
    expect(runResultOf(draft, changes, 9)).toEqual({
      endedAt: 9, turn: 3, filesTotal: 61, tests: { passed: 1, failed: 0, skipped: 0 },
      files: [{ path: 'a.png' }, { path: 'big.log' }, { path: 'a.ts', added: 2, deleted: 1 }, { path: 'out.md' }],
    })
  })

  it('caps the listed files and keeps the test command', () => {
    const files = Array.from({ length: MAX_RESULT_FILES + 1 }, (_, index) => ({ display: `f${index}`, added: 1, deleted: 0 }))
    const result = runResultOf(undefined, { files, total: files.length, tests: { passed: 1, failed: 0, skipped: 0, command: 'pnpm test' } }, 9)
    expect(result.files).toHaveLength(MAX_RESULT_FILES)
    expect(result.filesTotal).toBe(files.length)
    expect(result.tests?.command).toBe('pnpm test')
  })
})

describe('withLateChanges', () => {
  it('adds a change summary to a result that listed no file', () => {
    const changes = { files: [{ display: 'late.ts', added: 1, deleted: 0 }], total: 1 }
    expect(withLateChanges({ endedAt: 9, turn: 2, summary: 'Done' }, changes))
      .toEqual({ endedAt: 9, turn: 2, summary: 'Done', files: [{ path: 'late.ts', added: 1, deleted: 0 }], filesTotal: 1 })
  })
})
