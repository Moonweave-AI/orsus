import { useEffect, useId, useState, type ReactNode } from 'react'
import { AgentCapabilityEditor, Avatar, EmptyState, Sheet, Button, IconPlusOutlineRegular, Input, SegmentedControl, Tag } from '@moonweaveai/dsh-client-ui-primitives'
import { emptyCapabilityOptions, type LoadCapabilityOptions } from './capability-options.ts'
import type { AgentCapabilityConfig } from '@moonweaveai/dsh-experimental-resident/types'
import { useEscapeDismiss, useReturnFocus } from './dismiss.ts'
import { useAction } from './actions.ts'
import { STATE_TONE, formatDate, parseScopes, splitList } from './model.ts'
import type { TabProps } from './ArchivedTab.tsx'
import type { WorkforceCircleView, WorkforceRequisitionInput, WorkforceRequisitionKind, WorkforceRequisitionView } from './types.ts'
import css from './Workforce.module.css'

const DAY_MS = 86_400_000

/**
 * Group hiring requests by decision and assembly progress. Open each request in a sheet.
 * @param props - the port, translator, rows, circles, selection, and reload callback.
 * @returns the hiring board and the current requisition sheet.
 */
export function RequisitionsTab({
  port, t, rows, circles, onChanged, loadCapabilities, openDraft, openReview, creating, onCreate, openId, onOpen,
}: TabProps & {
  readonly loadCapabilities?: LoadCapabilityOptions | undefined
  readonly openDraft?: ((prompt: string, presetId: string) => void) | undefined
  readonly openReview?: ((row: WorkforceRequisitionView) => Promise<boolean>) | undefined
  readonly rows: readonly WorkforceRequisitionView[]
  readonly circles: readonly WorkforceCircleView[]
  readonly creating: boolean
  readonly onCreate: (open: boolean) => void
  readonly openId: string | undefined
  readonly onOpen: (id: string | undefined) => void
}): ReactNode {
  const [revising, setRevising] = useState<WorkforceRequisitionView>()
  const open = rows.find(row => row.id === openId)
  const changed = (): void => {
    onCreate(false)
    setRevising(undefined)
    onOpen(undefined)
    onChanged()
  }
  const columns = [
    { name: t('board.pending'), rows: rows.filter(row => row.state === 'requisition') },
    { name: t('workforce.assembling'), rows: rows.filter(row => row.state === 'assembly' && !row.assembled && row.cancellation === undefined) },
    { name: t('board.decided'), rows: rows.filter(row => row.state === 'rejected' || row.assembled || row.cancellation !== undefined) },
  ]
  return (
    <>
      {rows.length === 0
        ? <EmptyState illustration="agents" title={t('requisition.empty')} primary={<Button variant="primary"
          icon={<IconPlusOutlineRegular size={14} />} onClick={() => { onCreate(true) }}>{t('requisition.new')}</Button>} />
        : <div className={css.hiringBoard}>
          {columns.map(column => <section key={column.name} className={css.hiringColumn} aria-label={column.name}>
            <h2 className={css.boardHeader}>{column.name}<span>{column.rows.length}</span></h2>
            {column.rows.length === 0 ? <p className={css.boardEmpty}>{t('board.empty')}</p>
              : <ul className={css.list}>{column.rows.map(row => <li key={row.id}>
                <button type="button" className={css.requisitionCard} aria-label={t('requisition.open', { role: row.role })}
                  onClick={() => { onOpen(row.id) }}>
                  <span className={css.residentIdentity}>
                    <Avatar kind="agent" name={row.role} size={32} />
                    <span className={css.cardIdentity}><span className={css.rowTitle}>{row.role}</span>
                      <Tag tone="info">{row.circleName}</Tag></span>
                  </span>
                  <span className={css.personTop}>
                    <Tag>{t(`requisition.kind.${row.kind}`)}</Tag>
                    {row.budget.dailyCostLimitUsd !== undefined && <span className={css.rowSub}>{t('budget.cost', { usd: row.budget.dailyCostLimitUsd })}</span>}
                  </span>
                  <span className={css.personTop}>
                    <span className={css.rowSub}>{row.draftedBy} · {formatDate(row.createdAt)}</span>
                    <Tag tone={row.assembled ? 'success' : STATE_TONE[row.state]}>{t(row.assembled ? 'requisition.assembled' : `state.${row.state}`)}</Tag>
                  </span>
                </button>
              </li>)}</ul>}
          </section>)}
        </div>}
      {creating
        ? <RequisitionForm port={port} t={t} circles={circles} loadCapabilities={loadCapabilities}
          openDraft={openDraft} onDone={changed} onCancel={() => { onCreate(false) }} />
        : revising !== undefined
          ? <RequisitionForm key={revising.id} port={port} t={t} circles={circles} loadCapabilities={loadCapabilities}
            openDraft={openDraft} existing={revising} onDone={changed} onCancel={() => { setRevising(undefined) }} />
          : open !== undefined && <RequisitionDecision key={open.id} port={port} t={t} row={open}
            onOpenNative={openReview === undefined ? undefined : () => openReview(open)}
            onRevise={port.reviseRequisition === undefined || open.state !== 'requisition' ? undefined : () => { setRevising(open) }}
            onChanged={onChanged} onClose={() => { onOpen(undefined) }} />}
    </>
  )
}

