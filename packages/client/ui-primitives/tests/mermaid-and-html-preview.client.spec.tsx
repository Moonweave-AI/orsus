// @vitest-environment jsdom
/**
 * Tests for full Mermaid SVG diagram coverage (all 9 families + zoom/toggle/fallback)
 * and hardened interactive HTML artifact iframe previews (CSP, live theme bridge,
 * token-authenticated postMessage auto-height clamping, and expand/reset controls).
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { IntelligentMarkdown, type MarkdownLabels } from '../src/index.ts'
import {
  HTML_ARTIFACT_CSP,
  HTML_HEIGHT_MESSAGE_TYPE,
  HTML_PREVIEW_MAX_HEIGHT,
  HTML_PREVIEW_MIN_HEIGHT,
  buildHardenedHtmlSrcdoc,
  collectOrsusThemeVars,
} from '../src/markdown/html-preview.ts'
import { renderMermaidSvg } from '../src/markdown/mermaid.tsx'

afterEach(() => {
  cleanup()
  document.body.removeAttribute('data-ds-dark-theme')
})

const enLabels: MarkdownLabels = {
  code: { copyLabel: 'Copy', copiedLabel: 'Copied' },
  footnotes: 'Footnotes',
}

function fence(lang: string, body: string): string {
  return [`\`\`\`${lang}`, body, '```'].join('\n')
}

describe('Full Mermaid diagram coverage', () => {
  it('reads an xychart with the arrow keys and leads a skipping line around the cards', () => {
    const chart = renderMermaidSvg('xychart-beta\n x-axis [a, b]\n bar [3, 7]')
    const view = render(<>{chart?.svg}</>)
    const plot = view.getByRole('img', { name: 'a: 3; b: 7' })
    fireEvent.keyDown(plot, { key: 'ArrowRight' })
    expect(view.getByRole('status').textContent).toBe('a: 3')
    view.unmount()
    const flow = renderMermaidSvg('flowchart LR\n A --> B\n B --> C\n A --> C')
    const paths = [...render(<>{flow?.svg}</>).container.querySelectorAll('svg > g > path')].map(path => path.getAttribute('d'))
    expect(paths.filter(d => d?.includes(' V '))).toHaveLength(1)
  })

  it('renders flowchart with nested subgraphs, all node shapes, edge labels, and safe styles', () => {
    const source = [
      'flowchart TD',
      '  classDef accent fill:#5b66d6,stroke:#4a55bd,color:#ffffff',
      '  subgraph outer [Platform Core]',
      '    A([Start]) --> B[(SQLite DB)]',
      '    subgraph inner [Execution]',
      '      B -->|query| C{Valid?}',
      '      C -- yes --> D((Done)):::accent',
      '      C -.-> E[Fallback]',
      '    end',
      '  end',
      '  style E fill:javascript:alert(1),stroke:#067647',
    ].join('\n')

    const { container } = render(<IntelligentMarkdown text={fence('mermaid', source)} labels={enLabels} />)
    const svg = container.querySelector('[data-mermaid-diagram="flowchart"]')
    expect(svg).toBeTruthy()
    expect(container.querySelectorAll('[data-mermaid-subgraph]')).toHaveLength(2)
    expect(container.querySelector('[data-mermaid-node="A"]')?.getAttribute('data-mermaid-shape')).toBe('stadium')
    expect(container.querySelector('[data-mermaid-node="B"]')?.getAttribute('data-mermaid-shape')).toBe('cylinder')
    expect(container.querySelector('[data-mermaid-node="C"]')?.getAttribute('data-mermaid-shape')).toBe('diamond')
    expect(container.querySelector('[data-mermaid-node="D"]')?.getAttribute('data-mermaid-shape')).toBe('circle')
    expect(screen.getByText('Platform Core')).toBeTruthy()
    expect(screen.getByText('Execution')).toBeTruthy()
    expect(screen.getByText('query')).toBeTruthy()
    // Unsafe fill value is rejected; safe stroke value is preserved.
    expect(container.innerHTML).not.toContain('javascript:')
    expect(container.innerHTML).toContain('#067647')
  })

  it('renders sequenceDiagram with actors, activation bars, notes, and loop/alt blocks', () => {
    const source = [
      'sequenceDiagram',
      '  autonumber',
      '  actor U as User',
      '  participant S as Server',
      '  U->>+S: Submit prompt',
      '  Note over U,S: Streaming session',
      '  loop Token stream',
      '    S-->>U: Chunk',
      '  end',
      '  alt Cached',
      '    S-->>-U: Instant response',
      '  else Miss',
      '    S->>S: Compute',
      '  end',
    ].join('\n')

    const { container } = render(<IntelligentMarkdown text={fence('mermaid', source)} labels={enLabels} />)
    expect(container.querySelector('[data-mermaid-diagram="sequence"]')).toBeTruthy()
    expect(container.querySelector('[data-mermaid-actor="U"]')).toBeTruthy()
    expect(container.querySelector('[data-mermaid-activation="S"]')).toBeTruthy()
    expect(container.querySelector('[data-mermaid-note="true"]')).toBeTruthy()
    expect(container.querySelector('[data-mermaid-block="loop"]')).toBeTruthy()
    expect(container.querySelector('[data-mermaid-block="alt"]')).toBeTruthy()
    expect(screen.getByText('Streaming session')).toBeTruthy()
  })

  it('renders stateDiagram-v2 with composite states and start/end markers', () => {
    const source = [
      'stateDiagram-v2',
      '  [*] --> Idle',
      '  state Active {',
      '    [*] --> Streaming',
      '    Streaming --> Settled : complete',
      '  }',
      '  Idle --> Active : start',
      '  Active --> [*]',
    ].join('\n')

    const { container } = render(<IntelligentMarkdown text={fence('mermaid', source)} labels={enLabels} />)
    expect(container.querySelector('[data-mermaid-diagram="state"]')).toBeTruthy()
    expect(container.querySelector('[data-mermaid-subgraph="Active"]')).toBeTruthy()
    expect(screen.getByText('Streaming')).toBeTruthy()
    expect(screen.getByText('complete')).toBeTruthy()
  })

  it('renders gantt, pie, erDiagram, classDiagram, mindmap, and xychart-beta cleanly', () => {
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      [
        'gantt',
        [
          'gantt',
          '  title Phase 2 Plan',
          '  dateFormat YYYY-MM-DD',
          '  section Build',
          '  Widgets :done, w1, 2026-04-01, 3d',
          '  Mermaid :active, after w1, 4d',
          '  Ship :milestone, 2026-04-10, 0d',
        ].join('\n'),
        'Phase 2 Plan',
      ],
      [
        'pie',
        [
          'pie title Latency Breakdown',
          '  "Parse" : 25',
          '  "Render" : 60',
          '  "Paint" : 15',
        ].join('\n'),
        'Latency Breakdown',
      ],
      [
        'er',
        [
          'erDiagram',
          '  WORKSPACE ||--o{ SESSION : contains',
          '  WORKSPACE {',
          '    string id PK',
          '    string name',
          '  }',
        ].join('\n'),
        'WORKSPACE',
      ],
      [
        'class',
        [
          'classDiagram',
          '  class Renderer {',
          '    <<interface>>',
          '    +string mode',
          '    +render(src) SVG',
          '  }',
          '  class MermaidRenderer',
          '  Renderer <|.. MermaidRenderer : implements',
        ].join('\n'),
        'MermaidRenderer',
      ],
      [
        'mindmap',
        [
          'mindmap',
          '  root((Orsus Rich Output))',
          '    Widgets',
          '      Callout',
          '      Timeline',
          '    Diagrams',
          '      Mermaid',
        ].join('\n'),
        'Orsus Rich Output',
      ],
      [
        'xychart',
        [
          'xychart-beta',
          '  title "Frame Time (ms)"',
          '  x-axis [T1, T2, T3, T4]',
          '  y-axis "ms" 0 --> 20',
          '  bar [14, 9, 6, 4]',
          '  line [15, 10, 7, 4]',
        ].join('\n'),
        'Frame Time (ms)',
      ],
    ]

    for (const [kind, source, expectedText] of cases) {
      const { container, unmount } = render(<IntelligentMarkdown text={fence('mermaid', source)} labels={enLabels} />)
      expect(container.querySelector(`[data-mermaid-diagram="${kind}"]`), kind).toBeTruthy()
      expect(screen.getByText(expectedText), kind).toBeTruthy()
      unmount()
    }
  })

  it('supports Mermaid zoom controls and falls back cleanly on malformed Mermaid syntax', () => {
    const valid = fence('mermaid', 'flowchart LR\n  A[Input] --> B[Output]')
    const { container, rerender } = render(<IntelligentMarkdown text={valid} labels={enLabels} />)
    const zoomGroup = container.querySelector('[data-mermaid-zoom]')
    expect(zoomGroup?.getAttribute('data-mermaid-zoom')).toBe('100')

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(container.querySelector('[data-mermaid-zoom]')?.getAttribute('data-mermaid-zoom')).toBe('125')

    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    expect(container.querySelector('[data-mermaid-zoom]')?.getAttribute('data-mermaid-zoom')).toBe('75')

    fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }))
    expect(container.querySelector('[data-mermaid-zoom]')?.getAttribute('data-mermaid-zoom')).toBe('100')

    // Malformed / unknown Mermaid falls back cleanly to syntax-highlighted code without throwing.
    expect(renderMermaidSvg('notADiagramType ???')).toBeUndefined()
    rerender(<IntelligentMarkdown text={fence('mermaid', 'unknownDiagram\n  broken ::: syntax')} labels={enLabels} />)
    expect(container.querySelector('.md-code-block')).toBeTruthy()
    expect(screen.getByText('Preview unavailable; showing source code instead.')).toBeTruthy()
  })
})

describe('Hardened interactive HTML artifact preview iframe', () => {
  it('injects strict CSP, bridges Orsus theme tokens, and strips author base/CSP overrides', () => {
    document.body.setAttribute('data-ds-dark-theme', '')
    const theme = collectOrsusThemeVars()
    expect(theme.colorScheme).toBe('dark')

    const fullDoc = [
      '<!doctype html><html><head>',
      '<base href="https://evil.example/">',
      '<meta http-equiv="Content-Security-Policy" content="default-src *">',
      '</head><body><p>Widget</p></body></html>',
    ].join('')

    const srcdoc = buildHardenedHtmlSrcdoc(fullDoc, 'tok-1', theme)
    expect(srcdoc).toContain(`content="${HTML_ARTIFACT_CSP}"`)
    expect(srcdoc).not.toContain('default-src *')
    expect(srcdoc).not.toContain('<base ')
    expect(srcdoc).toContain('color-scheme:dark;')
    expect(srcdoc).toContain('--dsw-bg-surface:')
    expect(srcdoc).toContain('--dsw-accent:')
  })

  it('renders html-preview in sandbox="allow-scripts", validates postMessage height bounds, and supports expand/reset', () => {
    const md = fence('html-preview', '<div id="box">Interactive Preview</div>')
    const { container } = render(<IntelligentMarkdown text={md} labels={enLabels} />)
    const iframe = container.querySelector('[data-artifact-preview="html"] iframe') as HTMLIFrameElement | null
    expect(iframe).toBeTruthy()
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts')
    expect(iframe?.getAttribute('sandbox')).not.toContain('allow-same-origin')
    expect(iframe?.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(iframe?.getAttribute('srcdoc')).toContain(HTML_ARTIFACT_CSP)

    const token = iframe?.getAttribute('data-html-token') ?? ''
    expect(token.length).toBeGreaterThan(8)
    const contentWin = iframe?.contentWindow ?? null

    // Reject wrong token and non-opaque origin.
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: contentWin,
        origin: 'null',
        data: { type: HTML_HEIGHT_MESSAGE_TYPE, token: 'wrong-token', height: 480 },
      }))
      window.dispatchEvent(new MessageEvent('message', {
        source: contentWin,
        origin: 'https://evil.example',
        data: { type: HTML_HEIGHT_MESSAGE_TYPE, token, height: 480 },
      }))
    })
    expect(iframe?.style.height).toBe('280px')

    // Accept valid height from exact iframe contentWindow + opaque origin.
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: contentWin,
        origin: 'null',
        data: { type: HTML_HEIGHT_MESSAGE_TYPE, token, height: 430 },
      }))
    })
    expect(iframe?.style.height).toBe('430px')

    // Clamp below minimum and above maximum.
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: contentWin,
        origin: 'null',
        data: { type: HTML_HEIGHT_MESSAGE_TYPE, token, height: 24 },
      }))
    })
    expect(iframe?.style.height).toBe(`${HTML_PREVIEW_MIN_HEIGHT}px`)

    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: contentWin,
        origin: 'null',
        data: { type: HTML_HEIGHT_MESSAGE_TYPE, token, height: 5000 },
      }))
    })
    expect(iframe?.style.height).toBe(`${HTML_PREVIEW_MAX_HEIGHT}px`)

    // Expand and Reset controls work cleanly.
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }))
    expect(screen.getByRole('button', { name: 'Collapse' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
    const resetIframe = container.querySelector('[data-artifact-preview="html"] iframe') as HTMLIFrameElement | null
    expect(resetIframe?.style.height).toBe('280px')
  })
})
