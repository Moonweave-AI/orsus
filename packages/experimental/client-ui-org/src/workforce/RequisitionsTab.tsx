import { useState, type ReactNode } from 'react'
import { Button, IconPlusOutlineRegular, Input, SegmentedControl, Tag } from '@moonweaveai/dsh-client-ui-primitives'
import { useEscapeDismiss, useReturnFocus } from './dismiss.ts'
import { useAction } from './actions.ts'
import { STATE_TONE, formatDate, parseScopes, splitList } from './model.ts'
import type { TabProps } from './ArchivedTab.tsx'
import type { WorkforceCircleView, WorkforceRequisitionInput, WorkforceRequisitionKind, WorkforceRequisitionView } from './types.ts'
import css from './Workforce.module.css'

const DAY_MS = 86_400_000

/**
 * List requisitions, open one as a decision view, and draft a new one in a form.
 * @param props - the port, translator, rows, circles, and reload callback.
 * @returns the list with the form or decision view above it.
 */
export function RequisitionsTab({ port, t, rows, circles, onChanged }: TabProps & {
  readonly rows: readonly WorkforceRequisitionView[]
  readonly circles: readonly WorkforceCircleView[]
}): ReactNode {
  const [creating, setCreating] = useState(false)
  const [openId, setOpenId] = useState<string>()
  const open = rows.find(row => row.id === openId)
  const changed = (): void => {
    setCreating(false)
    setOpenId(undefined)
    onChanged()
  }
  return (
    <>
      <div className={css.toolbar}>
        <Button variant="outline" size="sm" icon={<IconPlusOutlineRegular size={16} />} disabled={creating} onClick={() => { setCreating(true) }}>
          {t('requisition.new')}
        </Button>
      </div>
      {creating ? <RequisitionForm port={port} t={t} circles={circles} onDone={changed} onCancel={() => { setCreating(false) }} /> : null}
      {open === undefined
        ? null
        : <RequisitionDecision port={port} t={t} row={open} onChanged={changed} onClose={() => { setOpenId(undefined) }} />}
      {rows.length === 0
        ? <p className={css.empty}>{t('requisition.empty')}</p>
        : (
          <ul className={css.list}>
            {rows.map(row => (
              <li key={row.id}>
                <button type="button" className={css.row} aria-current={row.id === openId ? 'true' : undefined} onClick={() => { setOpenId(row.id) }}
                  aria-label={t('requisition.open', { role: row.role })}>
                  <p className={css.rowTitle}>
                    <span>{row.role}</span>
                    <span className={css.role}>{row.circleName}</span>
                  </p>
                  <p className={css.rowSub}>
                    <Tag tone={STATE_TONE[row.state]}>{t(`state.${row.state}`)}</Tag>
                    <span>{t(`requisition.kind.${row.kind}`)}</span>
                    <span>{formatDate(row.createdAt)}</span>
                  </p>
                </button>
              </li>
            ))}
          </ul>
        )}
    </>
  )
}

