/** Labels manager: create, recolor, rename, merge and delete workspace labels, with the number of tasks that use each. */

import { useMemo, useRef, useState } from 'react'
import { Check, Merge, Plus, Trash2, TriangleAlert } from 'lucide-react'
import { ConfirmDialog, Dialog, QuietField, kit, Button } from '@moonweaveai/orsus-client-ui-primitives'
import { LabelDot } from './parts.tsx'
import { LABEL_MAX } from './Labels.tsx'
import { actions, useDo, useT, useWork, type Id, type Label } from './model.tsx'
import { G } from './icons.tsx'
import css from './projects.module.css'

const { cx } = kit

/** Colors offered for a label. */
export const SWATCH_TOKENS = ['var(--dsw-cat-rose)', 'var(--dsw-cat-amber)', 'var(--dsw-cat-emerald)', 'var(--dsw-cat-sky)', 'var(--dsw-cat-violet)', 'var(--dsw-cat-indigo)', 'var(--dsw-cat-teal)', 'var(--dsw-cat-fuchsia)']

/**
 * Color swatches for a label.
 * @param props.value - selected color.
 * @param props.onChange - receives the picked color.
 * @param props.label - accessible name.
 * @returns the radio group.
 */
export function Swatches({ value, onChange, label }: { value: string; onChange: (c: string) => void; label: string }) {
  return (
    <span className={css['pj-swatches']} role="radiogroup" aria-label={label}>
      {SWATCH_TOKENS.map((c, i) => (
        <button key={c} type="button" role="radio" aria-checked={value === c} aria-label={`${label} ${i + 1}`} className={css['pj-swatch']} style={{ background: c }} onClick={() => { onChange(c) }}>
          {value === c && <Check size={11} strokeWidth={3} />}
        </button>
      ))}
    </span>
  )
}

/**
 * Label dot and name, as shown in chips.
 * @param props.id - label id.
 * @returns the chip, or null for an unknown label.
 */
export function LabelChip({ id }: { id: Id }) {
  const label = useWork().labels.find(x => x.id === id)
  if (label === undefined) return null
  return <span className={css['pj-ipchip']}><LabelDot color={label.hue} />{label.name[0]}</span>
}

/**
 * The manager dialog.
 * @param props.onClose - closes the dialog.
 * @param props.onShow - shows the tasks that use a label in the list.
 * @returns the dialog.
 */
export function ManageLabelsDialog({ onClose, onShow }: { onClose: () => void; onShow: (id: Id) => void }) {
  const t = useT(); const d = useDo(); const work = useWork()
  const { labels } = work
  const [q, setQ] = useState('')
  const [name, setName] = useState('')
  const [hue, setHue] = useState(SWATCH_TOKENS[4] as string)
  const [err, setErr] = useState('')
  const [confirm, setConfirm] = useState<string | null>(null)
  const [merging, setMerging] = useState<string | null>(null)
  const rows = useMemo(() => labels.filter(x => q.trim() === '' || x.name[0].toLowerCase().includes(q.trim().toLowerCase())), [labels, q])
  const add = () => {
    if (Array.from(name.trim()).length > LABEL_MAX) { setErr(t('namesAreLimitedToP1', { p1: LABEL_MAX })); return }
    void d.act(() => actions['label.create']({ name: name.trim(), color: hue }), { ok: t('createdLabel', { p1: name.trim() }), onOk: () => { setName(''); setErr('') } })
      .then((r) => { if (!r.ok && r.status === 'invalid') setErr(t('invalidName')) })
  }
  return (
    <Dialog title={t('manageLabels2')} description={`${t('labelsBelongToTheWorkspace')} · ${t('labelsCount', { p1: labels.length })}`} width={680} closeLabel={t('close')} onClose={onClose}>
      <div className={css['pj-lbnew']}>
        <span style={{ flex: 1, display: 'flex' }} onKeyDown={(e) => { if (e.key === 'Enter') add() }}>
          <QuietField value={name} maxLength={LABEL_MAX + 20} onChange={(v) => { setName(v); setErr('') }} invalid={err !== ''} label={t('newLabelName')} placeholder={t('newLabelNameEnterTo')} size="sm" />
        </span>
        <Swatches value={hue} onChange={setHue} label={t('color')} />
        <Button variant="primary" size="sm" icon={<Plus size={16} />} onClick={add}>{t('create')}</Button>
      </div>
      {err !== '' && <p className={cx(css['t-caption'], css['pj-perr'])} role="alert" style={{ margin: 0 }}><TriangleAlert size={12} />{err}</p>}
      <QuietField value={q} onChange={setQ} placeholder={t('searchLabels')} label={t('searchLabels')} size="sm" />
      <div className={css['pj-lblist']} role="list">
        {rows.map(x => (
          <LabelRow key={x.id} def={x} uses={work.tasks.filter(y => y.labels.includes(x.id)).length} views={work.views.filter(v => v.filters?.['label']?.includes(x.id) === true).length}
            confirming={confirm === x.id} merging={merging === x.id} setConfirm={setConfirm} setMerging={setMerging}
            onShow={() => { onShow(x.id); onClose() }} />
        ))}
        {rows.length === 0 && <p className={cx(css['t-ui-reg'], css['c3'])} style={{ padding: 12 }}>{q !== '' ? t('noLabelsMatch') : t('noLabelsYetTypeA2')}</p>}
      </div>
    </Dialog>
  )
}

