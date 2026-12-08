/**
 * Interactive generative-UI widgets, visual artifact previews (Mermaid, SVG,
 * sandboxed HTML), automatic research/media list cards, and compact inline
 * citation pills for Intelligent Markdown surfaces.
 *
 * All JSON payloads and markup are parsed defensively without `eval`, `Function`,
 * or unsafe HTML injection. External URLs pass an `http:` / `https:` allowlist,
 * SVGs are sanitized through `DOMParser`, and HTML previews run inside an opaque
 * `<iframe sandbox="allow-scripts">` with zero same-origin privileges.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import type * as Md from 'mdast'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import { writeClipboard } from '../clipboard.ts'
import type { CodeToolbarLabels } from '../CodeToolbar.tsx'
import { CodeBlock } from './CodeBlock.tsx'
import { useMarkdownDelegate, type MarkdownActionPromptHandler } from './MarkdownDelegate.tsx'
import { resolveDomainBrand, type IntelligentUiLabels } from './locales.ts'
import {
  HTML_PREVIEW_DEFAULT_HEIGHT,
  HTML_PREVIEW_MAX_HEIGHT,
  HTML_THEME_MESSAGE_TYPE,
  buildHardenedHtmlSrcdoc,
  collectOrsusThemeVars,
  parseHtmlHeightMessage,
} from './html-preview.ts'
import { renderMermaidSvg } from './mermaid.tsx'
import {
  AccordionWidget,
  ActionButtonsBar,
  ActionsWidget,
  CalloutWidget,
  CarouselWidget,
  DataTableWidget,
  DiffWidget,
  GridWidget,
  MAX_WIDGET_DEPTH,
  TimelineWidget,
  parseAccordion,
  parseActionItems,
  parseActionsWidget,
  parseCallout,
  parseCarousel,
  parseDataTable,
  parseDiff,
  parseGrid,
  parseTimeline,
  renderInlineProse,
  type AccordionSpec,
  type ActionItemSpec,
  type ActionsSpec,
  type CalloutSpec,
  type CarouselSpec,
  type DataTableSpec,
  type DiffSpec,
  type GridSpec,
  type TimelineSpec,
} from './rich-widgets.tsx'
import css from './IntelligentWidgets.module.css'

/* -------------------------------------------------------------------------- */
/*  Safe value & URL helpers (no `as unknown` casts)                          */
/* -------------------------------------------------------------------------- */

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim() !== '') out.push(item.trim())
  }
  return out.length > 0 ? out : undefined
}

/** Validate that a URL uses an absolute `http:` or `https:` protocol. */
function safeHttpUrl(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : undefined
  } catch {
    // Reject relative, malformed, and non-HTTP(S) schemes.
    return undefined
  }
}

/** Hook for opening external HTTP(S) links via MarkdownDelegate when mounted. */
function useExternalClick(href: string | undefined): ((event: MouseEvent<HTMLAnchorElement>) => void) | undefined {
  const { openExternalLink } = useMarkdownDelegate()
  return useMemo(() => {
    if (href === undefined || openExternalLink === undefined) return undefined
    return (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      openExternalLink(href)
    }
  }, [href, openExternalLink])
}

/* -------------------------------------------------------------------------- */
/*  Shared icons & citation pills                                             */
/* -------------------------------------------------------------------------- */

function DeviceSilhouette({ kind }: { readonly kind?: string | undefined }) {
  const k = (kind ?? 'box').toLowerCase()
  const common = {
    width: 22,
    height: 22,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    className: css.spatialIcon,
    'aria-hidden': true as const,
  }
  switch (k) {
    case 'monitor':
    case 'display':
    case 'screen':
      return (
        <svg {...common}>
          <rect x="2" y="3" width="20" height="14" rx="2" />
          <path d="M8 21h8M12 17v4" />
        </svg>
      )
    case 'tablet':
    case 'ipad':
    case 'phone':
      return (
        <svg {...common}>
          <rect x="4" y="2" width="16" height="20" rx="2" />
          <line x1="12" y1="18" x2="12.01" y2="18" />
        </svg>
      )
    case 'keyboard':
      return (
        <svg {...common}>
          <rect x="2" y="6" width="20" height="12" rx="2" />
          <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8" />
        </svg>
      )
    case 'mouse':
      return (
        <svg {...common}>
          <rect x="6" y="3" width="12" height="18" rx="6" />
          <path d="M12 7v4" />
        </svg>
      )
    case 'trackpad':
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M3 16h18" />
        </svg>
      )
    case 'controller':
    case 'gamepad':
      return (
        <svg {...common}>
          <rect x="2" y="7" width="20" height="11" rx="4" />
          <path d="M6 12h4M8 10v4M15 11h.01M17 13h.01" />
        </svg>
      )
    case 'node':
    case 'cpu':
    case 'agent':
    case 'bot':
      return (
        <svg {...common}>
          <rect x="5" y="5" width="14" height="14" rx="3" />
          <circle cx="9.5" cy="12" r="1" fill="currentColor" />
          <circle cx="14.5" cy="12" r="1" fill="currentColor" />
          <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
        </svg>
      )
    case 'windows':
      return (
        <svg {...common}>
          <rect x="3" y="3" width="8" height="8" rx="1" />
          <rect x="13" y="3" width="8" height="8" rx="1" />
          <rect x="3" y="13" width="8" height="8" rx="1" />
          <rect x="13" y="13" width="8" height="8" rx="1" />
        </svg>
      )
    case 'macos':
    case 'apple':
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="13" rx="2" />
          <path d="M2 20h20" />
        </svg>
      )
    case 'linux':
    case 'terminal':
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="m7 10 3 2-3 2M12 14h5" />
        </svg>
      )
    case 'web':
    case 'globe':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
        </svg>
      )
    case 'api':
    case 'cloud':
      return (
        <svg {...common}>
          <path d="M6.5 19h11a4.5 4.5 0 0 0 .9-8.9A6 6 0 0 0 6.8 8.3 4 4 0 0 0 6.5 19Z" />
        </svg>
      )
    case 'db':
    case 'database':
      return (
        <svg {...common}>
          <ellipse cx="12" cy="5" rx="8" ry="3" />
          <path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5" />
          <path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
        </svg>
      )
    default:
      return (
        <svg {...common}>
          <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
          <path d="m3.3 7 8.7 5 8.7-5M12 22V12" />
        </svg>
      )
  }
}

function ExternalArrow() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 3h7v7" />
      <path d="M13 3 3 13" />
    </svg>
  )
}

interface SourceRef {
  readonly label: string
  readonly url?: string | undefined
  readonly domain?: string | undefined
  readonly count?: number | undefined
}

function parseSources(value: unknown): SourceRef[] {
  if (!Array.isArray(value)) return []
  const out: SourceRef[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const url = safeHttpUrl(asString(entry['url']) ?? asString(entry['href']))
    const domain = asString(entry['domain']) ?? (url !== undefined ? resolveDomainBrand(url).host : undefined)
    const label = asString(entry['label']) ?? asString(entry['name']) ?? domain
    if (label === undefined) continue
    const count = asNumber(entry['count']) ?? asNumber(entry['extra'])
    out.push({ label, url, domain, count })
  }
  return out
}

/** Props of {@link InlineCitationPill}. */
export interface InlineCitationPillProps {
  /** Destination HTTP(S) URL. */
  readonly href: string
  /** Optional custom short display label; defaults to the normalized domain name. */
  readonly label?: string | undefined
  /** Optional `+N` extra source count badge. */
  readonly count?: number | undefined
  /** Accessible aria-label prefix from localized UI chrome. */
  readonly ariaPrefix: string
}

/**
 * Compact rounded web citation pill with domain brand badge and external link arrow.
 * @param props - Destination URL, optional label/count, and localized aria prefix.
 * @returns Clickable citation anchor element.
 */
export function InlineCitationPill({ href, label, count, ariaPrefix }: InlineCitationPillProps) {
  const safe = safeHttpUrl(href)
  const onClick = useExternalClick(safe)
  const { host, brand } = resolveDomainBrand(safe ?? href)
  const text = label !== undefined && label.trim() !== '' ? label.trim() : host
  if (safe === undefined) {
    return (
      <span className={css.citationPill} data-citation-pill="true">
        <span className={css.brandBadge} data-tone={brand.tone}>{brand.monogram}</span>
        <span className={css.citationText}>{text}</span>
      </span>
    )
  }
  return (
    <a
      href={safe}
      target="_blank"
      rel="noopener noreferrer"
      className={css.citationPill}
      data-citation-pill="true"
      aria-label={`${ariaPrefix}: ${text}`}
      onClick={onClick}
    >
      <span className={css.brandBadge} data-tone={brand.tone}>{brand.monogram}</span>
      <span className={css.citationText}>{text}</span>
      {count !== undefined && count > 0 && <span className={css.citationCount}>{`+${count}`}</span>}
      <ExternalArrow />
    </a>
  )
}

function SourcePillsRow({ sources, ariaPrefix }: { readonly sources: readonly SourceRef[]; readonly ariaPrefix: string }) {
  if (sources.length === 0) return null
  return (
    <div className={css.sourcesRow}>
      {sources.map((src, index) => {
        if (src.url !== undefined) {
          return (
            <InlineCitationPill
              key={`${src.url}-${index}`}
              href={src.url}
              label={src.label}
              count={src.count}
              ariaPrefix={ariaPrefix}
            />
          )
        }
        const { brand } = resolveDomainBrand(src.domain ?? src.label)
        return (
          <span key={`${src.label}-${index}`} className={css.citationPill} data-citation-pill="true">
            <span className={css.brandBadge} data-tone={brand.tone}>{brand.monogram}</span>
            <span className={css.citationText}>{src.label}</span>
            {src.count !== undefined && src.count > 0 && <span className={css.citationCount}>{`+${src.count}`}</span>}
          </span>
        )
      })}
    </div>
  )
}

function SafeExternalAnchor({
  href, label, className,
}: { readonly href: string; readonly label: string; readonly className?: string | undefined }) {
  const onClick = useExternalClick(href)
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className} onClick={onClick}>
      <span>{label}</span>
      <ExternalArrow />
    </a>
  )
}

/* -------------------------------------------------------------------------- */
/*  Widget 1: spatial-map / hardware-layout                                   */
/* -------------------------------------------------------------------------- */

