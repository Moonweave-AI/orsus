/**
 * Task plan and agreement fields on the task management surface.
 * @module @moonweaveai/cantilune-client-ui-space/client/SpaceTaskManagement
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, IconCheckOutlineRegular, IconChecklistOutlineRegular, IconChevronDownOutlineRegular, IconRefreshOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import css from './SpacePage.module.css'
import { SpaceValuePicker } from './SpaceDocumentBlocks.tsx'
import type { SpaceTranslate } from './SpacePage.tsx'

export function ManagementField({ label, icon, children }: {
  readonly label: string
  readonly icon: ReactNode
  readonly children: ReactNode
}) {
  return <div className={css.managementField}>
    <span className={css.managementLabel}>{icon}<span>{label}</span></span>
    <div className={css.managementValue}>{children}</div>
  </div>
}

export function PlanEditor({
  items,
  t,
  onAdd,
  onAccept,
  onDrop,
  onCancel,
  onReopen,
}: {
  readonly items: readonly { id: string; title: string; planRevision: number; state: string; weight: number }[]
  readonly t: SpaceTranslate
  readonly onAdd: (title: string, weight: number, parentId: string | null) => void
  readonly onAccept: (id: string) => void
  readonly onDrop: (id: string) => void
  readonly onCancel: (reason: string) => void
  readonly onReopen: (reason: string) => void
}) {
  const [title, setTitle] = useState('')
  const [reason, setReason] = useState('')
  const [weight, setWeight] = useState(1)
  const [parentId, setParentId] = useState('')
  const current = items.reduce((max, item) => Math.max(max, item.planRevision), 0)
  const older = items.filter(item => item.planRevision < current && item.state === 'accepted')
  return (
    <section className={css.managementSection} aria-label={t('plan.add')}>
      <div className={css.managementFields}>
        <ManagementField label={t('plan.add')} icon={<IconChecklistOutlineRegular size={15} />}>
          <input className={css.agentInlineInput} aria-label={t('plan.add')} value={title}
            onChange={(event) => { setTitle(event.target.value) }} />
        </ManagementField>
        <ManagementField label={t('plan.weight')} icon={<IconChecklistOutlineRegular size={15} />}>
          <div className={css.weightControl}>
            <input className={css.agentInlineInput} aria-label={t('plan.weight')} type="number" min={0} step={1} value={weight}
              onChange={(event) => { setWeight(Number(event.target.value)) }} />
            <Button size="sm" variant="ghost" aria-label={t('plan.increaseWeight')} onClick={() => { setWeight(weight + 1) }}>
              <IconChevronDownOutlineRegular className={css.increaseWeight} size={14} />
            </Button>
            <Button size="sm" variant="ghost" aria-label={t('plan.decreaseWeight')} disabled={weight <= 0}
              onClick={() => { setWeight(weight - 1) }}><IconChevronDownOutlineRegular size={14} /></Button>
          </div>
        </ManagementField>
        <ManagementField label={t('plan.parent')} icon={<IconChecklistOutlineRegular size={15} />}>
          <SpaceValuePicker label={t('plan.parent')} value={parentId} locked={false} t={t}
            options={[{ id: '', label: t('db.none'), icon: <IconChecklistOutlineRegular /> },
              ...items.filter(item => item.planRevision === current && item.state !== 'dropped').map(item => ({
                id: item.id, label: item.title, icon: <IconChecklistOutlineRegular />,
              }))]} onSelect={setParentId} />
        </ManagementField>
      </div>
      <div className={css.managementActions}>
        <Button size="sm" variant="ghost" disabled={title.trim() === '' || !Number.isInteger(weight) || weight < 0}
          onClick={() => { onAdd(title, weight, parentId === '' ? null : parentId); setTitle('') }}>
          <IconChecklistOutlineRegular size={15} />{t('plan.add')}
        </Button>
      </div>
      {items.filter(item => item.planRevision === current).map(item => (
        <div key={item.id} className={css.planItem}>
          <div className={css.planItemTitle}><IconChecklistOutlineRegular size={15} /><span>{item.title}</span>
            <small>{item.weight} · {item.state === 'accepted' ? t('plan.accepted') : item.state === 'dropped' ? t('plan.dropped') : t('plan.pending')}</small>{item.state === 'accepted' ? <IconCheckOutlineRegular size={15} /> : null}</div>
          <div className={css.managementActions}>
            <Button size="sm" variant="ghost" aria-label={`${t('plan.accept')} ${item.id.slice(0, 8)}`}
              onClick={() => { onAccept(item.id) }}>{t('plan.accept')}</Button>
            <Button size="sm" variant="ghost" aria-label={`${t('plan.drop')} ${item.id.slice(0, 8)}`}
              onClick={() => { onDrop(item.id) }}>{t('plan.drop')}</Button>
          </div>
        </div>
      ))}
      {older.map(item => <p className={css.note} key={item.id}>{item.planRevision} {item.title}</p>)}
      <ManagementField label={t('task.cancel')} icon={<IconRefreshOutlineRegular size={15} />}>
        <input className={css.agentInlineInput} aria-label={t('task.cancelAction')} value={reason}
          onChange={(event) => { setReason(event.target.value) }} />
      </ManagementField>
      <div className={css.managementActions}>
        <Button size="sm" variant="ghost" disabled={reason.trim() === ''} onClick={() => { onCancel(reason) }}>{t('task.cancelAction')}</Button>
        <Button size="sm" variant="ghost" disabled={reason.trim() === ''} onClick={() => { onReopen(reason) }}>{t('task.reopenAction')}</Button>
      </div>
    </section>
  )
}

export function AgreementField({ value, revision, label, icon, onCommit }: {
  value: string
  revision: number
  label: string
  icon: ReactNode
  onCommit: (value: string, expectedRevision: number, originalValue: string) => void
}) {
  const [text, setText] = useState(value)
  const focused = useRef(false)
  const base = useRef(revision)
  const original = useRef(value)
  useEffect(() => {
    if (!focused.current) setText(value)
  }, [value])
  return <label>
    <span>{icon}{label}</span>
    <textarea aria-label={label} placeholder={label} value={text}
      onFocus={() => { focused.current = true; base.current = revision; original.current = value }}
      onChange={(event) => { setText(event.target.value) }}
      onBlur={() => {
        focused.current = false
        if (text !== original.current) onCommit(text, base.current, original.current)
      }} />
  </label>
}
