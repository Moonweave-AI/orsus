// @vitest-environment jsdom
/** Focused coverage for non-Error access failures and missing-target execution overlays. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { AccessRequests } from '../src/client/SpaceDocsAccess.tsx'
import { SpaceExecutionOverlays } from '../src/client/SpacePage.tsx'

afterEach(cleanup)

describe('ui-space v7 straggler branches', () => {
  it('formats non-Error rejections in AccessRequests', async () => {
    render(
      <AccessRequests
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- exercises non-Error rejection formatting
        port={{ listAccessRequests: () => Promise.reject('raw-access-error') } as never}
        spaceId="s1"
        actorId="owner"
        nameOf={id => id}
        t={key => key}
      />,
    )
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('space.actionError') })
  })

  it('renders SpaceExecutionOverlays with null management when snapshot is missing', () => {
    const view = render(
      <SpaceExecutionOverlays
        screen={{
          spaceId: 's1',
          actorId: 'owner',
          snapshot: null,
          executionPageId: 'missing-task',
          executionError: null,
          executionPending: false,
          confirmation: null,
        } as never}
        actions={{ closeExecution: () => {}, executeTask: () => Promise.resolve() } as never}
        t={key => key}
        openPage={() => {}}
        openSession={() => {}}
        requestNativeReview={() => Promise.resolve({} as never)}
        useResource={() => ({ status: 'idle' } as never)}
      />,
    )
    expect(view.container).toBeTruthy()
  })
})
