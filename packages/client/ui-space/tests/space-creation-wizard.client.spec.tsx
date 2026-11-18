// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { SpaceCreationWizard } from '../src/client/SpaceCreationWizard.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const t = makeTranslate(en)

it('validates the name, creates once, and opens the chosen setup screen', async () => {
  const pending = Promise.withResolvers<boolean>()
  const createSpace = vi.fn(() => pending.promise)
  const onFinish = vi.fn()
  render(<SpaceCreationWizard t={t} createSpace={createSpace} onFinish={onFinish} />)
  const name = screen.getByRole('textbox', { name: /Workspace name/ })
  fireEvent.change(name, { target: { value: 'a' } })
  fireEvent.click(screen.getByRole('button', { name: en['create.wizard.next'] }))
  expect(name.getAttribute('aria-invalid')).toBe('true')
  fireEvent.change(name, { target: { value: ' Product studio ' } })
  fireEvent.click(screen.getByRole('button', { name: en['create.wizard.next'] }))
  const create = screen.getByRole('button', { name: en['create.action'] })
  fireEvent.click(create)
  fireEvent.submit(create.closest('form')!)
  expect(createSpace).toHaveBeenCalledWith('Product studio')
  await act(async () => { pending.resolve(true); await pending.promise })
  expect(await screen.findByRole('heading', { name: en['create.wizard.ready'] })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['create.wizard.members'] }))
  expect(onFinish).toHaveBeenCalledWith('members')
})

it('retries a failed creation with the name still filled', async () => {
  const createSpace = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const onFinish = vi.fn()
  render(<SpaceCreationWizard t={t} createSpace={createSpace} onFinish={onFinish} />)
  fireEvent.change(screen.getByRole('textbox', { name: /Workspace name/ }), { target: { value: 'Operations' } })
  fireEvent.click(screen.getByRole('button', { name: en['create.wizard.next'] }))
  const create = screen.getByRole('button', { name: en['create.action'] })
  fireEvent.click(create)
  expect((await screen.findByRole('alert')).textContent).toBe(en['create.wizard.failed'])
  expect(screen.getByText('Operations')).toBeTruthy()
  fireEvent.click(create)
  fireEvent.click(await screen.findByRole('button', { name: en['create.wizard.finish'] }))
  expect(onFinish).toHaveBeenCalledWith('home')
})