interface SpatialZoneSpec {
  readonly id: string
  readonly label?: string | undefined
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

interface SpatialItemSpec {
  readonly id: string
  readonly label: string
  readonly sublabel?: string | undefined
  readonly icon?: string | undefined
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly highlight: 'accent' | 'neutral' | 'success' | 'warn'
  readonly badge?: string | undefined
  readonly detail?: string | undefined
  readonly specs?: readonly string[] | undefined
}

interface SpatialMapSpec {
  readonly kind: 'spatial-map'
  readonly title?: string | undefined
  readonly subtitle?: string | undefined
  readonly caption?: string | undefined
  readonly legend: readonly { readonly label: string; readonly tone: 'accent' | 'neutral' | 'success' | 'warn' }[]
  readonly zones: readonly SpatialZoneSpec[]
  readonly items: readonly SpatialItemSpec[]
  readonly actions: readonly ActionItemSpec[]
}

function normalizeTone(raw: unknown): 'accent' | 'neutral' | 'success' | 'warn' {
  switch (asString(raw)?.toLowerCase()) {
    case 'accent':
    case 'primary':
    case 'new':
    case 'highlight':
      return 'accent'
    case 'success':
    case 'green':
      return 'success'
    case 'warn':
    case 'warning':
    case 'amber':
      return 'warn'
    default:
      return 'neutral'
  }
}

function parseSpatialMap(raw: JsonRecord): SpatialMapSpec | undefined {
  const rawItems = Array.isArray(raw['items']) ? raw['items'] : Array.isArray(raw['nodes']) ? raw['nodes'] : undefined
  if (rawItems === undefined || rawItems.length === 0) return undefined
  const items: SpatialItemSpec[] = []
  const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(rawItems.length))))
  const rows = Math.max(1, Math.ceil(rawItems.length / cols))
  for (let i = 0; i < rawItems.length; i += 1) {
    const entry: unknown = rawItems[i]
    if (!isRecord(entry)) continue
    const label = asString(entry['label']) ?? asString(entry['title']) ?? asString(entry['name'])
    if (label === undefined) continue
    const col = i % cols
    const row = Math.floor(i / cols)
    const defaultW = Math.floor(86 / cols)
    const defaultH = Math.floor(78 / rows)
    const x = Math.min(90, Math.max(2, asNumber(entry['x']) ?? (4 + col * (defaultW + 3))))
    const y = Math.min(86, Math.max(4, asNumber(entry['y']) ?? (8 + row * (defaultH + 6))))
    const width = Math.min(96 - x, Math.max(14, asNumber(entry['width']) ?? asNumber(entry['w']) ?? defaultW))
    const height = Math.min(94 - y, Math.max(18, asNumber(entry['height']) ?? asNumber(entry['h']) ?? defaultH))
    const highlightRaw = entry['highlight']
    const highlight = typeof highlightRaw === 'boolean'
      ? (highlightRaw ? 'accent' : 'neutral')
      : normalizeTone(highlightRaw ?? entry['tone'] ?? entry['status'])
    items.push({
      id: asString(entry['id']) ?? `item-${i}`,
      label,
      sublabel: asString(entry['sublabel']) ?? asString(entry['subtitle']),
      icon: asString(entry['icon']) ?? asString(entry['kind']),
      x,
      y,
      width,
      height,
      highlight,
      badge: asString(entry['badge']),
      detail: asString(entry['detail']) ?? asString(entry['description']),
      specs: asStringArray(entry['specs']) ?? asStringArray(entry['bullets']),
    })
  }
  if (items.length === 0) return undefined

  const zones: SpatialZoneSpec[] = []
  if (Array.isArray(raw['zones'])) {
    for (let i = 0; i < raw['zones'].length; i += 1) {
      const z: unknown = raw['zones'][i]
      if (!isRecord(z)) continue
      const x = asNumber(z['x'])
      const y = asNumber(z['y'])
      const width = asNumber(z['width']) ?? asNumber(z['w'])
      const height = asNumber(z['height']) ?? asNumber(z['h'])
      if (x === undefined || y === undefined || width === undefined || height === undefined) continue
      zones.push({
        id: asString(z['id']) ?? `zone-${i}`,
        label: asString(z['label']) ?? asString(z['title']),
        x,
        y,
        width,
        height,
      })
    }
  }

  const legend: { label: string; tone: 'accent' | 'neutral' | 'success' | 'warn' }[] = []
  if (Array.isArray(raw['legend'])) {
    for (const entry of raw['legend']) {
      if (!isRecord(entry)) continue
      const label = asString(entry['label'])
      if (label === undefined) continue
      legend.push({ label, tone: normalizeTone(entry['tone'] ?? entry['highlight']) })
    }
  }

  return {
    kind: 'spatial-map',
    title: asString(raw['title']),
    subtitle: asString(raw['subtitle']),
    caption: asString(raw['caption']),
    legend,
    zones,
    items,
    actions: parseActionItems(raw['actions']),
  }
}

