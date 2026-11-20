/** Tile: a categorical-tinted rounded icon tile (hero ideas, file types, tool kinds, timeline nodes). Lands in `ui-conversation`. */
import type { ReactNode } from 'react'
import { cx } from '../../ds/index.ts'
import css from './tile.module.css'

export type Hue = 'indigo' | 'violet' | 'sky' | 'teal' | 'emerald' | 'amber' | 'orange' | 'rose' | 'fuchsia' | 'slate'

/**
 * Icon tile tinted with a categorical hue.
 * @param props.hue - categorical palette name.
 * @param props.size - edge length in px (default 32).
 */
export function Tile({ hue, size = 32, round = false, children, className }: { hue: Hue; size?: number; round?: boolean; children: ReactNode; className?: string }) {
  return <span className={cx(css.tile, round && css.round, className)} data-hue={hue} style={{ '--tile': `${size}px` } as React.CSSProperties} aria-hidden="true">{children}</span>
}

/** Hue for a file name by extension. */
export function hueOfFile(path: string): Hue {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  if (['ts', 'tsx', 'js', 'jsx', 'mjs'].includes(ext)) return 'sky'
  if (['md', 'mdx', 'txt'].includes(ext)) return 'violet'
  if (['json', 'yml', 'yaml', 'toml'].includes(ext)) return 'amber'
  if (['css', 'scss', 'html'].includes(ext)) return 'rose'
  if (['png', 'jpg', 'jpeg', 'svg', 'gif', 'webp'].includes(ext)) return 'emerald'
  if (ext === 'pdf') return 'orange'
  if (['py', 'rs', 'go', 'sh'].includes(ext)) return 'teal'
  return 'slate'
}

/** Short extension label for a file tile. */
export function extOf(path: string): string {
  const ext = path.includes('.') ? path.split('.').pop() ?? '' : ''
  return ext.slice(0, 4).toUpperCase()
}
