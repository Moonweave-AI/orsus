// @vitest-environment jsdom
/** Toolbar actions bind the visible review and version before asking for confirmation. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Detail } from '../src/client/Detail.tsx'
import { CodeReviewController } from '../src/client/controller.ts'
import { en } from '../src/client/locales.ts'
import { detail, fakeApi, files, t } from './fixtures.client.ts'

afterEach(cleanup)

function mount() {
  const api = fakeApi()
  const commands = new CodeReviewController({ api: api as never, openSession: vi.fn() })
  const startReview = vi.fn(async () => true)
  Object.assign(commands, { startReview })
  const model = { ...commands.source.getSnapshot(), selected: detail.item.key, detail: { loading: false, data: detail } }
  commands.source.set(model)
  const pane = () => <Detail model={commands.source.getSnapshot()} commands={commands} now={Date.now()} t={t} back={vi.fn()} listShown />
  const view = render(pane())
  const open = (button: string, item: string) => {
    fireEvent.click(screen.getByRole('button', { name: button }))
    fireEvent.click(screen.getByRole('menuitem', { name: item }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByText(detail.item.reference)).toBeTruthy()
    expect(dialog.getByText(detail.item.title)).toBeTruthy()
    expect(dialog.queryByText(detail.item.head)).toBeNull()
    return dialog
  }
  return { commands, model, api, startReview, open, refresh: () => { view.rerender(pane()) } }
}

it('starts only a private review of the displayed commit', async () => {
  const { api, startReview, open, commands, refresh } = mount()
  const dialog = open(en['action.ask'], en['ask.review'])
  expect(dialog.getByText(en['action.privateDraft'])).toBeTruthy()
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: '  retry limits  ' } })
  refresh()
  fireEvent.click(dialog.getByRole('button', { name: en['ask.start'] }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(startReview).toHaveBeenCalledExactlyOnceWith({ key: detail.item.key, intent: 'review', head: detail.item.head, note: 'retry limits' })
  expect(api.askAgent).not.toHaveBeenCalled()
  expect(api.submit).not.toHaveBeenCalled()
  expect(commands.source.getSnapshot().busy).toBe(false)
})

it('rejects merge if the controller already switched requests before the next paint', () => {
  const { api, commands, model, open } = mount()
  const dialog = open(en['action.merge'], en['method.squash'])
  commands.source.set({ ...model, selected: { ...detail.item.key, number: '42' } })
  fireEvent.click(dialog.getByRole('button', { name: en['merge.confirm'] }))
  expect(api.merge).not.toHaveBeenCalled()
  expect(screen.getByText(en.moved)).toBeTruthy()
})

it('withdraws an open verdict when the loaded diff no longer matches the summary', () => {
  const { api, commands, model, open, refresh } = mount()
  open(en['action.approve'], en['verdict.comment'])
  commands.source.set({ ...model, files: { loading: false, data: { ...files, head: 'def987654321' } } })
  refresh()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('button', { name: en['action.approve'] }).getAttribute('aria-disabled')).toBe('true')
  expect(api.submit).not.toHaveBeenCalled()
})

it('starts a fix session bound to the displayed head instead of a review draft', async () => {
  const { api, open, startReview } = mount()
  const dialog = open(en['action.ask'], en['ask.fix'])
  fireEvent.click(dialog.getByRole('button', { name: en['ask.start'] }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(api.askAgent).toHaveBeenCalledWith({ key: detail.item.key, intent: 'fix', head: detail.item.head }, expect.anything())
  expect(startReview).not.toHaveBeenCalled()
})
