// @vitest-environment jsdom
/**
 * Regression tests for S2 client-ui-home-inbox fixes:
 * EntityRichText rendering on proactive cards & NeedRow, and PersonPicker in Capture.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { Home } from '../src/home/Home.tsx'
import { NeedRow } from '../src/home/Rows.tsx'
import { NOW, ready, runner, t, useLocale, useViewOf } from './home.support.client.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('S2 client-ui-home-inbox fixes', () => {
  it('renders EntityRichText without raw orsus:// URLs across agent results and NeedRow', () => {
    const row = (id: string, name: string, summary: string) => ({ id, name, summary, sessionId: id, needsYou: false })
    const view = ready({
      worksAlone: [
        row('atlas', 'Atlas', 'Check [CAN-5](orsus://task/CAN-5)'),
        row('ada', 'Ada', 'Progress on [Orsus](orsus://project/p1) and [Ship S2](orsus://goal/g1)'),
      ],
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
})
