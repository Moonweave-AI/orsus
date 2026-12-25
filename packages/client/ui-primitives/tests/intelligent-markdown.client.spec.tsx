// @vitest-environment jsdom
/**
 * Tests for Streamdown streaming healing, Intelligent UI declarative widgets,
 * Mermaid/SVG/HTML artifact previews, automatic research list cards, inline
 * citation pills, and opt-in isolation from default MarkdownText.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  IntelligentMarkdown,
  MarkdownDelegateProvider,
  MarkdownText,
  analyzeStreamingMarkdown,
  healStreamingMarkdown,
  sanitizeSvgMarkup,
  type MarkdownLabels,
} from '../src/index.ts'
import { markdownLabels as zhLabels } from './labels.client.ts'

afterEach(cleanup)

const enLabels: MarkdownLabels = {
  code: { copyLabel: 'Copy', copiedLabel: 'Copied' },
  footnotes: 'Footnotes',
}

describe('Streamdown incomplete-Markdown healer', () => {
  it('closes unterminated fences, inline code, emphasis, links, and display math without touching prices', () => {
    expect(healStreamingMarkdown('```ts\nconst x = 1')).toBe('```ts\nconst x = 1\n```')
    expect(healStreamingMarkdown('Run `pnpm test')).toBe('Run `pnpm test`')
    expect(healStreamingMarkdown('This is **streaming')).toBe('This is **streaming**')
    expect(healStreamingMarkdown('Half closed **bold*')).toBe('Half closed **bold**')
    expect(healStreamingMarkdown('Also *italic')).toBe('Also *italic*')
    expect(healStreamingMarkdown('See [arXiv](https://arxiv.org/abs/2501.00001')).toBe(
      'See [arXiv](https://arxiv.org/abs/2501.00001)',
    )
    expect(healStreamingMarkdown('$$\nE = mc^2')).toBe('$$\nE = mc^2\n$$')
    // Currency single-$ must stay untouched.
    expect(healStreamingMarkdown('Budget is $200 today')).toBe('Budget is $200 today')
  })

  it('detects unterminated ui/widget/json-render/a2ui fences and renders a progressive skeleton while streaming', () => {
    const partial = 'Intro\n\n```ui\n{"type":"interactive-selector","title":"按预算选择"'
    const analysis = analyzeStreamingMarkdown(partial)
    expect(analysis.hasUnclosedUiFence).toBe(true)
    expect(analysis.unclosedUiLang).toBe('ui')

    const { container, rerender } = render(
      <IntelligentMarkdown text={partial} streaming labels={zhLabels} />,
    )
    expect(container.querySelector('[data-intelligent-skeleton="true"]')).toBeTruthy()
    expect(screen.getByText('正在生成交互视图…')).toBeTruthy()

    const settled = [
      'Intro',
      '',
      '```ui',
      JSON.stringify({
        type: 'stat-grid',
        title: 'Summary',
        stats: [{ label: 'Latency', value: '42ms', delta: '-12%', trend: 'up' }],
      }),
      '```',
    ].join('\n')
    rerender(<IntelligentMarkdown text={settled} streaming={false} labels={zhLabels} />)
    expect(container.querySelector('[data-intelligent-skeleton="true"]')).toBeNull()
    expect(container.querySelector('[data-intelligent-widget="stat-grid"]')).toBeTruthy()
    expect(screen.getByText('42ms')).toBeTruthy()
  })
})

describe('Intelligent UI declarative JSON widgets', () => {
  it('renders spatial-map / hardware-layout with legend, highlight rings, and interactive detail popover', () => {
    const md = [
      '```ui',
      JSON.stringify({
        type: 'hardware-layout',
        title: '桌面外设布局',
        legend: [
          { label: '重点新增', tone: 'accent' },
          { label: '已有或选配', tone: 'neutral' },
        ],
        zones: [{ label: '主操作区', x: 5, y: 10, width: 90, height: 80 }],
        items: [
          {
            id: 'mon',
            label: '27" 4K 显示器',
            icon: 'monitor',
            x: 30,
            y: 14,
            width: 40,
            height: 30,
            highlight: 'neutral',
          },
          {
            id: 'kb',
            label: '75% 机械键盘',
            sublabel: '三模热插拔',
            icon: 'keyboard',
            x: 20,
            y: 54,
            width: 40,
            height: 28,
            highlight: 'accent',
            badge: '新增',
            detail: '静音轴体，兼顾长时间编码与会议输入。',
            specs: ['2.4G / 蓝牙 / 有线', '4000mAh 电池'],
          },
        ],
      }),
      '```',
    ].join('\n')

    const { container } = render(<IntelligentMarkdown text={md} labels={zhLabels} />)
    expect(container.querySelector('[data-intelligent-widget="spatial-map"]')).toBeTruthy()
    expect(screen.getByText('重点新增')).toBeTruthy()
    expect(screen.getByText('已有或选配')).toBeTruthy()

    const kbBtn = screen.getByRole('button', { name: /75% 机械键盘/ })
    expect(kbBtn.getAttribute('data-highlight')).toBe('accent')
    fireEvent.click(kbBtn)
    expect(container.querySelector('[data-spatial-popover="true"]')).toBeTruthy()
    expect(screen.getByText('静音轴体，兼顾长时间编码与会议输入。')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '关闭详情' }))
    expect(container.querySelector('[data-spatial-popover="true"]')).toBeNull()
  })

  it('renders flow-stack / architecture with layers, platform cards, and caption', () => {
    const md = [
      '```widget',
      JSON.stringify({
        type: 'architecture',
        title: 'Cross-platform Runtime',
        layers: [
          { title: 'Agent Core', subtitle: 'Cordis plugin graph', badge: 'Node 22+', tone: 'accent', icon: 'agent' },
          {
            title: 'Target Surfaces',
            items: [
              { title: 'macOS', icon: 'macos', subtitle: 'Electron' },
              { title: 'Windows', icon: 'windows', subtitle: 'Native' },
              { title: 'Web', icon: 'web', subtitle: 'Browser' },
            ],
          },
        ],
        caption: 'All surfaces share the same session event protocol.',
      }),
      '```',
    ].join('\n')

    const { container } = render(<IntelligentMarkdown text={md} labels={enLabels} />)
    expect(container.querySelector('[data-intelligent-widget="flow-stack"]')).toBeTruthy()
    expect(screen.getByText('Agent Core')).toBeTruthy()
    expect(screen.getByText('macOS')).toBeTruthy()
    expect(screen.getByText('Windows')).toBeTruthy()
    expect(screen.getByText('All surfaces share the same session event protocol.')).toBeTruthy()
  })

  it('renders entity-cards / recommendations with price callouts, external links, and source citation pills', () => {
    const openExternalLink = vi.fn()
    const md = [
      '```json-render',
      JSON.stringify({
        type: 'recommendations',
        title: '外设推荐对比',
        items: [
          {
            title: 'VGN N75 Pro',
            subtitle: '高性价比三模机械键盘',
            price: '¥198 左右',
            bullets: ['Gasket 结构手感柔和', '支持蓝牙 / 2.4G / 有线'],
            tags: ['75%配列', '热插拔'],
            url: 'https://item.jd.com/100012345.html',
            linkLabel: '京东商品',
            highlight: true,
            sources: [{ label: '京东消费决策中心', url: 'https://jd.com/guide', count: 1 }],
          },
        ],
      }),
      '```',
    ].join('\n')

    const { container } = render(
      <MarkdownDelegateProvider openExternalLink={openExternalLink}>
        <IntelligentMarkdown text={md} labels={zhLabels} />
      </MarkdownDelegateProvider>,
    )
    expect(container.querySelector('[data-intelligent-widget="entity-cards"]')).toBeTruthy()
    expect(screen.getByText('VGN N75 Pro')).toBeTruthy()
    expect(screen.getByText('¥198 左右')).toBeTruthy()
    expect(screen.getByText('+1')).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: /京东商品/ }))
    expect(openExternalLink).toHaveBeenCalledWith('https://item.jd.com/100012345.html')
  })

  it('supports stateful interactive-selector radio choices and interactive calculator sliders', () => {
    const selectorMd = [
      '```a2ui',
      JSON.stringify({
        type: 'budget-filter',
        title: '按预算选择',
        options: [
          {
            id: 'under200',
            label: '200 元以内',
            recommended: true,
            result: {
              title: '入门静音套装',
              price: '¥169',
              summary: '适合预算紧凑的日常办公。',
              bullets: ['薄膜静音', '长续航'],
            },
          },
          {
            id: '200to300',
            label: '200 ~ 300 元',
            result: {
              title: 'VGN N75 + 轻量化鼠标',
              price: '¥268',
              summary: '机械手感与无线桌搭的甜点区间。',
              bullets: ['热插拔轴座', 'PAW3395 传感器'],
            },
          },
          {
            id: 'used300to400',
            label: '300 ~ 400 元，接受二手',
            result: {
              title: '准新铝坨坨客制化',
              price: '¥360',
              summary: '全铝 CNC 机身，手感越级。',
            },
          },
        ],
      }),
      '```',
    ].join('\n')

    const { container } = render(<IntelligentMarkdown text={selectorMd} labels={zhLabels} />)
    expect(container.querySelector('[data-intelligent-widget="interactive-selector"]')).toBeTruthy()
    expect(screen.getByText('入门静音套装')).toBeTruthy()

    const midRadio = screen.getByRole('radio', { name: /200 ~ 300 元/ })
    fireEvent.click(midRadio)
    expect(midRadio.getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText('VGN N75 + 轻量化鼠标')).toBeTruthy()
    expect(screen.getByText('¥268')).toBeTruthy()

    const highRadio = screen.getByRole('radio', { name: /300 ~ 400 元，接受二手/ })
    fireEvent.click(highRadio)
    expect(screen.getByText('准新铝坨坨客制化')).toBeTruthy()

    cleanup()

    const calcMd = [
      '```ui',
      JSON.stringify({
        type: 'calculator',
        title: 'Token Cost Estimator',
        sliders: [
          { id: 'reqs', label: 'Daily Requests', min: 10, max: 100, step: 10, defaultValue: 20 },
          { id: 'cost', label: 'Cents per Request', min: 1, max: 10, step: 1, defaultValue: 2 },
        ],
        outputs: [{ label: 'Daily Total', formula: 'product', unit: '¢' }],
      }),
      '```',
    ].join('\n')

    render(<IntelligentMarkdown text={calcMd} labels={enLabels} />)
    expect(screen.getByText('40¢')).toBeTruthy()
    const reqSlider = screen.getByRole('slider', { name: 'Daily Requests' })
    fireEvent.change(reqSlider, { target: { value: '50' } })
    expect(screen.getByText('100¢')).toBeTruthy()
  })

  it('renders stat-grid and SVG bar/line charts, and falls back to JSON CodeBlock on invalid settled ui fence', () => {
    const chartMd = [
      '```ui',
      JSON.stringify({
        type: 'stat-grid',
        title: 'Benchmark Results',
        stats: [
          { label: 'Pass Rate', value: '99.4%', delta: '+2.1%', trend: 'up', progress: 99 },
          { label: 'P95 Latency', value: '128ms', delta: '-18ms', trend: 'up' },
        ],
        chart: {
          kind: 'bar',
          unit: 'ms',
          series: [
            { label: 'v1', value: 210, tone: 'neutral' },
            { label: 'v2', value: 128, tone: 'accent' },
          ],
        },
      }),
      '```',
      '',
      '```ui',
      '{ not valid json',
      '```',
    ].join('\n')

    const { container } = render(<IntelligentMarkdown text={chartMd} labels={enLabels} />)
    expect(container.querySelector('[data-intelligent-widget="stat-grid"]')).toBeTruthy()
    expect(screen.getByText('99.4%')).toBeTruthy()
    expect(screen.getByRole('list', { name: 'Benchmark Results v1 210 ms, v2 128 ms' })).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: 'Pass Rate' }).getAttribute('aria-valuenow')).toBe('99')
    // Second invalid fence falls back to a standard CodeBlock.
    expect(container.querySelector('.md-code-block')).toBeTruthy()
  })
})

describe('Charts in answers', () => {
  const chart = (kind: string, count: number, extra: object = {}): string => ['```ui', JSON.stringify({
    type: 'stat-grid',
    chart: { kind, unit: 'ms', ...extra, series: Array.from({ length: count }, (_, at) => ({ label: `d${at}`, value: at + 1 })) },
  }), '```'].join('\n')

  it('reads a line chart with the arrow keys and keeps the unit after the number', () => {
    render(<IntelligentMarkdown text={chart('line', 5)} labels={enLabels} />)
    const plot = screen.getByRole('img', { name: /d0 1 ms, d1 2 ms/ })
    fireEvent.keyDown(plot, { key: 'End' })
    expect(plot.getAttribute('aria-label')).toBe('d4: 5 ms')
  })

  it('draws many columns as one small picture and limited rows as progress', () => {
    render(<IntelligentMarkdown text={`${chart('bar', 20)}\n\n${chart('progress', 2, { max: 1 })}`} labels={enLabels} />)
    expect(screen.getByRole('figure', { name: /d19 20 ms/ })).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: 'd1' }).getAttribute('aria-valuenow')).toBe('100')
  })
})

describe('Mermaid, SVG, and HTML artifact previews with Preview / Code toggle', () => {
  it('renders mermaid flowchart, sequenceDiagram, and stateDiagram as SVG and toggles Preview / Code', () => {
    const md = [
      '```mermaid',
      'flowchart LR',
      '  A[User Prompt] -->|streams| B(Healer)',
      '  B --> C{Widget?}',
      '```',
    ].join('\n')

    const { container } = render(<IntelligentMarkdown text={md} labels={zhLabels} />)
    expect(container.querySelector('[data-mermaid-diagram="flowchart"]')).toBeTruthy()
    expect(screen.getByText('User Prompt')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '代码' }))
    expect(container.querySelector('[data-mermaid-diagram="flowchart"]')).toBeNull()
    expect(container.querySelector('.md-code-block')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '预览' }))
    expect(container.querySelector('[data-mermaid-diagram="flowchart"]')).toBeTruthy()
  })

  it('sanitizes untrusted SVG markup and sandboxes HTML iframes without allow-same-origin', () => {
    const dirtySvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" onload="alert(1)"><script>evil()</script><foreignObject><div>x</div></foreignObject><a href="javascript:alert(1)"><circle cx="20" cy="20" r="10" onclick="boom()" /></a></svg>'
    const clean = sanitizeSvgMarkup(dirtySvg)
    expect(clean).toBeDefined()
    expect(clean).not.toContain('<script')
    expect(clean).not.toContain('foreignObject')
    expect(clean).not.toContain('onload')
    expect(clean).not.toContain('onclick')
    expect(clean).not.toContain('javascript:')

    const md = [
      '```svg',
      dirtySvg,
      '```',
      '',
      '```html',
      '<div id="demo">Hello Artifact</div>',
      '```',
    ].join('\n')

    const { container } = render(<IntelligentMarkdown text={md} labels={enLabels} />)
    const svgImg = container.querySelector('[data-artifact-preview="svg"] img') as HTMLImageElement | null
    expect(svgImg).toBeTruthy()
    expect(container.querySelector('[data-artifact-preview="svg"] svg')).toBeNull()
    const svgSrc = svgImg?.getAttribute('src') ?? ''
    expect(svgSrc.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
    const decodedSvg = decodeURIComponent(svgSrc.slice('data:image/svg+xml;charset=utf-8,'.length))
    expect(decodedSvg).toContain('<circle')
    expect(decodedSvg).not.toContain('<script')

    const iframe = container.querySelector('[data-artifact-preview="html"] iframe') as HTMLIFrameElement | null
    expect(iframe).toBeTruthy()
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts')
    expect(iframe?.getAttribute('sandbox')).not.toContain('allow-same-origin')
    expect(iframe?.getAttribute('srcdoc')).toContain('Hello Artifact')
  })
})

describe('Automatic research/media list auto-cards, inline citation pills, and default isolation', () => {
  it('upgrades arXiv and Bilibili structured lists into rich cards and renders compact citation pills', () => {
    const md = [
      'Latest findings ([arXiv](https://arxiv.org/abs/2501.00001)) and reference [1](https://github.com/moonweave/demo) plus [bilibili.com](https://www.bilibili.com/video/BV1xx411c7mD).',
      '',
      '- **[OmniBrain-0: Unified Embodied Reasoning](https://arxiv.org/abs/2501.00001)**',
      '  - *Published:* 2026-03-14',
      '  - *Authors:* Alice Zhang, Bob Chen',
      '  - *Summary:* A generalist vision-language-action foundation model for tabletop manipulation.',
      '  - *Tags:* cs.CL, cs.CV',
      '- **[具身智能最新进展深度解析](https://www.bilibili.com/video/BV1xx411c7mD)**',
      '  - *UP主:* 机器之心',
      '  - *发布时间:* 2026-03-15',
      '  - *摘要:* 30 分钟拆解多模态世界模型与端到端控制架构。',
      '',
      'Plain list:',
      '- Apple',
      '- Banana',
    ].join('\n')

    const { container } = render(<IntelligentMarkdown text={md} labels={zhLabels} />)
    const cards = container.querySelectorAll('[data-research-card="true"]')
    expect(cards.length).toBe(2)
    expect(screen.getByText('OmniBrain-0: Unified Embodied Reasoning')).toBeTruthy()
    expect(screen.getByText('cs.CL')).toBeTruthy()
    expect(screen.getByText('cs.CV')).toBeTruthy()
    expect(screen.getByText('具身智能最新进展深度解析')).toBeTruthy()

    // Inline citations + card footer pills render as citation pills.
    const pills = container.querySelectorAll('[data-citation-pill="true"]')
    expect(pills.length).toBeGreaterThanOrEqual(5)

    // Plain list stays a normal <ul>.
    const lists = container.querySelectorAll('ul')
    expect(lists.length).toBe(1)
    expect(lists[0]?.textContent).toContain('Apple')
  })

  it('keeps a list whose items hold more than cards can show', () => {
    const entry = (name: string) => `- [${name}](https://github.com/a/${name}) - A tool.`
    const draw = (...lines: string[]) => {
      const { container } = render(<IntelligentMarkdown text={lines.join('\n')} labels={enLabels} />)
      return container
    }
    expect(draw(entry('x'), entry('y'), entry('z')).querySelectorAll('[data-research-card]')).toHaveLength(3)
    for (const more of ['- Two of them need Node 24.', `${entry('w')} See [the guide](https://example.com/guide).`, `${entry('w')}\n\n  \`\`\`sh\n  npm i\n  \`\`\``]) {
      const list = draw(entry('x'), entry('y'), entry('z'), more)
      expect(list.querySelector('[data-research-card]')).toBeNull()
      expect(list.querySelectorAll('li')).toHaveLength(4)
    }
  })

  it('keeps default MarkdownText unchanged without intelligentUi opt-in', () => {
    const md = [
      '```ui',
      JSON.stringify({ type: 'stat-grid', stats: [{ label: 'Score', value: '100' }] }),
      '```',
      '',
      '- **[OmniBrain-0](https://arxiv.org/abs/2501.00001)**',
      '  - *Published:* 2026-03-14',
      '  - *Summary:* Test summary.',
    ].join('\n')

    const { container } = render(<MarkdownText text={md} labels={enLabels} />)
    expect(container.querySelector('[data-intelligent-widget]')).toBeNull()
    expect(container.querySelector('[data-research-card]')).toBeNull()
    expect(container.querySelector('.md-code-block')).toBeTruthy()
    expect(container.querySelector('ul')).toBeTruthy()
  })
})
