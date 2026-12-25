// @vitest-environment jsdom
/**
 * Regression tests for S2 client-ui-home-inbox fixes:
 * EntityRichText rendering on proactive cards & NeedRow, and PersonPicker in Capture.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Home } from '../src/home/Home.tsx'
import { NeedRow } from '../src/home/Rows.tsx'
import { NOW, ready, runner, t, useLocale, useViewOf } from './home.support.client.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('S2 client-ui-home-inbox fixes', () => {
  it('renders EntityRichText without raw orsus:// URLs across icebreaker, digests, thoughts, and NeedRow', () => {
    const view = ready({
      proactive: {
        phase: 'idle',
        paused: false,
        runningTasks: 0,
        icebreaker: { id: 'ice-1', title: 'Morning brief', summary: 'Check [CAN-5](orsus://task/CAN-5) with [Atlas](orsus://person/atlas)', highlights: [], createdAt: NOW },
        digests: [{ id: 'd1', residentId: 'atlas', agendaClass: 'update', title: 'Daily digest', body: 'Progress on [Orsus](orsus://project/p1)', reason: 'summary', score: 0.8, decidedAt: NOW }],
        thoughts: [{ id: 'th1', source: 'dreamer', topic: 'Idea', summary: 'Link [Ship S2](orsus://goal/g1)', salience: 0.7, urgency: 0.5, effectiveScore: 0.6, createdAt: NOW }],
      },
    })
    const { container } = render(
      <Home
        t={t}
        useView={useViewOf(view)}
        useLocale={useLocale}
        run={runner()}
        reload={vi.fn()}
        openItem={vi.fn()}
        activityTitle={() => 'Notice'}
        requestTitle={() => 'Request'}
      />,
    )
    expect(container.textContent).toContain('CAN-5')
    expect(container.textContent).toContain('Atlas')
    expect(container.textContent).toContain('Orsus')
    expect(container.textContent).toContain('Ship S2')
    expect(container.textContent).not.toContain('orsus://')
    cleanup()

    const { container: rowContainer } = render(
      <NeedRow
        t={t}
        need={{
          id: 'n1',
          kind: 'approval',
          title: 'Approve [Release](orsus://task/CAN-9)',
          from: { id: 'atlas', kind: 'agent', name: 'Atlas' },
          at: NOW - 60_000,
          snoozable: false,
        }}
        title="Approve [Release](orsus://task/CAN-9)"
        now={NOW}
        onOpen={vi.fn()}
        onLater={vi.fn()}
      />,
    )
    expect(rowContainer.textContent).toContain('Release')
    expect(rowContainer.textContent).not.toContain('orsus://')
    expect(screen.getByRole('listitem')).toBeTruthy()
  })

  it('hides the proactive section completely when only legacy cold-start or Workspace tasks debug notes exist, and lets users dismiss genuine cards', () => {
    const legacyView = ready({
      proactive: {
        phase: 'idle',
        paused: false,
        runningTasks: 0,
        icebreaker: {
          id: 'ice-legacy',
          title: 'cold-start',
          summary: 'Workspace tasks (6): T-1 · Workspace goals (1): test',
          highlights: [],
          createdAt: NOW,
        },
        digests: [{
          id: 'd-legacy',
          residentId: 'atlas',
          agendaClass: 'update',
          title: 'cold-start',
          body: 'Workspace tasks (3): A, B, C',
          reason: 'cold-start',
          score: 0.5,
          decidedAt: NOW,
        }],
        thoughts: [{
          id: 'th-legacy',
          source: 'dreamer',
          topic: 'cold-start',
          summary: 'Workspace tasks (2): X, Y',
          salience: 0.3,
          urgency: 0.2,
          effectiveScore: 0.25,
          createdAt: NOW,
        }],
      },
    })
    const { container } = render(
      <Home
        t={t}
        useView={useViewOf(legacyView)}
        useLocale={useLocale}
        run={runner()}
        reload={vi.fn()}
        openItem={vi.fn()}
        activityTitle={() => 'Notice'}
        requestTitle={() => 'Request'}
      />,
    )
    expect(container.querySelector('[data-home-proactive]')).toBeNull()
    expect(container.textContent).not.toContain('cold-start')
    expect(container.textContent).not.toContain('Workspace tasks (')
    cleanup()

    const genuineView = ready({
      proactive: {
        phase: 'idle',
        paused: false,
        runningTasks: 0,
        icebreaker: {
          id: 'ice-good',
          title: 'Release readiness',
          summary: 'All CI checks passed for release candidate.',
          highlights: [],
          createdAt: NOW,
        },
        digests: [],
        thoughts: [],
      },
    })
    const { container: goodContainer } = render(
      <Home
        t={t}
        useView={useViewOf(genuineView)}
        useLocale={useLocale}
        run={runner()}
        reload={vi.fn()}
        openItem={vi.fn()}
        activityTitle={() => 'Notice'}
        requestTitle={() => 'Request'}
      />,
    )
    expect(goodContainer.querySelector('[data-home-proactive]')).not.toBeNull()
    expect(goodContainer.textContent).toContain('Release readiness')
    fireEvent.click(screen.getByRole('button', { name: t('proactive.action.dismiss') }))
    expect(goodContainer.querySelector('[data-home-proactive]')).toBeNull()
  })
})
