/** Overflow "more" button with a menu of actions (shared by the work, automation and insight screens). */
import { useState, type ReactNode } from 'react'
import { Button, IconMore, Menu } from '../../ds/index.ts'

export interface ActionItem { id: string; label: string; icon?: ReactNode; danger?: boolean; separatorBefore?: boolean; onSelect: () => void }

export function ActionMenu({ items, label, align = 'end' }: { items: ActionItem[]; label: string; align?: 'start' | 'end' }) {
  const [open, setOpen] = useState(false)
  return (
    <Menu open={open} onClose={() => { setOpen(false) }} align={align}
      anchor={<Button iconOnly aria-label={label} aria-haspopup="menu" aria-expanded={open} icon={<IconMore size={16} />} onClick={() => { setOpen((o) => !o) }} />}
      items={items.flatMap((i) => [...(i.separatorBefore ? [{ type: 'separator' as const, id: 'sep-' + i.id }] : []), { id: i.id, label: i.label, ...(i.icon ? { icon: i.icon } : {}), ...(i.danger ? { danger: true } : {}) }])}
      onSelect={(id) => { setOpen(false); items.find((x) => x.id === id)?.onSelect() }} />
  )
}
