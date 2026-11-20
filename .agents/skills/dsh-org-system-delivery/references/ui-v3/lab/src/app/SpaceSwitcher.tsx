/** Space switcher (P2): logo tile + name + plan, opens a menu of Spaces with a check on the current one. */
import { useState } from 'react'
import { IconChevronsUpDown, IconPlus, IconSettings, Menu } from '../ds/index.ts'
import { actions, useCurrentSpace, useStore } from '../store/index.ts'
import { useLoc, useT } from '../i18n/index.ts'
import { navigate } from './router.ts'
import { ROUTES } from './routes.ts'
import css from './Sidebar.module.css'

export function SpaceSwitcher({ collapsed }: { collapsed: boolean }) {
  const t = useT()
  const loc = useLoc()
  const [open, setOpen] = useState(false)
  const space = useCurrentSpace()
  const spaces = useStore((s) => s.c.spaces.filter((x) => !x.deletedAt && !x.archivedAt))
  const members = useStore((s) => s.c.members.filter((m) => m.spaceId === s.currentSpaceId && !m.deletedAt).length)
  const onSelect = (id: string): void => {
    setOpen(false)
    if (id === '__new') navigate(ROUTES.newSpace)
    else if (id === '__all') navigate('/space/all')
    else if (id === '__settings') navigate('/space/settings')
    else void actions.space.switchSpace(id)
  }
  const name = space ? loc(space.name) : t('shell.createSpace')
  return (
    <Menu open={open} onClose={() => { setOpen(false) }} onSelect={onSelect} portal align="start" selectedId={space?.id} className={css.menuAnchor}
      items={[
        { type: 'label', id: 'l', text: t('shell.spaces') },
        ...spaces.map((s) => ({ id: s.id, label: loc(s.name) })),
        { type: 'separator', id: 'sep' },
        { id: '__all', label: t('space.all.title') },
        { id: '__new', label: t('shell.createSpace'), icon: <IconPlus size={14} /> },
        ...(space ? [{ id: '__settings', label: t('shell.spaceSettings'), icon: <IconSettings size={14} /> }] : []),
      ]}
      anchor={(
        <button type="button" className={css.switcher} aria-haspopup="menu" aria-expanded={open} aria-label={collapsed ? name : t('shell.switchSpace')} title={collapsed ? name : undefined} onClick={() => { setOpen(!open) }}>
          <span className={css.tile} aria-hidden="true">{space?.icon ?? '+'}</span>
          <span className={css.switcherText}>
            <span className={css.switcherName}>{name}</span>
            {space && <span className={css.switcherMeta}>{t('shell.spaceMeta', { plan: space.plan, n: members })}</span>}
          </span>
          <span className={css.switcherChevron}><IconChevronsUpDown size={14} /></span>
        </button>
      )}
    />
  )
}
