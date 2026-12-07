// @vitest-environment jsdom
/** Verification history is grouped, bounded, exact-version navigation rather than ordinary document clutter. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { VerificationTargetId, VerificationCaseId, VerificationTargetView, VerificationHistory as HistoryPage } from '@moonweaveai/cantilune-space/types'
import { parseContentReferenceLink } from '@moonweaveai/cantilune-space/references'
import { VerificationHistory } from '../src/client/VerificationHistory.tsx'
import { en, zh, type SpaceKey } from '../src/client/locales.ts'

afterEach(cleanup)
const targetId = brandString<VerificationTargetId>, caseId = brandString<VerificationCaseId>
function fixture(language: 'en' | 'zh' = 'en') {
  const dictionary = language === 'en' ? en : zh
  const t = (key: SpaceKey, values: Record<string, string | number> = {}): string => {
    let text: string = dictionary[key]
    for (const [name, value] of Object.entries(values)) text = text.replaceAll(`{${name}}`, String(value))
    return text
  }
  const targets: readonly VerificationTargetView[] = [
    { id: targetId('target-m1'), projectId: 'project', kind: 'milestone', milestoneId: 'm1', pageId: 'verifier-m1',
      title: 'Report checks', currentCaseId: caseId('case-current'), currentCase: { id: caseId('case-current'), state: 'approved', historicallyApproved: true,
        planVersion: 3, decisionId: 'decision-current', reportRefs: [{ pageId: 'report', revisionId: 'report-v3' }] } },
    { id: targetId('target-delivery'), projectId: 'project', kind: 'delivery', milestoneId: null, pageId: 'verifier-delivery',
      title: 'Internal delivery title', currentCaseId: null, currentCase: null },
  ]
  const newest: HistoryPage = { items: [{ id: caseId('case-current'), taskId: 'verifier-m1', planVersion: 3,
    legacy: false, createdAt: '2026-10-31T12:00:00Z', decisionId: 'decision-current',
    reportRefs: [{ pageId: 'report', revisionId: 'report-v3' }] }], nextCursor: 'case-current' }
  const older: HistoryPage = { items: [{ id: caseId('case-legacy'), taskId: 'historical-verifier', planVersion: 1,
    legacy: true, createdAt: '2026-10-30T12:00:00Z', decisionId: 'decision-original',
    reportRefs: [{ pageId: 'historical-report', revisionId: 'historical-report-v1' }] }], nextCursor: null }
  const addresses: string[] = [], openPage = vi.fn(), openContentReference = vi.fn(async (_url: string) => {})
  let failure: 'none' | 'transport' | 'denied' = 'none'
  const props = { projectId: 'project', spaceId: 'space', actorId: 'owner', t, openPage, openContentReference, onRetry: vi.fn(),
    useResource: (address: string) => {
      addresses.push(address)
      const url = new URL(address)
      const value = url.pathname === '/verification-targets' ? { kind: 'verification-targets', value: targets }
        : { kind: 'verification-history', value: url.searchParams.has('cursor') ? older : newest }
      return failure === 'none' ? { status: 'live', value } : { status: 'failed', value,
        failure: { code: failure === 'denied' ? 'space/forbidden' : 'gateway/unavailable', message: 'Read unavailable' } }
    },
  } as Parameters<typeof VerificationHistory>[0]
  return { props, addresses, targets, setFailure: (value: typeof failure) => { failure = value }, openPage, openContentReference }
}

it.each(['en', 'zh'] as const)('groups targets and opens older report versions only after expansion (%s)', async (language) => {
  const test = fixture(language), dictionary = language === 'en' ? en : zh
  const view = render(<VerificationHistory {...test.props} />)
  expect(screen.getByText('m1 · Report checks')).toBeDefined()
  expect(screen.getByText(dictionary['verification.delivery'])).toBeDefined()
  expect(test.addresses.every(address => new URL(address).pathname === '/verification-targets')).toBe(true)
  fireEvent.click(screen.getByText('m1 · Report checks'))
  await waitFor(() => { expect(screen.getByRole('button', { name: dictionary['verification.older'] })).toBeDefined() })
  fireEvent.click(screen.getByRole('button', { name: dictionary['verification.older'] }))
  expect(test.addresses.some(address => new URL(address).searchParams.get('cursor') === 'case-current')).toBe(true)
  fireEvent.click(screen.getAllByRole('button', { name: dictionary['verification.report'].replace('{index}', '1') })[1]!)
  await waitFor(() => { expect(test.openContentReference).toHaveBeenCalledOnce() })
  expect(parseContentReferenceLink(test.openContentReference.mock.calls[0]?.[0] ?? '')).toEqual({ type: 'page', spaceId: 'space',
    pageId: 'historical-report', revisionId: 'historical-report-v1' })
  fireEvent.click(screen.getByRole('button', { name: dictionary['verification.openHistoricalTask'] }))
  expect(test.openPage).toHaveBeenCalledWith('historical-verifier')
  expect(view.container.textContent).not.toContain('Internal delivery title')
  await expect(`${view.container.textContent}\n`).toMatchFileSnapshot(`./expected/verification-history.${language}.txt`)
})

it('retains readable history after transport failure and hides retained records when current access is denied', () => {
  const test = fixture()
  const view = render(<VerificationHistory {...test.props} />)
  test.setFailure('transport'); view.rerender(<VerificationHistory {...test.props} />)
  expect(screen.getByText('m1 · Report checks')).toBeDefined()
  expect(screen.getAllByRole('alert')).toHaveLength(1)
  test.setFailure('denied'); view.rerender(<VerificationHistory {...test.props} />)
  expect(screen.queryByText('m1 · Report checks')).toBeNull()
  expect(screen.getAllByRole('alert')).toHaveLength(1)
})