function RequisitionDecision({ port, t, row, onChanged, onClose }: TabProps & {
  readonly row: WorkforceRequisitionView
  readonly onClose: () => void
}): ReactNode {
  const [note, setNote] = useState('')
  const action = useAction()
  const dismiss = useEscapeDismiss({ busy: action.busy, dirty: note.trim() !== '', onDismiss: onClose })
  useReturnFocus()
  const decide = (decision: 'approved' | 'rejected'): void => {
    action.run(() => port.decideRequisition({
      requisitionId: row.id, decision, revision: row.revision, ...note.trim().length === 0 ? {} : { note: note.trim() },
    }), onChanged)
  }
  const scopes = row.scopes.map(grant => `${grant.access} ${grant.id}`).join(', ')
  return (
    <section
      className={css.card}
      aria-label={t('requisition.decisionFor', { role: row.role })}
      onKeyDown={dismiss.onKeyDown}
    >
      <h2 className={css.cardTitle}>{row.role}</h2>
      {dismiss.confirming ? <p className={css.notice} role="status">{t('escape.confirm')}</p> : null}
      <p className={css.body}>{row.purpose}</p>
      <dl className={css.facts}>
        <dt>{t('field.justification')}</dt><dd>{row.justification}</dd>
        <dt>{t('field.circle')}</dt><dd>{row.circleName}</dd>
        <dt>{t('field.kind')}</dt>
        <dd>{t(`requisition.kind.${row.kind}`)}{row.expiresAt === undefined ? '' : ` · ${formatDate(row.expiresAt)}`}</dd>
        <dt>{t('field.drafter')}</dt><dd>{row.draftedBy}</dd>
        <dt>{t('field.scopes')}</dt><dd>{scopes.length === 0 ? t('value.none') : scopes}</dd>
        <dt>{t('field.tools')}</dt><dd>{row.tools.length === 0 ? t('value.none') : row.tools.join(', ')}</dd>
        <dt>{t('field.budget')}</dt>
        <dd>{row.budget.dailyCostLimitUsd === undefined ? t('value.none') : t('budget.cost', { usd: row.budget.dailyCostLimitUsd })}</dd>
        <dt>{t('field.revision')}</dt><dd>{row.revision}</dd>
        <dt>{t('field.inbox')}</dt><dd>{row.inboxItemId}</dd>
      </dl>
      {row.decision === undefined ? null : (
        <p className={css.rowSub}>
          {t(row.decision.decision === 'approved' ? 'decision.approvedBy' : 'decision.rejectedBy', { name: row.decision.by })}
          {row.decision.note === undefined ? '' : ` · ${row.decision.note}`}
        </p>
      )}
      {row.cancellation === undefined ? null : <p className={css.rowSub}>{t('decision.cancelled', { reason: row.cancellation.reason })}</p>}
      {row.canDecide ? (
        <div className={css.decision}>
          <Input aria-label={t('decision.note')} placeholder={t('decision.note')} value={note} onChange={(event) => { setNote(event.target.value) }} />
          <div className={css.inline}>
            <Button variant="primary" size="sm" disabled={action.busy} onClick={() => { decide('approved') }}>{t('decision.approve')}</Button>
            <Button variant="outline" size="sm" disabled={action.busy} onClick={() => { decide('rejected') }}>{t('decision.reject')}</Button>
          </div>
        </div>
      ) : null}
      {action.failure === undefined ? null : <p className={css.failure} role="alert">{t(action.failure)}</p>}
      <div className={css.inline}>
        <Button variant="ghost" size="sm" onClick={onClose}>{t('page.close')}</Button>
      </div>
    </section>
  )
}

