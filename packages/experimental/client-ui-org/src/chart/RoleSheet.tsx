/** Role and assignment forms owned by the current chart selection. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, HoldToConfirm, Input, Modal, Sheet } from '@moonweaveai/dsh-client-ui-primitives'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { failureMessage, transportFailureMessage, type OrgChartTranslate } from './model.ts'
import type { OrgChartPort } from './port.ts'
import type { OrgAssignmentCandidate, OrgCircleView, OrgRoleView } from './types.ts'
import css from './OrgChart.module.css'

type Operation = 'create' | 'edit' | 'assign' | 'handoff' | 'end'

interface RoleSheetProps {
  readonly operation: Operation
  readonly circle: OrgCircleView
  readonly circles?: readonly OrgCircleView[] | undefined
  readonly role?: OrgRoleView | undefined
  readonly port: OrgChartPort
  readonly t: OrgChartTranslate
  readonly accessSignal?: AbortSignal | undefined
  readonly onClose: () => void
  readonly onSaved: () => void
}

/**
 * Edit a role or change its assignment through the authenticated chart controller.
 * @param props - operation, current circle and role, authorization lease, and completion.
 * @returns a centered assignment picker or a side sheet for the other operations.
 */
export function RoleSheet({ operation, circle, circles, role, port, t, accessSignal, onClose, onSaved }: RoleSheetProps): ReactNode {
  const [circleId, setCircleId] = useState(circle.id)
  const [name, setName] = useState(role?.name ?? '')
  const [purpose, setPurpose] = useState(role?.purpose ?? '')
  const [accountabilities, setAccountabilities] = useState(role?.accountabilities?.join('\n') ?? '')
  const editing = operation === 'create' || operation === 'edit'
  const [selection, setSelection] = useState('')
  const [candidates, setCandidates] = useState<readonly OrgAssignmentCandidate[]>()
  const [candidateFailure, setCandidateFailure] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const pending = useRef<AbortController>()
  const formId = useId()
  useEffect(() => () => { pending.current?.abort() }, [])
  const picking = operation === 'assign' || operation === 'handoff'
  useEffect(() => {
    if (!picking || port.listAssignmentCandidates === undefined) return
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([controller.signal, accessSignal])
    setCandidateFailure(undefined)
    void port.listAssignmentCandidates(signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) setCandidates(result.value)
      else setCandidateFailure(t(failureMessage(result.error).key))
    }, (error) => {
      if (!signal.aborted) setCandidateFailure(t(transportFailureMessage(error).key))
    })
    return () => { controller.abort() }
  }, [picking, port, t, accessSignal, attempt])

  const current = circle.members.find(member => member.roleId === role?.id)
  const eligible = candidates?.filter(candidate => current === undefined || current.id !== candidate.id || current.kind !== candidate.kind)
  const assignee = eligible?.find(candidate => candidateKey(candidate) === selection)
  const ready = editing ? name.trim() !== '' && purpose.trim() !== '' : operation === 'end' || assignee !== undefined
  const submit = async (): Promise<void> => {
    if (pending.current !== undefined || !ready) return
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([controller.signal, accessSignal])
    pending.current = controller
    setBusy(true)
    setFailure(undefined)
    try {
      let write: Promise<RemoteResult<object>> | undefined
      if (editing) {
        const input = {
          name: name.trim(), purpose: purpose.trim(),
          accountabilities: accountabilities.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
        }
        write = operation === 'create'
          ? port.createRole?.({ ...input, circleId }, signal)
          : role === undefined ? undefined : port.updateRole?.({ ...input, roleId: role.id }, signal)
      } else if (role !== undefined && operation === 'end') {
        write = port.endAssignment?.({ roleId: role.id }, signal)
      } else if (role !== undefined && assignee !== undefined) {
        const member = { kind: assignee.kind, id: assignee.id }
        write = operation === 'assign'
          ? port.assign?.({ roleId: role.id, member }, signal)
          : port.handoffAssignment?.({ roleId: role.id, to: member }, signal)
      }
      if (write === undefined) return
      const result = await write
      if (signal.aborted) return
      if (result.ok) onSaved()
      else setFailure(t(failureMessage(result.error).key))
    } catch (error: unknown) {
      if (!signal.aborted) setFailure(t(transportFailureMessage(error).key))
    } finally {
      pending.current = undefined
      if (!signal.aborted) setBusy(false)
    }
  }
  const title = t(`role.action.${operation}`)
  const actions = <div className={css.actions}>
    <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>{t('circle.cancel')}</Button>
    {operation === 'end'
      ? <HoldToConfirm label={t('role.confirmEnd')} disabled={busy} onConfirm={() => { void submit() }} />
      : <Button type="submit" form={formId} variant="primary" size="sm" disabled={busy || !ready}>{title}</Button>}
  </div>
  const Dialog = picking ? Modal : Sheet
  return <Dialog open title={title} closeLabel={t('circle.cancel')} onClose={() => { if (!busy) onClose() }}
    {...picking ? { footer: actions, ...(role === undefined ? {} : { description: role.name }) } : {}}>
    <form id={formId} className={css.form} aria-label={title} onSubmit={(event) => {
      event.preventDefault()
      if (operation !== 'end') void submit()
    }}>
      {operation === 'create' && circles !== undefined && <label>{t('circle.selectField')}
        <select value={circleId} disabled={busy} onChange={(event) => { setCircleId(event.target.value) }}>
          {circles.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>}
      {editing && <>
        <label>{t('role.name')}<Input data-modal-autofocus value={name} required disabled={busy} onChange={(event) => { setName(event.target.value) }} /></label>
        <label>{t('circle.purpose')}<textarea value={purpose} required disabled={busy} rows={3} onChange={(event) => { setPurpose(event.target.value) }} /></label>
        <label>{t('role.accountabilities')}<textarea value={accountabilities} disabled={busy} rows={3} onChange={(event) => { setAccountabilities(event.target.value) }} /></label>
      </>}
      {picking && <>
        {candidateFailure !== undefined && <div className={css.notice}>
          <p role="alert">{candidateFailure}</p>
          <Button variant="outline" size="sm" onClick={() => { setAttempt(value => value + 1) }}>{t('page.retry')}</Button>
        </div>}
        {eligible?.length === 0 ? <p className={css.empty}>{t('role.noCandidates')}</p>
          : <label>{t('role.member')}<select data-modal-autofocus={eligible === undefined ? undefined : true}
            value={selection} disabled={busy || eligible === undefined}
            onChange={(event) => { setSelection(event.target.value) }}>
            <option value="">{t(eligible === undefined ? 'page.loading' : 'role.pickMember')}</option>
            {eligible?.map(candidate => <option key={candidateKey(candidate)} value={candidateKey(candidate)}>{candidate.name}</option>)}
          </select></label>}
      </>}
      {operation === 'end' && <p>{t('role.endHint', { name: role?.name ?? '' })}</p>}
      {failure !== undefined && <p className={css.failure} role="alert">{failure}</p>}
      {!picking && actions}
    </form>
  </Dialog>
}

function candidateKey(candidate: OrgAssignmentCandidate): string {
  return `${candidate.kind}:${candidate.id}`
}
