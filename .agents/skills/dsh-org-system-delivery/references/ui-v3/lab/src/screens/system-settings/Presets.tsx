/** H1 agent presets: list, default, duplicate, create and edit in a sheet, delete with undo. Built-ins are read only. */
import { useState } from 'react'
import { Button, Checkbox, ConflictNotice, EmptyState, Field, IconPlus, IconSparkle, ListRow, Menu, IconMore, Notice, Select, Sheet, StatusChip, TextArea, TextInput, toast } from '../../ds/index.ts'
import { useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { StateGate } from '../../app/StateGate.tsx'
import { clearForcedState } from '../../app/screenState.tsx'
import { actions, isRemoteError } from '../../store/index.ts'
import { TOOL_IDS, useEntry, type Permission, type Preset } from '../../store/domains/entry.ts'
import { ErrorNotice } from '../entry/parts.tsx'
import { Group, Row, Rows, useAutosave } from './frame.tsx'
import '../entry/i18n.ts'
import './i18n.ts'
import './i18n2.ts'
import css from './settings.module.css'

const PERMS: Permission[] = ['read-only', 'workspace-write', 'auto-review', 'full-access']
const blank = (): Omit<Preset, 'revision' | 'builtin'> => ({ id: '', name: '', description: '', prompt: '', model: 'inherit', permission: 'workspace-write', tools: ['read', 'edit', 'search'] })

function PresetSheet({ preset, onClose }: { preset: Preset | null; onClose: () => void }) {
  const t = useT()
  const [f, setF] = useState(preset ? { ...preset } : blank())
  const [touched, setTouched] = useState(false)
  const [err, setErr] = useState<unknown>(null)
  const [conflict, setConflict] = useState(false)
  const [busy, setBusy] = useState(false)
  const ro = preset?.builtin === true
  const submit = async (force = false): Promise<void> => {
    setTouched(true)
    if (f.name.trim() === '') return
    setBusy(true); setErr(null)
    try { await actions.presets.save({ ...f, ...(preset ? { id: preset.id } : {}) }, force ? undefined : preset?.revision); toast({ title: t('settings.p.saved'), tone: 'success' }); onClose() }
    catch (e) { if (isRemoteError(e) && e.kind === 'conflict') setConflict(true); else setErr(e) } finally { setBusy(false) }
  }
  return (
    <Sheet open onClose={onClose} title={preset ? t('settings.p.sheetEdit', { name: preset.name }) : t('settings.p.sheetNew')} width={480}
      footer={<><Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>{!ro && <Button variant="primary" loading={busy} onClick={() => { void submit() }}>{t('settings.p.save')}</Button>}</>}>
      <div className={css.sheetBody}>
        {ro && <Notice tone="info">{t('settings.p.readonly')}</Notice>}
        {conflict && <ConflictNotice onReload={() => { clearForcedState(); onClose() }} onKeepMine={() => { setConflict(false); void submit(true) }} title={t('common.conflictTitle')} body={t('common.conflictBody')} reloadLabel={t('common.reload')} keepLabel={t('common.keepMine')} />}
        <Field label={t('settings.p.name')} required error={touched && f.name.trim() === '' ? t('settings.p.nameError') : undefined}><TextInput value={f.name} disabled={ro} autoFocus onChange={(e) => { setF({ ...f, name: e.target.value }) }} /></Field>
        <Field label={t('settings.p.desc')}><TextInput value={f.description} disabled={ro} onChange={(e) => { setF({ ...f, description: e.target.value }) }} /></Field>
        <Field label={t('settings.p.prompt')} help={t('settings.p.promptHelp')}><TextArea rows={4} value={f.prompt} disabled={ro} onChange={(e) => { setF({ ...f, prompt: e.target.value }) }} /></Field>
        <Field label={t('settings.p.model')}><Select value={f.model} disabled={ro} onChange={(v) => { setF({ ...f, model: v }) }} options={['inherit', 'fast', 'strong'].map((o) => ({ value: o, label: t(`settings.o.${o}`) }))} /></Field>
        <Field label={t('settings.p.permission')}><Select value={f.permission} disabled={ro} onChange={(v) => { setF({ ...f, permission: v as Permission }) }} options={PERMS.map((p) => ({ value: p, label: t(`settings.perm.${p}`) }))} /></Field>
        <Field label={t('settings.p.toolsLabel')} hideLabel={false}>
          <div className={css.toolGrid}>{TOOL_IDS.map((id) => <Checkbox key={id} label={t(`settings.f.tools.${id}`)} checked={f.tools.includes(id)} disabled={ro} onChange={(v) => { setF({ ...f, tools: v ? [...f.tools, id] : f.tools.filter((x) => x !== id) }) }} />)}</div>
        </Field>
        <ErrorNotice err={err} ns="settings.p.err" />
      </div>
    </Sheet>
  )
}

export function PresetsSection() {
  const t = useT()
  const presets = useEntry((s) => s.presets)
  const defId = useEntry((s) => s.defaultPresetId)
  const [edit, setEdit] = useState<Preset | 'new' | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  const [save, run] = useAutosave()
  const presetDesc = (p: Preset): string => { if (!p.builtin) return p.description; const k = `settings2.preset.${p.id}`; const v = t(k); return v === k ? p.description : v }
  const del = (p: Preset): void => { run(async () => { await actions.presets.remove(p.id); toast({ title: t('settings.p.deleted', { name: p.name }), tone: 'success', durationMs: 8000, action: { label: t('common.undo'), onClick: () => { void actions.presets.restore(p) } } }) }) }
  return (
    <StateGate isEmpty={presets.length === 0} onRetry={clearForcedState} onReload={clearForcedState} onKeepMine={clearForcedState} empty={<EmptyState illustration="agents" title={t('settings.p.empty')} body={t('settings.p.intro')} primary={<Button variant="accent" onClick={() => { setEdit('new') }}>{t('settings.p.new')}</Button>} />}>
      <p className={css.rowDesc}>{t('settings.p.intro')}</p>
      <Row label={t('settings2.presetCreator')} desc={t('settings2.presetCreatorDesc')}><Button variant="ghost" size="sm" icon={<IconSparkle size={14} />} onClick={() => { navigate('/session/new?mode=creator') }}>{t('settings2.presetCreator')}</Button></Row>
      <Group title={t('settings.nav.presets')} save={save} actions={<Button variant="primary" size="sm" icon={<IconPlus size={14} />} onClick={() => { setEdit('new') }}>{t('settings.p.new')}</Button>}>
        <Rows>
          {presets.map((p) => (
            <ListRow key={p.id} onClick={() => { setEdit(p) }} leading={<span className={css.provIcon} style={{ '--hue': `var(--dsx-cat-${['violet', 'indigo', 'teal', 'amber', 'rose', 'sky'][[...p.id].reduce((n, c) => n + c.charCodeAt(0), 0) % 6]})` } as React.CSSProperties}>{p.name.charAt(0)}</span>}
              title={<span>{p.name} {p.id === defId && <StatusChip status="done" label={t('settings.p.default')} />} {p.builtin && <StatusChip status="draft" label={t('settings.p.builtin')} />}</span>}
              subtitle={`${p.builtin ? presetDesc(p) : p.description} · ${t(`settings.perm.${p.permission}`)} · ${t('settings.p.tools', { n: p.tools.length })}`}
              trailing={
                <span onClick={(e) => { e.stopPropagation() }}>
                  <Menu open={menu === p.id} onClose={() => { setMenu(null) }} portal side="bottom" align="end"
                    items={[{ id: 'def', label: t('settings.p.makeDefault'), disabled: p.id === defId }, { id: 'dup', label: t('settings.p.duplicate') }, { id: 'edit', label: t('settings.p.edit') }, ...(p.builtin ? [] : [{ id: 'del', label: t('settings.p.delete'), danger: true }])]}
                    onSelect={(id) => { setMenu(null); if (id === 'def') run(() => actions.presets.setDefault(p.id)); else if (id === 'dup') run(() => actions.presets.duplicate(p.id)); else if (id === 'edit') setEdit(p); else del(p) }}
                    anchor={<Button variant="ghost" size="sm" iconOnly icon={<IconMore size={14} />} aria-label={t('common.more')} onClick={() => { setMenu(menu === p.id ? null : p.id) }} />} />
                </span>
              } />
          ))}
        </Rows>
      </Group>
      {edit && <PresetSheet key={edit === 'new' ? 'new' : edit.id} preset={edit === 'new' ? null : edit} onClose={() => { setEdit(null) }} />}
    </StateGate>
  )
}
