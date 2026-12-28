// @vitest-environment jsdom
/** What a run says when it did not finish, and the confirmed change that lets a rule act on its own. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { aloneDraft, HoldsNotice } from '../src/client/automations/HoldsNotice.tsx'
import { detailWords } from '../src/client/automations/summary.tsx'
import { en } from '../src/client/locales.ts'

const t = makeTranslate(en)
afterEach(cleanup)

describe('run reasons', () => {
  it('words the recorded codes and keeps an unknown message', () => {
    expect(detailWords(t, 'page-not-written')).toBe(en['au.detail.page-not-written'])
    expect(detailWords(t, 'model-error: no quota')).toContain('no quota')
    expect(detailWords(t, 'something else')).toBe('something else')
  })
})

describe('a rule whose agent asks before each step', () => {
  it('raises only the agent steps of the stored rule, after a confirmation', () => {
    const onAllow = vi.fn()
    render(<HoldsNotice t={t} holds="rule" agent="Scout" onAllow={onAllow} />)
    fireEvent.click(screen.getByRole('button', { name: en['au.holds.allow'] }))
    expect(onAllow).not.toHaveBeenCalled()
    const confirm = screen.getAllByRole('button', { name: en['au.holds.allow'] }).at(-1)
    fireEvent.click(confirm as HTMLElement)
    expect(onAllow).toHaveBeenCalledOnce()
    const draft = aloneDraft({
      kind: 'automation', title: 'News', owner: 'scout', cadence: '', overlap: 'skip', notify: true,
      actions: [{ kind: 'ask-resident', autonomyCap: 2 }, { kind: 'notify' }],
    } as never)
    expect(draft.actions).toEqual([{ kind: 'ask-resident', autonomyCap: 2, permission: 'auto' }, { kind: 'notify' }])
  })

  it('only says so when the agent itself is limited', () => {
    render(<HoldsNotice t={t} holds="agent" agent="Scout" />)
    expect(screen.queryByRole('button')).toBeNull()
  })
})
