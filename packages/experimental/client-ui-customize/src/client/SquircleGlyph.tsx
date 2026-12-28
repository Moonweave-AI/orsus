/**
 * Unified 36 px squircle icon tile for plugins, curated MCP connectors, skills, and feeds.
 * Uses bundled AppMark artwork for recognized brands and standard 16/20 px icons elsewhere.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/squircle-glyph
 */

import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { IconLinkOutlineRegular, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { BrandAppMark } from './BrandAppMark.tsx'
import type { ConnectorBrand } from './mcp-templates.ts'
import type { IconTone } from './icons.ts'
import css from './Customize.module.css'

const { I } = kit

const BRAND_SLUG: Readonly<Partial<Record<ConnectorBrand, string>>> = {
  colab: 'colab',
  github: 'github',
  linear: 'linear',
  notion: 'notion',
  figma: 'figma',
  postgres: 'postgresql',
  sentry: 'sentry',
  cloudflare: 'cloudflare',
  'google-drive': 'googledrive',
  slack: 'slack',
  playwright: 'playwright',
}

/** Props for {@link SquircleGlyph}. */
export interface SquircleGlyphProps {
  /** Fallback Lucide or primitive icon when no curated brand mark or image URL is present. */
  readonly icon: LucideIcon | typeof IconLinkOutlineRegular
  /** Optional custom icon image/SVG data URL, rendered with normalized inner padding. */
  readonly src?: string | undefined
  /** Curated connector brand mark when recognized. */
  readonly brand?: ConnectorBrand | undefined
  /** Semantic surface tint token. */
  readonly tone?: IconTone | undefined
  /** Size variant: `sm` (28px), `md` (36px default), or `lg` (48px detail header). */
  readonly size?: 'sm' | 'md' | 'lg' | undefined
}

const SAFE_ICON_DATA_URL = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif|svg\+xml)[;,]/i

function safeIconDataUrl(src: string | undefined): string | undefined {
  if (src === undefined) return undefined
  const trimmed = src.trim()
  return SAFE_ICON_DATA_URL.test(trimmed) ? trimmed : undefined
}

/**
 * Render a normalized squircle icon tile (`36×36` default with `20×20` inner mark, `28×28` small, `48×48` large).
 * @param props - icon source, brand override, semantic tone, and size.
 * @returns squircle badge element.
 */
export function SquircleGlyph({ icon, src, brand, tone = 'brand', size = 'md' }: SquircleGlyphProps): ReactNode {
  const iconSize = size === 'sm' ? 16 : 20
  const safeSrc = safeIconDataUrl(src)
  const slug = brand === undefined ? undefined : BRAND_SLUG[brand]
  return (
    <span className={css.glyph} data-size={size} data-tone={tone}>
      {safeSrc !== undefined
        ? <img src={safeSrc} alt="" className={css.glyphImg} />
        : slug !== undefined
          ? <BrandAppMark name={brand ?? slug} mark={slug} size={20} className={css.glyphMark} />
          : <I icon={icon} size={iconSize} />}
    </span>
  )
}
