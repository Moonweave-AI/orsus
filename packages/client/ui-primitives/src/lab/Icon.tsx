/** Lab `I` icon wrapper and the lab-shaped Tooltip. */
import type { ReactNode } from 'react'
import { Tooltip as ProductTooltip } from '../Tooltip.tsx'
import type { LabIcon } from './types.ts'

/** Lucide glyphs honor this stroke width; other icon components ignore it. */
const LUCIDE_STROKE = { strokeWidth: 1.5 }

/**
 * Render a lab icon at the control size.
 * @param props.icon - glyph component.
 * @param props.size - square edge in px; 16 in controls, 20 in toolbars and empty states.
 * @returns the glyph element.
 */
export function I({ icon: Icon, size = 16 }: { icon: LabIcon; size?: number }) {
  return <Icon size={size} {...LUCIDE_STROKE} />
}

/**
 * Wrap one control in a hover/focus tooltip with an optional shortcut hint.
 * @param props.label - caller-localized tooltip text.
 * @param props.kbd - shortcut hint rendered as a keycap.
 * @param props.children - the single anchor control.
 * @returns the anchor wrapped in the product tooltip.
 */
export function Tooltip({ label, kbd, children }: { label: string; kbd?: string | undefined; children: ReactNode }) {
  return (
    <ProductTooltip label={label} {...(kbd === undefined ? {} : { shortcutKeys: [kbd] })} delayMs={500} portal>
      {children as never}
    </ProductTooltip>
  )
}