function SpatialMapWidget({
  spec,
  labels,
  onActionPrompt,
}: {
  readonly spec: SpatialMapSpec
  readonly labels: IntelligentUiLabels
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
}) {
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)
  const selected = spec.items.find(item => item.id === selectedId)

  return (
    <section className={css.card} data-intelligent-widget="spatial-map">
      {(spec.title !== undefined || spec.subtitle !== undefined || spec.legend.length > 0) && (
        <div className={css.cardHeader}>
          <div className={css.cardTitleGroup}>
            {spec.title !== undefined && <h4 className={css.cardTitle}>{spec.title}</h4>}
            {spec.subtitle !== undefined && <p className={css.cardSubtitle}>{spec.subtitle}</p>}
          </div>
          {spec.legend.length > 0 && (
            <div className={css.legendRow} role="list" aria-label={labels.legendAria}>
              {spec.legend.map((entry, idx) => (
                <span key={`${entry.label}-${idx}`} className={css.legendItem} role="listitem">
                  <span className={css.legendDot} data-tone={entry.tone} />
                  <span>{entry.label}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
      <div className={css.cardBody}>
        <div className={css.spatialCanvas}>
          {spec.zones.map(zone => (
            <div
              key={zone.id}
              className={css.spatialZone}
              style={{
                left: `${zone.x}%`,
                top: `${zone.y}%`,
                width: `${zone.width}%`,
                height: `${zone.height}%`,
              }}
            >
              {zone.label !== undefined && <span className={css.spatialZoneLabel}>{zone.label}</span>}
            </div>
          ))}
          {spec.items.map((item) => {
            const active = selectedId === item.id
            return (
              <button
                key={item.id}
                type="button"
                className={css.spatialNode}
                data-highlight={item.highlight}
                aria-pressed={active}
                style={{
                  left: `${item.x}%`,
                  top: `${item.y}%`,
                  width: `${item.width}%`,
                  height: `${item.height}%`,
                }}
                onClick={() => { setSelectedId(current => current === item.id ? undefined : item.id) }}
              >
                <DeviceSilhouette kind={item.icon} />
                <span className={css.spatialLabel}>{item.label}</span>
                {item.sublabel !== undefined && <span className={css.spatialSublabel}>{item.sublabel}</span>}
                {item.badge !== undefined && <span className={css.spatialBadge}>{item.badge}</span>}
              </button>
            )
          })}
        </div>
        {selected !== undefined && (
          <div className={css.spatialPopover} role="region" aria-live="polite" data-spatial-popover="true">
            <div className={css.spatialPopoverHead}>
              <span className={css.spatialPopoverTitle}>
                {selected.label}
                {selected.sublabel !== undefined ? ` · ${selected.sublabel}` : ''}
              </span>
              <button
                type="button"
                className={css.spatialPopoverClose}
                aria-label={labels.closeDetail}
                onClick={() => { setSelectedId(undefined) }}
              >
                ×
              </button>
            </div>
            {selected.detail !== undefined && <p className={css.spatialPopoverDetail}>{selected.detail}</p>}
            {selected.specs !== undefined && selected.specs.length > 0 && (
              <ul className={css.entityBullets}>
                {selected.specs.map((line, i) => <li key={i}>{line}</li>)}
              </ul>
            )}
          </div>
        )}
      </div>
      <ActionButtonsBar actions={spec.actions} labels={labels} onActionPrompt={onActionPrompt} footer />
      {spec.caption !== undefined && <div className={css.cardCaption}>{spec.caption}</div>}
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*  Widget 2: flow-stack / architecture                                       */
/* -------------------------------------------------------------------------- */

interface FlowTargetSpec {
  readonly title: string
  readonly subtitle?: string | undefined
  readonly badge?: string | undefined
  readonly icon?: string | undefined
}

interface FlowLayerSpec {
  readonly id: string
  readonly title: string
  readonly subtitle?: string | undefined
  readonly badge?: string | undefined
  readonly tone: 'accent' | 'neutral' | 'success' | 'warn'
  readonly icon?: string | undefined
  readonly items: readonly FlowTargetSpec[]
}

interface FlowStackSpec {
  readonly kind: 'flow-stack'
  readonly title?: string | undefined
  readonly subtitle?: string | undefined
  readonly caption?: string | undefined
  readonly direction: 'vertical' | 'horizontal'
  readonly layers: readonly FlowLayerSpec[]
  readonly actions: readonly ActionItemSpec[]
}

function parseFlowStack(raw: JsonRecord): FlowStackSpec | undefined {
  const rawLayers = Array.isArray(raw['layers'])
    ? raw['layers']
    : Array.isArray(raw['steps'])
      ? raw['steps']
      : Array.isArray(raw['nodes'])
        ? raw['nodes']
        : undefined
  if (rawLayers === undefined || rawLayers.length === 0) return undefined
  const layers: FlowLayerSpec[] = []
  for (let i = 0; i < rawLayers.length; i += 1) {
    const entry: unknown = rawLayers[i]
    if (!isRecord(entry)) continue
    const title = asString(entry['title']) ?? asString(entry['label']) ?? asString(entry['name'])
    if (title === undefined) continue
    const rawItems = Array.isArray(entry['items']) ? entry['items'] : Array.isArray(entry['targets']) ? entry['targets'] : []
    const items: FlowTargetSpec[] = []
    for (const child of rawItems) {
      if (typeof child === 'string' && child.trim() !== '') {
        items.push({ title: child.trim() })
      } else if (isRecord(child)) {
        const ct = asString(child['title']) ?? asString(child['label']) ?? asString(child['name'])
        if (ct !== undefined) {
          items.push({
            title: ct,
            subtitle: asString(child['subtitle']) ?? asString(child['description']),
            badge: asString(child['badge']),
            icon: asString(child['icon']) ?? asString(child['platform']),
          })
        }
      }
    }
    layers.push({
      id: asString(entry['id']) ?? `layer-${i}`,
      title,
      subtitle: asString(entry['subtitle']) ?? asString(entry['description']),
      badge: asString(entry['badge']),
      tone: normalizeTone(entry['tone'] ?? entry['highlight']),
      icon: asString(entry['icon']),
      items,
    })
  }
  if (layers.length === 0) return undefined
  const direction = asString(raw['direction'])?.toLowerCase() === 'horizontal' ? 'horizontal' : 'vertical'
  return {
    kind: 'flow-stack',
    title: asString(raw['title']),
    subtitle: asString(raw['subtitle']),
    caption: asString(raw['caption']),
    direction,
    layers,
    actions: parseActionItems(raw['actions']),
  }
}

function WidgetCardHeader({ title, subtitle }: { readonly title?: string | undefined; readonly subtitle?: string | undefined }) {
  if (title === undefined && subtitle === undefined) return null
  return (
    <div className={css.cardHeader}>
      <div className={css.cardTitleGroup}>
        {title !== undefined && <h4 className={css.cardTitle}>{title}</h4>}
        {subtitle !== undefined && <p className={css.cardSubtitle}>{subtitle}</p>}
      </div>
    </div>
  )
}

function FlowStackWidget({
  spec,
  labels,
  onActionPrompt,
}: {
  readonly spec: FlowStackSpec
  readonly labels: IntelligentUiLabels
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
}) {
  const horizontal = spec.direction === 'horizontal'
  return (
    <section className={css.card} data-intelligent-widget="flow-stack">
      <WidgetCardHeader title={spec.title} subtitle={spec.subtitle} />
      <div className={css.cardBody}>
        <div className={css.flowStack} data-direction={spec.direction}>
          {spec.layers.map((layer, idx) => (
            <div key={layer.id} style={{ display: 'contents' }}>
              {idx > 0 && (
                <div className={css.flowConnector} aria-hidden="true">
                  {horizontal ? (
                    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M4 10h12M12 6l4 4-4 4" />
                    </svg>
                  ) : (
                    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M10 3v14M6 13l4 4 4-4" />
                    </svg>
                  )}
                </div>
              )}
              <div className={css.flowLayer} data-tone={layer.tone}>
                <div className={css.flowLayerHead}>
                  <div className={css.flowLayerTitleRow}>
                    {layer.icon !== undefined && <DeviceSilhouette kind={layer.icon} />}
                    <div>
                      <div className={css.flowLayerTitle}>{layer.title}</div>
                      {layer.subtitle !== undefined && <div className={css.flowLayerSub}>{layer.subtitle}</div>}
                    </div>
                  </div>
                  {layer.badge !== undefined && <span className={css.flowBadge}>{layer.badge}</span>}
                </div>
                {layer.items.length > 0 && (
                  <div className={css.flowItemsGrid}>
                    {layer.items.map((item, cIdx) => (
                      <div key={`${item.title}-${cIdx}`} className={css.flowTargetCard}>
                        {item.icon !== undefined && <DeviceSilhouette kind={item.icon} />}
                        <div style={{ minWidth: 0 }}>
                          <div className={css.flowTargetTitle}>{item.title}</div>
                          {item.subtitle !== undefined && <div className={css.flowTargetSub}>{item.subtitle}</div>}
                        </div>
                        {item.badge !== undefined && <span className={css.flowBadge} style={{ marginLeft: 'auto' }}>{item.badge}</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
      <ActionButtonsBar actions={spec.actions} labels={labels} onActionPrompt={onActionPrompt} footer />
      {spec.caption !== undefined && <div className={css.cardCaption}>{spec.caption}</div>}
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*  Widget 3: entity-cards / recommendations / comparison                     */
/* -------------------------------------------------------------------------- */

interface EntityCardSpec {
  readonly id: string
  readonly title: string
  readonly subtitle?: string | undefined
  readonly price?: string | undefined
  readonly badge?: string | undefined
  readonly image?: string | undefined
  readonly domain?: string | undefined
  readonly summary?: string | undefined
  readonly bullets: readonly string[]
  readonly tags: readonly string[]
  readonly url?: string | undefined
  readonly linkLabel?: string | undefined
  readonly highlight: boolean
  readonly sources: readonly SourceRef[]
}

interface EntityCardsSpec {
  readonly kind: 'entity-cards'
  readonly title?: string | undefined
  readonly subtitle?: string | undefined
  readonly caption?: string | undefined
  readonly columns?: 1 | 2 | 3 | undefined
  readonly items: readonly EntityCardSpec[]
  readonly sources: readonly SourceRef[]
  readonly actions: readonly ActionItemSpec[]
}

function parseEntityItem(entry: JsonRecord, index: number): EntityCardSpec | undefined {
  const title = asString(entry['title']) ?? asString(entry['name']) ?? asString(entry['label'])
  if (title === undefined) return undefined
  const url = safeHttpUrl(asString(entry['url']) ?? asString(entry['href']) ?? asString(entry['link']))
  return {
    id: asString(entry['id']) ?? `card-${index}`,
    title,
    subtitle: asString(entry['subtitle']) ?? asString(entry['tagline']),
    price: asString(entry['price']) ?? asString(entry['metric']) ?? asString(entry['callout']),
    badge: asString(entry['badge']),
    image: safeHttpUrl(asString(entry['image']) ?? asString(entry['thumbnail'])),
    domain: asString(entry['domain']) ?? (url !== undefined ? resolveDomainBrand(url).host : undefined),
    summary: asString(entry['summary']) ?? asString(entry['description']),
    bullets: asStringArray(entry['bullets']) ?? asStringArray(entry['points']) ?? asStringArray(entry['pros']) ?? [],
    tags: asStringArray(entry['tags']) ?? [],
    url,
    linkLabel: asString(entry['linkLabel']) ?? asString(entry['cta']),
    highlight: asBoolean(entry['highlight']) ?? asBoolean(entry['recommended']) ?? false,
    sources: parseSources(entry['sources']),
  }
}

function parseEntityCards(raw: JsonRecord): EntityCardsSpec | undefined {
  const rawItems = Array.isArray(raw['items']) ? raw['items'] : Array.isArray(raw['cards']) ? raw['cards'] : undefined
  if (rawItems === undefined || rawItems.length === 0) return undefined
  const items: EntityCardSpec[] = []
  for (let i = 0; i < rawItems.length; i += 1) {
    const entry: unknown = rawItems[i]
    if (!isRecord(entry)) continue
    const parsed = parseEntityItem(entry, i)
    if (parsed !== undefined) items.push(parsed)
  }
  if (items.length === 0) return undefined
  const colsRaw = asNumber(raw['columns'])
  const columns = colsRaw === 1 || colsRaw === 2 || colsRaw === 3 ? colsRaw : undefined
  return {
    kind: 'entity-cards',
    title: asString(raw['title']),
    subtitle: asString(raw['subtitle']),
    caption: asString(raw['caption']),
    columns,
    items,
    sources: parseSources(raw['sources']),
    actions: parseActionItems(raw['actions']),
  }
}

function EntityCardsWidget({
  spec,
  labels,
  onActionPrompt,
}: {
  readonly spec: EntityCardsSpec
  readonly labels: IntelligentUiLabels
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
}) {
  return (
    <section className={css.card} data-intelligent-widget="entity-cards">
      <WidgetCardHeader title={spec.title} subtitle={spec.subtitle} />
      <div className={css.cardBody}>
        <div className={css.entityGrid} data-cols={spec.columns}>
          {spec.items.map((item) => {
            const { brand } = resolveDomainBrand(item.domain ?? item.url ?? item.title)
            return (
              <article key={item.id} className={css.entityCard} data-highlight={item.highlight || undefined}>
                <div className={css.entityTop}>
                  {item.image !== undefined ? (
                    <img className={css.entityThumb} src={item.image} alt={item.title} loading="lazy" decoding="async" referrerPolicy="no-referrer" />
                  ) : (
                    <div className={css.entityTile} data-tone={brand.tone} aria-hidden="true">
                      {brand.monogram}
                    </div>
                  )}
                  <div className={css.entityHeadingWrap}>
                    <div className={css.entityTitleRow}>
                      <span className={css.entityTitle}>{item.title}</span>
                      {item.price !== undefined && <span className={css.entityPrice}>{item.price}</span>}
                    </div>
                    {item.subtitle !== undefined && <span className={css.entitySubtitle}>{item.subtitle}</span>}
                    {item.badge !== undefined && (
                      <div className={css.tagRow}>
                        <span className={css.spatialBadge}>{item.badge}</span>
                      </div>
                    )}
                  </div>
                </div>
                {item.summary !== undefined && <p className={css.entitySummary}>{renderInlineProse(item.summary)}</p>}
                {item.bullets.length > 0 && (
                  <ul className={css.entityBullets}>
                    {item.bullets.map((b, idx) => <li key={idx}>{renderInlineProse(b)}</li>)}
                  </ul>
                )}
                {item.tags.length > 0 && (
                  <div className={css.tagRow}>
                    {item.tags.map((tag, idx) => <span key={`${tag}-${idx}`} className={css.tagChip}>{tag}</span>)}
                  </div>
                )}
                {(item.url !== undefined || item.sources.length > 0) && (
                  <div className={css.entityFooter}>
                    <SourcePillsRow sources={item.sources} ariaPrefix={labels.citationAria} />
                    {item.url !== undefined && (
                      <SafeExternalAnchor
                        href={item.url}
                        label={item.linkLabel ?? brand.name}
                        className={css.externalLink}
                      />
                    )}
                  </div>
                )}
              </article>
            )
          })}
        </div>
        <SourcePillsRow sources={spec.sources} ariaPrefix={labels.citationAria} />
      </div>
      <ActionButtonsBar actions={spec.actions} labels={labels} onActionPrompt={onActionPrompt} footer />
      {spec.caption !== undefined && <div className={css.cardCaption}>{spec.caption}</div>}
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*  Widget 4: interactive-selector / budget-filter / tabs / decision / calc   */
/* -------------------------------------------------------------------------- */

interface SelectorOptionSpec {
  readonly id: string
  readonly label: string
  readonly description?: string | undefined
  readonly badge?: string | undefined
  readonly recommended: boolean
  readonly result?: EntityCardSpec | undefined
  readonly content?: string | undefined
  readonly items?: readonly EntityCardSpec[] | undefined
  readonly blocks?: readonly ParsedWidgetSpec[] | undefined
}

interface InteractiveSelectorSpec {
  readonly kind: 'interactive-selector'
  readonly title?: string | undefined
  readonly subtitle?: string | undefined
  readonly caption?: string | undefined
  readonly variant: 'radio' | 'segmented'
  readonly defaultSelectedId: string
  readonly options: readonly SelectorOptionSpec[]
  readonly actions: readonly ActionItemSpec[]
}

interface CalculatorSliderSpec {
  readonly id: string
  readonly label: string
  readonly min: number
  readonly max: number
  readonly step: number
  readonly defaultValue: number
  readonly prefix?: string | undefined
  readonly unit?: string | undefined
}

interface CalculatorOutputSpec {
  readonly label: string
  readonly formula: 'sum' | 'product' | 'average' | 'weighted'
  readonly weights?: Record<string, number> | undefined
  readonly factor: number
  readonly offset: number
  readonly prefix?: string | undefined
  readonly unit?: string | undefined
  readonly decimals: number
}

interface CalculatorSpec {
  readonly kind: 'calculator'
  readonly title?: string | undefined
  readonly subtitle?: string | undefined
  readonly caption?: string | undefined
  readonly sliders: readonly CalculatorSliderSpec[]
  readonly outputs: readonly CalculatorOutputSpec[]
  readonly actions: readonly ActionItemSpec[]
}

function parseInteractiveSelector(raw: JsonRecord, rawType: string, depth = 0): InteractiveSelectorSpec | CalculatorSpec | undefined {
  if (rawType === 'calculator' || Array.isArray(raw['sliders'])) {
    const rawSliders = Array.isArray(raw['sliders']) ? raw['sliders'] : []
    const sliders: CalculatorSliderSpec[] = []
    for (let i = 0; i < rawSliders.length; i += 1) {
      const s: unknown = rawSliders[i]
      if (!isRecord(s)) continue
      const label = asString(s['label']) ?? asString(s['title'])
      const min = asNumber(s['min'])
      const max = asNumber(s['max'])
      if (label === undefined || min === undefined || max === undefined || max <= min) continue
      const step = asNumber(s['step']) ?? 1
      const defaultValue = Math.min(max, Math.max(min, asNumber(s['defaultValue']) ?? asNumber(s['value']) ?? min))
      sliders.push({
        id: asString(s['id']) ?? `s-${i}`,
        label,
        min,
        max,
        step: step > 0 ? step : 1,
        defaultValue,
        prefix: asString(s['prefix']),
        unit: asString(s['unit']),
      })
    }
    if (sliders.length === 0) return undefined
    const rawOutputs = Array.isArray(raw['outputs']) ? raw['outputs'] : []
    const outputs: CalculatorOutputSpec[] = []
    for (const o of rawOutputs) {
      if (!isRecord(o)) continue
      const label = asString(o['label']) ?? asString(o['title'])
      if (label === undefined) continue
      const formulaRaw = asString(o['formula'])?.toLowerCase()
      const formula = formulaRaw === 'product' || formulaRaw === 'average' || formulaRaw === 'weighted' ? formulaRaw : 'sum'
      let weights: Record<string, number> | undefined
      if (isRecord(o['weights'])) {
        weights = {}
        for (const [k, v] of Object.entries(o['weights'])) {
          const num = asNumber(v)
          if (num !== undefined) weights[k] = num
        }
      }
      outputs.push({
        label,
        formula,
        weights,
        factor: asNumber(o['factor']) ?? 1,
        offset: asNumber(o['offset']) ?? 0,
        prefix: asString(o['prefix']),
        unit: asString(o['unit']),
        decimals: Math.max(0, Math.min(4, Math.floor(asNumber(o['decimals']) ?? 0))),
      })
    }
    return {
      kind: 'calculator',
      title: asString(raw['title']),
      subtitle: asString(raw['subtitle']),
      caption: asString(raw['caption']),
      sliders,
      outputs,
      actions: parseActionItems(raw['actions']),
    }
  }

  const rawOptions = Array.isArray(raw['options'])
    ? raw['options']
    : Array.isArray(raw['choices'])
      ? raw['choices']
      : Array.isArray(raw['tabs'])
        ? raw['tabs']
        : undefined
  if (rawOptions === undefined || rawOptions.length === 0) return undefined
  const options: SelectorOptionSpec[] = []
  for (let i = 0; i < rawOptions.length; i += 1) {
    const entry: unknown = rawOptions[i]
    if (!isRecord(entry)) continue
    const label = asString(entry['label']) ?? asString(entry['title'])
    if (label === undefined) continue
    const content = asString(entry['content']) ?? asString(entry['markdown'])
    const rawItems = Array.isArray(entry['items']) ? entry['items'] : undefined
    let items: EntityCardSpec[] | undefined
    if (rawItems !== undefined) {
      const parsedItems: EntityCardSpec[] = []
      for (let j = 0; j < rawItems.length; j += 1) {
        const sub: unknown = rawItems[j]
        if (!isRecord(sub)) continue
        const parsed = parseEntityItem(sub, j)
        if (parsed !== undefined) parsedItems.push(parsed)
      }
      if (parsedItems.length > 0) items = parsedItems
    }
    const rawBlocks = Array.isArray(entry['blocks'])
      ? entry['blocks']
      : Array.isArray(entry['widgets'])
        ? entry['widgets']
        : undefined
    let blocks: ParsedWidgetSpec[] | undefined
    if (rawBlocks !== undefined && depth < MAX_WIDGET_DEPTH) {
      const parsedBlocks: ParsedWidgetSpec[] = []
      for (const blk of rawBlocks) {
        if (!isRecord(blk)) continue
        const parsed = parseWidgetRecord(blk, depth + 1)
        if (parsed !== undefined) parsedBlocks.push(parsed)
      }
      if (parsedBlocks.length > 0) blocks = parsedBlocks
    }
    const resultObj = isRecord(entry['result']) ? entry['result'] : entry
    const hasExplicitResultFields = isRecord(entry['result'])
      || entry['summary'] !== undefined
      || entry['price'] !== undefined
      || entry['bullets'] !== undefined
      || entry['points'] !== undefined
      || entry['pros'] !== undefined
      || entry['url'] !== undefined
      || entry['sources'] !== undefined
      || (content === undefined && items === undefined && blocks === undefined)
    const result = hasExplicitResultFields ? parseEntityItem(resultObj, i) : undefined
    if (result === undefined && content === undefined && items === undefined && blocks === undefined) continue
    options.push({
      id: asString(entry['id']) ?? `opt-${i}`,
      label,
      description: asString(entry['description']),
      badge: asString(entry['badge']),
      recommended: asBoolean(entry['recommended']) ?? false,
      result,
      content,
      items,
      blocks,
    })
  }
  const firstOption = options[0]
  if (firstOption === undefined) return undefined
  const variantRaw = asString(raw['variant'])?.toLowerCase()
  const variant = variantRaw === 'segmented' || variantRaw === 'tabs' || rawType === 'tabs' ? 'segmented' : 'radio'
  const requestedDefault = asString(raw['defaultSelected']) ?? asString(raw['default'])
  const defaultOption = options.find(opt => opt.id === requestedDefault) ?? firstOption
  return {
    kind: 'interactive-selector',
    title: asString(raw['title']),
    subtitle: asString(raw['subtitle']),
    caption: asString(raw['caption']),
    variant,
    defaultSelectedId: defaultOption.id,
    options,
    actions: parseActionItems(raw['actions']),
  }
}

function renderTabMarkdownContent(
  source: string,
  labels: IntelligentUiLabels,
  onActionPrompt: MarkdownActionPromptHandler | undefined,
  depth: number,
): ReactNode {
  const nodes: ReactNode[] = []
  const fenceRe = /```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g
  let cursor = 0
  let keyIdx = 0

  const pushProse = (chunk: string): void => {
    const blocks = chunk.split(/\r?\n\s*\r?\n/).map(part => part.trim()).filter(Boolean)
    for (const block of blocks) {
      const lines = block.split(/\r?\n/).map(line => line.trimEnd())
      const first = lines[0] ?? ''
      const heading = /^(#{1,4})\s+(.+)$/.exec(first)
      if (heading !== null && lines.length === 1) {
        nodes.push(<h5 key={`md-h-${keyIdx++}`} className={css.entityTitle}>{renderInlineProse(heading[2] ?? '')}</h5>)
        continue
      }
      if (lines.every(line => /^[-*+]\s+/.test(line.trim()))) {
        nodes.push(
          <ul key={`md-ul-${keyIdx++}`} className={css.entityBullets}>
            {lines.map((line, li) => (
              <li key={li}>{renderInlineProse(line.trim().replace(/^[-*+]\s+/, ''))}</li>
            ))}
          </ul>,
        )
        continue
      }
      if (lines.every(line => /^\d+\.\s+/.test(line.trim()))) {
        nodes.push(
          <ol key={`md-ol-${keyIdx++}`} className={css.entityBullets}>
            {lines.map((line, li) => (
              <li key={li}>{renderInlineProse(line.trim().replace(/^\d+\.\s+/, ''))}</li>
            ))}
          </ol>,
        )
        continue
      }
      nodes.push(<p key={`md-p-${keyIdx++}`} className={css.entitySummary}>{renderInlineProse(block)}</p>)
    }
  }

  let match: RegExpExecArray | null
  while ((match = fenceRe.exec(source)) !== null) {
    if (match.index > cursor) pushProse(source.slice(cursor, match.index))
    const lang = (match[1] ?? '').trim().toLowerCase()
    const body = match[2] ?? ''
    if (lang === 'ui' || lang === 'widget' || lang === 'json-render' || lang === 'a2ui') {
      const parsed = parseWidgetJson(body)
      if (parsed !== undefined) {
        nodes.push(<div key={`md-w-${keyIdx++}`}>{renderParsedWidget(parsed, labels, onActionPrompt, depth + 1)}</div>)
      } else {
        nodes.push(<pre key={`md-pre-${keyIdx++}`} className={css.inlineCode}><code>{body.trimEnd()}</code></pre>)
      }
    } else {
      nodes.push(<pre key={`md-pre-${keyIdx++}`} className={css.inlineCode}><code>{body.trimEnd()}</code></pre>)
    }
    cursor = match.index + match[0].length
  }
  if (cursor < source.length) pushProse(source.slice(cursor))
  return nodes
}

function InteractiveSelectorWidget({
  spec,
  labels,
  onActionPrompt,
  depth = 0,
}: {
  readonly spec: InteractiveSelectorSpec
  readonly labels: IntelligentUiLabels
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
  readonly depth?: number | undefined
}) {
  const [selectedId, setSelectedId] = useState(spec.defaultSelectedId)
  const active = spec.options.find(opt => opt.id === selectedId) ?? spec.options[0]
  if (active === undefined) return null
  const res = active.result
  const brand = res !== undefined ? resolveDomainBrand(res.domain ?? res.url ?? res.title).brand : undefined

  return (
    <section className={css.card} data-intelligent-widget="interactive-selector">
      <WidgetCardHeader title={spec.title} subtitle={spec.subtitle} />
      <div className={css.cardBody}>
        {spec.variant === 'segmented' ? (
          <div className={css.selectorTabs} role="tablist" aria-label={spec.title ?? labels.optionsAria}>
            {spec.options.map((opt) => {
              const isSelected = opt.id === active.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={css.selectorTabBtn}
                  onClick={() => { setSelectedId(opt.id) }}
                >
                  <span>{opt.label}</span>
                  {opt.badge !== undefined && <span>{opt.badge}</span>}
                </button>
              )
            })}
          </div>
        ) : (
          <div className={css.selectorList} role="radiogroup" aria-label={spec.title ?? labels.optionsAria}>
            {spec.options.map((opt) => {
              const isSelected = opt.id === active.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  className={css.selectorRadioBtn}
                  onClick={() => { setSelectedId(opt.id) }}
                >
                  <span className={css.radioRing} aria-hidden="true">
                    {isSelected && <span className={css.radioDot} />}
                  </span>
                  <span className={css.selectorOptionText}>
                    <span className={css.selectorOptionLabel}>{opt.label}</span>
                    {opt.description !== undefined && <span className={css.selectorOptionDesc}>{opt.description}</span>}
                  </span>
                  {(opt.badge !== undefined || opt.recommended) && (
                    <span className={css.spatialBadge}>{opt.badge ?? labels.recommended}</span>
                  )}
                </button>
              )
            })}
          </div>
        )}

        <div className={css.selectorDivider} />

        <div className={css.selectorResult} role="region" aria-live="polite" data-selector-result="true">
          {active.content !== undefined && (
            <div data-selector-markdown="true">
              {renderTabMarkdownContent(active.content, labels, onActionPrompt, depth)}
            </div>
          )}
          {active.blocks !== undefined && active.blocks.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {active.blocks.map((blk, bIdx) => (
                <div key={`blk-${bIdx}`}>{renderParsedWidget(blk, labels, onActionPrompt, depth + 1)}</div>
              ))}
            </div>
          )}
          {active.items !== undefined && active.items.length > 0 && (
            <div className={css.entityGrid} data-cols={Math.min(3, active.items.length)}>
              {active.items.map((item) => {
                const itemBrand = resolveDomainBrand(item.domain ?? item.url ?? item.title).brand
                return (
                  <article key={item.id} className={css.entityCard} data-highlight={item.highlight || undefined}>
                    <div className={css.entityTop}>
                      {item.image !== undefined ? (
                        <img className={css.entityThumb} src={item.image} alt={item.title} loading="lazy" decoding="async" referrerPolicy="no-referrer" />
                      ) : (
                        <div className={css.entityTile} data-tone={itemBrand.tone} aria-hidden="true">
                          {itemBrand.monogram}
                        </div>
                      )}
                      <div className={css.entityHeadingWrap}>
                        <div className={css.entityTitleRow}>
                          <span className={css.entityTitle}>{item.title}</span>
                          {item.price !== undefined && <span className={css.entityPrice}>{item.price}</span>}
                        </div>
                        {item.subtitle !== undefined && <span className={css.entitySubtitle}>{item.subtitle}</span>}
                        {item.badge !== undefined && (
                          <div className={css.tagRow}>
                            <span className={css.spatialBadge}>{item.badge}</span>
                          </div>
                        )}
                      </div>
                    </div>
                    {item.summary !== undefined && <p className={css.entitySummary}>{renderInlineProse(item.summary)}</p>}
                    {item.bullets.length > 0 && (
                      <ul className={css.entityBullets}>
                        {item.bullets.map((b, idx) => <li key={idx}>{renderInlineProse(b)}</li>)}
                      </ul>
                    )}
                    {item.tags.length > 0 && (
                      <div className={css.tagRow}>
                        {item.tags.map((tag, idx) => <span key={`${tag}-${idx}`} className={css.tagChip}>{tag}</span>)}
                      </div>
                    )}
                    {(item.url !== undefined || item.sources.length > 0) && (
                      <div className={css.entityFooter}>
                        <SourcePillsRow sources={item.sources} ariaPrefix={labels.citationAria} />
                        {item.url !== undefined && (
                          <SafeExternalAnchor
                            href={item.url}
                            label={item.linkLabel ?? itemBrand.name}
                            className={css.externalLink}
                          />
                        )}
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          )}
          {res !== undefined && (
            <>
              <div className={css.entityTitleRow}>
                <span className={css.entityTitle}>{res.title}</span>
                {res.price !== undefined && <span className={css.entityPrice}>{res.price}</span>}
              </div>
              {res.subtitle !== undefined && <div className={css.entitySubtitle}>{res.subtitle}</div>}
              {res.summary !== undefined && <p className={css.entitySummary}>{renderInlineProse(res.summary)}</p>}
              {res.bullets.length > 0 && (
                <ul className={css.entityBullets}>
                  {res.bullets.map((line, i) => <li key={i}>{renderInlineProse(line)}</li>)}
                </ul>
              )}
              {res.tags.length > 0 && (
                <div className={css.tagRow}>
                  {res.tags.map((tag, i) => <span key={`${tag}-${i}`} className={css.tagChip}>{tag}</span>)}
                </div>
              )}
              {(res.url !== undefined || res.sources.length > 0) && (
                <div className={css.entityFooter}>
                  <SourcePillsRow sources={res.sources} ariaPrefix={labels.citationAria} />
                  {res.url !== undefined && brand !== undefined && (
                    <SafeExternalAnchor
                      href={res.url}
                      label={res.linkLabel ?? brand.name}
                      className={css.externalLink}
                    />
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      <ActionButtonsBar actions={spec.actions} labels={labels} onActionPrompt={onActionPrompt} footer />
      {spec.caption !== undefined && <div className={css.cardCaption}>{spec.caption}</div>}
    </section>
  )
}

function evaluateOutput(output: CalculatorOutputSpec, values: Record<string, number>, sliders: readonly CalculatorSliderSpec[]): number {
  const nums = sliders.map(s => values[s.id] ?? s.defaultValue)
  let raw = 0
  switch (output.formula) {
    case 'product':
      raw = nums.reduce((acc, n) => acc * n, 1)
      break
    case 'average':
      raw = nums.length === 0 ? 0 : nums.reduce((acc, n) => acc + n, 0) / nums.length
      break
    case 'weighted':
      raw = sliders.reduce((acc, s) => {
        const w = output.weights?.[s.id] ?? 1
        return acc + (values[s.id] ?? s.defaultValue) * w
      }, 0)
      break
    default:
      raw = nums.reduce((acc, n) => acc + n, 0)
      break
  }
  return raw * output.factor + output.offset
}

function CalculatorWidget({
  spec,
  labels,
  onActionPrompt,
}: {
  readonly spec: CalculatorSpec
  readonly labels: IntelligentUiLabels
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
}) {
  const [values, setValues] = useState<Record<string, number>>(() => {
    const initial: Record<string, number> = {}
    for (const s of spec.sliders) initial[s.id] = s.defaultValue
    return initial
  })

  const outputs = spec.outputs.length > 0
    ? spec.outputs
    : [{ label: labels.resultLabel, formula: 'sum' as const, factor: 1, offset: 0, decimals: 0 }]

  return (
    <section className={css.card} data-intelligent-widget="calculator">
      <WidgetCardHeader title={spec.title} subtitle={spec.subtitle} />
      <div className={css.cardBody}>
        {spec.sliders.map((slider) => {
          const val = values[slider.id] ?? slider.defaultValue
          return (
            <label key={slider.id} className={css.sliderRow}>
              <span className={css.sliderLabelRow}>
                <span>{slider.label}</span>
                <span className={css.sliderValue}>
                  {slider.prefix ?? ''}{val}{slider.unit ?? ''}
                </span>
              </span>
              <input
                type="range"
                className={css.sliderInput}
                min={slider.min}
                max={slider.max}
                step={slider.step}
                value={val}
                aria-label={slider.label}
                onChange={(event) => {
                  const next = Number(event.target.value)
                  setValues(prev => ({ ...prev, [slider.id]: next }))
                }}
              />
            </label>
          )
        })}
        <div className={css.selectorDivider} />
        <div className={css.statGrid}>
          {outputs.map((out, i) => {
            const computed = evaluateOutput(out, values, spec.sliders)
            const formatted = out.decimals > 0 ? computed.toFixed(out.decimals) : String(Math.round(computed))
            return (
              <div key={`${out.label}-${i}`} className={css.statTile}>
                <span className={css.statLabel}>{out.label}</span>
                <span className={css.statValue}>{out.prefix ?? ''}{formatted}{out.unit ?? ''}</span>
              </div>
            )
          })}
        </div>
      </div>
      <ActionButtonsBar actions={spec.actions} labels={labels} onActionPrompt={onActionPrompt} footer />
      {spec.caption !== undefined && <div className={css.cardCaption}>{spec.caption}</div>}
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*  Widget 5: stat-grid / chart                                               */
/* -------------------------------------------------------------------------- */

interface StatItemSpec {
  readonly label: string
  readonly value: string
  readonly delta?: string | undefined
  readonly trend: 'up' | 'down' | 'neutral'
  readonly sublabel?: string | undefined
  readonly progress?: number | undefined
}

interface ChartPointSpec {
  readonly label: string
  readonly value: number
  readonly displayValue?: string | undefined
  readonly tone: 'accent' | 'success' | 'warn' | 'danger' | 'neutral'
}

interface ChartSpec {
  readonly kind: 'bar' | 'horizontal-bar' | 'line' | 'progress'
  readonly unit?: string | undefined
  readonly max?: number | undefined
  readonly series: readonly ChartPointSpec[]
}

interface StatGridSpec {
  readonly kind: 'stat-grid'
  readonly title?: string | undefined
  readonly subtitle?: string | undefined
  readonly caption?: string | undefined
  readonly stats: readonly StatItemSpec[]
  readonly chart?: ChartSpec | undefined
  readonly actions: readonly ActionItemSpec[]
}

function parseChartSeries(rawSeries: unknown): ChartPointSpec[] {
  if (!Array.isArray(rawSeries)) return []
  const out: ChartPointSpec[] = []
  for (const entry of rawSeries) {
    if (!isRecord(entry)) continue
    const label = asString(entry['label']) ?? asString(entry['name']) ?? asString(entry['x'])
    const value = asNumber(entry['value']) ?? asNumber(entry['y'])
    if (label === undefined || value === undefined) continue
    const toneRaw = asString(entry['tone'])?.toLowerCase()
    const tone = toneRaw === 'success' || toneRaw === 'warn' || toneRaw === 'danger' || toneRaw === 'neutral'
      ? toneRaw
      : 'accent'
    out.push({
      label,
      value,
      displayValue: asString(entry['displayValue']),
      tone,
    })
  }
  return out
}

function parseStatGrid(raw: JsonRecord): StatGridSpec | undefined {
  const rawStats = Array.isArray(raw['stats'])
    ? raw['stats']
    : Array.isArray(raw['metrics'])
      ? raw['metrics']
      : Array.isArray(raw['kpis'])
        ? raw['kpis']
        : Array.isArray(raw['items'])
          ? raw['items']
          : []
  const stats: StatItemSpec[] = []
  for (const entry of rawStats) {
    if (!isRecord(entry)) continue
    const label = asString(entry['label']) ?? asString(entry['title'])
    const rawVal = entry['value']
    const value = typeof rawVal === 'number' ? String(rawVal) : asString(rawVal)
    if (label === undefined || value === undefined) continue
    const trendRaw = asString(entry['trend'])?.toLowerCase()
    const trend = trendRaw === 'up' || trendRaw === 'down' ? trendRaw : 'neutral'
    const progress = asNumber(entry['progress'])
    stats.push({
      label,
      value,
      delta: asString(entry['delta']) ?? asString(entry['change']),
      trend,
      sublabel: asString(entry['sublabel']) ?? asString(entry['note']),
      progress: progress === undefined ? undefined : Math.max(0, Math.min(100, progress)),
    })
  }

  let chart: ChartSpec | undefined
  const chartObj = isRecord(raw['chart']) ? raw['chart'] : raw
  const series = parseChartSeries(chartObj['series'] ?? chartObj['data'])
  if (series.length > 0) {
    const kindRaw = (asString(chartObj['kind']) ?? asString(chartObj['chartType']) ?? asString(raw['chartType']))?.toLowerCase()
    const kind = kindRaw === 'line' || kindRaw === 'horizontal-bar' || kindRaw === 'progress' ? kindRaw : 'bar'
    chart = {
      kind,
      unit: asString(chartObj['unit']),
      max: asNumber(chartObj['max']),
      series,
    }
  }

  if (stats.length === 0 && chart === undefined) return undefined
  return {
    kind: 'stat-grid',
    title: asString(raw['title']),
    subtitle: asString(raw['subtitle']),
    caption: asString(raw['caption']),
    stats,
    chart,
    actions: parseActionItems(raw['actions']),
  }
}

function chartToneColor(tone: ChartPointSpec['tone']): string {
  switch (tone) {
    case 'success': return 'var(--dsw-success-fg)'
    case 'warn': return 'var(--dsw-warn-fg)'
    case 'danger': return 'var(--dsw-danger-fg)'
    case 'neutral': return 'var(--dsw-text-3)'
    default: return 'var(--dsw-accent)'
  }
}

function StatChartView({ chart }: { readonly chart: ChartSpec }) {
  const maxValue = chart.max ?? Math.max(1, ...chart.series.map(pt => pt.value))
  if (chart.kind === 'horizontal-bar' || chart.kind === 'progress') {
    return (
      <div className={css.hbarList}>
        {chart.series.map((pt, i) => {
          const pct = Math.max(0, Math.min(100, (pt.value / maxValue) * 100))
          return (
            <div key={`${pt.label}-${i}`} className={css.hbarRow}>
              <span className={css.hbarLabel}>{pt.label}</span>
              <div className={css.progressTrack}>
                <div className={css.progressFill} style={{ width: `${pct}%`, background: chartToneColor(pt.tone) }} />
              </div>
              <span className={css.hbarValue}>{pt.displayValue ?? `${pt.value}${chart.unit ?? ''}`}</span>
            </div>
          )
        })}
      </div>
    )
  }

  const width = Math.max(320, chart.series.length * 76)
  const height = 164
  const padX = 24
  const padTop = 22
  const padBottom = 28
  const plotW = width - padX * 2
  const plotH = height - padTop - padBottom

  if (chart.kind === 'line') {
    const step = chart.series.length > 1 ? plotW / (chart.series.length - 1) : 0
    const pts = chart.series.map((pt, i) => ({
      x: padX + (chart.series.length > 1 ? i * step : plotW / 2),
      y: padTop + plotH - (Math.max(0, pt.value) / maxValue) * plotH,
      pt,
    }))
    const pathD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')
    return (
      <div className={css.chartWrap}>
        <svg className={css.chartSvg} viewBox={`0 0 ${width} ${height}`} role="img">
          <line x1={padX} y1={padTop + plotH} x2={width - padX} y2={padTop + plotH} stroke="var(--dsw-border-default)" strokeWidth="1" />
          <path d={pathD} fill="none" stroke="var(--dsw-accent)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          {pts.map((p, i) => (
            <g key={`${p.pt.label}-${i}`}>
              <circle cx={p.x} cy={p.y} r="4" fill="var(--dsw-bg-surface)" stroke={chartToneColor(p.pt.tone)} strokeWidth="2.2" />
              <text x={p.x} y={p.y - 8} textAnchor="middle" fill="var(--dsw-text-2)" fontSize="11">
                {p.pt.displayValue ?? `${p.pt.value}${chart.unit ?? ''}`}
              </text>
              <text x={p.x} y={height - 8} textAnchor="middle" fill="var(--dsw-text-3)" fontSize="11">
                {p.pt.label}
              </text>
            </g>
          ))}
        </svg>
      </div>
    )
  }

  const slot = plotW / Math.max(1, chart.series.length)
  const barW = Math.min(44, Math.max(18, slot * 0.54))
  return (
    <div className={css.chartWrap}>
      <svg className={css.chartSvg} viewBox={`0 0 ${width} ${height}`} role="img">
        <line x1={padX} y1={padTop + plotH} x2={width - padX} y2={padTop + plotH} stroke="var(--dsw-border-default)" strokeWidth="1" />
        {chart.series.map((pt, i) => {
          const barH = Math.max(2, (Math.max(0, pt.value) / maxValue) * plotH)
          const cx = padX + i * slot + slot / 2
          const y = padTop + plotH - barH
          return (
            <g key={`${pt.label}-${i}`}>
              <rect x={cx - barW / 2} y={y} width={barW} height={barH} rx="6" fill={chartToneColor(pt.tone)} />
              <text x={cx} y={y - 6} textAnchor="middle" fill="var(--dsw-text-2)" fontSize="11">
                {pt.displayValue ?? `${pt.value}${chart.unit ?? ''}`}
              </text>
              <text x={cx} y={height - 8} textAnchor="middle" fill="var(--dsw-text-3)" fontSize="11">
                {pt.label}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}

function StatGridWidget({
  spec,
  labels,
  onActionPrompt,
}: {
  readonly spec: StatGridSpec
  readonly labels: IntelligentUiLabels
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
}) {
  return (
    <section className={css.card} data-intelligent-widget="stat-grid">
      <WidgetCardHeader title={spec.title} subtitle={spec.subtitle} />
      <div className={css.cardBody}>
        {spec.stats.length > 0 && (
          <div className={css.statGrid}>
            {spec.stats.map((stat, idx) => (
              <div key={`${stat.label}-${idx}`} className={css.statTile}>
                <span className={css.statLabel}>{stat.label}</span>
                <div className={css.statValueRow}>
                  <span className={css.statValue}>{stat.value}</span>
                  {stat.delta !== undefined && (
                    <span className={css.statDelta} data-trend={stat.trend}>{stat.delta}</span>
                  )}
                </div>
                {stat.sublabel !== undefined && <span className={css.statLabel}>{stat.sublabel}</span>}
                {stat.progress !== undefined && (
                  <div className={css.progressTrack}>
                    <div className={css.progressFill} style={{ width: `${stat.progress}%` }} />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {spec.chart !== undefined && <StatChartView chart={spec.chart} />}
      </div>
      <ActionButtonsBar actions={spec.actions} labels={labels} onActionPrompt={onActionPrompt} footer />
      {spec.caption !== undefined && <div className={css.cardCaption}>{spec.caption}</div>}
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*  Unified declarative JSON widget dispatcher                                */
/* -------------------------------------------------------------------------- */

type ParsedWidgetSpec =
  | SpatialMapSpec
  | FlowStackSpec
  | EntityCardsSpec
  | InteractiveSelectorSpec
  | CalculatorSpec
  | StatGridSpec
  | CalloutSpec
  | TimelineSpec
  | DataTableSpec
  | AccordionSpec
  | DiffSpec
  | CarouselSpec
  | ActionsSpec
  | GridSpec<ParsedWidgetSpec>

function parseWidgetRecord(parsed: JsonRecord, depth: number): ParsedWidgetSpec | undefined {
  if (depth > MAX_WIDGET_DEPTH + 1) return undefined
  const rawType = (asString(parsed['type']) ?? asString(parsed['kind']) ?? asString(parsed['component']) ?? '').toLowerCase()
  switch (rawType) {
    case 'spatial-map':
    case 'hardware-layout':
      return parseSpatialMap(parsed)
    case 'flow-stack':
    case 'architecture':
      return parseFlowStack(parsed)
    case 'entity-cards':
    case 'recommendations':
    case 'comparison':
      return parseEntityCards(parsed)
    case 'interactive-selector':
    case 'budget-filter':
    case 'tabs':
    case 'decision':
    case 'calculator':
      return parseInteractiveSelector(parsed, rawType, depth)
    case 'stat-grid':
    case 'chart':
    case 'kpi':
    case 'kpi-grid':
    case 'metrics':
      return parseStatGrid(parsed)
    case 'callout':
    case 'admonition':
      return parseCallout(parsed)
    case 'timeline':
    case 'steps':
    case 'roadmap':
      return parseTimeline(parsed)
    case 'data-table':
    case 'comparison-matrix':
    case 'matrix':
    case 'table':
      return parseDataTable(parsed)
    case 'grid':
    case 'bento':
    case 'columns':
      return parseGrid(parsed, depth, parseWidgetRecord)
    case 'accordion':
    case 'details':
      return parseAccordion(parsed)
    case 'diff':
      return parseDiff(parsed)
    case 'carousel':
      return parseCarousel(parsed)
    case 'actions':
    case 'action':
    case 'follow-up':
    case 'followup':
    case 'suggestions':
      return parseActionsWidget(parsed)
    default:
      return undefined
  }
}

function parseWidgetJson(source: string): ParsedWidgetSpec | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    // Incomplete or malformed JSON falls back to skeleton (streaming) or CodeBlock (settled).
    return undefined
  }
  if (!isRecord(parsed)) return undefined
  return parseWidgetRecord(parsed, 0)
}

function renderParsedWidget(
  spec: ParsedWidgetSpec,
  labels: IntelligentUiLabels,
  onActionPrompt: MarkdownActionPromptHandler | undefined,
  depth: number,
): ReactNode {
  if (depth > MAX_WIDGET_DEPTH + 1) {
    return <div className={css.depthNotice} data-depth-limited="true">{labels.nestedLimitNotice}</div>
  }
  switch (spec.kind) {
    case 'spatial-map':
      return <SpatialMapWidget spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    case 'flow-stack':
      return <FlowStackWidget spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    case 'entity-cards':
      return <EntityCardsWidget spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    case 'interactive-selector':
      return <InteractiveSelectorWidget spec={spec} labels={labels} onActionPrompt={onActionPrompt} depth={depth} />
    case 'calculator':
      return <CalculatorWidget spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    case 'stat-grid':
      return <StatGridWidget spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    case 'callout':
      return <CalloutWidget spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    case 'timeline':
      return <TimelineWidget spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    case 'data-table':
      return <DataTableWidget spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    case 'accordion':
      return <AccordionWidget spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    case 'diff':
      return <DiffWidget spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    case 'carousel':
      return <CarouselWidget spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    case 'actions':
      return <ActionsWidget spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
    case 'grid':
      return (
        <GridWidget
          spec={spec}
          labels={labels}
          onActionPrompt={onActionPrompt}
          renderChild={child => renderParsedWidget(child, labels, onActionPrompt, depth + 1)}
        />
      )
  }
}

/** Props of {@link IntelligentWidgetBlock}. */
export interface IntelligentWidgetBlockProps {
  /** Raw JSON source inside a `ui` / `widget` / `json-render` / `a2ui` fence. */
  readonly code: string
  /** True while the surrounding Markdown response is actively streaming. */
  readonly streaming: boolean
  /** True when the trailing fence has not yet received its closing delimiter. */
  readonly unclosed: boolean
  /** Localized Intelligent UI chrome labels. */
  readonly labels: IntelligentUiLabels
  /** Copy button idle label for code-block fallback. */
  readonly copyLabel: string
  /** Copy button post-copy confirmation label. */
  readonly copiedLabel: string
  /** Optional shared code toolbar labels. */
  readonly toolbarLabels?: CodeToolbarLabels | undefined
  /** Optional interactive follow-up action handler; falls back to MarkdownDelegate or clipboard copy. */
  readonly onActionPrompt?: MarkdownActionPromptHandler | undefined
}

/**
 * Render a declarative JSON UI widget fence (`ui`, `widget`, `json-render`,
 * `a2ui`), displaying a progressive skeleton while streaming and falling back
 * to a formatted JSON code block if settled input is not a recognized widget.
 * @param props - Fence source, streaming status, localized chrome labels, and optional action handler.
 * @returns Rendered widget, streaming skeleton, or JSON CodeBlock fallback.
 */
export function IntelligentWidgetBlock({
  code, streaming, unclosed, labels, copyLabel, copiedLabel, toolbarLabels, onActionPrompt,
}: IntelligentWidgetBlockProps) {
  const spec = useMemo(() => (unclosed ? undefined : parseWidgetJson(code)), [code, unclosed])

  if (spec === undefined) {
    if (streaming) {
      return (
        <div className={css.skeletonCard} role="status" aria-busy="true" data-intelligent-skeleton="true">
          <div className={css.skeletonHead}>
            <span className={css.skeletonPulseDot} />
            <span>{labels.streamingCard}</span>
          </div>
          <div className={css.skeletonBars}>
            <div className={css.skeletonBar} />
            <div className={`${css.skeletonBar} ${css.skeletonBarShort}`} />
          </div>
          <div className={css.skeletonHint}>{labels.streamingHint}</div>
        </div>
      )
    }
    return (
      <CodeBlock
        code={`${code}\n`}
        lang="json"
        streaming={false}
        copyLabel={copyLabel}
        copiedLabel={copiedLabel}
        toolbarLabels={toolbarLabels}
      />
    )
  }

  return renderParsedWidget(spec, labels, onActionPrompt, 0)
}

/* -------------------------------------------------------------------------- */
/*  SVG sanitizer and Mermaid / SVG / hardened HTML artifact preview          */
/* -------------------------------------------------------------------------- */

const DISALLOWED_SVG_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'link',
  'meta',
  'base',
  'audio',
  'video',
])

/**
 * Sanitize untrusted SVG markup via DOMParser, stripping executable tags,
 * inline event handlers, and unsafe URI protocols.
 * @param source - Raw SVG markup string.
 * @returns Sanitized serialized `<svg>` markup, or undefined if invalid.
 */
export function sanitizeSvgMarkup(source: string): string | undefined {
  if (typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') return undefined
  const trimmed = source.trim()
  if (!trimmed.toLowerCase().includes('<svg')) return undefined
  try {
    const parser = new DOMParser()
    const doc = parser.parseFromString(trimmed, 'image/svg+xml')
    if (doc.querySelector('parsererror') !== null) return undefined
    const root = doc.documentElement
    if (root.tagName.toLowerCase() !== 'svg') return undefined

    const cleanElement = (el: Element): void => {
      for (const child of [...el.children]) {
        if (DISALLOWED_SVG_TAGS.has(child.tagName.toLowerCase())) {
          child.remove()
        } else {
          cleanElement(child)
        }
      }
      for (const attr of [...el.attributes]) {
        const lowerName = attr.name.toLowerCase()
        const lowerVal = attr.value.trim().toLowerCase()
        if (lowerName.startsWith('on')) {
          el.removeAttribute(attr.name)
          continue
        }
        if (
          (lowerName === 'href' || lowerName === 'xlink:href' || lowerName === 'src' || lowerName === 'action')
          && (/^(?:javascript|vbscript|data\s*:\s*text\/html)/i.test(lowerVal))
        ) {
          el.removeAttribute(attr.name)
          continue
        }
        if (lowerName === 'style' && /(?:javascript:|expression\s*\(|@import)/i.test(lowerVal)) {
          el.removeAttribute(attr.name)
        }
      }
    }

    cleanElement(root)
    return new XMLSerializer().serializeToString(root)
  } catch {
    // Malformed XML falls back to source code view.
    return undefined
  }
}

const MERMAID_ZOOM_MIN = 50
const MERMAID_ZOOM_MAX = 200
const MERMAID_ZOOM_STEP = 25

/** Props of {@link IntelligentArtifactBlock}. */
export interface IntelligentArtifactBlockProps {
  /** Artifact fence kind: `mermaid`, `svg`, or `html`. */
  readonly kind: 'mermaid' | 'svg' | 'html'
  /** Raw source inside the fence. */
  readonly code: string
  /** True while streaming. */
  readonly streaming: boolean
  /** Localized Intelligent UI chrome labels. */
  readonly labels: IntelligentUiLabels
  /** Copy button idle label. */
  readonly copyLabel: string
  /** Copy button copied label. */
  readonly copiedLabel: string
  /** Optional code toolbar labels for the Code tab. */
  readonly toolbarLabels?: CodeToolbarLabels | undefined
}

/**
 * Render `mermaid`, `svg`, or `html` fenced blocks with Preview / Code toggle,
 * Mermaid zoom controls, CSP-hardened theme-bridged HTML iframe with safe
 * auto-height resizing, Expand/Reset controls, and copy button.
 * @param props - Artifact kind, source text, streaming state, and localized chrome labels.
 * @returns Artifact card element with interactive preview and code tabs.
 */
export function IntelligentArtifactBlock({
  kind, code, streaming, labels, copyLabel, copiedLabel, toolbarLabels,
}: IntelligentArtifactBlockProps) {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const [mode, setMode] = useState<'preview' | 'code'>('preview')
  const [copied, setCopied] = useState(false)
  const [zoom, setZoom] = useState(100)
  const [htmlExpanded, setHtmlExpanded] = useState(false)
  const [htmlResetKey, setHtmlResetKey] = useState(0)
  const [iframeHeight, setIframeHeight] = useState(HTML_PREVIEW_DEFAULT_HEIGHT)
  const [htmlToken] = useState(() => randomUUID())
  const hostRef = useRef<HTMLDivElement | null>(null)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)

  const mermaidDiagram = useMemo(
    () => (kind === 'mermaid' ? renderMermaidSvg(code, `mmd-${reactId}`) : undefined),
    [kind, code, reactId],
  )
  const sanitizedSvg = useMemo(() => (kind === 'svg' ? sanitizeSvgMarkup(code) : undefined), [kind, code])
  const htmlDoc = useMemo(() => {
    if (kind !== 'html') return undefined
    const theme = collectOrsusThemeVars(hostRef.current)
    return buildHardenedHtmlSrcdoc(code, htmlToken, theme)
  }, [kind, code, htmlToken])

  // Safe postMessage auto-height listener for sandboxed HTML previews.
  useEffect(() => {
    if (kind !== 'html' || mode !== 'preview') return
    const onMessage = (event: MessageEvent): void => {
      const clamped = parseHtmlHeightMessage(event, iframeRef.current?.contentWindow ?? null, htmlToken, HTML_PREVIEW_MAX_HEIGHT)
      if (clamped !== undefined) setIframeHeight(clamped)
    }
    window.addEventListener('message', onMessage)
    return () => { window.removeEventListener('message', onMessage) }
  }, [kind, mode, htmlToken])

  // Live theme bridge: forward updated Orsus CSS custom properties into the sandboxed HTML iframe.
  useEffect(() => {
    if (kind !== 'html' || mode !== 'preview' || typeof MutationObserver === 'undefined') return
    const pushTheme = (): void => {
      const targetWindow = iframeRef.current?.contentWindow
      if (targetWindow === null || targetWindow === undefined) return
      const snapshot = collectOrsusThemeVars(hostRef.current)
      targetWindow.postMessage(
        {
          type: HTML_THEME_MESSAGE_TYPE,
          token: htmlToken,
          colorScheme: snapshot.colorScheme,
          vars: snapshot.vars,
        },
        '*',
      )
    }
    const observer = new MutationObserver(pushTheme)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'data-ds-dark-theme', 'style'],
    })
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'data-ds-dark-theme', 'style'],
    })
    return () => { observer.disconnect() }
  }, [kind, mode, htmlToken])

  const previewAvailable = (kind === 'mermaid' && mermaidDiagram !== undefined)
    || (kind === 'svg' && sanitizedSvg !== undefined)
    || (kind === 'html' && htmlDoc !== undefined)

  const effectiveMode = previewAvailable ? mode : 'code'
  const badgeText = kind === 'mermaid' ? labels.diagramBadge : kind === 'svg' ? labels.svgBadge : labels.htmlBadge

  const onCopy = useCallback(() => {
    if (copied) return
    void writeClipboard(code).then((ok) => {
      if (!ok) return
      setCopied(true)
      window.setTimeout(() => { setCopied(false) }, 1000)
    })
  }, [code, copied])

  const onResetHtml = useCallback(() => {
    setIframeHeight(HTML_PREVIEW_DEFAULT_HEIGHT)
    setHtmlExpanded(false)
    setHtmlResetKey(current => current + 1)
  }, [])

  return (
    <section className={css.card} data-intelligent-artifact={kind}>
      <div className={css.cardHeader}>
        <div className={css.cardTitleGroup}>
          <span className={css.cardTitle}>{badgeText}</span>
        </div>
        <div className={css.artifactControls}>
          {kind === 'mermaid' && effectiveMode === 'preview' && previewAvailable && (
            <div className={css.zoomGroup} role="group" data-mermaid-zoom={zoom}>
              <button
                type="button"
                className={css.zoomBtn}
                aria-label={labels.zoomOut}
                disabled={zoom <= MERMAID_ZOOM_MIN}
                onClick={() => { setZoom(z => Math.max(MERMAID_ZOOM_MIN, z - MERMAID_ZOOM_STEP)) }}
              >
                −
              </button>
              <button
                type="button"
                className={css.zoomResetBtn}
                aria-label={labels.zoomReset}
                onClick={() => { setZoom(100) }}
              >
                {`${zoom}%`}
              </button>
              <button
                type="button"
                className={css.zoomBtn}
                aria-label={labels.zoomIn}
                disabled={zoom >= MERMAID_ZOOM_MAX}
                onClick={() => { setZoom(z => Math.min(MERMAID_ZOOM_MAX, z + MERMAID_ZOOM_STEP)) }}
              >
                +
              </button>
            </div>
          )}
          {kind === 'html' && effectiveMode === 'preview' && previewAvailable && (
            <div className={css.htmlActionGroup}>
              <button
                type="button"
                className={css.artifactCopyBtn}
                aria-pressed={htmlExpanded}
                onClick={() => { setHtmlExpanded(cur => !cur) }}
              >
                {htmlExpanded ? labels.htmlCollapse : labels.htmlExpand}
              </button>
              <button
                type="button"
                className={css.artifactCopyBtn}
                onClick={onResetHtml}
              >
                {labels.htmlReset}
              </button>
            </div>
          )}
          <div className={css.segmentedPill} role="group">
            <button
              type="button"
              className={css.segmentedBtn}
              aria-pressed={effectiveMode === 'preview'}
              disabled={!previewAvailable}
              onClick={() => { setMode('preview') }}
            >
              {labels.preview}
            </button>
            <button
              type="button"
              className={css.segmentedBtn}
              aria-pressed={effectiveMode === 'code'}
              onClick={() => { setMode('code') }}
            >
              {labels.code}
            </button>
          </div>
          <button type="button" className={css.artifactCopyBtn} onClick={onCopy}>
            {copied ? copiedLabel : copyLabel}
          </button>
        </div>
      </div>

      {!previewAvailable && !streaming && (
        <div className={css.artifactNotice}>{labels.renderFallback}</div>
      )}

      {effectiveMode === 'preview' ? (
        <div
          ref={hostRef}
          className={css.artifactViewport}
          data-artifact-preview={kind}
          data-expanded={htmlExpanded || undefined}
        >
          {kind === 'mermaid' && mermaidDiagram !== undefined && (
            <div className={css.artifactSvgHost}>
              <div
                className={css.mermaidZoomCanvas}
                style={{
                  width: `${Math.round((mermaidDiagram.width * zoom) / 100)}px`,
                  minWidth: `${Math.round((mermaidDiagram.width * zoom) / 100)}px`,
                }}
              >
                {mermaidDiagram.svg}
              </div>
            </div>
          )}
          {kind === 'svg' && sanitizedSvg !== undefined && (
            <div className={css.artifactSvgHost} dangerouslySetInnerHTML={{ __html: sanitizedSvg }} />
          )}
          {kind === 'html' && htmlDoc !== undefined && (
            <iframe
              key={htmlResetKey}
              ref={iframeRef}
              className={css.artifactIframe}
              data-html-token={htmlToken}
              data-expanded={htmlExpanded || undefined}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              srcDoc={htmlDoc}
              title={labels.htmlSandboxTitle}
              style={{
                height: `${htmlExpanded ? Math.max(iframeHeight, 600) : iframeHeight}px`,
              }}
            />
          )}
        </div>
      ) : (
        <CodeBlock
          code={`${code}\n`}
          lang={kind === 'svg' ? 'xml' : kind}
          streaming={streaming}
          showHeader={false}
          copyLabel={copyLabel}
          copiedLabel={copiedLabel}
          toolbarLabels={toolbarLabels}
        />
      )}
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*  Automatic Research / Paper / Media / Product List Auto-Cards              */
/* -------------------------------------------------------------------------- */

/** Parsed structured entry extracted from a Markdown research/media/product list. */
export interface ResearchListItem {
  /** Entry display title. */
  readonly title: string
  /** Safe HTTP(S) target URL. */
  readonly url: string
  /** Optional author or creator metadata. */
  readonly author?: string | undefined
  /** Optional publish date or timestamp string. */
  readonly published?: string | undefined
  /** Optional price or metric callout. */
  readonly price?: string | undefined
  /** Optional source/venue label. */
  readonly source?: string | undefined
  /** Optional summary paragraph. */
  readonly summary?: string | undefined
  /** Optional topic/category tags. */
  readonly tags: readonly string[]
}

function flattenText(nodes: readonly Md.RootContent[]): string {
  let out = ''
  for (const node of nodes) {
    if (node.type === 'text' || node.type === 'inlineCode') out += node.value
    else if (node.type === 'break') out += '\n'
    else if ('children' in node) out += flattenText(node.children)
  }
  return out
}

function extractLeadLink(para: Md.Paragraph): { title: string; url: string; rest: string } | undefined {
  const first = para.children[0]
  if (first === undefined) return undefined
  let link: Md.Link | undefined
  if (first.type === 'link') {
    link = first
  } else if ((first.type === 'strong' || first.type === 'emphasis') && first.children[0]?.type === 'link') {
    link = first.children[0]
  }
  if (link === undefined) return undefined
  const url = safeHttpUrl(link.url)
  if (url === undefined) return undefined
  const title = flattenText(link.children).trim()
  if (title === '') return undefined
  const rest = flattenText(para.children.slice(1)).trim()
  return { title, url, rest }
}

const META_LINE_KEYS = [
  'published|date|authors?|summary|abstract|source|venue|tags?|category|price|rating|channel|duration|views|stars|license',
  '发布时间|日期|时间|作者|UP主|博主|摘要|简介|概述|总结|来源|平台|标签|分类|价格|售价|参考价|亮点|推荐理由',
].join('|')
const META_LINE_RE = new RegExp(
  `^\\s*(?:[-*•]\\s*)?(?:\\*{1,2}|_{1,2})?(${META_LINE_KEYS})(?:\\*{1,2}|_{1,2})?\\s*[:：]\\s*(.+)$`,
  'i',
)

function parseResearchListItem(item: Md.ListItem): ResearchListItem | undefined {
  const firstBlock = item.children[0]
  if (firstBlock === undefined || firstBlock.type !== 'paragraph') return undefined
  const lead = extractLeadLink(firstBlock)
  if (lead === undefined) return undefined

  const lines: string[] = []
  if (lead.rest !== '') {
    for (const part of lead.rest.split(/\r?\n/)) {
      const cleaned = part.replace(/^[\s—–\-·|]+/, '').trim()
      if (cleaned !== '') lines.push(cleaned)
    }
  }
  for (const block of item.children.slice(1)) {
    if (block.type === 'paragraph') {
      for (const part of flattenText(block.children).split(/\r?\n/)) {
        if (part.trim() !== '') lines.push(part.trim())
      }
    } else if (block.type === 'list') {
      for (const sub of block.children) {
        const txt = flattenText(sub.children).trim()
        if (txt !== '') lines.push(txt)
      }
    }
  }

  let author: string | undefined
  let published: string | undefined
  let price: string | undefined
  let source: string | undefined
  const summaryParts: string[] = []
  const tags: string[] = []
  let metaHits = 0

  for (const line of lines) {
    const match = META_LINE_RE.exec(line)
    if (match?.[1] !== undefined && match[2] !== undefined) {
      metaHits += 1
      const key = match[1].toLowerCase()
      const val = match[2].trim()
      if (/^(?:published|date|发布时间|日期|时间)$/.test(key)) published = val
      else if (/^(?:authors?|作者|up主|博主)$/.test(key)) author = val
      else if (/^(?:price|价格|售价|参考价|rating|stars|duration|views)$/.test(key)) price = val
      else if (/^(?:source|venue|来源|平台|channel)$/.test(key)) source = val
      else if (/^(?:tags?|category|标签|分类)$/.test(key)) {
        for (const t of val.split(/[,，、|/]+/)) {
          const clean = t.trim().replace(/^`|`$/g, '')
          if (clean !== '') tags.push(clean)
        }
      } else {
        summaryParts.push(val)
      }
      continue
    }
    if (price === undefined && /^(?:¥|￥|\$|USD|RMB)\s*\d/.test(line)) {
      metaHits += 1
      price = line
      continue
    }
    if (line !== '') summaryParts.push(line)
  }

  const { brand } = resolveDomainBrand(lead.url)
  const recognizedDomain = brand.tone !== 'generic'
  // Require explicit structured metadata, or a recognized research/media domain with a summary line.
  if (metaHits === 0 && !(recognizedDomain && summaryParts.length > 0)) return undefined

  return {
    title: lead.title,
    url: lead.url,
    author,
    published,
    price,
    source,
    summary: summaryParts.length > 0 ? summaryParts.join(' ') : undefined,
    tags,
  }
}

/**
 * Inspect an mdast list to determine whether it represents a structured list of
 * research papers, media videos, repositories, or products suitable for
 * automatic card upgrading.
 * @param list - Parsed mdast `list` node.
 * @returns Parsed list items when the list qualifies, or undefined to keep standard list rendering.
 */
export function tryParseResearchList(list: Md.List): readonly ResearchListItem[] | undefined {
  if (list.children.length === 0) return undefined
  const parsed: ResearchListItem[] = []
  for (const child of list.children) {
    const item = parseResearchListItem(child)
    if (item !== undefined) parsed.push(item)
  }
  if (parsed.length === 0) return undefined
  const ratio = parsed.length / list.children.length
  if (list.children.length <= 2 ? parsed.length !== list.children.length : ratio < 0.6) {
    return undefined
  }
  return parsed
}

/** Props of {@link ResearchListCards}. */
export interface ResearchListCardsProps {
  /** Parsed research/media/product entries. */
  readonly items: readonly ResearchListItem[]
  /** Localized Intelligent UI chrome labels. */
  readonly labels: IntelligentUiLabels
}

/**
 * Render an automatically detected Markdown research/media/product list as
 * structured, theme-adaptive cards with source badges and citation pills.
 * @param props - Extracted list items and localized chrome labels.
 * @returns Stacked research/media card container.
 */
export function ResearchListCards({ items, labels }: ResearchListCardsProps) {
  return (
    <div className={css.researchList} data-intelligent-research-cards="true">
      {items.map((item, idx) => {
        const { host, brand } = resolveDomainBrand(item.url)
        return (
          <ResearchCardRow key={`${item.url}-${idx}`} item={item} host={host} brandName={item.source ?? brand.name} brandMonogram={brand.monogram} brandTone={brand.tone} ariaPrefix={labels.citationAria} />
        )
      })}
    </div>
  )
}

function ResearchCardRow({
  item, host, brandName, brandMonogram, brandTone, ariaPrefix,
}: {
  readonly item: ResearchListItem
  readonly host: string
  readonly brandName: string
  readonly brandMonogram: string
  readonly brandTone: string
  readonly ariaPrefix: string
}) {
  const onTitleClick = useExternalClick(item.url)
  const metaBits = [item.author, item.published].filter((v): v is string => v !== undefined)
  return (
    <article className={css.researchCard} data-research-card="true">
      <div className={css.researchHead}>
        <span className={css.researchSource}>
          <span className={css.brandBadge} data-tone={brandTone}>{brandMonogram}</span>
          <span>{brandName}</span>
        </span>
        <div className={css.researchMeta}>
          {metaBits.map((bit, i) => (
            <span key={i}>{i > 0 ? `· ${bit}` : bit}</span>
          ))}
          {item.price !== undefined && <span className={css.entityPrice}>{item.price}</span>}
        </div>
      </div>
      <a
        href={item.url}
        target="_blank"
        rel="noopener noreferrer"
        className={css.researchTitle}
        onClick={onTitleClick}
      >
        {item.title}
      </a>
      {item.summary !== undefined && <p className={css.researchSummary}>{item.summary}</p>}
      <div className={css.researchFoot}>
        <div className={css.tagRow}>
          {item.tags.map((tag, i) => <span key={`${tag}-${i}`} className={css.tagChip}>{tag}</span>)}
        </div>
        <InlineCitationPill href={item.url} label={host} ariaPrefix={ariaPrefix} />
      </div>
    </article>
  )
}
