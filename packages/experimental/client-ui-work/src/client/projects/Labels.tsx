/** Label picker: multi-select with typed filter and inline creation. Labels are workspace-wide. */

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Check, Plus, Search, Tags, TriangleAlert } from 'lucide-react'
import { kit, Button, isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import { LabelDot } from './parts.tsx'
import { actions, useDo, useT, useWork, type Id } from './model.tsx'
import css from './projects.module.css'

const { cx } = kit

/** Longest label name. */
export const LABEL_MAX = 40

/**
 * Multi-select label picker. Typing filters; text that matches nothing offers "Create label", which creates and selects it.
 * @param props.value - selected label ids.
 * @param props.onChange - receives the new selection.
 * @param props.trigger - renders the anchor control.
 * @param props.onManage - opens the labels manager; omit to hide the footer button.
 * @param props.readOnly - true when the viewer cannot create or toggle.
 * @returns the trigger and its popover.
 */
export function LabelPicker({ value, onChange, trigger, onManage, readOnly, onOpenChange }: {
  value: Id[]
  onChange: (v: Id[]) => void
  trigger: (p: { ref: RefObject<HTMLButtonElement>; onClick: () => void; open: boolean }) => ReactNode
  onManage?: (() => void) | undefined
  readOnly?: boolean
  onOpenChange?: ((open: boolean) => void) | undefined
}) {
  const t = useT(); const work = useWork(); const d = useDo()
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const told = useRef(false)
  useEffect(() => {
    if (told.current === open) return
    told.current = open
    onOpenChange?.(open)
  }, [open, onOpenChange])
  const [q, setQ] = useState('')
  const [err, setErr] = useState('')
  const needle = q.trim().toLowerCase()
  const list = needle === '' ? work.labels : work.labels.filter(x => x.name[0].toLowerCase().includes(needle))
  const exact = work.labels.find(x => x.name[0].toLowerCase() === needle)
  const close = () => { setOpen(false); setQ(''); setErr('') }
  const toggle = (id: Id) => { onChange(value.includes(id) ? value.filter(x => x !== id) : [...value, id]) }
  const create = async () => {
    const result = await d.act(() => actions['label.create']({ name: q.trim() }), { ok: t('createdLabelP1', { p1: q.trim() }) })
    if (!result.ok) { if (result.status === 'invalid') setErr(t('invalidName')); return }
    if (typeof result.value === 'string') onChange([...value, result.value])
    setQ(''); setErr('')
  }
  const showCreate = needle.length > 0 && exact === undefined && readOnly !== true
  const tooLong = Array.from(q.trim()).length > LABEL_MAX
  const usesOf = (id: Id) => work.tasks.filter(x => x.labels.includes(id)).length
  return (
    <>
      {trigger({ ref, onClick: () => { if (open) close(); else setOpen(true) }, open })}
      <kit.Popover anchor={ref} open={open} onClose={close} role="listbox" width={280}>
        <div className={css['pj-selsearch']}>
          <Search size={14} />
          <input autoFocus value={q} aria-label={t('searchOrCreateALabel')} placeholder={t('searchOrCreateALabel2')} onChange={(e) => { setQ(e.target.value); setErr('') }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || isComposingKey(e)) return
              e.preventDefault()
              const only = list.length === 1 ? list[0] : undefined
              if (showCreate && !tooLong && list.length === 0) void create()
              else if (exact !== undefined) toggle(exact.id)
              else if (only !== undefined) toggle(only.id)
            }} />
        </div>
        <div className={css['pj-sellist']} aria-multiselectable>
          {list.map((x) => {
            const on = value.includes(x.id)
            return (
              <button key={x.id} type="button" role="option" aria-selected={on} tabIndex={-1} className={css['pj-selopt']} disabled={readOnly === true} onClick={() => { toggle(x.id) }}>
                <span className={css['pj-selcheck']} data-on={on}>{on && <Check size={12} strokeWidth={2.5} />}</span><LabelDot color={x.hue} />
                <span className={cx(css['grow'], css['trunc'])} style={{ textAlign: 'left' }}>{x.name[0]}</span><span className={cx(css['c3'], css['t-caption'], css['tnum'])}>{usesOf(x.id)}</span>
              </button>
            )
          })}
          {list.length === 0 && !showCreate && <div className={cx(css['t-ui-reg'], css['c3'])} style={{ padding: 12 }}>{t('noLabelsYetTypeA')}</div>}
          {showCreate && (
            <button type="button" role="option" aria-selected={false} tabIndex={-1} className={css['pj-selopt']} disabled={tooLong} onClick={() => { void create() }} data-create>
              <Plus size={14} /><span className={cx(css['grow'], css['trunc'])} style={{ textAlign: 'left' }}>{t('createLabelP1', { p1: q.trim() })}</span>
            </button>
          )}
        </div>
        {(err !== '' || tooLong) && <p className={cx(css['t-caption'], css['pj-perr'])} role="alert"><TriangleAlert size={12} />{tooLong ? t('namesAreLimitedToP1', { p1: LABEL_MAX }) : err}</p>}
        {onManage !== undefined && <div className={css['pj-pfoot2']}><Button variant="ghost" size="xs" icon={<Tags size={14} />} onClick={() => { close(); onManage() }}>{t('manageLabels')}</Button></div>}
      </kit.Popover>
    </>
  )
}