/**
 * Review a requisition through the current member's authenticated Workforce controller.
 * @param props - reviewed revision and navigation or editing callbacks.
 * @returns a native conversation card or a Workforce detail sheet.
 */
export function RequisitionDecision({ port, t, row, onRevise, onChanged, onClose, onOpenNative, inConversation = false }: TabProps & {
  readonly row: WorkforceRequisitionView
  readonly onRevise?: (() => void) | undefined
  readonly onClose: () => void
  readonly onOpenNative?: (() => Promise<boolean>) | undefined
  readonly inConversation?: boolean
}): ReactNode {
  const [note, setNote] = useState('')
  const [nativeOpening, setNativeOpening] = useState(false)
  const [nativeFailure, setNativeFailure] = useState(false)
  const openNative = async (): Promise<void> => {
    if (onOpenNative === undefined || nativeOpening) return
    setNativeOpening(true)
    setNativeFailure(false)
    try {
      if (!await onOpenNative()) setNativeFailure(true)
    } catch (_error) {
      setNativeFailure(true)
    } finally {
      setNativeOpening(false)
    }
  }
  const action = useAction()
  const dismiss = useEscapeDismiss({ busy: action.busy, dirty: row.canDecide && note.trim() !== '', onDismiss: onClose })
  useReturnFocus()
  const decide = (decision: 'approved' | 'rejected'): void => {
    action.run(() => port.decideRequisition({
      requisitionId: row.id, decision, revision: row.revision, ...note.trim().length === 0 ? {} : { note: note.trim() },
    }), onChanged)
  }
  const assemble = port.assembleRequisition?.bind(port)
  const scopes = row.scopes.map(grant => `${grant.access} ${grant.id}`).join(', ')
  const content = (
    <section
      className={inConversation ? css.sessionApproval : css.card}
      aria-label={t('requisition.decisionFor', { role: row.role })}
      onKeyDown={inConversation ? undefined : dismiss.onKeyDown}
    >
      <header className={css.detailHeader}>
        <div><small>{row.id}</small><h2 className={css.cardTitle}>{row.role}</h2>
          <p className={css.rowSub}>{row.draftedBy} · {formatDate(row.createdAt)}</p></div>
        <Tag tone={row.assembled ? 'success' : STATE_TONE[row.state]}>{t(row.assembled ? 'requisition.assembled' : `state.${row.state}`)}</Tag>
      </header>
      {dismiss.confirming ? <p className={css.notice} role="status">{t('escape.confirm')}</p> : null}
      <section className={css.detailSection}>
        <h3 className={css.subTitle}>{t('field.purpose')}</h3>
        <p className={css.body}>{row.purpose}</p>
      </section>
      <dl className={css.facts}>
        <dt>{t('field.justification')}</dt><dd>{row.justification}</dd>
        <dt>{t('field.circle')}</dt><dd>{row.circleName}</dd>
        {row.probationDays !== undefined && <><dt>{t('field.probationDays')}</dt><dd>{row.probationDays}</dd></>}
        <dt>{t('field.kind')}</dt>
        <dd>{t(`requisition.kind.${row.kind}`)}{row.expiresAt === undefined ? '' : ` · ${formatDate(row.expiresAt)}`}</dd>
        <dt>{t('field.drafter')}</dt><dd>{row.draftedBy}</dd>
        <dt>{t('field.scopes')}</dt><dd>{scopes.length === 0 ? t('value.none') : scopes}</dd>
        {row.capabilities === undefined ? null : <>
          <dt>{t('capabilities.model')}</dt><dd>{row.capabilities.model}</dd>
          <dt>{t('capabilities.prompt')}</dt><dd className={css.body}>{row.capabilities.systemPrompt}</dd>
          <dt>{t('capabilities.skills')}</dt><dd>{row.capabilities.skills.join(', ') || t('value.none')}</dd>
          <dt>{t('capabilities.mcp')}</dt><dd>{row.capabilities.mcpServers.join(', ') || t('value.none')}</dd>
          <dt>{t('capabilities.plugins')}</dt><dd>{row.capabilities.plugins.join(', ') || t('value.none')}</dd>
        </>}
        <dt>{t('field.tools')}</dt><dd>{row.tools.length === 0 ? t('value.none') : row.tools.join(', ')}</dd>
        <dt>{t('field.budget')}</dt>
        <dd>{row.budget.dailyCostLimitUsd === undefined ? t('value.none') : t('budget.cost', { usd: row.budget.dailyCostLimitUsd })}</dd>
        <dt>{t('field.revision')}</dt><dd>{row.revision}</dd>
        <dt>{t('field.inbox')}</dt><dd>{row.inboxItemId}</dd>
      </dl>
      {row.accountabilities.length === 0 ? null : <section className={css.detailSection}>
        <h3 className={css.subTitle}>{t('field.accountabilities')}</h3>
        <ul className={css.bullets}>{row.accountabilities.map((item, index) => <li key={index}>{item}</li>)}</ul>
      </section>}
      {row.kpis.length === 0 ? null : <section className={css.detailSection}>
        <h3 className={css.subTitle}>{t('field.kpis')}</h3>
        <ul className={css.bullets}>{row.kpis.map((kpi, index) => <li key={index}>{kpi.metric}{kpi.target === undefined ? '' : ` · ${kpi.target}`}</li>)}</ul>
      </section>}
      {row.decision === undefined ? null : (
        <p className={css.rowSub}>
          {t(row.decision.decision === 'approved' ? 'decision.approvedBy' : 'decision.rejectedBy', { name: row.decision.by })}
          {row.decision.note === undefined ? '' : ` · ${row.decision.note}`}
        </p>
      )}
      {row.cancellation === undefined ? null : <p className={css.rowSub}>{t('decision.cancelled', { reason: row.cancellation.reason })}</p>}
      {row.canDecide ? (
        <div className={css.decision}>
          <h3 className={css.subTitle}>{t('decision.title')}</h3>
          <label className={css.field}>{t('decision.note')}
            <textarea className={css.textarea} rows={3} value={note} onChange={(event) => { setNote(event.target.value) }} />
          </label>
          <div className={css.inline}>
            <Button variant="primary" size="sm" disabled={action.busy} onClick={() => { decide('approved') }}>{t('decision.approve')}</Button>
            <Button variant="outline" size="sm" disabled={action.busy} onClick={() => { decide('rejected') }}>{t('decision.reject')}</Button>
          </div>
        </div>
      ) : null}
      {action.failure === undefined ? null : <p className={css.failure} role="alert">{t(action.failure)}</p>}
      {nativeFailure && <p className={css.failure} role="alert">{t('creator.requisitionUnavailable')}</p>}
      <div className={css.inline}>
        {row.canAssemble && assemble !== undefined && (
          <Button variant="primary" size="sm" disabled={action.busy}
            onClick={() => { action.run(() => assemble({ requisitionId: row.id, revision: row.revision }), onChanged) }}>
            {t(action.failure === undefined ? 'requisition.assemble' : 'requisition.retryAssembly')}
          </Button>
        )}
        {onRevise === undefined ? null : <Button variant="outline" size="sm" onClick={onRevise}>{t('requisition.revise')}</Button>}
        {onOpenNative !== undefined && <Button size="sm" variant="ghost" disabled={nativeOpening}
          onClick={() => { void openNative() }}>{t('requisition.reviewInConversation')}</Button>}
      </div>
    </section>
  )
  if (inConversation) return content
  return <Sheet open title={t('requisition.decisionFor', { role: row.role })} closeLabel={t('page.close')}
    onClose={() => { if (!action.busy) onClose() }}>{content}</Sheet>
}

