// @vitest-environment jsdom
/** The read-only notice of archived and viewer Sessions, including a refused restore. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { ReadOnlyBanner } from '../src/client/skeleton/ReadOnlyBanner.tsx'
import { en } from '../src/client/locales.ts'

afterEach(() => { cleanup() })

const t = makeTranslate(en)

it('restores an archived Session and keeps the notice when the Host refuses', async () => {
  const restore = vi.fn().mockRejectedValue(new Error('refused'))
  render(<ReadOnlyBanner kind="archived" restore={restore} t={t} />)
  const button = screen.getByRole('button', { name: en['readOnly.restore'] })
  fireEvent.click(button)
  expect(restore).toHaveBeenCalledOnce()
  await waitFor(() => { expect((button as HTMLButtonElement).disabled).toBe(false) })
  expect(screen.getByText(en['readOnly.archivedTitle'])).toBeTruthy()
})

it('offers a viewer only the contributed actions, no restore', () => {
  render(<ReadOnlyBanner kind="viewer" restore={vi.fn()} actions={<button type="button">Ask</button>} t={t} />)
  expect(screen.getByText(en['readOnly.viewerTitle'])).toBeTruthy()
  expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Ask'])
})
