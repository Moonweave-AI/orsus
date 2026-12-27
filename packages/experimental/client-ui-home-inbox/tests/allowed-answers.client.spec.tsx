// @vitest-environment jsdom
/** The "Allowed from now on" list in Settings: what it shows, how one answer is taken back, and what happens on a failure. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { RemoteResult } from '@moonweaveai/orsus-api-remotes/client'
import type { LastingAnswerView } from '@moonweaveai/orsus-experimental-autonomy/allowance-types'
import { useSyncExternalStore } from 'react'
import { AllowedAnswers, type AllowedAnswersProps } from '../src/allowed/AllowedAnswers.tsx'
import { en } from '../src/allowed/locales.ts'
import { createAllowedAnswers, type AllowedAnswersRemote } from '../src/allowed/store.ts'

const folder: LastingAnswerView = {
  kind: 'folder', id: 'a1', place: '/work/site', createdAt: Date.UTC(2026, 11, 20, 12),
  text: { en: 'commands with “gh pr comment”', zh: '使用「gh pr comment」的命令' },
}
const agent: LastingAnswerView = { kind: 'agent', id: 'a2', place: 'Ada', createdAt: Date.UTC(2026, 11, 21, 12), text: { en: 'pushing commits to “origin”' } }
const failure = <T,>(code: string): RemoteResult<T> => ({ ok: false, error: { code, message: code } }) as RemoteResult<T>

afterEach(cleanup)

function show(answers: readonly LastingAnswerView[], remote: Partial<AllowedAnswersRemote> = {}, language = 'en') {
  const stored = [...answers]
  const host = {
    listAnswers: vi.fn(remote.listAnswers ?? (() => Promise.resolve({ ok: true as const, value: [...stored] }))),
    withdrawAnswer: vi.fn(remote.withdrawAnswer ?? (({ id }: { readonly id: string }) => {
      stored.splice(stored.findIndex(item => item.id === id), 1)
      return Promise.resolve({ ok: true as const, value: undefined })
    })),
  }
  const store = createAllowedAnswers(host, new AbortController().signal)
  const t: AllowedAnswersProps['t'] = (key, values) => (en as Readonly<Record<string, string>>)[key]?.replace(/\{(\w+)\}/gu, (whole, name: string) => {
    const value = values?.[name]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : whole
  }) ?? key
  function List() {
    const useAnswers = <T,>(select: (value: ReturnType<typeof store.state.getSnapshot>) => T): T =>
      select(useSyncExternalStore(listener => store.state.subscribe(listener), () => store.state.getSnapshot()))
    const props: Partial<AllowedAnswersProps> = { useAnswers, load: store.load, remove: store.remove, language: () => language, t }
    return <AllowedAnswers {...props as AllowedAnswersProps} />
  }
  return { host, store, view: render(<List />) }
}

describe('"Allowed from now on" in Settings', () => {
  it('names what is allowed, where, and since when', async () => {
    show([folder, agent])
    await screen.findByText('commands with “gh pr comment”')
    expect(screen.getByText(/^Folder \/work\/site · since /u)).toBeTruthy()
    expect(screen.getByText(/^Agent Ada · since /u)).toBeTruthy()
  })

  it('uses the language of the app, and English where a text is missing', async () => {
    show([folder, agent], {}, 'zh-CN')
    await screen.findByText('使用「gh pr comment」的命令')
    expect(screen.getByText('pushing commits to “origin”')).toBeTruthy()
  })

  it('takes one answer back and says so', async () => {
    const { host } = show([folder, agent])
    fireEvent.click(await screen.findByRole('button', { name: 'Remove: commands with “gh pr comment”' }))
    await screen.findByText(en.removed)
    expect(host.withdrawAnswer.mock.calls[0]?.[0]).toEqual({ kind: 'folder', id: 'a1' })
    expect(screen.queryByText('commands with “gh pr comment”')).toBeNull()
    expect(screen.getByText('pushing commits to “origin”')).toBeTruthy()
  })

  it('counts an answer that another window took back as removed', async () => {
    let gone = false
    show([folder], {
      listAnswers: () => Promise.resolve({ ok: true, value: gone ? [] : [folder] }),
      withdrawAnswer: () => { gone = true; return Promise.resolve(failure('autonomy-allowance/not-found')) },
    })
    fireEvent.click(await screen.findByRole('button', { name: /^Remove:/u }))
    await screen.findByText(en.removed)
  })

  it('keeps the answer and says so when the removal fails', async () => {
    show([folder], { withdrawAnswer: () => Promise.reject(new Error('connection lost')) })
    fireEvent.click(await screen.findByRole('button', { name: /^Remove:/u }))
    await screen.findByText(en.removeFailed)
    expect(screen.getByText('commands with “gh pr comment”')).toBeTruthy()
  })

  it('explains an empty list', async () => {
    show([])
    await screen.findByText(en.empty)
  })

  it('offers to try again when the list cannot be read', async () => {
    let broken = true
    show([], { listAnswers: () => Promise.resolve(broken ? failure('internal') : { ok: true, value: [folder] }) })
    await screen.findByText(en.failed)
    broken = false
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await screen.findByText('commands with “gh pr comment”')
  })

  it('is absent for a member who may not manage answers', async () => {
    const { view, host } = show([], { listAnswers: () => Promise.resolve(failure('autonomy-allowance/forbidden')) })
    await waitFor(() => { expect(host.listAnswers).toHaveBeenCalled() })
    await waitFor(() => { expect(view.container.innerHTML).toBe('') })
  })
})