/**
 * Edit the requisition before submission or approval.
 * @param props - validated choices, existing revision and save or cancel actions.
 * @returns structured requisition editor sheet.
 */
export function RequisitionForm({ port, t, circles, existing, onDone, onCancel, loadCapabilities, openDraft }: Pick<TabProps, 'port' | 't'> & {
  readonly circles: readonly WorkforceCircleView[]
  readonly existing?: WorkforceRequisitionView | undefined
  readonly loadCapabilities?: LoadCapabilityOptions | undefined
  readonly openDraft?: ((prompt: string, presetId: string) => void) | undefined
  readonly onDone: () => void
  readonly onCancel: () => void
}): ReactNode {
  const [now] = useState(Date.now)
  const roleSuggestions = useId()
  const [fields, setFields] = useState({
    role: existing?.role ?? '',
    purpose: existing?.purpose ?? '',
    justification: existing?.justification ?? '',
    accountabilities: existing?.accountabilities.join(', ') ?? '',
    skills: existing?.skills.join(', ') ?? '',
    tools: existing?.tools.join(', ') ?? '',
    scopes: existing?.scopes.map(grant => `${grant.kind}:${grant.id}:${grant.access}`).join('\n') ?? '',
    probationDays: existing?.probationDays === undefined ? '' : String(existing.probationDays),
    costLimit: existing?.budget.dailyCostLimitUsd === undefined ? '' : String(existing.budget.dailyCostLimitUsd),
    days: existing?.expiresAt === undefined ? '' : String(Math.max(1, Math.round((existing.expiresAt - now) / DAY_MS))),
  })
  const [circleId, setCircleId] = useState(existing?.circleId ?? circles[0]?.id ?? '')
  const [kind, setKind] = useState<WorkforceRequisitionKind>(existing?.kind ?? 'standing')
  const [capabilities, setCapabilities] = useState<AgentCapabilityConfig>(
    existing?.capabilities ?? { model: '', systemPrompt: '', skills: [], mcpServers: [], plugins: [] },
  )
  const [options, setOptions] = useState(emptyCapabilityOptions)
  const [catalogFailed, setCatalogFailed] = useState(false)
  const [catalogAttempt, setCatalogAttempt] = useState(0)
  useEffect(() => {
    if (loadCapabilities === undefined) return
    const controller = new AbortController()
    setCatalogFailed(false)
    void loadCapabilities(controller.signal).then((value) => {
      if (!controller.signal.aborted) {
        setOptions(value)
        setCatalogFailed(value.incomplete === true)
      }
    }, () => {
      if (!controller.signal.aborted) setCatalogFailed(true)
    })
    return () => { controller.abort() }
  }, [loadCapabilities, catalogAttempt])
  const [invalid, setInvalid] = useState(false)
  const action = useAction()
  const hasCapabilities = capabilities.model !== '' || capabilities.systemPrompt !== ''
    || capabilities.skills.length + capabilities.mcpServers.length + capabilities.plugins.length > 0
  const dirty = hasCapabilities || Object.values(fields).some(value => value.trim() !== '')
  const dismiss = useEscapeDismiss({ busy: action.busy, dirty, onDismiss: onCancel })
  const set = (name: keyof typeof fields) => (event: { readonly target: { readonly value: string } }): void => {
    setFields(current => ({ ...current, [name]: event.target.value }))
  }
  const submit = (): void => {
    const scopes = parseScopes(fields.scopes)
    const cost = fields.costLimit.trim().length === 0 ? undefined : Number(fields.costLimit)
    const days = Number(fields.days)
    const probationDays = fields.probationDays.trim() === '' ? undefined : Number(fields.probationDays)
    const bad = (hasCapabilities && capabilities.model === '') || scopes === undefined || (cost !== undefined && !(Number.isFinite(cost) && cost >= 0))
      || (kind === 'temporary' && !(Number.isFinite(days) && days > 0))
      || (probationDays !== undefined && (!Number.isSafeInteger(probationDays) || probationDays < 1))
    setInvalid(bad)
    if (bad || !ready || action.busy) return
    const input: WorkforceRequisitionInput = {
      role: fields.role.trim(),
      circleId,
      purpose: fields.purpose.trim(),
      accountabilities: splitList(fields.accountabilities),
      skills: hasCapabilities ? [...capabilities.skills] : splitList(fields.skills),
      ...(hasCapabilities ? { capabilities } : {}),
      tools: splitList(fields.tools),
      scopes,
      kpis: [...existing?.kpis ?? []],
      budget: {
        ...existing?.budget.dailyTokenLimit === undefined ? {} : { dailyTokenLimit: existing.budget.dailyTokenLimit },
        ...cost === undefined ? {} : { dailyCostLimitUsd: cost },
      },
      justification: fields.justification.trim(),
      kind,
      ...(probationDays === undefined ? {} : { probationDays }),
      ...kind === 'temporary' ? { expiresAt: existing?.expiresAt !== undefined
        && fields.days === String(Math.max(1, Math.round((existing.expiresAt - now) / DAY_MS)))
        ? existing.expiresAt : Date.now() + Math.round(days * DAY_MS) } : {},
    }
    if (existing !== undefined) {
      if (port.reviseRequisition === undefined) return
      const revise = port.reviseRequisition.bind(port)
      action.run(() => revise({ requisitionId: existing.id, revision: existing.revision, draft: input }), onDone)
      return
    }
    action.run(() => port.createRequisition(input), onDone)
  }
  const presetId = options.presetForRole(fields.role)
  const unknownRole = options.roleTitles !== undefined && fields.role.trim() !== '' && presetId === undefined
  const ready = fields.role.trim().length > 0 && fields.purpose.trim().length > 0
    && fields.justification.trim().length > 0 && circleId.length > 0 && !unknownRole
  const title = t(existing === undefined ? 'form.title' : 'requisition.reviseTitle')
  return (
    <Sheet open title={title} closeLabel={t('page.close')} onClose={() => { if (!action.busy) onCancel() }}>
      <form
        className={css.card}
        aria-label={t(existing === undefined ? 'form.title' : 'requisition.reviseTitle')}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && (event.target instanceof HTMLSelectElement || action.busy)) {
            event.stopPropagation()
            return
          }
          dismiss.onKeyDown(event)
        }}
        onSubmit={(event) => { event.preventDefault(); submit() }}>
        <p className={css.rowSub}>{t('form.intro')}</p>
        {dismiss.confirming ? <p className={css.notice} role="status">{t('escape.confirm')}</p> : null}
        <label className={css.field}>
          <span>{t('field.role')}</span>
          <Input data-modal-autofocus value={fields.role} onChange={set('role')}
            list={options.roleTitles === undefined ? undefined : roleSuggestions}
            aria-invalid={unknownRole || undefined}
            aria-describedby={unknownRole ? `${roleSuggestions}-hint` : undefined} />
          {options.roleTitles !== undefined && <datalist id={roleSuggestions}>
            {options.roleTitles.map(title => <option key={title} value={title} />)}
          </datalist>}
        </label>
        {unknownRole && <p id={`${roleSuggestions}-hint`} className={css.rowSub}>{t('field.roleNeedsTemplate')}</p>}
        <label className={css.field}>
          <span>{t('field.circle')}</span>
          <select className={css.select} value={circleId} onChange={(event) => { setCircleId(event.target.value) }}>
            {circles.map(circle => <option key={circle.id} value={circle.id}>{circle.name}</option>)}
          </select>
        </label>
        <label className={css.field}>
          <span>{t('field.purpose')}</span>
          <textarea className={css.textarea} rows={3} value={fields.purpose} onChange={set('purpose')} />
        </label>
        <label className={css.field}>
          <span>{t('field.justification')}</span>
          <textarea className={css.textarea} rows={2} value={fields.justification} onChange={set('justification')} />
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
        <label className={css.field}>
          <span>{t('field.probationDays')}</span>
          <Input type="number" min={1} step={1} value={fields.probationDays} onChange={set('probationDays')} />
        </label>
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
        <AgentCapabilityEditor
          value={capabilities} onChange={setCapabilities}
          options={{ ...options, plugins: options.pluginsForRole(fields.role) }} disabled={action.busy}
          labels={{ model: t('capabilities.model'), systemPrompt: t('capabilities.prompt'), skills: t('capabilities.skills'),
            mcpServers: t('capabilities.mcp'), plugins: t('capabilities.plugins'), empty: t('value.none') }}
        />
        {catalogFailed && <p role="alert">{t('capabilities.unavailable')} <Button size="sm" onClick={() => { setCatalogAttempt(value => value + 1) }}>{t('page.retry')}</Button></p>}
        {!hasCapabilities && <label className={css.field}>
          <span>{t('field.skills')}</span>
          <Input value={fields.skills} onChange={set('skills')} />
        </label>}
        {openDraft !== undefined && <>
          <Button variant="outline" size="sm" disabled={action.busy || presetId === undefined} onClick={() => {
            if (presetId !== undefined) openDraft(t('capabilities.draftPrompt', {
              role: fields.role, purpose: fields.purpose, responsibilities: fields.accountabilities,
            }), presetId)
          }}>{t('capabilities.draft')}</Button>
          {presetId === undefined && <p className={css.rowSub}>{t('capabilities.draftNeedsRole')}</p>}
        </>}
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
          <Button variant="ghost" size="sm" disabled={action.busy} onClick={onCancel}>{t('page.cancel')}</Button>
          <Button variant="primary" size="sm" type="submit" disabled={action.busy || !ready}>{t(existing === undefined ? 'form.submit' : 'requisition.reviseSubmit')}</Button>
        </div>
      </form>
    </Sheet>
  )
}
