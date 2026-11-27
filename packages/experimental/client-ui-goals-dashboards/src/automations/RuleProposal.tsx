/** Review the exact recorded rule and explicitly enable or discard it. */

import { useEffect, useRef, useState } from 'react'
import { Button, IconListPenOutlineRegular, Sheet, StateDot, Tag } from '@moonweaveai/dsh-client-ui-primitives'
import { Automations } from './Automations.tsx'
import { compileDraft } from './compile.ts'
import { en, type AutomationsKey } from './locales.ts'
import { failureKey, kindLabel, type AutomationsTranslate } from './model.ts'
import type { AutomationsPort } from './port.ts'
import type { RowDraft, RuleProposalRequest, RuleProposalView } from './types.ts'
import css from './RuleProposal.module.css'

interface RuleProposalProps {
  readonly request: RuleProposalRequest
  readonly accessSignal: AbortSignal | undefined
  readonly port: AutomationsPort
  readonly t: AutomationsTranslate
}

function properties(fields: RowDraft['fields'], t: AutomationsTranslate): string {
  return Object.entries(fields).map(([field, value]) => {
    const key = `field.${field}`
    const label = Object.hasOwn(en, key) ? t(key as AutomationsKey) : field
    return `${label} · ${value}`
  }).join(' / ')
}

function rows(items: readonly RowDraft[], category: 'condition' | 'action', t: AutomationsTranslate) {
  return <ol>{items.map((row, index) => <li key={index}>
    <strong>{kindLabel(t, category, row.kind)}</strong>
    {Object.keys(row.fields).length === 0 ? null : <span>{properties(row.fields, t)}</span>}
  </li>)}</ol>
}

/**
 * Load the review state, with no write until the user resolves the proposal.
 * @param props - recorded reply id, member's access lifetime, authenticated port, and locale.
 * @returns the pending review or its committed outcome.
 */
export function RuleProposal({ request, accessSignal, port, t }: RuleProposalProps) {
  const { seq, sessionId } = request
  const [view, setView] = useState<RuleProposalView>()
  const [readAttempt, retry] = useState(0)
  const [error, setError] = useState<AutomationsKey>()
  const [busy, setBusy] = useState(false)
  const [scope, setScope] = useState('')
  const [detail, setDetail] = useState(false)
  const resolving = useRef(false)
  useEffect(() => {
    if (accessSignal === undefined || port.readProposal === undefined) return
    const read = new AbortController()
    const signal = AbortSignal.any([accessSignal, read.signal])
    void port.readProposal({ sessionId, seq }, signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) setView(result.value)
      setError(result.ok ? undefined : failureKey(result.error))
    }, () => {
      if (!signal.aborted) setError('error.generic')
    })
    return () => { read.abort() }
  }, [port, accessSignal, sessionId, seq, readAttempt])

  const decide = async (kind: 'enable' | 'discard'): Promise<void> => {
    if (resolving.current || accessSignal?.aborted !== false || port.decideProposal === undefined) return
    resolving.current = true
    setBusy(true)
    setError(undefined)
    try {
      const result = await port.decideProposal({
        sessionId, seq, ...(kind === 'enable' ? { kind, scopePage: scope } : { kind }),
      }, accessSignal)
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while the request is awaited.
      if (accessSignal.aborted) return
      if (result.ok) setView(result.value)
      else {
        setError(failureKey(result.error))
        retry(attempt => attempt + 1)
      }
    } catch {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while the request is awaited.
      if (!accessSignal.aborted) setError('proposal.unconfirmed')
    } finally {
      resolving.current = false
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while the request is awaited.
      if (!accessSignal.aborted) setBusy(false)
    }
  }

  const pending = view?.kind === 'pending' ? view : undefined
  const valid = pending !== undefined && pending.pages.some(page => page.id === scope)
    && compileDraft({ ...pending.draft, scopePage: scope }, pending.limits) !== undefined
  const ruleId = view?.kind === 'enabled' ? view.ruleId : undefined
  const name = view?.kind === 'pending' ? view.draft.name : view?.name
  return <section className={css.card} aria-label={t('proposal.rule')}>
    <div className={css.header}>
      <IconListPenOutlineRegular size={20} />
      <div><span>{t('proposal.rule')}</span>{name === undefined ? null : <h3>{name}</h3>}</div>
      {view === undefined ? null : <Tag>{t(`proposal.${view.kind}`)}</Tag>}
    </div>
    {view === undefined && error === undefined ? <div role="status" aria-label={t('loading')}><StateDot state="ongoing" /></div> : null}
    {pending === undefined ? null : <>
      <dl className={css.details}>
        <dt>{t('proposal.trigger')}</dt>
        <dd><strong>{kindLabel(t, 'trigger', pending.draft.triggerKind)}</strong>
          <span>{properties(pending.draft.triggerFields, t)}</span></dd>
        <dt>{t('proposal.conditions')}</dt>
        <dd>{pending.draft.conditions.length === 0 ? t('proposal.unfiltered') : <>
          <strong>{t(pending.draft.combiner === 'all' ? 'combiner.all' : 'combiner.any')}</strong>
          {rows(pending.draft.conditions, 'condition', t)}
        </>}</dd>
        <dt>{t('proposal.actions')}</dt><dd>{rows(pending.draft.actions, 'action', t)}</dd>
      </dl>
      <label className={css.scope}>
        <span>{t('proposal.scope')}</span>
        <select value={scope} onChange={(event) => { setScope(event.target.value) }} disabled={busy}>
          <option value="">{t('proposal.chooseScope')}</option>
          {pending.pages.map(page => <option value={page.id} key={page.id}>{page.title}</option>)}
        </select>
      </label>
      {pending.pages.length === 0 ? <p className={css.notice}>{t('proposal.noScope')}</p> : null}
      {scope !== '' && !valid ? <p className={css.notice}>{t('error.invalid')}</p> : null}
    </>}
    {error === undefined ? null : <p className={css.notice} role="alert">{t(error)}</p>}
    <div className={css.actions}>
      {error !== undefined
        ? <Button size="sm" disabled={busy} onClick={() => { retry(attempt => attempt + 1) }}>{t('proposal.refresh')}</Button> : null}
      {pending === undefined ? null : <>
        <Button size="sm" disabled={busy || error === 'proposal.unconfirmed'} onClick={() => { void decide('discard') }}>{t('proposal.discard')}</Button>
        <Button size="sm" variant="accent" disabled={busy || !valid || error === 'proposal.unconfirmed'} onClick={() => { void decide('enable') }}>{t('proposal.enable')}</Button>
      </>}
      {ruleId === undefined ? null : <Button size="sm" variant="outline" onClick={() => { setDetail(true) }}>{t('proposal.open')}</Button>}
    </div>
    {ruleId === undefined || !detail ? null : <Sheet open title={t('proposal.rule')} closeLabel={t('proposal.close')}
      onClose={() => { setDetail(false) }}>
      <Automations port={port} t={t} accessSignal={accessSignal}
        detail={{ ruleId, onClose: () => { setDetail(false) }, onChanged: () => { retry(attempt => attempt + 1) } }} />
    </Sheet>}
  </section>
}