function RequisitionForm({ port, t, circles, onDone, onCancel }: Pick<TabProps, 'port' | 't'> & {
  readonly circles: readonly WorkforceCircleView[]
  readonly onDone: () => void
  readonly onCancel: () => void
}): ReactNode {
  const [fields, setFields] = useState({
    role: '', purpose: '', justification: '', accountabilities: '', skills: '', tools: '', scopes: '', costLimit: '', days: '',
  })
  const [circleId, setCircleId] = useState(circles[0]?.id ?? '')
  const [kind, setKind] = useState<WorkforceRequisitionKind>('standing')
  const [invalid, setInvalid] = useState(false)
  const action = useAction()
  const dirty = Object.values(fields).some(value => value.trim() !== '')
  const dismiss = useEscapeDismiss({ busy: action.busy, dirty, onDismiss: onCancel })
  useReturnFocus()
  const set = (name: keyof typeof fields) => (event: { readonly target: { readonly value: string } }): void => {
    setFields(current => ({ ...current, [name]: event.target.value }))
  }
  const submit = (): void => {
    const scopes = parseScopes(fields.scopes)
    const cost = fields.costLimit.trim().length === 0 ? undefined : Number(fields.costLimit)
    const days = Number(fields.days)
    const bad = scopes === undefined || (cost !== undefined && !Number.isFinite(cost))
      || (kind === 'temporary' && !(Number.isFinite(days) && days > 0))
    setInvalid(bad)
    if (bad) return
    const input: WorkforceRequisitionInput = {
      role: fields.role.trim(),
      circleId,
      purpose: fields.purpose.trim(),
      accountabilities: splitList(fields.accountabilities),
      skills: splitList(fields.skills),
      tools: splitList(fields.tools),
      scopes,
      kpis: [],
      budget: cost === undefined ? {} : { dailyCostLimitUsd: cost },
      justification: fields.justification.trim(),
      kind,
      ...kind === 'temporary' ? { expiresAt: Date.now() + Math.round(days * DAY_MS) } : {},
    }
    action.run(() => port.createRequisition(input), onDone)
  }
  const ready = fields.role.trim().length > 0 && fields.purpose.trim().length > 0
    && fields.justification.trim().length > 0 && circleId.length > 0
  return (
    <form
      className={css.card}
      aria-label={t('form.title')}
      onKeyDown={dismiss.onKeyDown}
      onSubmit={(event) => { event.preventDefault(); submit() }}>
      <h2 className={css.cardTitle}>{t('form.title')}</h2>
      {dismiss.confirming ? <p className={css.notice} role="status">{t('escape.confirm')}</p> : null}
      <label className={css.field}>
        <span>{t('field.role')}</span>
        <Input value={fields.role} onChange={set('role')} />
      </label>
      <label className={css.field}>
        <span>{t('field.circle')}</span>
        <select className={css.select} value={circleId} onChange={(event) => { setCircleId(event.target.value) }}>
          {circles.map(circle => <option key={circle.id} value={circle.id}>{circle.name}</option>)}
        </select>
      </label>
      <label className={css.field}>
        <span>{t('field.purpose')}</span>
        <Input value={fields.purpose} onChange={set('purpose')} />
      </label>
      <label className={css.field}>
        <span>{t('field.justification')}</span>
        <Input value={fields.justification} onChange={set('justification')} />
      </label>
      <div className={css.field}>
        <span>{t('field.kind')}</span>
        <SegmentedControl
          id="wf-kind"
          value={kind}
          onChange={setKind}
          label={t('field.kind')}
          options={[{ value: 'standing', label: t('requisition.kind.standing') }, { value: 'temporary', label: t('requisition.kind.temporary') }]}
        />
      </div>
      {kind === 'temporary'
        ? (
          <label className={css.field}>
            <span>{t('field.days')}</span>
            <Input inputMode="decimal" value={fields.days} onChange={set('days')} />
          </label>
        )
        : null}
      <label className={css.field}>
        <span>{t('field.accountabilities')}</span>
        <Input value={fields.accountabilities} onChange={set('accountabilities')} />
      </label>
      <label className={css.field}>
        <span>{t('field.skills')}</span>
        <Input value={fields.skills} onChange={set('skills')} />
      </label>
      <label className={css.field}>
        <span>{t('field.tools')}</span>
        <Input value={fields.tools} onChange={set('tools')} />
      </label>
      <label className={css.field}>
        <span>{t('field.scopesHint')}</span>
        <textarea className={css.textarea} rows={2} value={fields.scopes} onChange={set('scopes')} />
      </label>
      <label className={css.field}>
        <span>{t('field.costLimit')}</span>
        <Input inputMode="decimal" value={fields.costLimit} onChange={set('costLimit')} />
      </label>
      {invalid ? <p className={css.failure} role="alert">{t('error.invalid')}</p> : null}
      {action.failure === undefined ? null : <p className={css.failure} role="alert">{t(action.failure)}</p>}
      <div className={css.inline}>
        <Button variant="primary" size="sm" type="submit" disabled={action.busy || !ready}>{t('form.submit')}</Button>
        <Button variant="ghost" size="sm" onClick={onCancel}>{t('page.cancel')}</Button>
      </div>
    </form>
  )
}
