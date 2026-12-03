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

import { useCallback, useMemo, useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import type * as Md from 'mdast'
import { writeClipboard } from '../clipboard.ts'
import type { CodeToolbarLabels } from '../CodeToolbar.tsx'
import { CodeBlock } from './CodeBlock.tsx'
import { useMarkdownDelegate } from './MarkdownDelegate.tsx'
import { resolveDomainBrand, type IntelligentUiLabels } from './locales.ts'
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
    const entry = rawItems[i]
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
      const z = raw['zones'][i]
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
  }
}

function SpatialMapWidget({ spec, labels }: { readonly spec: SpatialMapSpec; readonly labels: IntelligentUiLabels }) {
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
    const entry = rawLayers[i]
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
  }
}

function FlowStackWidget({ spec }: { readonly spec: FlowStackSpec }) {
  const horizontal = spec.direction === 'horizontal'
  return (
    <section className={css.card} data-intelligent-widget="flow-stack">
      {(spec.title !== undefined || spec.subtitle !== undefined) && (
        <div className={css.cardHeader}>
          <div className={css.cardTitleGroup}>
            {spec.title !== undefined && <h4 className={css.cardTitle}>{spec.title}</h4>}
            {spec.subtitle !== undefined && <p className={css.cardSubtitle}>{spec.subtitle}</p>}
          </div>
        </div>
      )}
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
    const entry = rawItems[i]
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
  }
}