function LabelRow({ def: x, uses, views, confirming, merging, setConfirm, setMerging, onShow }:
{
  def: Label
  uses: number
  views: number
  confirming: boolean
  merging: boolean
  setConfirm: (id: string | null) => void
  setMerging: (id: string | null) => void
  onShow: () => void
}) {
  const t = useT(); const d = useDo(); const work = useWork()
  const [name, setName] = useState(x.name[0])
  const [err, setErr] = useState('')
  const dotRef = useRef<HTMLButtonElement>(null)
  const [colorOpen, setColorOpen] = useState(false)
  const commit = () => {
    if (name.trim() === x.name[0]) return
    void d.act(() => actions['label.rename']({ id: x.id, name: name.trim() })).then((r) => { if (r.ok) setErr(''); else { setErr(r.status === 'invalid' ? t('invalidName') : ''); setName(x.name[0]) } })
  }
  const merge = async (into: Label) => {
    const touched = work.tasks.filter(y => y.labels.includes(x.id))
    for (const y of touched) {
      const next = [...new Set(y.labels.map(k => (k === x.id ? into.id : k)))]
      await d.act(() => actions.updateTask({ id: y.id, patch: { labels: next } }))
    }
    for (const v of work.views) {
      const ls = v.filters?.['label']
      if (ls === undefined || !ls.includes(x.id)) continue
      const next = ls.map(k => (k === x.id ? into.id : k))
      await d.act(() => actions.updateView({ id: v.id, patch: { filters: { ...v.filters, label: [...new Set(next)] } } }))
    }
    await d.act(() => actions['label.delete']({ id: x.id }), { ok: t('mergedTasksNowUse', { uses: touched.length, p2: into.name[0] }) })
    setMerging(null)
  }
  return (
    <div className={css['pj-lbrow']} role="listitem" data-label={x.id}>
      <div className={css['pj-lbmain']}>
        <button ref={dotRef} type="button" className={css['pj-lbdot']} aria-label={t('changeColor')} aria-expanded={colorOpen} onClick={() => { setColorOpen(o => !o) }}><LabelDot color={x.hue} /></button>
        <kit.Popover anchor={dotRef} open={colorOpen} onClose={() => { setColorOpen(false) }} role="listbox" width={200} label={t('labelColor')}>
          <div className={css['pj-pad']}><Swatches value={x.hue} label={t('color')} onChange={(c) => { void d.act(() => actions['label.recolor']({ id: x.id, color: c })); setColorOpen(false) }} /></div>
        </kit.Popover>
        <span style={{ flex: 1, minWidth: 0, display: 'flex' }} onKeyDown={(e) => {
          // oxlint-disable-next-line typescript/no-deprecated -- keyCode 229 signals IME composition on WebKit/Electron.
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Enter') (e.target as HTMLElement).blur()
          if (e.key === 'Escape' && name !== x.name[0]) { e.stopPropagation(); setName(x.name[0]); setErr('') }
        }}>
          <QuietField value={name} label={t('labelName')} invalid={err !== ''} size="sm" onChange={(v) => { setName(v); setErr('') }} onBlur={commit} />
        </span>
        <span className={css['grow']} />
        <Button variant="ghost" size="xs" disabled={uses === 0} onClick={onShow}>{t('tasks', { n: uses })}</Button>
        <kit.IconButton icon={G.merge} size="xs" label={t('mergeIntoAnotherLabel')} onClick={() => { setMerging(merging ? null : x.id); setConfirm(null) }} />
        <kit.IconButton icon={G.trash} size="xs" label={t('deleteLabel')} onClick={() => { setConfirm(confirming ? null : x.id); setMerging(null) }} />
      </div>
      {err !== '' && <p className={cx(css['t-caption'], css['pj-perr'])} role="alert"><TriangleAlert size={12} />{err}</p>}
      {merging && (
        <div className={css['pj-lbpanel']} role="group" aria-label={t('merge')}>
          <span className={cx(css['t-ui-reg'], css['c2'])}>{t('mergeInto', { p1: x.name[0] })}</span>
          {work.labels.filter(o => o.id !== x.id).map(o => (
            <kit.Chip key={o.id} onClick={() => { void merge(o) }}><LabelDot color={o.hue} />{o.name[0]}</kit.Chip>
          ))}
          <span className={cx(css['t-caption'], css['c3'])}>{t('tasksAndSavedViewsSwitch')}</span>
        </div>
      )}
      {confirming && (
        <ConfirmDialog title={t('deleteLabel2', { p1: x.name[0] })} confirmLabel={t('deleteLabel')} cancelLabel={t('cancel')} closeLabel={t('close')} onClose={() => { setConfirm(null) }}
          onConfirm={() => { void d.act(() => actions['label.delete']({ id: x.id }), { ok: t('deletedLabel', { p1: x.name[0] }) }); setConfirm(null) }}>
          {uses > 0 ? views > 0 ? t('usedByP1TasksAndP2Views', { p1: uses, p2: views }) : t('usedByP1Tasks', { p1: uses }) : t('notUsedByAnyTask')}
        </ConfirmDialog>
      )}
      <span hidden><Trash2 size={1} /><Merge size={1} /></span>
    </div>
  )
}
