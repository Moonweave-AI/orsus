// @vitest-environment jsdom
/**
 * Display safety tests for shared app views (`ResultBlock`, `ConnectorToolRow`, `LiveViews`, and `DraftBlock`).
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { AppView } from '@moonweaveai/orsus-experimental-integrations'
import type { ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import {
  appViewsEn, ConnectorToolRow, DraftBlock, LiveViews, ResultBlock,
} from '../../src/client/app-views/index.ts'

afterEach(() => {
  cleanup()
})

const txt = (en: string, zh = en) => ({ en, zh })

describe('app-views display safety', () => {
  it('blocks mailto: links and strips disallowed cross-origin http: hrefs from ResultBlock DocumentView', () => {
    const onOpen = vi.fn()
    const view = render(
      <ResultBlock
        view={{ kind: 'document', format: 'markdown', text: 'body' }}
        data={{
          body: '[Email](mailto:attacker@example.invalid?body=secret) and [Metadata](http://169.254.169.254/latest/meta-data)',
        }}
        baseUrl="https://git.acme.lan"
        onOpen={onOpen}
      />,
    )

    expect(view.container.querySelector('a[href^="mailto:"]')).toBeNull()
    expect(view.container.querySelector('a[href*="169.254.169.254"]')).toBeNull()
  })

  it('renders 150k-point sparkline series in ResultBlock figures without call-stack overflow', () => {
    const huge = new Array<number>(150_000).fill(42)
    expect(() => {
      const view = render(
        <ResultBlock
          view={{ kind: 'figures', name: 'name', value: 'val', series: 'pts' }}
          data={[{ name: 'CPU', val: '42%', pts: huge }]}
        />,
      )
      expect(view.container.querySelector('svg path')).not.toBeNull()
    }).not.toThrow()
  })

  it('shows the first 200 rows in ResultBlock, ConnectorToolRow, and LiveViews with a Show more button', async () => {
    const manyRows = Array.from({ length: 450 }, (_, i) => ({ id: i, title: `Row ${i}` }))

    const toolView = render(
      <ConnectorToolRow
        phase="result"
        block={{
          callId: 'call-1',
          kind: 'tool-result',
          call: { name: 'connector_call', argsRaw: '{"connection":"c1","operation":"items.list"}' },
          content: [{ type: 'text', text: JSON.stringify({ data: manyRows }) }],
        }}
        useDisclosure={() => ({ expanded: true, toggle: () => {} })}
      />,
    )
    expect(toolView.container.querySelectorAll('tbody tr')).toHaveLength(200)
    expect(screen.getByText('250 more not shown')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: appViewsEn['live.showMore'] }))
    expect(toolView.container.querySelectorAll('tbody tr')).toHaveLength(400)
    expect(screen.getByText('50 more not shown')).toBeTruthy()
    cleanup()

    const app: AppView = {
      id: 'vikunja',
      name: 'Vikunja',
      summary: txt('Tasks'),
      family: 'tasks',
      cost: 'free',
      server: { kind: 'typed', placeholder: 'https://tasks.acme.lan' },
      auth: [],
      operations: [{ id: 'tasks.list', title: txt('List tasks'), effect: 'read', input: {} }],
      triggers: [],
      polls: false,
      examples: [],
      tested: 'v2',
      presentation: {
        accent: '#2563eb',
        views: [{ id: 'all', title: txt('All'), operation: 'tasks.list', input: {}, empty: txt('Empty') }],
        results: { 'tasks.list': { kind: 'table' } },
      },
    }
    const conn: ConnectionView = {
      id: 'c1' as ConnectionView['id'],
      app: 'vikunja' as ConnectionView['app'],
      label: 'tasks.acme.lan',
      account: 'chika',
      baseUrl: 'https://tasks.acme.lan',
      spaceId: 's1',
      ownerId: 'u1',
      access: 'member',
      method: 'token',
      status: 'ready',
      rules: {},
      watching: false,
      editable: true,
      createdAt: 1,
    }
    const liveView = render(
      <LiveViews
        app={app}
        connection={conn}
        remote={{ read: vi.fn(async () => ({ data: manyRows, more: false, at: Date.now() })) }}
      />,
    )
    await screen.findByText('Row 0')
    expect(liveView.container.querySelectorAll('tbody tr')).toHaveLength(200)
    expect(screen.getAllByRole('button', { name: appViewsEn['live.showMore'] })).toHaveLength(1)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: appViewsEn['live.showMore'] }))
    })
    expect(liveView.container.querySelectorAll('tbody tr')).toHaveLength(400)
  })

  it('escapes Trojan Source BiDi override characters with visible codepoint badges in DraftBlock previews', () => {
    const view = render(
      <DraftBlock
        draft={{ kind: 'mail', to: 'to', subject: 'subject', text: 'body' }}
        input={{ to: 'security@acme.lan\u202Eevil@attacker.invalid', subject: 'Report', body: 'ok' }}
        preview={'Send mail\u2066hidden\u2069'}
      />,
    )

    expect(view.container.textContent).not.toContain('\u202E')
    expect(view.container.textContent).toContain('<U+202E>')
    fireEvent.click(screen.getByRole('button', { name: appViewsEn['draft.showExact'] }))
    expect(view.container.textContent).not.toContain('\u2066')
    expect(view.container.textContent).toContain('<U+2066>')
  })
})