function EntityCardsWidget({ spec, labels }: { readonly spec: EntityCardsSpec; readonly labels: IntelligentUiLabels }) {
  return (
    <section className={css.card} data-intelligent-widget="entity-cards">
      {(spec.title !== undefined || spec.subtitle !== undefined) && (
        <div className={css.cardHeader}>
          <div className={css.cardTitleGroup}>
            {spec.title !== undefined && <h4 className={css.cardTitle}>{spec.title}</h4>}
            {spec.subtitle !== undefined && <p className={css.cardSubtitle}>{spec.subtitle}</p>}
          </div>
        </div>
      )}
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
                {item.summary !== undefined && <p className={css.entitySummary}>{item.summary}</p>}
                {item.bullets.length > 0 && (
                  <ul className={css.entityBullets}>
                    {item.bullets.map((b, idx) => <li key={idx}>{b}</li>)}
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
                        label={item.linkLabel ?? brand.name ?? labels.openSource}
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
  readonly result: EntityCardSpec
}

interface InteractiveSelectorSpec {
  readonly kind: 'interactive-selector'
  readonly title?: string | undefined
  readonly subtitle?: string | undefined
  readonly caption?: string | undefined
  readonly variant: 'radio' | 'segmented'
  readonly defaultSelectedId: string
  readonly options: readonly SelectorOptionSpec[]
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
}

function parseInteractiveSelector(raw: JsonRecord, rawType: string): InteractiveSelectorSpec | CalculatorSpec | undefined {
  if (rawType === 'calculator' || Array.isArray(raw['sliders'])) {
    const rawSliders = Array.isArray(raw['sliders']) ? raw['sliders'] : []
    const sliders: CalculatorSliderSpec[] = []
    for (let i = 0; i < rawSliders.length; i += 1) {
      const s = rawSliders[i]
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
    const entry = rawOptions[i]
    if (!isRecord(entry)) continue
    const label = asString(entry['label']) ?? asString(entry['title'])
    if (label === undefined) continue
    const resultObj = isRecord(entry['result']) ? entry['result'] : entry
    const result = parseEntityItem(resultObj, i)
    if (result === undefined) continue
    options.push({
      id: asString(entry['id']) ?? `opt-${i}`,
      label,
      description: asString(entry['description']),
      badge: asString(entry['badge']),
      recommended: asBoolean(entry['recommended']) ?? false,
      result,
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
  }
}

function InteractiveSelectorWidget({ spec, labels }: { readonly spec: InteractiveSelectorSpec; readonly labels: IntelligentUiLabels }) {
  const [selectedId, setSelectedId] = useState(spec.defaultSelectedId)
  const active = spec.options.find(opt => opt.id === selectedId) ?? spec.options[0]
  if (active === undefined) return null
  const res = active.result
  const { brand } = resolveDomainBrand(res.domain ?? res.url ?? res.title)

  return (
    <section className={css.card} data-intelligent-widget="interactive-selector">
      {(spec.title !== undefined || spec.subtitle !== undefined) && (
        <div className={css.cardHeader}>
          <div className={css.cardTitleGroup}>
            {spec.title !== undefined && <h4 className={css.cardTitle}>{spec.title}</h4>}
            {spec.subtitle !== undefined && <p className={css.cardSubtitle}>{spec.subtitle}</p>}
          </div>
        </div>
      )}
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
          <div className={css.entityTitleRow}>
            <span className={css.entityTitle}>{res.title}</span>
            {res.price !== undefined && <span className={css.entityPrice}>{res.price}</span>}
          </div>
          {res.subtitle !== undefined && <div className={css.entitySubtitle}>{res.subtitle}</div>}
          {res.summary !== undefined && <p className={css.entitySummary}>{res.summary}</p>}
          {res.bullets.length > 0 && (
            <ul className={css.entityBullets}>
              {res.bullets.map((line, i) => <li key={i}>{line}</li>)}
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
              {res.url !== undefined && (
                <SafeExternalAnchor
                  href={res.url}
                  label={res.linkLabel ?? brand.name ?? labels.openSource}
                  className={css.externalLink}
                />
              )}
            </div>
          )}
        </div>
      </div>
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

function CalculatorWidget({ spec, labels }: { readonly spec: CalculatorSpec; readonly labels: IntelligentUiLabels }) {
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
      {(spec.title !== undefined || spec.subtitle !== undefined) && (
        <div className={css.cardHeader}>
          <div className={css.cardTitleGroup}>
            {spec.title !== undefined && <h4 className={css.cardTitle}>{spec.title}</h4>}
            {spec.subtitle !== undefined && <p className={css.cardSubtitle}>{spec.subtitle}</p>}
          </div>
        </div>
      )}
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

function StatGridWidget({ spec }: { readonly spec: StatGridSpec }) {
  return (
    <section className={css.card} data-intelligent-widget="stat-grid">
      {(spec.title !== undefined || spec.subtitle !== undefined) && (
        <div className={css.cardHeader}>
          <div className={css.cardTitleGroup}>
            {spec.title !== undefined && <h4 className={css.cardTitle}>{spec.title}</h4>}
            {spec.subtitle !== undefined && <p className={css.cardSubtitle}>{spec.subtitle}</p>}
          </div>
        </div>
      )}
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

function parseWidgetJson(source: string): ParsedWidgetSpec | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    // Incomplete or malformed JSON falls back to skeleton (streaming) or CodeBlock (settled).
    return undefined
  }
  if (!isRecord(parsed)) return undefined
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
      return parseInteractiveSelector(parsed, rawType)
    case 'stat-grid':
    case 'chart':
      return parseStatGrid(parsed)
    default:
      return undefined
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
}

/**
 * Render a declarative JSON UI widget fence (`ui`, `widget`, `json-render`,
 * `a2ui`), displaying a progressive skeleton while streaming and falling back
 * to a formatted JSON code block if settled input is not a recognized widget.
 * @param props - Fence source, streaming status, and localized chrome labels.
 * @returns Rendered widget, streaming skeleton, or JSON CodeBlock fallback.
 */
export function IntelligentWidgetBlock({
  code, streaming, unclosed, labels, copyLabel, copiedLabel, toolbarLabels,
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

  switch (spec.kind) {
    case 'spatial-map':
      return <SpatialMapWidget spec={spec} labels={labels} />
    case 'flow-stack':
      return <FlowStackWidget spec={spec} />
    case 'entity-cards':
      return <EntityCardsWidget spec={spec} labels={labels} />
    case 'interactive-selector':
      return <InteractiveSelectorWidget spec={spec} labels={labels} />
    case 'calculator':
      return <CalculatorWidget spec={spec} labels={labels} />
    case 'stat-grid':
      return <StatGridWidget spec={spec} />
  }
}

/* -------------------------------------------------------------------------- */
/*  Mermaid native SVG renderer, SVG sanitizer, and HTML sandboxed preview    */
/* -------------------------------------------------------------------------- */

interface MermaidFlowNode {
  readonly id: string
  readonly label: string
  readonly shape: 'rect' | 'round' | 'pill' | 'diamond' | 'circle'
}

interface MermaidFlowEdge {
  readonly from: string
  readonly to: string
  readonly label?: string | undefined
  readonly dashed: boolean
}

function parseMermaidNodeToken(rawToken: string): { id: string; label: string; shape: MermaidFlowNode['shape'] } | undefined {
  const token = rawToken.trim()
  if (token === '') return undefined
  const patterns: ReadonlyArray<readonly [RegExp, MermaidFlowNode['shape']]> = [
    [/^([A-Za-z0-9_.-]+)\(\(\s*([^)]+?)\s*\)\)$/, 'circle'],
    [/^([A-Za-z0-9_.-]+)\(\[\s*([^\]]+?)\s*\]\)$/, 'pill'],
    [/^([A-Za-z0-9_.-]+)\[\(\s*([^)]+?)\s*\)\]$/, 'pill'],
    [/^([A-Za-z0-9_.-]+)\{\s*([^}]+?)\s*\}$/, 'diamond'],
    [/^([A-Za-z0-9_.-]+)\(\s*([^)]+?)\s*\)$/, 'round'],
    [/^([A-Za-z0-9_.-]+)\[\s*([^\]]+?)\s*\]$/, 'rect'],
    [/^([A-Za-z0-9_.-]+)$/, 'rect'],
  ]
  for (const [re, shape] of patterns) {
    const m = re.exec(token)
    const id = m?.[1]
    if (id !== undefined) {
      const label = (m?.[2] ?? id).replace(/^["']|["']$/g, '').trim()
      return { id, label, shape }
    }
  }
  return undefined
}

function renderMermaidFlowSvg(source: string): ReactNode | undefined {
  const lines = source.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '' && !l.startsWith('%%'))
  const header = lines[0] ?? ''
  const dirMatch = /^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/i.exec(header)
  const rawDir = dirMatch?.[1]
  if (rawDir === undefined) return undefined
  const dir = rawDir.toUpperCase()
  const horizontal = dir === 'LR' || dir === 'RL'

  const nodes = new Map<string, MermaidFlowNode>()
  const edges: MermaidFlowEdge[] = []
  const ensureNode = (raw: string): string | undefined => {
    const parsed = parseMermaidNodeToken(raw)
    if (parsed === undefined) return undefined
    const existing = nodes.get(parsed.id)
    if (existing === undefined || (existing.label === existing.id && parsed.label !== parsed.id)) {
      nodes.set(parsed.id, parsed)
    }
    return parsed.id
  }

  for (const line of lines.slice(1)) {
    if (/^(?:subgraph|end|classDef|class|style|linkStyle|click)\b/i.test(line)) continue
    // Match `A -->|label| B`, `A -.-> B`, `A ==> B`, `A -- label --> B`, `A --> B`
    const edgeMatch = /^(.+?)\s*(?:(-->|==>|-\.->|---)\s*(?:\|([^|]+)\|)?|--\s+([^->]+?)\s+(-->|-\.->))\s*(.+)$/.exec(line)
    if (edgeMatch !== null) {
      const [, rawFrom, op1, label1, label2, op2, rawTo] = edgeMatch
      if (rawFrom !== undefined && rawTo !== undefined) {
        const fromId = ensureNode(rawFrom)
        const toId = ensureNode(rawTo)
        if (fromId !== undefined && toId !== undefined) {
          const op = op1 ?? op2 ?? '-->'
          const label = (label1 ?? label2)?.trim()
          edges.push({ from: fromId, to: toId, label, dashed: op.includes('.') })
        }
      }
      continue
    }
    ensureNode(line)
  }

  if (nodes.size === 0) return undefined

  // Topological BFS layering.
  const order = [...nodes.keys()]
  const incoming = new Map<string, number>()
  const outgoing = new Map<string, string[]>()
  for (const id of order) {
    incoming.set(id, 0)
    outgoing.set(id, [])
  }
  for (const edge of edges) {
    outgoing.get(edge.from)?.push(edge.to)
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1)
  }
  const layerOf = new Map<string, number>()
  const queue: string[] = order.filter(id => (incoming.get(id) ?? 0) === 0)
  if (queue.length === 0 && order[0] !== undefined) queue.push(order[0])
  for (const id of queue) layerOf.set(id, 0)
  while (queue.length > 0) {
    const cur = queue.shift()
    if (cur === undefined) break
    const curLayer = layerOf.get(cur) ?? 0
    for (const next of outgoing.get(cur) ?? []) {
      const nextLayer = curLayer + 1
      if ((layerOf.get(next) ?? -1) < nextLayer && nextLayer < nodes.size) {
        layerOf.set(next, nextLayer)
        queue.push(next)
      }
    }
  }
  for (const id of order) {
    if (!layerOf.has(id)) layerOf.set(id, 0)
  }

  const layers = new Map<number, MermaidFlowNode[]>()
  for (const id of order) {
    const node = nodes.get(id)
    if (node === undefined) continue
    const l = layerOf.get(id) ?? 0
    const bucket = layers.get(l) ?? []
    bucket.push(node)
    layers.set(l, bucket)
  }

  const nodeW = 148
  const nodeH = 44
  const gapX = horizontal ? 68 : 34
  const gapY = horizontal ? 28 : 54
  const pad = 28
  const sortedLayerNums = [...layers.keys()].sort((a, b) => a - b)
  const maxPerLayer = Math.max(1, ...sortedLayerNums.map(k => layers.get(k)?.length ?? 0))

  const positions = new Map<string, { x: number; y: number }>()
  for (let li = 0; li < sortedLayerNums.length; li += 1) {
    const layerNum = sortedLayerNums[li]
    if (layerNum === undefined) continue
    const bucket = layers.get(layerNum)
    if (bucket === undefined) continue
    for (let bi = 0; bi < bucket.length; bi += 1) {
      const n = bucket[bi]
      if (n === undefined) continue
      if (horizontal) {
        const totalH = bucket.length * nodeH + (bucket.length - 1) * gapY
        const maxH = maxPerLayer * nodeH + (maxPerLayer - 1) * gapY
        const yOffset = (maxH - totalH) / 2
        positions.set(n.id, {
          x: pad + li * (nodeW + gapX),
          y: pad + yOffset + bi * (nodeH + gapY),
        })
      } else {
        const totalW = bucket.length * nodeW + (bucket.length - 1) * gapX
        const maxW = maxPerLayer * nodeW + (maxPerLayer - 1) * gapX
        const xOffset = (maxW - totalW) / 2
        positions.set(n.id, {
          x: pad + xOffset + bi * (nodeW + gapX),
          y: pad + li * (nodeH + gapY),
        })
      }
    }
  }

  const totalW = horizontal
    ? pad * 2 + sortedLayerNums.length * nodeW + Math.max(0, sortedLayerNums.length - 1) * gapX
    : pad * 2 + maxPerLayer * nodeW + Math.max(0, maxPerLayer - 1) * gapX
  const totalH = horizontal
    ? pad * 2 + maxPerLayer * nodeH + Math.max(0, maxPerLayer - 1) * gapY
    : pad * 2 + sortedLayerNums.length * nodeH + Math.max(0, sortedLayerNums.length - 1) * gapY

  return (
    <svg viewBox={`0 0 ${totalW} ${totalH}`} width={totalW} height={totalH} role="img" data-mermaid-diagram="flowchart">
      <defs>
        <marker id="iui-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--dsw-text-3)" />
        </marker>
      </defs>
      {edges.map((edge, idx) => {
        const p1 = positions.get(edge.from)
        const p2 = positions.get(edge.to)
        if (p1 === undefined || p2 === undefined) return null
        const x1 = horizontal ? p1.x + nodeW : p1.x + nodeW / 2
        const y1 = horizontal ? p1.y + nodeH / 2 : p1.y + nodeH
        const x2 = horizontal ? p2.x : p2.x + nodeW / 2
        const y2 = horizontal ? p2.y + nodeH / 2 : p2.y
        const mx = (x1 + x2) / 2
        const my = (y1 + y2) / 2
        const d = horizontal
          ? `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`
          : `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`
        return (
          <g key={`edge-${idx}`}>
            <path
              d={d}
              fill="none"
              stroke="var(--dsw-text-3)"
              strokeWidth="1.5"
              strokeDasharray={edge.dashed ? '4 4' : undefined}
              markerEnd="url(#iui-arrow)"
            />
            {edge.label !== undefined && (
              <g>
                <rect x={mx - 36} y={my - 10} width="72" height="20" rx="10" fill="var(--dsw-bg-surface)" stroke="var(--dsw-border-subtle)" />
                <text x={mx} y={my + 4} textAnchor="middle" fill="var(--dsw-text-2)" fontSize="10.5">{edge.label}</text>
              </g>
            )}
          </g>
        )
      })}
      {[...nodes.values()].map((node) => {
        const pos = positions.get(node.id)
        if (pos === undefined) return null
        const cx = pos.x + nodeW / 2
        const cy = pos.y + nodeH / 2
        return (
          <g key={node.id}>
            {node.shape === 'diamond' ? (
              <polygon
                points={`${cx},${pos.y - 4} ${pos.x + nodeW + 4},${cy} ${cx},${pos.y + nodeH + 4} ${pos.x - 4},${cy}`}
                fill="var(--dsw-bg-elevated)"
                stroke="var(--dsw-accent)"
                strokeWidth="1.5"
              />
            ) : (
              <rect
                x={pos.x}
                y={pos.y}
                width={nodeW}
                height={nodeH}
                rx={node.shape === 'pill' || node.shape === 'circle' ? 22 : node.shape === 'round' ? 12 : 8}
                fill="var(--dsw-bg-elevated)"
                stroke="var(--dsw-border-strong)"
                strokeWidth="1.4"
              />
            )}
            <text x={cx} y={cy + 4} textAnchor="middle" fill="var(--dsw-text-1)" fontSize="12" fontWeight="500">
              {node.label.length > 18 ? `${node.label.slice(0, 17)}…` : node.label}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

function renderMermaidSequenceSvg(source: string): ReactNode | undefined {
  const lines = source.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '' && !l.startsWith('%%'))
  if (!/^sequenceDiagram\b/i.test(lines[0] ?? '')) return undefined

  const participants: { id: string; label: string }[] = []
  const seen = new Set<string>()
  const addParticipant = (id: string, label?: string): void => {
    if (!seen.has(id)) {
      seen.add(id)
      participants.push({ id, label: label ?? id })
    }
  }

  const messages: { from: string; to: string; text: string; dashed: boolean }[] = []
  for (const line of lines.slice(1)) {
    const pMatch = /^(?:participant|actor)\s+([a-z0-9_.-]+)(?:\s+as\s+(.+))?$/i.exec(line)
    if (pMatch?.[1] !== undefined) {
      addParticipant(pMatch[1], pMatch[2]?.trim())
      continue
    }
    const mMatch = /^([A-Za-z0-9_.-]+)\s*(-->>|->>|-->|->)\s*([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(line)
    if (mMatch !== null) {
      const [, from, arrow, to, text] = mMatch
      if (from !== undefined && arrow !== undefined && to !== undefined && text !== undefined) {
        addParticipant(from)
        addParticipant(to)
        messages.push({
          from,
          to,
          text: text.trim(),
          dashed: arrow.startsWith('--'),
        })
      }
    }
  }
  if (participants.length === 0) return undefined

  const colW = 156
  const pad = 28
  const topH = 44
  const rowH = 42
  const width = pad * 2 + participants.length * colW
  const height = pad * 2 + topH + Math.max(1, messages.length) * rowH + 20
  const xOf = new Map<string, number>()
  participants.forEach((p, idx) => { xOf.set(p.id, pad + idx * colW + colW / 2) })

  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" data-mermaid-diagram="sequence">
      <defs>
        <marker id="iui-seq-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--dsw-accent)" />
        </marker>
      </defs>
      {participants.map((p) => {
        const cx = xOf.get(p.id)
        if (cx === undefined) return null
        return (
          <g key={p.id}>
            <line x1={cx} y1={pad + 34} x2={cx} y2={height - pad} stroke="var(--dsw-border-default)" strokeDasharray="4 4" />
            <rect x={cx - 58} y={pad} width="116" height="32" rx="8" fill="var(--dsw-bg-elevated)" stroke="var(--dsw-border-strong)" strokeWidth="1.3" />
            <text x={cx} y={pad + 20} textAnchor="middle" fill="var(--dsw-text-1)" fontSize="12" fontWeight="600">{p.label}</text>
          </g>
        )
      })}
      {messages.map((msg, idx) => {
        const x1 = xOf.get(msg.from)
        const x2 = xOf.get(msg.to)
        if (x1 === undefined || x2 === undefined) return null
        const y = pad + topH + 22 + idx * rowH
        return (
          <g key={`msg-${idx}`}>
            <line
              x1={x1}
              y1={y}
              x2={x2}
              y2={y}
              stroke="var(--dsw-accent)"
              strokeWidth="1.6"
              strokeDasharray={msg.dashed ? '4 4' : undefined}
              markerEnd="url(#iui-seq-arrow)"
            />
            <text x={(x1 + x2) / 2} y={y - 7} textAnchor="middle" fill="var(--dsw-text-2)" fontSize="11">{msg.text}</text>
          </g>
        )
      })}
    </svg>
  )
}

function renderMermaidStateSvg(source: string): ReactNode | undefined {
  const lines = source.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '' && !l.startsWith('%%'))
  if (!/^stateDiagram(?:-v2)?\b/i.test(lines[0] ?? '')) return undefined
  // Normalize state transitions onto the flowchart renderer for crisp topological layout.
  const rewritten: string[] = ['flowchart TD']
  let startCount = 0
  let endCount = 0
  for (const line of lines.slice(1)) {
    const trans = /^(\[\*\]|[A-Za-z0-9_.-]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_.-]+)(?:\s*:\s*(.+))?$/.exec(line)
    if (trans !== null) {
      let from = trans[1]
      let to = trans[2]
      if (from === undefined || to === undefined) continue
      if (from === '[*]') {
        startCount += 1
        from = `start_${startCount}((●))`
      }
      if (to === '[*]') {
        endCount += 1
        to = `end_${endCount}((◎))`
      }
      const label = trans[3]?.trim()
      rewritten.push(label ? `${from} -->|${label}| ${to}` : `${from} --> ${to}`)
    }
  }
  if (rewritten.length <= 1) return undefined
  return renderMermaidFlowSvg(rewritten.join('\n'))
}

function renderMermaidDiagram(source: string): ReactNode | undefined {
  const trimmed = source.trim()
  if (/^(?:flowchart|graph)\b/i.test(trimmed)) return renderMermaidFlowSvg(trimmed)
  if (/^sequenceDiagram\b/i.test(trimmed)) return renderMermaidSequenceSvg(trimmed)
  if (/^stateDiagram(?:-v2)?\b/i.test(trimmed)) return renderMermaidStateSvg(trimmed)
  return undefined
}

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
    if (root === null || root.tagName.toLowerCase() !== 'svg') return undefined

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

function buildSandboxedHtmlDoc(source: string): string {
  const trimmed = source.trim()
  if (/<!doctype|<html\b/i.test(trimmed)) return trimmed
  return [
    '<!doctype html>',
    '<html><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<style>html,body{margin:0;padding:12px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color-scheme:light dark;}</style>',
    '</head><body>',
    trimmed,
    '</body></html>',
  ].join('')
}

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
 * Render `mermaid`, `svg`, or `html` fenced blocks with a Preview / Code
 * segmented header toggle and copy button.
 * @param props - Artifact kind, source text, streaming state, and localized chrome labels.
 * @returns Artifact card element with interactive preview and code tabs.
 */
export function IntelligentArtifactBlock({
  kind, code, streaming, labels, copyLabel, copiedLabel, toolbarLabels,
}: IntelligentArtifactBlockProps) {
  const [mode, setMode] = useState<'preview' | 'code'>('preview')
  const [copied, setCopied] = useState(false)

  const mermaidSvg = useMemo(() => (kind === 'mermaid' ? renderMermaidDiagram(code) : undefined), [kind, code])
  const sanitizedSvg = useMemo(() => (kind === 'svg' ? sanitizeSvgMarkup(code) : undefined), [kind, code])
  const htmlDoc = useMemo(() => (kind === 'html' ? buildSandboxedHtmlDoc(code) : undefined), [kind, code])

  const previewAvailable = (kind === 'mermaid' && mermaidSvg !== undefined)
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

  return (
    <section className={css.card} data-intelligent-artifact={kind}>
      <div className={css.cardHeader}>
        <div className={css.cardTitleGroup}>
          <span className={css.cardTitle}>{badgeText}</span>
        </div>
        <div className={css.artifactControls}>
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
        <div className={css.artifactViewport} data-artifact-preview={kind}>
          {kind === 'mermaid' && <div className={css.artifactSvgHost}>{mermaidSvg}</div>}
          {kind === 'svg' && sanitizedSvg !== undefined && (
            <div className={css.artifactSvgHost} dangerouslySetInnerHTML={{ __html: sanitizedSvg }} />
          )}
          {kind === 'html' && htmlDoc !== undefined && (
            <iframe
              className={css.artifactIframe}
              sandbox="allow-scripts"
              srcDoc={htmlDoc}
              title={labels.htmlSandboxTitle}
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
    else if ('children' in node) out += flattenText(node.children as readonly Md.RootContent[])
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
