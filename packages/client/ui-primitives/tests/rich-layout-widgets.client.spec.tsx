// @vitest-environment jsdom
/**
 * Tests for expanded declarative rich layout widgets: callout/admonition,
 * timeline/steps/roadmap, interactive data-table/comparison-matrix, responsive
 * recursive grid/bento/columns with bounded depth, accessible accordion/details,
 * structured diff, keyboard-navigable carousel, and interactive follow-up actions.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  IntelligentMarkdown,
  MarkdownDelegateProvider,
  type MarkdownLabels,
} from '../src/index.ts'
import { MAX_WIDGET_DEPTH } from '../src/markdown/rich-widgets.tsx'
import { markdownLabels as zhLabels } from './labels.client.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const enLabels: MarkdownLabels = {
  code: { copyLabel: 'Copy', copiedLabel: 'Copied' },
  footnotes: 'Footnotes',
}

function uiFence(spec: unknown): string {
  return ['```ui', JSON.stringify(spec), '```'].join('\n')
}

describe('Expanded declarative rich layout primitives', () => {
  it('renders callout / admonition across all semantic variants with safe inline formatting', () => {
    const md = [
      uiFence({
        type: 'callout',
        variant: 'warning',
        title: 'Migration Required',
        body: 'Run `pnpm build` before **deploying** and read [the guide](https://example.com/guide).',
        bullets: ['Back up SQLite first', 'Verify schema rev'],
      }),
      '',
      uiFence({
        type: 'admonition',
        variant: 'tip',
        body: 'Default localized tip title is used when omitted.',
      }),
      '',
      uiFence({
        type: 'callout',
        variant: 'danger',
        body: 'Reject unsafe [bad](javascript:alert(1)) links.',
      }),
    ].join('\n')

    const { container } = render(<IntelligentMarkdown text={md} labels={enLabels} />)
    const callouts = container.querySelectorAll('[data-intelligent-widget="callout"]')
    expect(callouts).toHaveLength(3)
    expect(callouts[0]?.getAttribute('data-callout-variant')).toBe('warning')
    expect(callouts[1]?.getAttribute('data-callout-variant')).toBe('tip')
    expect(callouts[2]?.getAttribute('data-callout-variant')).toBe('danger')

    expect(screen.getByText('Migration Required')).toBeTruthy()
    expect(screen.getByText('pnpm build').tagName).toBe('CODE')
    expect(screen.getByText('deploying').tagName).toBe('STRONG')
    expect(screen.getByRole('link', { name: 'the guide' }).getAttribute('href')).toBe('https://example.com/guide')
    expect(screen.getByText('Tip')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'bad' })).toBeNull()
  })

  it('renders timeline / steps / roadmap in vertical and horizontal modes with status badges', () => {
    const md = uiFence({
      type: 'roadmap',
      title: 'Release Schedule',
      orientation: 'horizontal',
      items: [
        { title: 'Design Spec', date: '2026-04-01', status: 'done', description: 'Approved by architecture review.' },
        { title: 'Implementation', date: '2026-04-10', status: 'active', bullets: ['Rich blocks', 'Mermaid engine'] },
        { title: 'GA Launch', date: '2026-04-20', status: 'pending' },
        { title: 'Legacy Cutover', status: 'blocked', description: 'Waiting on telemetry audit.' },
      ],
    })

    const { container } = render(<IntelligentMarkdown text={md} labels={enLabels} />)
    const widget = container.querySelector('[data-intelligent-widget="timeline"]')
    expect(widget?.getAttribute('data-orientation')).toBe('horizontal')
    expect(screen.getByText('Done')).toBeTruthy()
    expect(screen.getByText('Active')).toBeTruthy()
    expect(screen.getByText('Pending')).toBeTruthy()
    expect(screen.getByText('Blocked')).toBeTruthy()
    expect(screen.getByText('2026-04-01')).toBeTruthy()
    expect(screen.getByText('Mermaid engine')).toBeTruthy()
  })

  it('supports interactive column sorting, live search filtering, and highlight badges in data-table', () => {
    const md = uiFence({
      type: 'comparison-matrix',
      title: 'Model Benchmarks',
      columns: [
        { key: 'model', label: 'Model' },
        { key: 'latency', label: 'Latency', format: 'number', align: 'right' },
        { key: 'tier', label: 'Tier', format: 'badge', highlight: true },
      ],
      rows: [
        { id: 'r1', model: 'Gamma', latency: 240, tier: { text: 'Standard', badge: 'Standard', tone: 'neutral' } },
        { id: 'r2', model: 'Alpha', latency: 85, tier: { text: 'Fast', badge: 'Fast', tone: 'success' }, highlight: true },
        { id: 'r3', model: 'Beta', latency: 140, tier: { text: 'Balanced', badge: 'Balanced', tone: 'accent' } },
      ],
    })

    const { container } = render(<IntelligentMarkdown text={md} labels={enLabels} />)
    expect(container.querySelector('[data-intelligent-widget="data-table"]')).toBeTruthy()

    const firstCells = (): string[] => [...container.querySelectorAll('tbody tr td:first-child')].map(td => td.textContent ?? '')
    expect(firstCells()).toEqual(['Gamma', 'Alpha', 'Beta'])

    // Click Latency sort -> asc (85, 140, 240) -> desc (240, 140, 85) -> unsorted.
    const latencySortBtn = screen.getByRole('button', { name: /Latency/ })
    fireEvent.click(latencySortBtn)
    expect(firstCells()).toEqual(['Alpha', 'Beta', 'Gamma'])
    expect(latencySortBtn.closest('th')?.getAttribute('aria-sort')).toBe('ascending')

    fireEvent.click(latencySortBtn)
    expect(firstCells()).toEqual(['Gamma', 'Beta', 'Alpha'])
    expect(latencySortBtn.closest('th')?.getAttribute('aria-sort')).toBe('descending')

    fireEvent.click(latencySortBtn)
    expect(firstCells()).toEqual(['Gamma', 'Alpha', 'Beta'])
    expect(latencySortBtn.closest('th')?.getAttribute('aria-sort')).toBe('none')

    // Live search filtering and empty-match state.
    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'Fast' } })
    expect(firstCells()).toEqual(['Alpha'])

    fireEvent.change(search, { target: { value: 'no-such-model' } })
    expect(screen.getByText('No matching rows')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }))
    expect(firstCells()).toEqual(['Gamma', 'Alpha', 'Beta'])
  })

  it('renders responsive bento grid recursively and enforces bounded recursion depth', () => {
    // Build a deeply nested hostile grid spec well past MAX_WIDGET_DEPTH.
    let nested: Record<string, unknown> = {
      type: 'callout',
      variant: 'info',
      title: 'Deep Leaf',
      body: 'Should be stopped before stack overflow.',
    }
    for (let i = 0; i < MAX_WIDGET_DEPTH + 4; i += 1) {
      nested = { type: 'grid', cols: 2, items: [nested] }
    }

    const md = [
      uiFence({
        type: 'bento',
        title: 'System Overview',
        cols: 3,
        items: [
          {
            span: 2,
            widget: {
              type: 'stat-grid',
              stats: [{ label: 'Uptime', value: '99.98%', delta: '+0.02%', trend: 'up' }],
            },
          },
          {
            widget: {
              type: 'callout',
              variant: 'tip',
              title: 'Healthy',
              body: 'All workers online.',
            },
          },
        ],
      }),
      '',
      uiFence(nested),
    ].join('\n')

    const { container } = render(<IntelligentMarkdown text={md} labels={enLabels} />)
    const grids = container.querySelectorAll('[data-intelligent-widget="grid"]')
    expect(grids[0]?.getAttribute('data-cols')).toBe('3')
    expect(screen.getByText('99.98%')).toBeTruthy()
    expect(screen.getByText('All workers online.')).toBeTruthy()
    expect(container.querySelector('[data-depth-limited="true"]')).toBeTruthy()
    expect(screen.getByText('Maximum nested layout depth reached')).toBeTruthy()
  })

  it('renders accessible accordion / details with defaultOpen, aria-expanded, and keyboard roving', () => {
    const md = uiFence({
      type: 'accordion',
      title: 'Frequently Asked Questions',
      allowMultiple: false,
      items: [
        { id: 'q1', title: 'First Question', body: 'First answer body.', defaultOpen: true },
        { id: 'q2', title: 'Second Question', body: 'Second answer body.' },
      ],
    })

    render(<IntelligentMarkdown text={md} labels={enLabels} />)
    const firstBtn = screen.getByRole('button', { name: /First Question/ })
    const secondBtn = screen.getByRole('button', { name: /Second Question/ })
    expect(firstBtn.getAttribute('aria-expanded')).toBe('true')
    expect(secondBtn.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByText('First answer body.')).toBeTruthy()
    expect(screen.queryByText('Second answer body.')).toBeNull()

    // ArrowDown moves keyboard focus to the next accordion header.
    firstBtn.focus()
    fireEvent.keyDown(firstBtn, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(secondBtn)

    // Clicking second closes first when allowMultiple is false.
    fireEvent.click(secondBtn)
    expect(firstBtn.getAttribute('aria-expanded')).toBe('false')
    expect(secondBtn.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Second answer body.')).toBeTruthy()
  })

  it('renders structured diff card from before/after with unified and split view toggles', () => {
    const md = uiFence({
      type: 'diff',
      title: 'Config Update',
      path: 'cordis.patch.yml',
      before: 'maxRetries: 1\ntimeoutMs: 5000\n',
      after: 'maxRetries: 3\ntimeoutMs: 5000\nstrict: true\n',
    })

    const { container } = render(<IntelligentMarkdown text={md} labels={enLabels} />)
    const diffCard = container.querySelector('[data-intelligent-widget="diff"]')
    expect(diffCard?.getAttribute('data-diff-view')).toBe('unified')
    expect(screen.getByText('cordis.patch.yml')).toBeTruthy()
    expect(screen.getByText('+2')).toBeTruthy()
    expect(screen.getByText('-1')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Split' }))
    expect(diffCard?.getAttribute('data-diff-view')).toBe('split')
    expect(screen.getByText('Before')).toBeTruthy()
    expect(screen.getByText('After')).toBeTruthy()
  })

  it('renders keyboard-navigable carousel with prev/next buttons, dots, and captions', () => {
    const md = uiFence({
      type: 'carousel',
      title: 'Architecture Walkthrough',
      slides: [
        {
          id: 's1',
          title: 'Step One',
          description: 'Ingest stream',
          image: 'https://example.com/step1.png',
          caption: 'Figure 1: Ingestion',
        },
        {
          id: 's2',
          title: 'Step Two',
          description: 'Render blocks',
          caption: 'Figure 2: Rendering',
        },
        {
          id: 's3',
          title: 'Step Three',
          description: 'Interactive actions',
          image: 'javascript:alert(1)',
        },
      ],
    })

    const { container } = render(<IntelligentMarkdown text={md} labels={enLabels} />)
    const carousel = container.querySelector('[data-intelligent-widget="carousel"]') as HTMLElement | null
    expect(carousel).toBeTruthy()
    expect(screen.getByText('Step One')).toBeTruthy()
    expect(screen.getByText('Figure 1: Ingestion')).toBeTruthy()
    expect(screen.getByText('1 / 3')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Next slide' }))
    expect(screen.getByText('Step Two')).toBeTruthy()
    expect(screen.getByText('2 / 3')).toBeTruthy()

    if (carousel !== null) fireEvent.keyDown(carousel, { key: 'ArrowRight' })
    expect(screen.getByText('Step Three')).toBeTruthy()
    expect(screen.getByText('3 / 3')).toBeTruthy()
    // Unsafe image protocol is stripped cleanly.
    expect(container.querySelector('img')).toBeNull()

    if (carousel !== null) fireEvent.keyDown(carousel, { key: 'Home' })
    expect(screen.getByText('Step One')).toBeTruthy()
  })

  it('invokes onActionPrompt via prop or delegate and falls back to clipboard when absent', async () => {
    const onActionPrompt = vi.fn()
    const md = [
      uiFence({
        type: 'actions',
        title: 'Suggested Follow-Ups',
        items: [
          { id: 'bench', label: 'Run benchmark', prompt: 'Run the latency benchmark suite', variant: 'primary' },
          { id: 'diff', label: 'Explain diff', prompt: 'Explain the diff in detail' },
        ],
      }),
      '',
      uiFence({
        type: 'stat-grid',
        title: 'KPIs',
        stats: [{ label: 'Errors', value: '0' }],
        actions: [{ id: 'audit', label: 'Deep dive', prompt: 'Inspect zero-error logs' }],
      }),
    ].join('\n')

    render(<IntelligentMarkdown text={md} labels={enLabels} onActionPrompt={onActionPrompt} />)
    fireEvent.click(screen.getByRole('button', { name: /Run benchmark/ }))
    expect(onActionPrompt).toHaveBeenCalledWith('Run the latency benchmark suite', {
      label: 'Run benchmark',
      id: 'bench',
    })

    fireEvent.click(screen.getByRole('button', { name: /Deep dive/ }))
    expect(onActionPrompt).toHaveBeenCalledWith('Inspect zero-error logs', {
      label: 'Deep dive',
      id: 'audit',
    })

    cleanup()

    // Delegate path works without passing onActionPrompt directly on IntelligentMarkdown.
    const delegatePrompt = vi.fn()
    render(
      <MarkdownDelegateProvider onActionPrompt={delegatePrompt}>
        <IntelligentMarkdown text={md} labels={zhLabels} />
      </MarkdownDelegateProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: /Explain diff/ }))
    expect(delegatePrompt).toHaveBeenCalledWith('Explain the diff in detail', {
      label: 'Explain diff',
      id: 'diff',
    })

    cleanup()

    // Fallback path copies prompt to clipboard and shows localized confirmation.
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    render(<IntelligentMarkdown text={md} labels={zhLabels} />)
    fireEvent.click(screen.getByRole('button', { name: /Run benchmark/ }))
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('Run the latency benchmark suite')
      expect(screen.getByText('已复制提示词')).toBeTruthy()
    })
  })
})
