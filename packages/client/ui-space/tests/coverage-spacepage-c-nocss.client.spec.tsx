// @vitest-environment jsdom
/** Class-name fallbacks apply when the stylesheet defines no matching class. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TaskStatusField } from '../src/client/SpacePage.tsx'
import { t } from './coverage-spacepage-c-fixture.tsx'

vi.mock('../src/client/SpacePage.module.css', () => ({ default: {} }))

afterEach(cleanup)

it('opens the status decision dialog without a modal class', async () => {
  const actions = { accept: async () => true, cancel: async () => true, transition: async () => undefined }
  render(<TaskStatusField page={{ id: 'task', locked: false, status: 'queued' } as never} hasRun={false} actions={actions as never} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: t('property.type.status') }))
  fireEvent.click(await screen.findByRole('menuitem', { name: new RegExp(t('status.cancelled'), 'u') }))
  expect(await screen.findByRole('dialog')).toBeTruthy()
})
