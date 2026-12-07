/**
 * Unified squircle icon container for plugins, curated MCP connectors, skills, and feeds.
 * Renders crisp brand SVG marks for curated connectors and normalized inner padding for all icons.
 * @module @moonweaveai/cantilune-experimental-client-ui-customize/squircle-glyph
 */

import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { IconLinkOutlineRegular, lab } from '@moonweaveai/cantilune-client-ui-primitives'
import type { ConnectorBrand } from './mcp-templates.ts'
import type { IconTone } from './icons.ts'
import css from './Customize.module.css'

const { I } = lab

function BrandMark({ brand, size }: { readonly brand: ConnectorBrand; readonly size: number }): ReactNode {
  const shared = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true as const }
  switch (brand) {
    case 'github':
      return (
        <svg {...shared}>
          <path
            fill="currentColor"
            fillRule="evenodd"
            clipRule="evenodd"
            d="M12 2.25c-5.385 0-9.75 4.365-9.75 9.75 0 4.308 2.794 7.962 6.669 9.251.488.09.666-.212.666-.47 0-.231-.009-.845-.013-1.659-2.712.589-3.285-1.307-3.285-1.307-.444-1.127-1.083-1.427-1.083-1.427-.885-.605.067-.593.067-.593 1.003.07 1.53 1.03 1.53 1.03.872 1.494 2.288 1.063 2.846.813.089-.632.341-1.063.621-1.308-2.165-.246-4.441-1.083-4.441-4.819 0-1.065.38-1.936 1.004-2.618-.101-.246-.435-1.239.095-2.582 0 0 .819-.262 2.681 1a9.35 9.35 0 0 1 2.441-.328 9.35 9.35 0 0 1 2.441.328c1.862-1.262 2.68-1 2.68-1 .531 1.343.197 2.336.097 2.582.625.682 1.003 1.553 1.003 2.618 0 3.745-2.28 4.57-4.452 4.811.35.302.662.898.662 1.81 0 1.307-.012 2.362-.012 2.683 0 .261.176.565.671.469 3.872-1.292 6.663-4.944 6.663-9.25 0-5.385-4.365-9.75-9.75-9.75Z"
          />
        </svg>
      )
    case 'linear':
      return (
        <svg {...shared}>
          <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.75" />
          <path d="M5.5 14.2 9.8 18.5M4.5 10.6 13.4 19.5M7.2 7.2 16.8 16.8" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        </svg>
      )
    case 'notion':
      return (
        <svg {...shared}>
          <rect x="3.5" y="3.5" width="17" height="17" rx="3" stroke="currentColor" strokeWidth="1.75" />
          <path d="M8.5 16.5V7.5l7 9V7.5" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    case 'slack':
      return (
        <svg {...shared}>
          <path d="M9 5.5v13M15 5.5v13M5.5 9h13M5.5 15h13" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
        </svg>
      )
    case 'figma':
      return (
        <svg {...shared}>
          <path d="M9.5 3.5h2.5v5H9.5a2.5 2.5 0 0 1 0-5Zm2.5 0h2.5a2.5 2.5 0 0 1 0 5H12v-5Zm-2.5 5H12v5H9.5a2.5 2.5 0 0 1 0-5Zm0 5H12v2.5a2.5 2.5 0 1 1-2.5-2.5Z" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" />
          <circle cx="14.5" cy="11" r="2.5" stroke="currentColor" strokeWidth="1.65" />
        </svg>
      )
    case 'postgres':
      return (
        <svg {...shared}>
          <ellipse cx="12" cy="6.5" rx="7" ry="3" stroke="currentColor" strokeWidth="1.75" />
          <path d="M5 6.5v11c0 1.66 3.13 3 7 3s7-1.34 7-3v-11M5 12c0 1.66 3.13 3 7 3s7-1.34 7-3" stroke="currentColor" strokeWidth="1.75" />
        </svg>
      )
    case 'sentry':
      return (
        <svg {...shared}>
          <path d="M12 4 3.5 18.5h4.2A7 7 0 0 1 12 12a7 7 0 0 1 4.3 6.5h4.2L12 4Z" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" />
          <path d="M12 15.5v3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      )
    case 'playwright':
      return (
        <svg {...shared}>
          <path d="M4.5 6.5c2.2-1 4.8-1 7 0v5.5a5 5 0 0 1-3.5 4.75A5 5 0 0 1 4.5 12V6.5Zm8 2c2.2-1 4.8-1 7 0v5.5a5 5 0 0 1-3.5 4.75A5 5 0 0 1 12.5 14V8.5Z" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" />
        </svg>
      )
    case 'cloudflare':
      return (
        <svg {...shared}>
          <path d="M6.5 17.5h11.2a3.3 3.3 0 0 0 .4-6.58A5.25 5.25 0 0 0 8.1 9.4 3.8 3.8 0 0 0 6.5 17.5Z" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" />
        </svg>
      )
    case 'google-drive':
      return (
        <svg {...shared}>
          <path d="M8.8 4.5h6.4l5.3 9.2-3.2 5.3H6.7l-3.2-5.3 5.3-9.2Z" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" />
          <path d="M8.8 4.5 15.2 19M3.5 13.7h17" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      )
  }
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
  /** Size variant: `sm` (32px), `md` (40px default), or `lg` (48px detail header). */
  readonly size?: 'sm' | 'md' | 'lg' | undefined
}

/**
 * Render a normalized squircle icon badge (`40×40` default, `48×48` large, `32×32` small) with consistent inner padding and tinted surface.
 * @param props - icon source, brand override, semantic tone, and size.
 * @returns squircle badge element.
 */
export function SquircleGlyph({ icon, src, brand, tone = 'brand', size = 'md' }: SquircleGlyphProps): ReactNode {
  const iconSize = size === 'lg' ? 24 : size === 'sm' ? 16 : 20
  return (
    <span className={css.glyph} data-size={size} data-tone={tone}>
      {src !== undefined && src !== ''
        ? <img src={src} alt="" className={css.glyphImg} />
        : brand !== undefined
          ? <BrandMark brand={brand} size={iconSize} />
          : <I icon={icon} size={iconSize} />}
    </span>
  )
}
