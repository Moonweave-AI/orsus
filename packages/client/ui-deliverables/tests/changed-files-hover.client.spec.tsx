// @vitest-environment jsdom
/** The changed-files link states the turn's line totals and reads no comparison on hover. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { ChangedFiles } from '../src/client/ChangedFiles.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

it('names the totals and opens the review on activation only', () => {
  const openReview = vi.fn()
  render(<ChangedFiles changes={{ added: 1232, deleted: 4 }} t={makeTranslate(en)} openReview={openReview} />)
  const link = screen.getByRole('button', { name: /Review changes/ })
  expect(link.textContent).toBe('Review changes+1,232−4')
  fireEvent.pointerEnter(link)
  expect(openReview).not.toHaveBeenCalled()
  fireEvent.click(link)
  expect(openReview).toHaveBeenCalledOnce()
})
