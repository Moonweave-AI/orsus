// @vitest-environment jsdom
/** Optional-field and malformed-input paths of the Intelligent UI widgets and research list cards. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { IntelligentMarkdown, sanitizeSvgMarkup, type MarkdownLabels } from '../src/index.ts'
import { asStringArray, safeHttpUrl } from '../src/markdown/widget-values.ts'

afterEach(cleanup)

const labels: MarkdownLabels = {
  code: { copyLabel: 'Copy', copiedLabel: 'Copied' },
  footnotes: 'Footnotes',
}

const fence = (lang: string, spec: unknown): string => ['```' + lang, JSON.stringify(spec), '```'].join('\n')

const item = { id: 'i1', label: 'Desk', x: 10, y: 10, width: 30, height: 30 }

describe('spatial map card header', () => {
  it('omits the header when there is neither a title nor a subtitle, and accepts a map without zones', () => {
    const { container } = render(<IntelligentMarkdown text={fence('ui', { type: 'spatial-map', items: [item] })} labels={labels} />)
    expect(container.querySelector('[data-intelligent-widget="spatial-map"]')).toBeTruthy()
    expect(container.querySelector('h4')).toBeNull()
  })

  it('renders a title without a subtitle', () => {
    const { container } = render(<IntelligentMarkdown text={fence('ui', { type: 'spatial-map', title: 'Room', items: [item] })} labels={labels} />)
    expect(screen.getByRole('heading', { name: 'Room' })).toBeTruthy()
    expect(container.querySelector('p')).toBeNull()
  })
})

describe('card subtitle', () => {
  it('renders a flow stack subtitle under the title', () => {
    render(
      <IntelligentMarkdown
        text={fence('ui', { type: 'flow-stack', title: 'Pipeline', subtitle: 'Top to bottom', layers: [{ title: 'Ingest' }] })}
        labels={labels}
      />,
    )
    expect(screen.getByText('Top to bottom')).toBeTruthy()
  })
})

describe('external links on cards', () => {
  it('falls back to the site name when an entity card has no link label', () => {
    render(<IntelligentMarkdown text={fence('ui', { type: 'entity-cards', items: [{ title: 'Keyboard', url: 'https://item.jd.com/1.html' }] })} labels={labels} />)
    const link = screen.getByRole('link')
    expect(link.textContent).not.toBe('')
    expect(link.getAttribute('href')).toContain('item.jd.com')
  })

  it('shows a link and sources in the footer of a selected option, with and without a link label', () => {
    const spec = {
      type: 'interactive-selector',
      options: [
        { id: 'a', label: 'A', result: { title: 'Alpha', url: 'https://example.com/a', linkLabel: 'Open alpha' } },
        { id: 'b', label: 'B', result: { title: 'Beta', url: 'https://example.com/b' } },
        { id: 'c', label: 'C', result: { title: 'Gamma', sources: [{ label: 'Docs', url: 'https://example.com/docs' }] } },
      ],
    }
    render(<IntelligentMarkdown text={fence('ui', spec)} labels={labels} />)
    expect(screen.getByRole('link', { name: /Open alpha/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: 'B' }))
    expect(screen.getByText('Beta')).toBeTruthy()
    expect(screen.getAllByRole('link').some(link => link.getAttribute('href') === 'https://example.com/b')).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: 'C' }))
    expect(screen.getByText('Gamma')).toBeTruthy()
    expect(screen.queryByRole('link', { name: /Open alpha/ })).toBeNull()
  })
})

describe('SVG sanitizer', () => {
  it('rejects markup whose document element is not svg', () => {
    expect(sanitizeSvgMarkup('<div xmlns="http://www.w3.org/1999/xhtml"><svg xmlns="http://www.w3.org/2000/svg"/></div>')).toBeUndefined()
  })
})

describe('research list text extraction', () => {
  it('keeps hard line breaks and skips childless nodes when reading list item text', () => {
    const md = [
      '- [Paper](https://arxiv.org/abs/2501.00001) lead text  ',
      '  ![fig](https://example.com/fig.png) tail',
      '',
      '  Second paragraph  ',
      '  with a hard break',
    ].join('\n')
    render(<IntelligentMarkdown text={md} labels={labels} />)
    expect(screen.getByText('Paper')).toBeTruthy()
  })
})

describe('widget payload values', () => {
  it('keeps only strings with visible text, and only absolute web addresses', () => {
    expect(asStringArray([' a ', '', '  ', 3, 'b'])).toEqual(['a', 'b'])
    expect(asStringArray([' ', 4])).toBeUndefined()
    expect(asStringArray('a')).toBeUndefined()
    expect(safeHttpUrl(' https://example.test/x ')).toBe('https://example.test/x')
    for (const bad of [undefined, '   ', 'javascript:alert(1)', 'data:text/html,x', '/relative', 'not a url']) expect(safeHttpUrl(bad)).toBeUndefined()
  })
})
