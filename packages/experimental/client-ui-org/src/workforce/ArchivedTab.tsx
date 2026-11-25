import { useId, useState, type ReactNode } from 'react'
import { Avatar, Button, EmptyState, Modal, Sheet } from '@moonweaveai/dsh-client-ui-primitives'
import { OffboardingProgress } from './OffboardingProgress.tsx'
import { useAction } from './actions.ts'
import { formatDate, type WorkforceTranslate } from './model.ts'
import type { WorkforcePort } from './port.ts'
import type { WorkforceArchivedView, WorkforceProposalView } from './types.ts'
import css from './Workforce.module.css'

/** Props shared by the Workforce tabs. */
export interface TabProps {
  /** The `workforcePage` Remote namespace. */
  readonly port: WorkforcePort
  /** Translate in the Workforce namespace. */
  readonly t: WorkforceTranslate
  /** Called after a change succeeded so the page reloads its lists. */
  readonly onChanged: () => void
}

/**
 * List archived residents. Each row proposes a rehire with a reason; a pending rehire request is approved or
 * declined in place, and approval reassembles the resident from its latest charter.
 * @param props - the port, translator, rows, and reload callback.
 * @returns the archived list.
 */
export function ArchivedTab({ port, t, rows, onChanged }: TabProps & { readonly rows: readonly WorkforceArchivedView[] }): ReactNode {
  if (rows.length === 0) return <EmptyState illustration="agents" title={t('archived.empty')} />
  return (
    <ul className={css.list}>
      {rows.map(row => <ArchivedRow key={row.residentId} port={port} t={t} row={row} onChanged={onChanged} />)}
    </ul>
  )
}

function ArchivedRow({ port, t, row, onChanged }: TabProps & { readonly row: WorkforceArchivedView }): ReactNode {
  const [open, setOpen] = useState(false)
  const [receiptOpen, setReceiptOpen] = useState(false)
  return (
    <li className={css.archivedRow}>
      <div className={css.residentIdentity}>
        <Avatar kind="agent" size={32} name={row.name} />
        <div>
          <p className={css.rowTitle}>{row.name}</p>
          <p className={css.rowSub}>
            <span>{row.role}</span><span>{row.circleName}</span>
            <span>{t('archived.at', { date: formatDate(row.archivedAt) })}</span>
          </p>
        </div>
      </div>
      <div className={css.inline}>
        {row.offboardingProgress !== undefined && <Button variant="ghost" size="sm" onClick={() => { setReceiptOpen(true) }}>
          {t('offboarding.receipt')}
        </Button>}
        {row.rehire === undefined
          ? <Button variant="ghost" size="sm" onClick={() => { setOpen(true) }}>{t('rehire.open')}</Button>
          : <ProposalDecision port={port} t={t} proposal={row.rehire} onChanged={onChanged} />}
      </div>
      {receiptOpen && row.offboardingProgress !== undefined && <Sheet open title={t('offboarding.receiptFor', { name: row.name })}
        closeLabel={t('page.close')} onClose={() => { setReceiptOpen(false) }}>
        <OffboardingProgress progress={row.offboardingProgress} t={t} />
      </Sheet>}
      {open && row.rehire === undefined && <RehireSheet port={port} t={t} row={row}
        onClose={() => { setOpen(false) }} onChanged={onChanged} />}
    </li>
  )
}

function RehireSheet({ port, t, row, onChanged, onClose }: TabProps & {
  readonly row: WorkforceArchivedView
  readonly onClose: () => void
}): ReactNode {
  const [detail, setDetail] = useState('')
  const action = useAction()
  const formId = useId()
  const submit = (): void => {
    if (detail.trim() === '') return
    action.run(() => port.proposeRehire({ residentId: row.residentId, detail: detail.trim() }), () => {
      onClose()
      onChanged()
    })
  }
  return <Modal open title={t('rehire.open')} closeLabel={t('page.close')} onClose={() => { if (!action.busy) onClose() }}
    description={t('rehire.hint')} footer={<>
      <Button variant="ghost" disabled={action.busy} onClick={onClose}>{t('page.cancel')}</Button>
      <Button type="submit" form={formId} variant="accent" disabled={action.busy || detail.trim() === ''}>{t('rehire.propose')}</Button>
    </>}>
    <form id={formId} className={css.detailSection} onSubmit={(event) => { event.preventDefault(); submit() }}>
      <label className={css.field}>
        {t('rehire.detail', { name: row.name })}
        <textarea className={css.textarea} rows={3} data-modal-autofocus placeholder={t('rehire.placeholder')} value={detail}
          disabled={action.busy} onChange={(event) => { setDetail(event.target.value) }} />
      </label>
      {action.failure !== undefined && <p className={css.failure} role="alert">{t(action.failure)}</p>}
    </form>
  </Modal>
}

/**
 * Show a pending offboarding or rehire request with approval and dismissal, including after inbox approval.
 * @param props - the port, translator, proposal, and reload callback.
 * @returns the request summary and its buttons.
 */
export function ProposalDecision({ port, t, proposal, onChanged }: TabProps & { readonly proposal: WorkforceProposalView }): ReactNode {
  const action = useAction()
  const decide = (decision: 'approved' | 'rejected'): void => {
    action.run(() => port.decideProposal({ proposalId: proposal.id, decision }), onChanged)
  }
  return (
    <div className={css.decision}>
      <p className={css.rowSub}>
        <span>{t(proposal.type === 'rehire' ? 'proposal.rehire' : 'proposal.offboarding')}</span>
        <span>{proposal.detail}</span>
        <span>{t('proposal.inbox', { id: proposal.inboxItemId })}</span>
        {proposal.state === 'approved' ? <span>{t('proposal.approved')}</span> : null}
      </p>
      {proposal.canDecide
        ? (
          <div className={css.inline}>
            <Button variant="primary" size="sm" disabled={action.busy} onClick={() => { decide('approved') }}>{t('decision.approve')}</Button>
            <Button variant="outline" size="sm" disabled={action.busy} onClick={() => { decide('rejected') }}>{t('decision.reject')}</Button>
          </div>
        )
        : null}
      {action.failure === undefined ? null : <p className={css.failure} role="alert">{t(action.failure)}</p>}
    </div>
  )
}
