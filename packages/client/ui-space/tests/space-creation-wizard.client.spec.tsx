// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { SpaceCreationWizard } from '../src/client/SpaceCreationWizard.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)
const t = makeTranslate(en)

it('validates the name, creates once, and opens the chosen setup screen', async () => {
  const pending = Promise.withResolvers<{ id: string }>()
  const createSpace = vi.fn(() => pending.promise)
  const saveIdentity = vi.fn(async () => true)
  const onFinish = vi.fn()
  render(<SpaceCreationWizard t={t} createSpace={createSpace} saveIdentity={saveIdentity} onFinish={onFinish} />)
  const name = screen.getByRole('textbox', { name: en['space.name'] })
  fireEvent.change(name, { target: { value: 'a' } })
  fireEvent.click(screen.getByRole('button', { name: en['create.wizard.next'] }))
  expect(name.getAttribute('aria-invalid')).toBe('true')
  fireEvent.change(name, { target: { value: ' Product studio ' } })
  fireEvent.click(screen.getByRole('button', { name: en['create.wizard.next'] }))
  fireEvent.click(screen.getByRole('button', { name: en['create.wizard.next'] }))
  expect(screen.getByText(en['space.wizardConfirmNote'])).toBeTruthy()
  expect(createSpace).not.toHaveBeenCalled()
  const create = screen.getByRole('button', { name: en['create.title'] })
  fireEvent.click(create)
  fireEvent.submit(create.closest('form')!)
  expect(createSpace).toHaveBeenCalledWith('Product studio')
  await act(async () => { pending.resolve({ id: 'studio' }); await pending.promise })
  expect(await screen.findByRole('heading', { name: t('space.wizardCreated', { name: 'Product studio' }) })).toBeTruthy()
  expect(screen.getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent))
    .toEqual([en['create.wizard.link'], en['settings.heading'], en['create.wizard.finish']])
  fireEvent.click(screen.getByRole('button', { name: en['create.wizard.link'] }))
  expect(onFinish).toHaveBeenCalledWith('settings-folders')
})

it('retries the identity save without creating another Space', async () => {
  const createSpace = vi.fn(async () => ({ id: 'operations' }))
  const saveIdentity = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const onFinish = vi.fn()
  render(<SpaceCreationWizard t={t} createSpace={createSpace} saveIdentity={saveIdentity} onFinish={onFinish} />)
  fireEvent.change(screen.getByRole('textbox', { name: en['space.name'] }), { target: { value: 'Operations' } })
  fireEvent.click(screen.getByRole('button', { name: en['create.wizard.next'] }))
  fireEvent.click(screen.getByRole('button', { name: en['create.wizard.next'] }))
  const create = screen.getByRole('button', { name: en['create.title'] })
  fireEvent.click(create)
  expect((await screen.findByRole('alert')).textContent).toBe(en['space.wizardIdentityFailed'])
  expect(screen.getByText('Operations')).toBeTruthy()
  fireEvent.click(create)
  fireEvent.click(await screen.findByRole('button', { name: en['create.wizard.finish'] }))
  expect(onFinish).toHaveBeenCalledWith('home')
  expect(createSpace).toHaveBeenCalledTimes(1)
  expect(saveIdentity).toHaveBeenCalledTimes(2)
})

it('interpolates the member count in the Chinese preview card', () => {
  const tZh = makeTranslate(zh)
  render(<SpaceCreationWizard t={tZh} createSpace={vi.fn(async () => null)} saveIdentity={vi.fn(async () => true)} onFinish={vi.fn()} />)
  expect(screen.getByText('1 位成员')).toBeTruthy()
  expect(screen.queryByText(/\{count\}/)).toBeNull()
})

it('stops a name that another Space already has before asking the Host', () => {
  const createSpace = vi.fn(async () => null)
  render(<SpaceCreationWizard t={t} takenNames={['Operations']} createSpace={createSpace}
    saveIdentity={vi.fn(async () => true)} onFinish={vi.fn()} />)
  fireEvent.change(screen.getByRole('textbox', { name: en['space.name'] }), { target: { value: ' operations ' } })
  expect(screen.getByText(t('space.duplicateName', { name: 'operations' }))).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['create.wizard.next'] }))
  expect(screen.getByRole('textbox', { name: en['space.name'] })).toBeTruthy()
  expect(createSpace).not.toHaveBeenCalled()
})
