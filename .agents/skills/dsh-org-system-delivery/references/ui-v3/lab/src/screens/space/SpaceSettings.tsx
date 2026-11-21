/** B3 Space settings: identity (rename, icon, accent, purpose), linked folders (attach, sync, detach), archive and delete. */
import { useEffect, useState } from 'react'
import { Button, Dialog, EmptyState, Field, IconAlert, IconArchive, IconMore, IconRestore, IconTrash, ListRow, Menu, Notice, StatusChip, Tabs, cx, TextArea, TextInput, confirm, toast } from '../../ds/index.ts'
import { IconFolder, IconSync } from '../../domain/ui-space/icons.tsx'
import { AccentPicker, IconPicker, SpaceTile } from '../../domain/ui-space/SpaceParts.tsx'
import { actions, store, useCurrentSpace, useStore, type Accent, type Mount, type Space } from '../../store/index.ts'
import { useLoc, useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { StateGate } from '../../app/StateGate.tsx'
import { navigate, setQuery } from '../../app/router.ts'
import { toastUndo } from '../../app/undo.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { ROUTES } from '../../app/routes.ts'
import { ROUTES_SPACE, errorText, reportError, useCanManage } from './model.ts'
import './i18n.ts'
import css from './space.module.css'

type Tab = 'general' | 'folders' | 'danger'

function General({ space, canManage }: { space: Space; canManage: boolean }) {
  const t = useT()
  const loc = useLoc()
  const [name, setName] = useState(loc(space.name))
  const [icon, setIcon] = useState(space.icon)
  const [accent, setAccent] = useState<Accent>(space.accent)
  const [purpose, setPurpose] = useState(loc(space.purpose))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  useEffect(() => { setName(loc(space.name)); setIcon(space.icon); setAccent(space.accent); setPurpose(loc(space.purpose)) }, [space.id, space.revision])
  const canRename = store.hasMethod('space.renameSpace')
  const dirty = name !== loc(space.name) || icon !== space.icon || accent !== space.accent || purpose !== loc(space.purpose)
  const save = async (): Promise<void> => {
    if (!name.trim()) { setErr(t('space.new.nameRequired')); return }
    setBusy(true); setErr('')
    try {
      if (name.trim() !== loc(space.name)) await actions.space.renameSpace(space.id, name.trim())
      if (icon !== space.icon || accent !== space.accent || purpose !== loc(space.purpose)) await actions.space.updateSettings(space.id, { icon, accent, purpose })
      toast({ title: t('space.settings.saved'), tone: 'success' })
    } catch (e) { setErr(errorText(e)) } finally { setBusy(false) }
  }
  const archive = async (): Promise<void> => {
    const ok = await confirm({ title: t('space.archive.confirmTitle', { name: loc(space.name) }), body: t('space.archive.confirmBody'), confirmLabel: t('space.archive.action'), tone: 'default' })
    if (!ok) return
    try {
      const res = await actions.space.setArchived(space.id, true)
      const other = store.state.c.spaces.find((x) => x.id !== space.id && !x.deletedAt && !x.archivedAt)
      if (other) await actions.space.switchSpace(other.id)
      toastUndo(t('space.archive.done', { name: loc(space.name) }), (res as { undoToken: string }).undoToken)
      navigate(ROUTES_SPACE.all)
    } catch (e) { reportError(e) }
  }
  return (
    <div className={css.settingsBody}>
      {!canManage && <Notice tone="info" title={t('space.settings.readOnly')}>{t('space.settings.readOnlyBody')}</Notice>}
      {canManage && !canRename && <Notice tone="warn">{t('space.settings.noRename')}</Notice>}
      <section className={css.formSection} aria-labelledby="s-id">
        <h2 id="s-id" className={css.h2}>{t('space.settings.identity')}</h2>
        <Field label={t('space.new.name')} error={err || undefined}><TextInput value={name} maxLength={40} disabled={!canManage || !canRename} onChange={(e) => { setName(e.target.value) }} /></Field>
        <Field label={t('space.new.icon')}><div className={css.inline}><SpaceTile icon={icon} accent={accent} size={32} />{canManage ? <IconPicker value={icon} onChange={setIcon} /> : null}</div></Field>
        <Field label={t('space.new.accent')} help={t('space.new.accentHelp')}><AccentPicker value={accent} onChange={setAccent} disabled={!canManage} /></Field>
        <Field label={t('space.new.purpose')}><TextArea rows={3} value={purpose} disabled={!canManage} maxLength={200} onChange={(e) => { setPurpose(e.target.value) }} /></Field>
        <div className={css.saveBar}>
          <Button variant="primary" disabled={!canManage || !dirty} loading={busy} onClick={() => { void save() }}>{t('common.save')}</Button>
          {dirty && <Button variant="ghost" onClick={() => { setName(loc(space.name)); setIcon(space.icon); setAccent(space.accent); setPurpose(loc(space.purpose)); setErr('') }}>{t('space.settings.discard')}</Button>}
        </div>
      </section>
      <section className={css.formSection} aria-labelledby="s-arch">
        <h2 id="s-arch" className={css.h2}>{t('space.archive.title')}</h2>
        <div className={css.dangerRow}>
          <p className={css.muted}>{t('space.archive.body')}</p>
          <Button icon={<IconArchive size={16} />} disabled={!canManage || !store.hasMethod('space.setArchived')} title={!store.hasMethod('space.setArchived') ? t('common.missingMethod') : undefined} onClick={() => { void archive() }}>{t('space.archive.action')}</Button>
        </div>
      </section>
    </div>
  )
}

function Folders({ space, canManage }: { space: Space; canManage: boolean }) {
  const t = useT()
  const [path, setPath] = useState('')
  const [err, setErr] = useState('')
  const [adding, setAdding] = useState(false)
  const [syncing, setSyncing] = useState<string[]>([])
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const add = async (): Promise<void> => {
    setAdding(true); setErr('')
    try { await actions.spaceExt.attachMount(space.id, path); setPath(''); toast({ title: t('space.folders.linked'), tone: 'success' }) } catch (e) { setErr(errorText(e)) } finally { setAdding(false) }
  }
  const sync = async (m: Mount): Promise<void> => {
    setSyncing((s) => [...s, m.id])
    try { await actions.spaceExt.syncMount(space.id, m.id); toast({ title: t('space.folders.synced'), tone: 'success' }) } catch (e) { reportError(e, () => { void sync(m) }) } finally { setSyncing((s) => s.filter((x) => x !== m.id)) }
  }
  const detach = async (m: Mount): Promise<void> => {
    const ok = await confirm({ title: t('space.folders.detachTitle'), body: t('space.folders.detachBody', { path: m.path }), confirmLabel: t('space.folders.detach'), tone: 'danger' })
    if (!ok) { setTimeout(() => { document.querySelector<HTMLElement>(`[data-return-focus="folder-more-${m.id}"]`)?.focus({ preventScroll: true }) }, 260); return }
    try { await actions.space.detachMount(space.id, m.id); toast({ title: t('space.folders.detached'), tone: 'success', action: { label: t('common.undo'), onClick: () => { void actions.space.attachMount(space.id, m.path) } } }) } catch (e) { reportError(e) }
  }
  return (
    <div className={css.settingsBody}>
      <section className={css.formSection} aria-labelledby="f-h">
        <h2 id="f-h" className={css.h2}>{t('space.folders.title')}</h2>
        <p className={css.muted}>{t('space.folders.body')}</p>
        {space.mounts.length === 0
          ? <EmptyState compact icon={<IconFolder size={20} />} title={t('space.folders.empty')} body={t('space.folders.emptyBody')} />
          : <div className={css.rows}>{space.mounts.map((m) => (
            <ListRow key={m.id} className={css.folderRow ?? ''} leading={<IconFolder size={16} />} title={<code className={css.path}>{m.path}</code>}
              subtitle={m.synced ? undefined : t('space.folders.unsyncedHint')}
              trailing={<span className={css.rowActions}>
                <StatusChip status={m.synced ? 'done' : 'queued'} label={m.synced ? t('space.folders.statusSynced') : t('space.folders.statusNot')} />
                <Button size="sm" variant="ghost" className={css.hoverAct} icon={<IconSync size={14} />} loading={syncing.includes(m.id)} disabled={!canManage} onClick={() => { void sync(m) }}>{t('space.folders.sync')}</Button>
                <Menu open={menuFor === m.id} onClose={() => { setMenuFor(null) }} portal align="end"
                  items={[{ id: 'sync', label: t('space.folders.sync'), icon: <IconSync size={14} />, disabled: !canManage }, { type: 'separator', id: 's' }, { id: 'detach', label: t('space.folders.detach'), icon: <IconTrash size={14} />, danger: true, disabled: !canManage }]}
                  onSelect={(x) => { setMenuFor(null); if (x === 'sync') void sync(m); else void detach(m) }}
                  anchor={<Button iconOnly size="sm" variant="ghost" data-return-focus={`folder-more-${m.id}`} aria-label={t('space.folders.more')} aria-haspopup="menu" aria-expanded={menuFor === m.id} icon={<IconMore size={16} />} onClick={() => { setMenuFor(menuFor === m.id ? null : m.id) }} />} />
              </span>} />))}</div>}
        {canManage && (
          <form className={css.addFolder} onSubmit={(e) => { e.preventDefault(); void add() }}>
            <Field label={t('space.folders.path')} error={err || undefined} className={cx(css.grow)}><TextInput value={path} placeholder="~/projects/atlas" onChange={(e) => { setPath(e.target.value) }} /></Field>
            <Button type="submit" variant="primary" loading={adding} disabled={!path.trim()}>{t('space.folders.add')}</Button>
          </form>
        )}
      </section>
    </div>
  )
}

function Danger({ space, canManage }: { space: Space; canManage: boolean }) {
  const t = useT()
  const loc = useLoc()
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const name = loc(space.name)
  const remove = async (): Promise<void> => {
    setBusy(true)
    try {
      const res = await actions.spaceExt.deleteSpace(space.id)
      setOpen(false); setTyped('')
      toastUndo(t('space.delete.done', { name }), res.undoToken)
      navigate(store.state.currentSpaceId ? ROUTES_SPACE.all : ROUTES.newSpace)
    } catch (e) { reportError(e) } finally { setBusy(false) }
  }
  return (
    <div className={css.settingsBody}>
      <section className={css.formSection} aria-labelledby="d-h">
        <h2 id="d-h" className={css.h2}>{t('space.delete.title')}</h2>
        <div className={css.dangerRow}>
          <p className={css.muted}>{t('space.delete.body')}</p>
          <Button variant="danger" icon={<IconTrash size={16} />} disabled={!canManage} title={!canManage ? t('space.settings.readOnlyBody') : undefined} onClick={() => { setOpen(true) }}>{t('space.delete.action')}</Button>
        </div>
      </section>
      <Dialog open={open} onClose={() => { setOpen(false); setTyped('') }} title={t('space.delete.dialogTitle', { name })} description={t('space.delete.dialogBody')}
        footer={<><Button variant="ghost" onClick={() => { setOpen(false); setTyped('') }}>{t('common.cancel')}</Button><Button variant="danger" loading={busy} disabled={typed.trim() !== name} onClick={() => { void remove() }}>{t('space.delete.confirm')}</Button></>}>
        <Notice tone="danger" title={t('space.delete.warnTitle')}>{t('space.delete.warn')}</Notice>
        <Field label={t('space.delete.typeLabel', { name })} className={cx(css.typeField)}><TextInput value={typed} autoFocus autoComplete="off" onChange={(e) => { setTyped(e.target.value) }} /></Field>
      </Dialog>
    </div>
  )
}

export function SpaceSettings({ query }: ScreenProps) {
  const t = useT()
  const loc = useLoc()
  const space = useCurrentSpace()
  const canManage = useCanManage()
  const archivedSpace = useStore((s) => s.c.spaces.find((x) => x.id === s.currentSpaceId)?.archivedAt)
  const tab = (['general', 'folders', 'danger'] as const).find((x) => x === query.get('tab')) ?? 'general'
  if (!space) return <Page title={t('space.settings.title')} width="content"><EmptyState icon={<IconAlert size={20} />} title={t('space.home.noSpace')} primary={<Button variant="accent" onClick={() => { navigate(ROUTES.newSpace) }}>{t('shell.createSpace')}</Button>} /></Page>
  return (
    <Page width="content" title={t('space.settings.title')} subtitle={loc(space.name)} breadcrumb={[{ label: loc(space.name), onClick: () => { navigate(ROUTES_SPACE.home) } }, { label: t('space.settings.title') }]}
      tabs={<Tabs<Tab> value={tab} onChange={(v) => { setQuery('tab', v === 'general' ? null : v, { replace: true }) }} label={t('space.settings.title')}
        items={[{ value: 'general', label: t('space.settings.general') }, { value: 'folders', label: t('space.settings.folders'), count: space.mounts.length }, { value: 'danger', label: t('space.settings.danger') }]} />}>
      {archivedSpace && <Notice tone="warn" title={t('space.archive.isArchived')} action={<Button size="sm" icon={<IconRestore size={14} />} onClick={() => { void actions.space.setArchived(space.id, false) }}>{t('common.restore')}</Button>}>{t('space.archive.isArchivedBody')}</Notice>}
      <StateGate empty={null} whoCanGrant={t('space.members.ownerWord')}>
        {tab === 'general' && <General space={space} canManage={canManage} />}
        {tab === 'folders' && <Folders space={space} canManage={canManage} />}
        {tab === 'danger' && <Danger space={space} canManage={canManage} />}
      </StateGate>
    </Page>
  )
}
