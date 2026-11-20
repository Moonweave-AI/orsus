/** Overflow "more" button with a menu of actions (shared by the work, automation and insight screens). */
import { useState, type MouseEvent, type ReactNode } from 'react'
import { Button, IconMore, Menu } from '../../ds/index.ts'

export interface ActionItem { id: string; label: string; icon?: ReactNode; danger?: boolean; separatorBefore?: boolean; onSelect: () => void }

/** Bottom edge of the nearest scrolling ancestor (or the window), which would clip a downward menu. */
function clipBottom(el: HTMLElement): number {
  let bottom = window.innerHeight
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY
    if (o === 'auto' || o === 'scroll' || o === 'hidden') bottom = Math.min(bottom, p.getBoundingClientRect().bottom)
  }
  return bottom
}

/** `side="top"` opens the list upward for triggers in a footer; a downward menu flips up when a scrolling ancestor would clip it. */
export function ActionMenu({ items, label, align = 'end', side = 'bottom' }: { items: ActionItem[]; label: string; align?: 'start' | 'end'; side?: 'bottom' | 'top' }) {
  const [open, setOpen] = useState(false)
  const [flip, setFlip] = useState(false)
  const [startAlign, setStartAlign] = useState(false)
  const toggle = (e: MouseEvent<HTMLButtonElement>): void => {
    const el = e.currentTarget
    if (!open) {
      const r = el.getBoundingClientRect()
      setFlip(r.bottom + items.length * 36 + 20 > clipBottom(el))
      // An end-aligned list is as wide as ~200px and would start left of the viewport for a trigger near the left edge.
      setStartAlign(align === 'end' && r.right - 200 < 12)
    }
    setOpen((o) => !o)
  }
  return (
    <Menu open={open} onClose={() => { setOpen(false) }} align={startAlign ? 'start' : align} side={flip ? 'top' : side}
      anchor={<Button variant="ghost" iconOnly aria-label={label} aria-haspopup="menu" aria-expanded={open} icon={<IconMore size={16} />} onClick={toggle} />}
      items={items.flatMap((i) => [...(i.separatorBefore ? [{ type: 'separator' as const, id: 'sep-' + i.id }] : []), { id: i.id, label: i.label, ...(i.icon ? { icon: i.icon } : {}), ...(i.danger ? { danger: true } : {}) }])}
      onSelect={(id) => { setOpen(false); items.find((x) => x.id === id)?.onSelect() }} />
  )
}
