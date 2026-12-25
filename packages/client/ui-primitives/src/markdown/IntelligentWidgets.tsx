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

import {
  ArrowDown, ArrowRight, Bot, Box, Cloud, Cpu, Database, Gamepad2, Globe, Keyboard, Laptop, LayoutGrid, Monitor, Mouse,
  Smartphone, SquareTerminal, Tablet, Touchpad, type LucideIcon,
} from 'lucide-react'
import { ProgressTrack } from '../ds/ProgressTrack.tsx'
import { RankBars } from '../ds/Shares.tsx'
import { Spark } from '../ds/Spark.tsx'
import { StatCard } from '../ds/StatCard.tsx'
import { TrendChart } from '../ds/TrendChart.tsx'
import { useCountUp } from './count-up.ts'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type * as Md from 'mdast'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import { Button } from '../Button.tsx'
import { writeClipboard } from '../clipboard.ts'
import { IconButton } from '../IconButton.tsx'
import { IconCloseOutlineRegular } from '../icons/index.tsx'
import type { CodeToolbarLabels } from '../CodeToolbar.tsx'
import { CodeBlock } from './CodeBlock.tsx'
import { useMarkdownDelegate, type MarkdownActionPromptHandler } from './MarkdownDelegate.tsx'
import { genericTitleBrand, resolveDomainBrand, type DomainBrandInfo, type IntelligentUiLabels } from './locales.ts'
import {
  HTML_PREVIEW_DEFAULT_HEIGHT,
  HTML_PREVIEW_MAX_HEIGHT,
  HTML_THEME_MESSAGE_TYPE,
  buildHardenedHtmlSrcdoc,
  collectOrsusThemeVars,
  themeSvgMarkup,
  parseHtmlHeightMessage,
} from './html-preview.ts'
import { renderMermaidSvg } from './mermaid.tsx'
import {
  AccordionWidget,
  ActionsWidget,
  CalloutWidget,
  CardFooter,
  CardHead,
  CarouselWidget,
  DataTableWidget,
  DiffWidget,
  ExternalArrow,
  GridWidget,
  MAX_WIDGET_DEPTH,
  SafeExternalAnchor,
  TimelineWidget,
  WidgetRemoteImage,
  applyWidgetUrlFilter,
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
  useExternalClick,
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
import { asBoolean, asNumber, asString, asStringArray, isRecord, safeHttpUrl, type JsonRecord } from './widget-values.ts'

function brandForUrl(url: string | undefined, fallbackTitle: string): DomainBrandInfo {
  return url !== undefined ? resolveDomainBrand(url).brand : genericTitleBrand(fallbackTitle)
}

/* -------------------------------------------------------------------------- */
/*  Shared icons & citation pills                                             */
/* -------------------------------------------------------------------------- */

const DEVICE_ICONS: Readonly<Record<string, LucideIcon>> = {
  monitor: Monitor, display: Monitor, screen: Monitor, tablet: Tablet, ipad: Tablet, phone: Smartphone, keyboard: Keyboard,
  mouse: Mouse, trackpad: Touchpad, controller: Gamepad2, gamepad: Gamepad2, node: Cpu, cpu: Cpu, agent: Bot, bot: Bot,
  windows: LayoutGrid, macos: Laptop, apple: Laptop, linux: SquareTerminal, terminal: SquareTerminal, web: Globe, globe: Globe,
  api: Cloud, cloud: Cloud, db: Database, database: Database,
}

function DeviceSilhouette({ kind }: { readonly kind?: string | undefined }) {
  const Glyph = DEVICE_ICONS[(kind ?? '').toLowerCase()] ?? Box
  return <Glyph size={20} className={css.spatialIcon} aria-hidden="true" />
}

interface SourceRef {
  readonly label: string
  readonly url?: string | undefined
  readonly count?: number | undefined
}

function parseSources(value: unknown): SourceRef[] {
  if (!Array.isArray(value)) return []
  const out: SourceRef[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const url = safeHttpUrl(asString(entry['url']) ?? asString(entry['href']))
    const verifiedHost = url !== undefined ? resolveDomainBrand(url).host : undefined
    const label = asString(entry['label']) ?? asString(entry['name']) ?? verifiedHost ?? asString(entry['domain'])
    if (label === undefined) continue
    const count = asNumber(entry['count']) ?? asNumber(entry['extra'])
    out.push({ label, url, count })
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
  const { filterUrl } = useMarkdownDelegate()
  const safe = applyWidgetUrlFilter(safeHttpUrl(href), filterUrl)
  const onClick = useExternalClick(safe)
  const { host, brand } = safe !== undefined
    ? resolveDomainBrand(safe)
    : { host: '', brand: genericTitleBrand(label) }
  const text = label !== undefined && label.trim() !== '' ? label.trim() : (host || brand.name)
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
        const brand = genericTitleBrand(src.label)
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
              <IconButton
                icon={IconCloseOutlineRegular}
                size="xs"
                label={labels.closeDetail}
                onClick={() => { setSelectedId(undefined) }}
              />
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
      <CardFooter spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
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
      <CardHead title={spec.title} subtitle={spec.subtitle} />
      <div className={css.cardBody}>
        <div className={css.flowStack} data-direction={spec.direction}>
          {spec.layers.map((layer, idx) => (
            <div key={layer.id} style={{ display: 'contents' }}>
              {idx > 0 && (
                <div className={css.flowConnector} aria-hidden="true">
                  {horizontal ? <ArrowRight size={20} /> : <ArrowDown size={20} />}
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
      <CardFooter spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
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
      <CardHead title={spec.title} subtitle={spec.subtitle} />
      <div className={css.cardBody}>
        <div className={css.entityGrid} data-cols={spec.columns}>
          {spec.items.map((item) => {
            const brand = brandForUrl(item.url, item.title)
            return (
              <article key={item.id} className={css.entityCard} data-highlight={item.highlight || undefined}>
                <div className={css.entityTop}>
                  {item.image !== undefined ? (
                    <WidgetRemoteImage className={css.entityThumb} src={item.image} alt={item.title} />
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
      <CardFooter spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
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
  const brand = res !== undefined ? brandForUrl(res.url, res.title) : undefined

  return (
    <section className={css.card} data-intelligent-widget="interactive-selector">
      <CardHead title={spec.title} subtitle={spec.subtitle} />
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
                const itemBrand = brandForUrl(item.url, item.title)
                return (
                  <article key={item.id} className={css.entityCard} data-highlight={item.highlight || undefined}>
                    <div className={css.entityTop}>
                      {item.image !== undefined ? (
                        <WidgetRemoteImage className={css.entityThumb} src={item.image} alt={item.title} />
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
      <CardFooter spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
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
      <CardHead title={spec.title} subtitle={spec.subtitle} />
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
      <CardFooter spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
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

const MAX_CHART_SERIES_POINTS = 200

function parseChartPoint(entry: unknown): ChartPointSpec | undefined {
  if (!isRecord(entry)) return undefined
  const label = asString(entry['label']) ?? asString(entry['name']) ?? asString(entry['x'])
  const value = asNumber(entry['value']) ?? asNumber(entry['y'])
  if (label === undefined || value === undefined) return undefined
  const toneRaw = asString(entry['tone'])?.toLowerCase()
  const tone = toneRaw === 'success' || toneRaw === 'warn' || toneRaw === 'danger' || toneRaw === 'neutral'
    ? toneRaw
    : 'accent'
  return {
    label,
    value,
    displayValue: asString(entry['displayValue']),
    tone,
  }
}

function parseChartSeries(rawSeries: unknown): ChartPointSpec[] {
  if (!Array.isArray(rawSeries) || rawSeries.length === 0) return []
  const out: ChartPointSpec[] = []
  if (rawSeries.length <= MAX_CHART_SERIES_POINTS) {
    for (const entry of rawSeries) {
      const pt = parseChartPoint(entry)
      if (pt !== undefined) out.push(pt)
    }
    return out
  }
  const stride = (rawSeries.length - 1) / (MAX_CHART_SERIES_POINTS - 1)
  let lastIndex = -1
  for (let slot = 0; slot < MAX_CHART_SERIES_POINTS; slot += 1) {
    const idx = Math.max(lastIndex + 1, Math.min(rawSeries.length - 1, Math.round(slot * stride)))
    lastIndex = idx
    const pt = parseChartPoint(rawSeries[idx])
    if (pt !== undefined) out.push(pt)
  }
  if (out.length > 0) return out
  const fallbackCap = Math.min(rawSeries.length, MAX_CHART_SERIES_POINTS * 4)
  for (let idx = 0; idx < fallbackCap; idx += 1) {
    const pt = parseChartPoint(rawSeries[idx])
    if (pt !== undefined) {
      out.push(pt)
      if (out.length >= MAX_CHART_SERIES_POINTS) break
    }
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

/** A written value with its unit after the number; a percent or degree sign stays on the number. */
function withUnit(value: number, unit: string | undefined): string {
  const written = value.toLocaleString('en-US')
  if (unit === undefined) return written
  return /^[%°]/.test(unit) ? `${written}${unit}` : `${written} ${unit}`
}

function progressTone(tone: ChartPointSpec['tone']): 'data' | 'success' | 'warning' | 'danger' {
  return tone === 'success' || tone === 'danger' ? tone : tone === 'warn' ? 'warning' : 'data'
}

/** The smallest round number at or above a value. */
function ceiling(value: number): number {
  if (value <= 0) return 1
  const unit = 10 ** Math.floor(Math.log10(value))
  return ([1, 1.5, 2, 3, 4, 5, 6, 8, 10].find(step => step * unit >= value) ?? 10) * unit
}

/** Most columns that are still read as named rows. */
const NAMED_ROWS = 12

function StatChartView({ chart, title }: { readonly chart: ChartSpec; readonly title: string }) {
  const shown = chart.series.map(pt => ({ ...pt, written: pt.displayValue ?? withUnit(pt.value, chart.unit) }))
  const summary = `${title} ${shown.map(pt => `${pt.label} ${pt.written}`).join(', ')}`.trim()
  const first = shown[0]?.label
  const last = shown.at(-1)?.label
  if (chart.kind === 'progress' || (chart.kind === 'horizontal-bar' && chart.max !== undefined && chart.max > 0)) {
    const max = chart.max !== undefined && chart.max > 0 ? chart.max : Math.max(1, ...shown.map(pt => pt.value))
    return (
      <div className={css.hbarList}>
        {shown.map((pt, i) => (
          <div key={`${pt.label}-${i}`} className={css.hbarRow}>
            <span className={css.hbarLabel} title={pt.label}>{pt.label}</span>
            <ProgressTrack value={pt.value / max} tone={progressTone(pt.tone)} label={pt.label} valueText={pt.written} />
            <span className={css.hbarValue}>{pt.written}</span>
          </div>
        ))}
      </div>
    )
  }
  if (chart.kind === 'line' && shown.length > 1) {
    const low = Math.min(0, ...shown.map(pt => pt.value))
    const top = low + ceiling(Math.max(chart.max ?? 0, ...shown.map(pt => pt.value)) - low)
    const across = (i: number) => i / (shown.length - 1)
    return (
      <div className={css.chartWrap}>
        <TrendChart
          height={140}
          label={summary}
          points={shown.map((pt, i) => ({ x: across(i), y: (pt.value - low) / (top - low), text: `${pt.label}: ${pt.written}` }))}
          scale={[0, 0.5, 1].map(at => ({ at, label: withUnit(low + (top - low) * at, chart.unit) }))}
          ticks={[...new Set([0, Math.floor((shown.length - 1) / 2), shown.length - 1])]
            .map(i => ({ at: across(i), label: shown[i]?.label ?? '' }))}
        />
      </div>
    )
  }
  if (chart.kind === 'bar' && shown.length > NAMED_ROWS) {
    return (
      <div className={css.chartWrap}>
        <Spark height={120} label={summary} from={first} to={last}
          points={shown.map(pt => ({ value: pt.value, text: `${pt.label}: ${pt.written}` }))} />
      </div>
    )
  }
  return <RankBars label={summary} rows={shown.map((pt, i) => ({ id: `${i}`, name: pt.label, value: pt.value, text: pt.written }))} />
}

/** A figure written as "1,782 calls": the words after the number are its unit. */
const FIGURE_UNIT = /^([^\d\s]*\d[\d.,]*%?[KMBkmb]?)\s+(\S.*)$/

function StatTileView({ stat }: { readonly stat: StatItemSpec }) {
  const value = useCountUp(stat.value)
  const unit = FIGURE_UNIT.exec(value)
  const trend = stat.trend === 'up' || stat.trend === 'down' ? stat.trend : 'flat'
  return (
    <StatCard
      label={stat.label}
      parts={[unit === null ? { value } : { value: unit[1] ?? value, unit: unit[2] }]}
      change={stat.delta === undefined ? undefined : {
        trend, text: stat.delta, label: stat.delta,
        sentiment: trend === 'up' ? 'positive' : trend === 'down' ? 'negative' : 'neutral',
      }}
      note={stat.sublabel}
    >
      {stat.progress === undefined ? undefined
        : <ProgressTrack value={stat.progress / 100} label={stat.label} valueText={`${stat.progress}%`} />}
    </StatCard>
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
      <CardHead title={spec.title} subtitle={spec.subtitle} />
      <div className={css.cardBody}>
        {spec.stats.length > 0 && (
          <div className={css.statGrid}>
            {spec.stats.map((stat, idx) => <StatTileView key={`${stat.label}-${idx}`} stat={stat} />)}
          </div>
        )}
        {spec.chart !== undefined && <StatChartView chart={spec.chart} title={spec.title ?? ''} />}
      </div>
      <CardFooter spec={spec} labels={labels} onActionPrompt={onActionPrompt} />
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
  'image',
  'feimage',
  'set',
  'animate',
  'animatemotion',
  'animatetransform',
  'animatecolor',
  'mpath',
  'discard',
  'handler',
  'listener',
])

const SVG_FRAGMENT_REF_RE = /^#[A-Za-z0-9_.:-]+$/
const SVG_URL_FUNC_RE = /url\s*\(\s*(['"]?)([^)'"]*)\1\s*\)/gi

function hasDisallowedSvgUrlFunction(value: string): boolean {
  const compact = value.replace(/[\u0000-\u0020]+/g, '')
  if (!/url\(/i.test(compact)) return false
  SVG_URL_FUNC_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = SVG_URL_FUNC_RE.exec(value)) !== null) {
    const target = (match[2] ?? '').trim()
    if (!SVG_FRAGMENT_REF_RE.test(target)) return true
  }
  return false
}

/** Style rules that stay inside the drawing: no import, no outside address, and no escape that could hide one. */
function isLocalStyleSheet(rules: string): boolean {
  return !rules.includes('\\') && !/@import|javascript:|expression\s*\(/i.test(rules.replace(/\/\*[\s\S]*?\*\//g, ''))
    && !hasDisallowedSvgUrlFunction(rules)
}

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'

/**
 * Sanitize untrusted SVG markup via DOMParser, stripping executable, SMIL
 * animation, and external-image tags, style sheets that import or address
 * outside resources, inline event handlers, and non-HTTP(S)/non-fragment URIs.
 * Kept style rules would apply to a whole document, so display the result only as an image.
 * @param source - Raw SVG markup string; a root without a namespace gets the SVG one.
 * @returns Sanitized serialized `<svg>` markup, or undefined if invalid.
 */
export function sanitizeSvgMarkup(source: string): string | undefined {
  if (typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') return undefined
  const trimmed = source.trim()
  if (!trimmed.toLowerCase().includes('<svg')) return undefined
  try {
    const parser = new DOMParser()
    let doc = parser.parseFromString(trimmed, 'image/svg+xml')
    if (doc.querySelector('parsererror') !== null) return undefined
    // Answers often leave the namespace out; a standalone SVG image without it does not load.
    if (doc.documentElement.namespaceURI === null) {
      doc = parser.parseFromString(trimmed.replace(/<svg\b/i, `<svg xmlns="${SVG_NAMESPACE}"`), 'image/svg+xml')
    }
    const root = doc.documentElement
    if (root.namespaceURI !== SVG_NAMESPACE) return undefined
    if (root.tagName.toLowerCase() !== 'svg') return undefined

    const cleanElement = (el: Element): void => {
      for (const child of [...el.children]) {
        const childTag = child.tagName.toLowerCase()
        if (DISALLOWED_SVG_TAGS.has(childTag) || childTag === 'style' && !isLocalStyleSheet(child.textContent)) {
          child.remove()
        } else {
          cleanElement(child)
        }
      }
      const tag = el.tagName.toLowerCase()
      for (const attr of [...el.attributes]) {
        const lowerName = attr.name.toLowerCase()
        const rawVal = attr.value.trim()
        const compactLower = rawVal.replace(/[\u0000-\u0020]+/g, '').toLowerCase()
        if (lowerName.startsWith('on')) {
          el.removeAttribute(attr.name)
          continue
        }
        if (lowerName === 'src' || lowerName === 'action' || lowerName === 'formaction') {
          el.removeAttribute(attr.name)
          continue
        }
        if (lowerName === 'href' || lowerName === 'xlink:href') {
          if (SVG_FRAGMENT_REF_RE.test(rawVal)) continue
          if (tag === 'a') {
            const safeUrl = safeHttpUrl(rawVal)
            if (safeUrl !== undefined) {
              el.setAttribute(attr.name, safeUrl)
              continue
            }
          }
          el.removeAttribute(attr.name)
          continue
        }
        if (
          compactLower.includes('javascript:')
          || compactLower.includes('vbscript:')
          || compactLower.includes('data:text/html')
          || compactLower.includes('expression(')
          || compactLower.includes('@import')
          || hasDisallowedSvgUrlFunction(rawVal)
        ) {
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
  const [svgTheme, setSvgTheme] = useState(() => collectOrsusThemeVars(null))
  const svgAddress = useMemo(
    () => sanitizedSvg === undefined ? undefined
      : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(themeSvgMarkup(sanitizedSvg, svgTheme))}`,
    [sanitizedSvg, svgTheme],
  )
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

  // Live theme bridge: forward updated Orsus CSS custom properties into the sandboxed HTML iframe or the drawing.
  useEffect(() => {
    if (kind === 'mermaid' || mode !== 'preview' || typeof MutationObserver === 'undefined') return
    const pushTheme = (): void => {
      if (kind === 'svg') { setSvgTheme(collectOrsusThemeVars(hostRef.current)); return }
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
              <Button
                size="xs"
                aria-label={labels.zoomOut}
                disabled={zoom <= MERMAID_ZOOM_MIN}
                onClick={() => { setZoom(z => Math.max(MERMAID_ZOOM_MIN, z - MERMAID_ZOOM_STEP)) }}
              >
                −
              </Button>
              <Button
                size="xs"
                className={css.zoomResetBtn}
                aria-label={labels.zoomReset}
                onClick={() => { setZoom(100) }}
              >
                {`${zoom}%`}
              </Button>
              <Button
                size="xs"
                aria-label={labels.zoomIn}
                disabled={zoom >= MERMAID_ZOOM_MAX}
                onClick={() => { setZoom(z => Math.min(MERMAID_ZOOM_MAX, z + MERMAID_ZOOM_STEP)) }}
              >
                +
              </Button>
            </div>
          )}
          {kind === 'html' && effectiveMode === 'preview' && previewAvailable && (
            <div className={css.htmlActionGroup}>
              <Button size="xs" aria-pressed={htmlExpanded} onClick={() => { setHtmlExpanded(cur => !cur) }}>
                {htmlExpanded ? labels.htmlCollapse : labels.htmlExpand}
              </Button>
              <Button size="xs" onClick={onResetHtml}>
                {labels.htmlReset}
              </Button>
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
          <Button size="xs" variant="secondary" onClick={onCopy}>
            {copied ? copiedLabel : copyLabel}
          </Button>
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
          {kind === 'svg' && svgAddress !== undefined && (
            <div className={css.artifactSvgHost}>
              <img
                className={css.artifactSvgImage}
                src={svgAddress}
                alt={labels.svgBadge}
              />
            </div>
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

/** Whether {@link flattenText} keeps everything the node says; further links, code blocks, tables, and pictures would be lost. */
function isPlainText(node: Md.RootContent): boolean {
  switch (node.type) {
    case 'text':
    case 'inlineCode':
    case 'break':
      return true
    case 'paragraph':
    case 'list':
    case 'listItem':
    case 'strong':
    case 'emphasis':
    case 'delete':
      return node.children.every(isPlainText)
    default:
      return false
  }
}

function parseResearchListItem(item: Md.ListItem): ResearchListItem | undefined {
  const firstBlock = item.children[0]
  if (firstBlock === undefined || firstBlock.type !== 'paragraph') return undefined
  // Behind its leading link a card shows text lines only.
  if (![...firstBlock.children.slice(1), ...item.children.slice(1)].every(isPlainText)) return undefined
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
 * automatic card upgrading. Cards replace the list, so every item must fit one.
 * @param list - Parsed mdast `list` node.
 * @returns One parsed entry per list item, or undefined to keep standard list rendering.
 */
export function tryParseResearchList(list: Md.List): readonly ResearchListItem[] | undefined {
  if (list.children.length === 0) return undefined
  const parsed: ResearchListItem[] = []
  for (const child of list.children) {
    const item = parseResearchListItem(child)
    if (item === undefined) return undefined
    parsed.push(item)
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
  const { filterUrl } = useMarkdownDelegate()
  const allowedUrl = applyWidgetUrlFilter(item.url, filterUrl)
  const onTitleClick = useExternalClick(allowedUrl)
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
      {allowedUrl !== undefined ? (
        <a
          href={allowedUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={css.researchTitle}
          onClick={onTitleClick}
        >
          {item.title}
        </a>
      ) : (
        <span className={css.researchTitle}>{item.title}</span>
      )}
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
