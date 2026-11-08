/** Theme-aware Mermaid and ECharts rendering with viewport-scoped lifetimes. */
import { useEffect, useRef, useState } from 'react'
import { randomUUID } from '@moonweaveai/dsh-util-crypto'
import type { ECharts, EChartsOption } from 'echarts'
import { IconDataOutlineRegular, IconCodeOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { SpaceBlock } from './store.ts'
import type { SpaceTranslate } from './SpacePage.tsx'
import { SpaceBlockPresentation } from './SpaceBlockPresentation.tsx'
import css from './SpaceRichBlock.module.css'

type DiagramBlock = Extract<SpaceBlock, { type: 'diagram' }>

/**
 * Preview authored Mermaid syntax or ECharts JSON without executing authored JavaScript.
 * @param props - persistent source, chosen width and edit callback.
 * @returns an accessible diagram with inline source editing and explicit render errors.
 */
export function SpaceDiagram({ block, locked, t, onChange }: {
  readonly block: DiagramBlock
  readonly locked: boolean
  readonly t: SpaceTranslate
  readonly onChange: (block: SpaceBlock) => void
}) {
  const [sourceOpen, setSourceOpen] = useState(block.source === '')
  return <section className={css.root} data-width={block.width}>
    <header className={css.header}>
      {block.format === 'mermaid' ? <IconCodeOutlineRegular size={18} /> : <IconDataOutlineRegular size={18} />}
      <span className={css.type}>{t(`editor.block.${block.format}`)}</span>
      {locked ? <span className={css.title}>{block.title}</span> : <input className={css.titleInput} value={block.title}
        aria-label={t('diagram.title')} placeholder={t('diagram.title')} onChange={(event) => { onChange({ ...block, title: event.target.value }) }} />}
      <SpaceBlockPresentation width={block.width} locked={locked} t={t} onWidth={(width) => {
        if (width !== 'quarter') onChange({ ...block, width })
      }} />
    </header>
    <DiagramPreview format={block.format} source={block.source} label={block.title || t(`editor.block.${block.format}`)} t={t} />
    {locked ? null : <details className={css.source} open={sourceOpen}
      onToggle={(event) => { setSourceOpen(event.currentTarget.open) }}>
      <summary>{t('diagram.source')}</summary><textarea value={block.source} aria-label={t('diagram.source')}
        spellCheck={false} placeholder={t(block.format === 'mermaid' ? 'diagram.mermaidHint' : 'diagram.echartsHint')}
        onChange={(event) => { onChange({ ...block, source: event.target.value }) }} />
    </details>}
  </section>
}

/**
 * Render a native diagram only near the visible document and release canvas resources on removal.
 * @param props - supported source language, authored source, accessible name and translated status.
 * @returns a scalable figure and visible syntax errors.
 */
export function DiagramPreview({ format, source, label, t }: {
  readonly format: DiagramBlock['format']
  readonly source: string
  readonly label: string
  readonly t: SpaceTranslate
}) {
  const host = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [themeVersion, setThemeVersion] = useState(0)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const element = host.current
    if (element === null) return
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return }
    const observer = new IntersectionObserver((entries) => {
      setVisible(entries.some(entry => entry.isIntersecting))
    }, { rootMargin: '240px' })
    observer.observe(element)
    const theme = new MutationObserver(() => { setThemeVersion(value => value + 1) })
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] })
    theme.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] })
    return () => { observer.disconnect(); theme.disconnect() }
  }, [])
  useEffect(() => {
    const element = host.current
    if (!visible || element === null) return
    const lifetime = new AbortController()
    const cancelled = (): boolean => lifetime.signal.aborted
    let chart: ECharts | undefined
    let resize: ResizeObserver | undefined
    const scratch = document.createElement('div')
    // Mermaid mutates its render container asynchronously; keep that DOM outside React's children.
    element.replaceChildren(scratch)
    setError(null)
    if (source.trim() === '') return () => { lifetime.abort(); scratch.remove() }
    const timer = setTimeout(() => {
      const style = getComputedStyle(element)
      const foreground = style.getPropertyValue('--dsw-alias-label-primary').trim() || style.color
      const secondary = style.getPropertyValue('--dsw-alias-label-secondary').trim() || foreground
      const background = style.getPropertyValue('--dsw-alias-bg-layer-1').trim() || style.backgroundColor
      const border = style.getPropertyValue('--dsw-alias-border-l2').trim() || secondary
      const accent = style.getPropertyValue('--dsw-alias-brand-accent').trim() || foreground
      const render = async (): Promise<void> => {
        if (format === 'mermaid') {
          const [{ default: mermaid }, { parse, stringify }, { default: purify }] = await Promise.all([
            import('mermaid'), import('yaml'), import('dompurify'),
          ])
          if (cancelled()) return
          // Theme configuration travels with each render, avoiding a global initialize/theme race.
          const colors = { primaryColor: background, primaryTextColor: foreground, primaryBorderColor: border,
            lineColor: secondary, secondaryColor: background, tertiaryColor: background, mainBkg: background,
            nodeBorder: border, clusterBkg: background, clusterBorder: border, titleColor: foreground,
            edgeLabelBackground: background, textColor: foreground, fontFamily: style.fontFamily, fontSize: '13px' }
          const frontmatter = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source.trimStart())
          const document: unknown = frontmatter === null ? {} : parse(frontmatter[1] ?? '')
          const metadata = record(document) ? document : {}
          const config = record(metadata.config) ? metadata.config : {}
          const body = frontmatter === null ? source : source.trimStart().slice(frontmatter[0].length)
          // SVG sanitization excludes foreignObject; the final directive also covers authored init directives.
          const themed = `---\n${stringify({ ...metadata, config: { ...config, theme: config.theme ?? 'base',
            themeVariables: { ...colors, ...(record(config.themeVariables) ? config.themeVariables : {}) }, htmlLabels: false,
            flowchart: { curve: 'basis', ...(record(config.flowchart) ? config.flowchart : {}), htmlLabels: false } } })}---\n${body}\n%%{init: {"htmlLabels":false,"flowchart":{"htmlLabels":false}}}%%`
          await mermaid.parse(themed)
          if (cancelled()) return
          const styledDialect
            = /^\s*(?:flowchart|graph|stateDiagram(?:-v2)?|sequenceDiagram|classDiagram|erDiagram|xychart-beta)\b/.test(body)
          if (Object.keys(config).length === 0 && styledDialect) {
            const { renderMermaidSVGAsync } = await import('beautiful-mermaid')
            if (cancelled()) return
            let beautiful: string | undefined
            try {
              beautiful = await renderMermaidSVGAsync(body, { bg: 'var(--dsw-alias-bg-layer-1)', fg: 'var(--dsw-alias-label-primary)',
                font: style.fontFamily, transparent: true })
            } catch (error) {
              // Valid Mermaid outside the alternate renderer's dialect retains the complete renderer below.
              void error
            }
            if (beautiful !== undefined) {
              if (!cancelled()) scratch.innerHTML = purify.sanitize(beautiful, { USE_PROFILES: { svg: true, svgFilters: true } })
              return
            }
          }
          const result = await mermaid.render(`space-diagram-${randomUUID()}`, themed, scratch)
          if (!cancelled()) scratch.innerHTML = purify.sanitize(result.svg, { USE_PROFILES: { svg: true, svgFilters: true } })
          return
        }
        const parsed: unknown = JSON.parse(source)
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error(t('diagram.invalidOptions'))
        const { init } = await import('echarts')
        if (cancelled()) return
        scratch.style.height = '340px'
        scratch.style.width = '100%'
        chart = init(scratch, undefined, { renderer: 'canvas' })
        const options = parsed as EChartsOption
        chart.setOption({ ...options, backgroundColor: 'transparent', color: options.color ?? [accent, secondary, foreground],
          textStyle: { ...options.textStyle, color: foreground, fontFamily: style.fontFamily },
          tooltip: { ...(Array.isArray(options.tooltip) ? {} : options.tooltip), renderMode: 'richText', confine: true },
          aria: { enabled: true }, animation: !window.matchMedia('(prefers-reduced-motion: reduce)').matches }, { notMerge: true })
        chart.resize()
        resize = new ResizeObserver(() => { chart?.resize() })
        resize.observe(element)
      }
      void render().catch((failure: unknown) => {
        if (cancelled()) return
        scratch.replaceChildren()
        setError(failure instanceof Error ? failure.message : String(failure))
      })
    }, 180)
    return () => { lifetime.abort(); clearTimeout(timer); resize?.disconnect(); chart?.dispose(); scratch.remove() }
  }, [format, source, visible, themeVersion, t])
  return <><div ref={host} className={css.diagram} role="img" aria-label={label} />
    {source.trim() === '' ? <p className={css.notice}>{t('diagram.empty')}</p> : null}
    {error === null ? null : <p className={css.error} role="alert">{t('diagram.failed')}: {error}</p>}</>
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
