// @vitest-environment jsdom
/** Account quota failures stay in a toast and do not open a billing page. */
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GlobalStandardProps } from '@moonweaveai/cantilune-client-ui-slots'
import type { QuotaNoticeOwnerProps } from '@moonweaveai/cantilune-client-ui-chat/client'
import type { AccountView } from '@moonweaveai/cantilune-cantilune-account/types'
import type { AccountSnapshot } from '../src/client/AccountSection.tsx'
import { AccountQuotaNotice } from '../src/client/AccountQuotaNotice.tsx'
import { createPlatformPages } from '../src/client/platform-pages.ts'
import { en, type AccountKey } from '../src/client/locales.ts'

afterEach(cleanup)

const noticeMessage = 'Request quota exhausted.'

function snapshot(status: 'signed-out' | 'credential-stored' | undefined): AccountSnapshot {
  const view: AccountView | undefined = status === undefined
    ? undefined
    : { status, attempt: null, links: { usageUrl: '', topUpUrl: '' } }
  return { view, details: undefined, avatar: undefined, failed: false }
}

it('shows a quota failure as a toast and does not open a billing page', () => {
  const pages = createPlatformPages()
  const open = vi.spyOn(pages, 'open')
  const dismiss = vi.fn()
  const owner: QuotaNoticeOwnerProps = { code: 'ACCOUNT_QUOTA', message: noticeMessage, dismiss, keepOpen: () => () => {} }
  render(<AccountQuotaNotice {...({} as GlobalStandardProps)} {...owner} matched={owner}
    openPlatformPage={pages.open}
    useAccount={selector => selector(snapshot('credential-stored'))}
    usePlatformPage={selector => selector(null)}
    t={key => en[key as AccountKey]} />)
  expect(screen.getByRole('alert').textContent).toContain(noticeMessage)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(open).not.toHaveBeenCalled()
})

it('dismisses the toast when the account signs out', () => {
  let account = snapshot('credential-stored')
  const dismiss = vi.fn()
  const owner: QuotaNoticeOwnerProps = { code: 'ACCOUNT_QUOTA', message: noticeMessage, dismiss, keepOpen: () => () => {} }
  const view = render(<AccountQuotaNotice {...({} as GlobalStandardProps)} {...owner} matched={owner}
    useAccount={selector => selector(account)}
    usePlatformPage={selector => selector(null)}
    t={key => en[key as AccountKey]} />)
  account = snapshot('signed-out')
  act(() => { view.rerender(<AccountQuotaNotice {...({} as GlobalStandardProps)} {...owner} matched={owner}
    useAccount={selector => selector(account)}
    usePlatformPage={selector => selector(null)}
    t={key => en[key as AccountKey]} />) })
  expect(dismiss).toHaveBeenCalledOnce()
})
