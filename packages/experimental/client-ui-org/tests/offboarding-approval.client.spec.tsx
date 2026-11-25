// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { ApprovalDecisionCard } from '@moonweaveai/dsh-client-ui-approval/client'
import { OffboardingApprovalCard } from '../src/workforce/OffboardingApprovalCard.tsx'
import { en } from '../src/workforce/locales.ts'
import type { WorkforcePort } from '../src/workforce/port.ts'
import { ok, port, refused } from './workforce.support.client.ts'

afterEach(() => { cleanup() })

it('waits for a human decision and sends only the proposal bound to the native Session', async () => {
  const scripted = port()
  const proposal = {
    proposalId: 'proposal-1', name: 'Analyst', reason: 'Role consolidated', state: 'open', pending: true,
  } as const
  const getOffboardingApproval = vi.fn<NonNullable<WorkforcePort['getOffboardingApproval']>>()
    .mockResolvedValueOnce(ok(proposal))
    .mockResolvedValue(ok({ ...proposal, state: 'rejected', pending: false }))
  scripted.decideProposal.mockResolvedValue(ok({ result: 'rejected', state: 'active' }))
  const access = { signal: new AbortController().signal, revision: 0 }
  const memberAccess = { getSnapshot: () => access, subscribe: () => () => undefined }
  const view = render(<OffboardingApprovalCard
    DecisionCard={ApprovalDecisionCard}
    sessionId="bound-session" memberAccess={memberAccess} knownApproval port={{ ...scripted, getOffboardingApproval }} t={makeTranslate(en)} />)
  await screen.findByText('Role consolidated')
  expect(scripted.decideProposal).not.toHaveBeenCalled()
  expect(getOffboardingApproval).toHaveBeenCalledWith({ sessionId: 'bound-session' }, expect.any(AbortSignal))
  fireEvent.click(screen.getByRole('button', { name: en['decision.reject'] }))
  await screen.findByText(en['offboarding.nativeState.rejected'])
  expect(scripted.decideProposal).toHaveBeenCalledWith({ proposalId: 'proposal-1', decision: 'rejected' }, access.signal)
  view.unmount()
  expect(scripted.decideProposal).toHaveBeenCalledTimes(1)
})

it('rereads the approval after partial failure and resumes with the recorded decision', async () => {
  const scripted = port()
  const proposal = { proposalId: 'proposal-1', name: 'Analyst', reason: 'Role consolidated' }
  const getOffboardingApproval = vi.fn<NonNullable<WorkforcePort['getOffboardingApproval']>>()
    .mockResolvedValueOnce(ok({ ...proposal, state: 'open', pending: true }))
    .mockResolvedValueOnce(ok({ ...proposal, state: 'approved', pending: true,
      offboardingProgress: { completed: [], failedAt: 'baseline', startedAt: 90, updatedAt: 100 },
    }))
    .mockResolvedValue(ok({ ...proposal, state: 'approved', pending: false }))
  scripted.decideProposal
    .mockResolvedValueOnce(refused('offboarding-incomplete'))
    .mockResolvedValue(ok({ result: 'executed', state: 'archived' }))
  const access = { signal: new AbortController().signal, revision: 0 }
  const memberAccess = { getSnapshot: () => access, subscribe: () => () => undefined }
  render(<OffboardingApprovalCard DecisionCard={ApprovalDecisionCard} sessionId="bound-session"
    memberAccess={memberAccess} knownApproval port={{ ...scripted, getOffboardingApproval }} t={makeTranslate(en)} />)
  fireEvent.click(await screen.findByRole('button', { name: en['decision.approve'] }))
  const resume = await screen.findByRole('button', { name: en['offboarding.resume'] })
  expect(screen.queryByRole('button', { name: en['decision.reject'] })).toBeNull()
  expect(screen.getByRole('alert')).toBeTruthy()
  const progress = screen.getByRole('region', { name: en['offboarding.progress'] })
  const firstStep = within(progress).getAllByRole('listitem')[0]
  expect(firstStep?.textContent).toContain(en['offboarding.stepFailed'])
  fireEvent.click(resume)
  await screen.findByText(en['offboarding.nativeState.approved'])
  expect(screen.queryByRole('button', { name: en['offboarding.resume'] })).toBeNull()
  expect(scripted.decideProposal).toHaveBeenNthCalledWith(2, { proposalId: 'proposal-1', decision: 'approved' }, access.signal)
})
