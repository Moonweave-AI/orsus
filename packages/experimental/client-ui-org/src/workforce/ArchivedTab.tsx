import { useState, type ReactNode } from 'react'
import { Button, Input } from '@moonweaveai/dsh-client-ui-primitives'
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
  if (rows.length === 0) return <p className={css.empty}>{t('archived.empty')}</p>
  return (
    <ul className={css.list}>
      {rows.map(row => <ArchivedRow key={row.residentId} port={port} t={t} row={row} onChanged={onChanged} />)}
    </ul>
  )
}

function ArchivedRow({ port, t, row, onChanged }: TabProps & { readonly row: WorkforceArchivedView }): ReactNode {
  const [detail, setDetail] = useState('')
  const action = useAction()
  const propose = (): void => {
    action.run(() => port.proposeRehire({ residentId: row.residentId, detail: detail.trim() }), onChanged)
  }
  return (
    <li className={css.card}>
      <p className={css.rowTitle}>
        <span>{row.name}</span>
        <span className={css.role}>{row.role}</span>
      </p>
      <p className={css.rowSub}>
        <span>{row.circleName}</span>
        <span>{t('archived.at', { date: formatDate(row.archivedAt) })}</span>
      </p>
      {row.rehire === undefined
        ? (
          <div className={css.inline}>
            <Input
              aria-label={t('rehire.detail', { name: row.name })}
              placeholder={t('rehire.placeholder')}
              value={detail}
              onChange={(event) => { setDetail(event.target.value) }}
            />
            <Button variant="outline" size="sm" disabled={action.busy || detail.trim().length === 0} onClick={propose}>
              {t('rehire.propose')}
            </Button>
          </div>
        )
        : <ProposalDecision port={port} t={t} proposal={row.rehire} onChanged={onChanged} />}
      {action.failure === undefined ? null : <p className={css.failure} role="alert">{t(action.failure)}</p>}
    </li>
  )
}

/**
 * Show one pending offboarding or rehire request with approve and decline buttons that decide it in the inbox.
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
            {proposal.state === 'open'
              ? <Button variant="outline" size="sm" disabled={action.busy} onClick={() => { decide('rejected') }}>{t('decision.reject')}</Button>
              : null}
          </div>
        )
        : null}
      {action.failure === undefined ? null : <p className={css.failure} role="alert">{t(action.failure)}</p>}
    </div>
  )
}
