import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, ConflictNotice, HoldToConfirm, SegmentedTabs, Sheet, StateDot } from '@moonweaveai/dsh-client-ui-primitives'
import { longAttribute, resolveLongListThreshold } from '../client/long-list.ts'
import { compileDraft } from './compile.ts'
import { upcomingRuns } from './schedule-preview.ts'
import {
  addAction, addCondition, blankDraft, editActionField, editActionKind, editApproval, editBinding, editCombiner, editConditionField,
  editConditionKind, editEnabled, editName, editOverlap, editScope, editTriggerField, editTriggerKind, removeAction, removeCondition,
  unlockConditions,
} from './edit.ts'
import type { AutomationsKey } from './locales.ts'
import {
  dropRule, failureKey, formatTime, kindLabel, outcomeKey, replaceRule, selectionAfterLoad, statusKey, type AutomationsTranslate,
} from './model.ts'
import type { AutomationsPort } from './port.ts'
import type {
  AutomationCard, AutomationList, AutomationRevisionView, EditorDraft, HistoryView, NamedOption, PageOption, RunNowView, TestView,
} from './types.ts'
import {
  ACTION_FIELDS, ACTION_KINDS, CONDITION_FIELDS, CONDITION_KINDS, OVERLAP_POLICIES, RETIRED_TRIGGER_KIND, TRIGGER_KINDS, fieldsFor,
  triggerSpecs,
  type FieldSpec,
} from './vocabulary.ts'
import css from './Automations.module.css'

/** One rule of the shared Automations page, opened in the page's detail pane. */
export interface AutomationsDetail {
  /** The rule to open, or undefined to create a new one. */
  readonly ruleId: string | undefined
  /** Close the detail pane after the open rule is deleted. */
  readonly onClose: () => void
  /** Tell the page that a rule was created, saved, or deleted. */
  readonly onChanged: () => void
  /** Report unsaved input, so the page refuses to dismiss it. */
  readonly onDirtyChange?: ((dirty: boolean) => void) | undefined
}

/** Port supplied by the registration owner. */
export interface AutomationsInjected {
  /** The `automationsPage` Remote namespace. */
  readonly port: AutomationsPort
}

/** Props of the automation editor. */
export interface AutomationsProps extends AutomationsInjected {
  /** Runs above which off-screen runs skip layout. Positive integer; defaults to 100. */
  readonly longListThreshold?: number
  /** Translate in the automation editor namespace. */
  readonly t: AutomationsTranslate
  /** Aborted when the member or their current permissions change. */
  readonly accessSignal?: AbortSignal | undefined
  /**
   * Show one rule inside the shared Automations page. The page owns the title and the rule list, so the
   * editor omits its own heading text, summary, and rule chooser.
   */
  readonly detail?: AutomationsDetail
}

type Gate = { readonly status: 'loading' } | { readonly status: 'failed'; readonly key: AutomationsKey } | { readonly status: 'ready' }

type EditorTab = 'edit' | 'runs' | 'history'

type HistoryState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly key: AutomationsKey }
  | { readonly status: 'ready'; readonly view: HistoryView }

/**
 * Edit a trigger, conditions, and actions, dry-run a saved rule, and read its history.
 * The first load centers a spinner. A later failure keeps the form. A superseded request cannot replace it.
 * @param props - the Remote port and translator.
 * @returns the editor, a centered spinner, or a load failure.
 */
export function Automations({ port, t, longListThreshold, accessSignal, detail }: AutomationsProps): ReactNode {
  const threshold = resolveLongListThreshold(longListThreshold)
  const [gate, setGate] = useState<Gate>({ status: 'loading' })
  const [view, setView] = useState<AutomationList | undefined>(undefined)
  const [failure, setFailure] = useState<AutomationsKey | undefined>(undefined)
  const [notice, setNotice] = useState<AutomationsKey | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState(detail?.ruleId ?? 'new')
  const [draft, setDraft] = useState<EditorDraft>(() => blankDraft(''))
  const [sample, setSample] = useState('')
  const [testResult, setTestResult] = useState<TestView | undefined>(undefined)
  const [history, setHistory] = useState<HistoryState>({ status: 'idle' })
  const [attempt, setAttempt] = useState(0)
  const [tab, setTab] = useState<EditorTab>('edit')
  const [revisions, setRevisions] = useState<readonly AutomationRevisionView[]>()
  const [revisionError, setRevisionError] = useState<AutomationsKey>()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [runNowView, setRunNowView] = useState<RunNowView | undefined>(undefined)
  const tabId = useId()
  const tabItem = (value: EditorTab) => ({ value, label: t(`tabs.${value}`), id: `${tabId}-${value}`, panelId: `${tabId}-panel-${value}` })
  const selectedRef = useRef(selected)
  const draftRef = useRef(draft)
  const edited = useRef(false)
  const baseRevision = useRef<number | undefined>(undefined)
  const viewRef = useRef<AutomationList | undefined>(undefined)
  const mutation = useRef<AbortController | undefined>(undefined)
  selectedRef.current = selected
  draftRef.current = draft
  viewRef.current = view

  const [dirty, setDirty] = useState(false)
  const reportDirty = detail?.onDirtyChange
  useEffect(() => {
    reportDirty?.(dirty)
    return () => { reportDirty?.(false) }
  }, [dirty])

  const settle = (): void => {
    setDirty(false)
    edited.current = false
    baseRevision.current = undefined
  }

  useEffect(() => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    setBusy(true)
    void port.list(signal).then((result) => {
      if (signal.aborted) return
      setBusy(false)
      if (!result.ok) {
        const key = failureKey(result.error)
        setFailure(key)
        setGate(current => current.status === 'ready' ? current : { status: 'failed', key })
        return
      }
      const intended = selectedRef.current
      const missingDetail = detail !== undefined && intended !== 'new' && !result.value.rules.some(rule => rule.id === intended)
      const next = missingDetail ? { selected: intended, draft: blankDraft('') }
        : selectionAfterLoad(result.value, intended, edited.current ? draftRef.current : undefined)
      if (!(edited.current && next.draft === draftRef.current)) settle()
      setSelected(next.selected)
      setDraft(next.draft)
      setView(result.value)
      setFailure(undefined)
      setNotice(undefined)
      setTestResult(undefined)
      setGate({ status: 'ready' })
      setSample(current => result.value.pages.some(page => page.id === current) ? current : firstPage(result.value.pages))
    }, () => {
      if (signal.aborted) return
      setBusy(false)
      setFailure('error.generic')
      setGate(current => current.status === 'ready' ? current : { status: 'failed', key: 'error.generic' })
    })
    return () => { controller.abort() }
  }, [port, attempt, accessSignal, detail !== undefined])

  useEffect(() => {
    if (gate.status !== 'ready' || selected === 'new') {
      setHistory({ status: 'idle' })
      return
    }
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    const id = selected
    setHistory({ status: 'loading' })
    void port.history({ id }, signal).then((result) => {
      if (signal.aborted) return
      setHistory(result.ok ? { status: 'ready', view: result.value } : { status: 'failed', key: failureKey(result.error) })
    }, () => {
      if (signal.aborted) return
      setHistory({ status: 'failed', key: 'error.generic' })
    })
    return () => { controller.abort() }
  }, [port, gate.status, selected, attempt, accessSignal])

  const revision = view?.rules.find(rule => rule.id === selected)?.revision
  useEffect(() => {
    const list = port.listRevisions
    if (list === undefined || revision === undefined) return
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    setRevisions(undefined)
    setRevisionError(undefined)
    void list({ id: selected }, signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) setRevisions(result.value)
      else setRevisionError(failureKey(result.error))
    }, () => { if (!signal.aborted) setRevisionError('error.generic') })
    return () => { controller.abort() }
  }, [port, selected, revision, attempt, accessSignal])

  useEffect(() => () => { mutation.current?.abort() }, [])

  const reload = (): void => { setAttempt(value => value + 1) }
  const discard = (): void => {
    settle()
    // An unsaved new rule has nothing to reload, so discarding it closes the panel.
    if (detail !== undefined && selectedRef.current === 'new') {
      reportDirty?.(false)
      detail.onClose()
      return
    }
    setNotice(undefined)
    setAttempt(value => value + 1)
  }
  const changeDraft = (next: EditorDraft): void => {
    if (!edited.current) baseRevision.current = viewRef.current?.rules.find(rule => rule.id === selectedRef.current)?.revision
    edited.current = true
    setDirty(true)
    setDraft(next)
  }
  if (view === undefined) {
    if (gate.status === 'failed') {
      return (
        <article className={css.page}>
          <div className={css.loading}>
            <p className={css.failure} role="alert">{t(gate.key)}</p>
            <Button variant="outline" size="sm" onClick={reload} disabled={busy}>{t('retry')}</Button>
          </div>
        </article>
      )
    }
    return (
      <div className={css.page}>
        <div className={css.loading} role="status" aria-label={t('loading')}><StateDot state="ongoing" /></div>
      </div>
    )
  }

  const card = view.rules.find(rule => rule.id === selected)
  const missingDetail = detail !== undefined && selected !== 'new' && card === undefined
  const readOnly = card !== undefined && (card.origin !== 'native' || !card.authorizerActive || card.editable === false)
  const begin = (): AbortSignal => {
    const controller = new AbortController()
    const signal = accessSignal === undefined ? controller.signal : AbortSignal.any([accessSignal, controller.signal])
    mutation.current?.abort()
    mutation.current = controller
    return signal
  }
  const save = (expectedRevision?: number): void => {
    /* v8 ignore next -- Save is disabled, and Keep my edits returns first, while the rule is read-only. */
    if (readOnly) return
    if (compileDraft(draft, view.limits) === undefined) {
      setNotice('error.invalid')
      return
    }
    if (selected !== 'new' && card === undefined) {
      setNotice('error.notFound')
      return
    }
    const signal = begin()
    const request = card === undefined
      ? { draft }
      : { id: card.id, expectedRevision: expectedRevision ?? baseRevision.current ?? card.revision, draft }
    setBusy(true)
    void port.save(request, signal).then((result) => {
      if (signal.aborted) return
      setBusy(false)
      if (!result.ok) {
        setNotice(saveFailure(card, failureKey(result.error)))
        return
      }
      setView(replaceRule(view, result.value))
      setSelected(result.value.id)
      setDraft(result.value.draft)
      settle()
      setNotice('saved')
      setTestResult(undefined)
      detail?.onChanged()
    }, () => {
      if (signal.aborted) return
      setBusy(false)
      setNotice(saveFailure(card, 'error.generic'))
    })
  }
  const keepMine = (): void => {
    if (card === undefined || busy || readOnly) return
    const signal = begin()
    setBusy(true)
    void port.list(signal).then((result) => {
      if (signal.aborted) return
      setBusy(false)
      if (!result.ok) { setNotice(failureKey(result.error)); return }
      const latest = result.value.rules.find(rule => rule.id === card.id)
      if (latest === undefined || latest.editable === false || !latest.authorizerActive) {
        setNotice(latest === undefined ? 'error.notFound' : 'error.forbidden')
        return
      }
      save(latest.revision)
    }, () => { if (!signal.aborted) { setBusy(false); setNotice('error.generic') } })
  }
  const restore = (target: AutomationRevisionView): void => {
    const restoreRevision = port.restoreRevision
    /* v8 ignore next -- the restore control renders only when all of these allow it and is disabled while busy. */
    if (card === undefined || restoreRevision === undefined || readOnly || busy) return
    const signal = begin()
    setBusy(true)
    setRevisionError(undefined)
    void restoreRevision({ id: card.id, revision: target.revision, expectedRevision: card.revision }, signal).then((result) => {
      if (signal.aborted) return
      setBusy(false)
      if (!result.ok) { setRevisionError(failureKey(result.error)); return }
      setView(replaceRule(view, result.value))
      setDraft(result.value.draft)
      settle()
      setNotice('revision.restored')
      setTestResult(undefined)
      detail?.onChanged()
    }, () => { if (!signal.aborted) { setBusy(false); setRevisionError('error.generic') } })
  }
  const deleteRule = (current: AutomationCard): void => {
    const signal = begin()
    setBusy(true)
    void port.deleteRule({ id: current.id, expectedRevision: current.revision }, signal).then((result) => {
      if (signal.aborted) return
      setBusy(false)
      if (!result.ok) {
        setConfirmDelete(false)
        setNotice(failureKey(result.error))
        return
      }
      const nextView = dropRule(view, current.id)
      setView(nextView)
      setSelected('new')
      setDraft(blankDraft(writablePage(nextView)))
      settle()
      setConfirmDelete(false)
      setNotice('removed')
      setTestResult(undefined)
      detail?.onChanged()
      detail?.onClose()
    }, () => {
      if (signal.aborted) return
      setBusy(false)
      setConfirmDelete(false)
      setNotice('error.generic')
    })
  }
  const openRunNow = (current: AutomationCard): void => {
    const call = port.previewRunNow
    /* v8 ignore next -- Run now renders only with these commands and is disabled while busy. */
    if (call === undefined || busy) return
    const signal = begin()
    setBusy(true)
    void call({ id: current.id }, signal).then((result) => {
      if (signal.aborted) return
      setBusy(false)
      if (!result.ok) {
        setNotice(failureKey(result.error))
        return
      }
      setNotice(undefined)
      setRunNowView(result.value)
    }, () => {
      if (signal.aborted) return
      setBusy(false)
      setNotice('error.generic')
    })
  }
  const confirmRunNow = (current: AutomationCard, preview: RunNowView): void => {
    const call = port.runNow
    /* v8 ignore next -- the confirmation opens only with that command and is disabled while busy. */
    if (call === undefined || busy) return
    const signal = begin()
    setBusy(true)
    void call({ id: current.id, confirmedRevision: preview.revision }, signal).then((result) => {
      if (signal.aborted) return
      setBusy(false)
      setRunNowView(undefined)
      setNotice(result.ok ? 'runNow.started' : failureKey(result.error))
      if (result.ok) setAttempt(value => value + 1)
    }, () => {
      if (signal.aborted) return
      setBusy(false)
      setRunNowView(undefined)
      setNotice('error.generic')
    })
  }
  const runTest = (): void => {
    if (card === undefined || !card.authorizerActive || sample === '') {
      setNotice('testEmpty')
      return
    }
    const signal = begin()
    setBusy(true)
    void port.test({ id: card.id, samplePageId: sample }, signal).then((result) => {
      if (signal.aborted) return
      setBusy(false)
      if (!result.ok) {
        setNotice(failureKey(result.error))
        return
      }
      setNotice(undefined)
      setTestResult(result.value)
    }, () => {
      if (signal.aborted) return
      setBusy(false)
      setNotice('error.generic')
    })
  }
  const disable = (current: AutomationCard): void => {
    const call = port.disable
    /* v8 ignore next -- Disable renders only with that command and is disabled while busy. */
    if (call === undefined || busy) return
    const signal = begin()
    setBusy(true)
    void call({ id: current.id, expectedRevision: current.revision }, signal).then((result) => {
      if (signal.aborted) return
      setBusy(false)
      if (!result.ok) { setNotice(failureKey(result.error)); return }
      setView(replaceRule(view, result.value))
      setDraft(result.value.draft)
      settle()
      setNotice('saved')
      detail?.onChanged()
    }, () => { if (!signal.aborted) { setBusy(false); setNotice('error.generic') } })
  }
  const choose = (id: string): void => {
    setSelected(id)
    setTab('edit')
    setNotice(undefined)
    setTestResult(undefined)
    settle()
    if (id === 'new') {
      setDraft(blankDraft(writablePage(view)))
      return
    }
    const next = view.rules.find(rule => rule.id === id)
    if (next === undefined) return
    setDraft(next.draft)
  }

  const embedded = detail !== undefined
  return (
    <article className={embedded ? `${css.page} ${css.embedded}` : css.page}>
      <header className={css.heading}>
        {detail === undefined ? <h1>{t('panel')}</h1> : <h2>{card?.name ?? t('newRule')}</h2>}
        {embedded && card === undefined && !dirty ? null : <div className={css.headerActions}>
          <Button size="sm" onClick={reload} disabled={busy}>{t('refresh')}</Button>
          <Button size="sm" onClick={discard} disabled={busy}>{t('discard')}</Button>
        </div>}
      </header>
      {detail === undefined ? <p className={css.summary}>{t('pluginSummary')}</p> : null}
      {failure === undefined ? null : <p className={css.failure} role="alert">{t(failure)}</p>}
      {notice !== 'error.conflict' ? null : <ConflictNotice title={t('revision.conflictTitle')} body={t('error.conflict')}
        reloadLabel={t('discard')} keepLabel={t('revision.keepMine')} onReload={discard} onKeepMine={keepMine} />}
      {notice === undefined || notice === 'error.conflict' ? null : <p className={css.notice} role="status">{t(notice)}</p>}
      {embedded || view.rules.length > 0 ? null : <p>{t('empty')}</p>}
      {view.truncated ? <p>{t('truncated')}</p> : null}
      {detail === undefined ? (
        <label className={css.field}>
          <span>{t('chooseRule')}</span>
          <select
            aria-label={t('chooseRule')}
            value={view.rules.some(rule => rule.id === selected) ? selected : 'new'}
            disabled={busy}
            onChange={(event) => { choose(event.target.value) }}
          >
            <option value="new">{t('newRule')}</option>
            {view.rules.map(rule => <option key={rule.id} value={rule.id}>{rule.name}</option>)}
          </select>
        </label>
      ) : null}
      {detail === undefined && card !== undefined ? <p>{card.name}</p> : null}
      {card !== undefined && card.origin !== 'native' ? <p>{t('legacyNotice')}</p> : null}
      {card !== undefined && !card.authorizerActive ? <p>{t('authorizerInactive')}</p> : null}
      {readOnly ? <p>{t('readOnly')}</p> : null}
      {detail === undefined || card === undefined ? null : <SegmentedTabs appearance="line" label={t('tabs.label')}
        items={[tabItem('edit'), tabItem('runs'), ...(port.listRevisions === undefined ? [] : [tabItem('history')])]}
        value={tab} onChange={setTab} />}
      {missingDetail ? <p role="alert">{t('error.notFound')}</p> : null}
      {(detail === undefined || tab === 'edit') && !missingDetail ? <div role={detail === undefined || card === undefined ? undefined : 'tabpanel'}
        id={`${tabId}-panel-edit`} aria-labelledby={detail === undefined || card === undefined ? undefined : `${tabId}-edit`}>
        {embedded ? <section className={css.sentence} aria-label={t('preview')}>
          <p>{t('preview')}</p>
          <div>
            <span>{kindLabel(t, 'trigger', draft.triggerKind)}</span>
            {draft.conditions.length === 0 ? null : <span>{t(draft.conditions.length === 1 ? 'preview.conditions.one' : 'preview.conditions', { count: draft.conditions.length })}</span>}
            {draft.actions.map((action, index) => <span key={`${action.kind}:${index}`}>{kindLabel(t, 'action', action.kind)}</span>)}
          </div>
        </section> : null}
        <div className={css.section}>
          <label className={css.field}>
            <span>{t('name')}</span>
            <input
              aria-label={t('name')}
              data-modal-autofocus
              value={draft.name}
              disabled={readOnly || busy}
              onChange={(event) => { changeDraft(editName(draft, event.target.value)) }}
            />
          </label>
          {card === undefined ? <label className={css.field}>
            <span>{t('scope')}</span>
            <select
              aria-label={t('chooseScope')}
              value={draft.scopePage}
              disabled={selected !== 'new' || readOnly || busy}
              onChange={(event) => { changeDraft(editScope(draft, event.target.value)) }}
            >
              {view.pages.length === 0 ? <option value="">{t('noPages')}</option> : null}
              {view.pages.map(page => <option key={page.id} value={page.id}>{page.title}</option>)}
            </select>
          </label> : <label className={css.field}>
            <span>{t('scope')}</span>
            <input aria-label={t('chooseScope')} readOnly value={card.scopeTitle} />
            <small>{t('scopeFixed')}</small>
          </label>}
          {view.teams === undefined && view.channels === undefined && draft.binding === undefined ? null : <BindingField
            binding={draft.binding} teams={view.teams ?? []} channels={view.channels ?? []} disabled={readOnly || busy}
            onChange={(binding) => { changeDraft(editBinding(draft, binding)) }} t={t}
          />}
          <div className={css.checks}>
            <label>
              <input
                type="checkbox"
                checked={draft.enabled}
                disabled={readOnly || busy}
                onChange={(event) => { changeDraft(editEnabled(draft, event.target.checked)) }}
              />
              {t('enabled')}
            </label>
            <label>
              <input
                type="checkbox"
                checked={draft.approveExternal}
                disabled={readOnly || busy}
                onChange={(event) => { changeDraft(editApproval(draft, event.target.checked)) }}
              />
              {t('approveExternal')}
            </label>
          </div>
          {card?.externalApproved === true ? <p>{t('externalApproved')}</p> : null}
        </div>
        <section className={css.section}>
          <h2>{t('trigger')}</h2>
          <label className={css.field}>
            <span>{t('triggerKind')}</span>
            <select
              aria-label={t('trigger')}
              value={draft.triggerKind}
              disabled={readOnly || busy}
              onChange={(event) => { changeDraft(editTriggerKind(draft, event.target.value)) }}
            >
              {TRIGGER_KINDS.map(kind => <option key={kind} value={kind}>{kindLabel(t, 'trigger', kind)}</option>)}
              {TRIGGER_KINDS.some(kind => kind === draft.triggerKind) ? null : (
                <option value={draft.triggerKind}>{kindLabel(t, 'trigger', draft.triggerKind)}</option>
              )}
            </select>
          </label>
          {draft.triggerKind === RETIRED_TRIGGER_KIND ? <p role="note">{t('triggerRetired')}</p> : null}
          {card?.draft.triggerKind === RETIRED_TRIGGER_KIND && card.enabled && !readOnly && port.disable !== undefined
            ? <Button variant="outline" size="sm" disabled={busy} onClick={() => { disable(card) }}>{t('disableRule')}</Button>
            : null}
          <Fields
            specs={triggerSpecs(draft.triggerKind, draft.triggerFields)}
            values={draft.triggerFields}
            disabled={readOnly || busy || draft.triggerKind === RETIRED_TRIGGER_KIND}
            onChange={(key, value) => { changeDraft(editTriggerField(draft, key, value)) }}
            t={t}
          />
          {draft.triggerKind === 'schedule' ? <UpcomingRuns draft={draft} limits={view.limits} t={t} /> : null}
          <label className={css.field}>
            <span>{t('overlap')}</span>
            <select aria-label={t('overlap')} value={draft.overlap ?? ''} disabled={readOnly || busy}
              onChange={(event) => { changeDraft(editOverlap(draft, event.target.value)) }}>
              <option value="">{t('overlap.default')}</option>
              {OVERLAP_POLICIES.map(policy => <option key={policy} value={policy}>{t(`overlap.${policy}`)}</option>)}
            </select>
          </label>
        </section>
        <section className={css.section}>
          <h2>{t('conditions')}</h2>
          {draft.conditionsLocked ? <p>{t('conditionsLocked')}</p> : null}
          {draft.conditionsLocked && !readOnly ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => { changeDraft(unlockConditions(draft)) }}
              disabled={busy}
            >{t('unlockConditions')}</Button>
          ) : null}
          <label className={css.field}>
            <span>{t('combiner')}</span>
            <select
              aria-label={t('combiner')}
              value={draft.combiner}
              disabled={readOnly || draft.conditionsLocked || busy}
              onChange={(event) => { changeDraft(editCombiner(draft, event.target.value)) }}
            >
              <option value="all">{t('combiner.all')}</option>
              <option value="any">{t('combiner.any')}</option>
            </select>
          </label>
          {draft.conditions.map((row, index) => (
            <div className={css.row} key={`${row.kind}:${String(index)}`} role="group" aria-label={t('condition.row', { index: index + 1 })}>
              <label className={css.field}>
                <span>{t('conditions')}</span>
                <select
                  aria-label={t('conditions')}
                  value={row.kind}
                  disabled={readOnly || draft.conditionsLocked || busy}
                  onChange={(event) => { changeDraft(editConditionKind(draft, index, event.target.value)) }}
                >
                  {CONDITION_KINDS.map(kind => <option key={kind} value={kind}>{kindLabel(t, 'condition', kind)}</option>)}
                </select>
              </label>
              <Fields
                specs={fieldsFor(CONDITION_FIELDS, row.kind)}
                values={row.fields}
                disabled={readOnly || draft.conditionsLocked || busy}
                onChange={(key, value) => { changeDraft(editConditionField(draft, index, key, value)) }}
                t={t}
              />
              <Button
                variant="ghost"
                size="sm"
                onClick={() => { changeDraft(removeCondition(draft, index)) }}
                disabled={readOnly || draft.conditionsLocked || busy}
              >{t('removeCondition')}</Button>
            </div>
          ))}
          <Button
            variant="outline"
            size="sm"
            onClick={() => { changeDraft(addCondition(draft)) }}
            disabled={readOnly || draft.conditionsLocked || draft.conditions.length >= view.limits.maxConditions || busy}
          >{t('addCondition')}</Button>
        </section>
        <section className={css.section}>
          <h2>{t('actions')}</h2>
          {draft.actions.map((row, index) => (
            <div className={css.row} key={`${row.kind}:${String(index)}`} role="group" aria-label={t('action.row', { index: index + 1 })}>
              <label className={css.field}>
                <span>{t('actions')}</span>
                <select
                  aria-label={t('actions')}
                  value={row.kind}
                  disabled={readOnly || busy}
                  onChange={(event) => { changeDraft(editActionKind(draft, index, event.target.value)) }}
                >
                  {ACTION_KINDS.map(kind => <option key={kind} value={kind}>{kindLabel(t, 'action', kind)}</option>)}
                </select>
              </label>
              <Fields
                specs={fieldsFor(ACTION_FIELDS, row.kind)}
                values={row.fields}
                executors={view.executors}
                disabled={readOnly || busy}
                onChange={(key, value) => { changeDraft(editActionField(draft, index, key, value)) }}
                t={t}
              />
              <Button
                variant="ghost"
                size="sm"
                onClick={() => { changeDraft(removeAction(draft, index)) }}
                disabled={readOnly || busy}
              >{t('removeAction')}</Button>
            </div>
          ))}
          <Button
            variant="outline"
            size="sm"
            onClick={() => { changeDraft(addAction(draft)) }}
            disabled={readOnly || draft.actions.length >= view.limits.maxActions || busy}
          >{t('addAction')}</Button>
        </section>
        <div className={css.toolbar}>
          <Button variant="primary" size="sm" onClick={() => { save() }} disabled={readOnly || busy}>{t('save')}</Button>
          {card !== undefined && !readOnly && port.previewRunNow !== undefined && port.runNow !== undefined ? (
            <Button variant="outline" size="sm" onClick={() => { openRunNow(card) }} disabled={busy}>{t('runNow')}</Button>
          ) : null}
          {card !== undefined && !readOnly ? (
            <Button variant="outline" size="sm" onClick={() => { setConfirmDelete(true) }} disabled={busy}>{t('remove')}</Button>
          ) : null}
        </div>
        <section className={css.section}>
          <h2>{t('test')}</h2>
          {selected === 'new' ? <p>{t('testEmpty')}</p> : null}
          <label className={css.field}>
            <span>{t('sample')}</span>
            <select aria-label={t('sample')} value={sample} disabled={busy} onChange={(event) => { setSample(event.target.value) }}>
              {view.pages.length === 0 ? <option value="">{t('noPages')}</option> : null}
              {view.pages.map(page => <option key={page.id} value={page.id}>{page.title}</option>)}
            </select>
          </label>
          <Button variant="outline" size="sm" onClick={runTest} disabled={busy}>{t('test')}</Button>
          {testResult === undefined ? null : <TestResult result={testResult} t={t} />}
        </section>
      </div> : null}
      {selected === 'new' || detail !== undefined && tab !== 'runs' ? null : (
        <section className={css.section} role={detail === undefined ? undefined : 'tabpanel'}
          id={`${tabId}-panel-runs`} aria-labelledby={detail === undefined ? undefined : `${tabId}-runs`}>
          <h2>{t('history')}</h2>
          <History history={history} t={t} threshold={threshold} />
        </section>
      )}
      {port.listRevisions === undefined || card === undefined || detail !== undefined && tab !== 'history' ? null : (
        <section className={css.section} role={detail === undefined ? undefined : 'tabpanel'}
          id={`${tabId}-panel-history`} aria-labelledby={detail === undefined ? undefined : `${tabId}-history`}>
          <h2>{t('tabs.history')}</h2>
          {revisionError === undefined ? null : <div role="alert"><p>{t(revisionError)}</p>
            <Button size="sm" variant="outline" onClick={reload}>{t('retry')}</Button>
          </div>}
          {revisions === undefined ? revisionError === undefined ? <p role="status">{t('loading')}</p> : null
            : revisions.length === 0 ? <p>{t('revision.empty')}</p> : <ol className={css.history}>
              {revisions.map(snapshot => (
                <li key={snapshot.revision} className={css.historyItem}>
                  <h3>{snapshot.name}</h3>
                  <p>{t('revision.row', { revision: snapshot.revision, date: formatTime(snapshot.savedAt) })}</p>
                  {snapshot.revision === card.revision ? <p>{t('revision.current')}</p>
                    : readOnly || port.restoreRevision === undefined ? null : <HoldToConfirm
                      label={t('revision.restore', { revision: snapshot.revision })} disabled={busy}
                      onConfirm={() => { restore(snapshot) }} />}
                </li>
              ))}
            </ol>}
        </section>
      )}
      {card === undefined || runNowView === undefined ? null : <Sheet open title={t('runNow.title')} closeLabel={t('delete.cancel')}
        onClose={() => { if (!busy) setRunNowView(undefined) }}>
        <p>{t('runNow.body', { count: runNowView.wouldRun.length })}</p>
        {runNowView.needsApproval ? <p>{t('runNow.approval')}</p> : null}
        {runNowView.disabled ? <p>{t('runNow.disabled')}</p> : null}
        <Button variant="primary" size="sm" disabled={busy} onClick={() => { confirmRunNow(card, runNowView) }}>{t('runNow.confirm')}</Button>
      </Sheet>}
      {card === undefined || !confirmDelete ? null : <Sheet open title={t('remove')} closeLabel={t('delete.cancel')}
        onClose={() => { if (!busy) setConfirmDelete(false) }}>
        <p>{t('delete.body', { name: card.name })}</p>
        <HoldToConfirm label={t('delete.hold')} disabled={busy} onConfirm={() => { deleteRule(card) }} />
      </Sheet>}
    </article>
  )
}

function BindingField({ binding, teams, channels, disabled, onChange, t }: {
  readonly binding: EditorDraft['binding']
  readonly teams: readonly NamedOption[]
  readonly channels: readonly NamedOption[]
  readonly disabled: boolean
  readonly onChange: (binding: EditorDraft['binding']) => void
  readonly t: AutomationsTranslate
}): ReactNode {
  const choices = [
    ...teams.map(option => ({ binding: { kind: 'team' as const, id: option.id }, name: t('binding.teamNamed', { name: option.name }) })),
    ...channels.map(option => ({
      binding: { kind: 'channel' as const, id: option.id }, name: t('binding.channelNamed', { name: option.name }),
    })),
  ]
  const key = (value: NonNullable<EditorDraft['binding']>): string => `${value.kind}:${value.id}`
  const value = binding === undefined ? '' : key(binding)
  return <label className={css.field}>
    <span>{t('binding')}</span>
    <select aria-label={t('binding')} value={value} disabled={disabled}
      onChange={(event) => { onChange(choices.find(choice => key(choice.binding) === event.target.value)?.binding) }}>
      <option value="">{t('binding.none')}</option>
      {choices.map(choice => <option key={key(choice.binding)} value={key(choice.binding)}>{choice.name}</option>)}
      {value === '' || choices.some(choice => key(choice.binding) === value) ? null
        : <option value={value}>{t('binding.unavailable')}</option>}
    </select>
  </label>
}

function Fields({ specs, values, executors, disabled, onChange, t }: {
  readonly executors?: readonly NamedOption[] | undefined
  readonly specs: readonly FieldSpec[]
  readonly values: Readonly<Record<string, string>>
  readonly disabled: boolean
  readonly onChange: (key: string, value: string) => void
  readonly t: AutomationsTranslate
}): ReactNode {
  return specs.map(spec => (
    <label className={css.field} key={spec.key}>
      <span>{t(spec.label)}</span>
      {spec.key === 'resident' && executors !== undefined ? (
        <select aria-label={t(spec.label)} value={values[spec.key] ?? ''} disabled={disabled}
          onChange={(event) => { onChange(spec.key, event.target.value) }}>
          <option value="">{t('executor.choose')}</option>
          {executors.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
          {[values[spec.key] ?? ''].filter(id => id !== '' && !executors.some(option => option.id === id))
            .map(id => <option key={id} value={id}>{t('executor.unavailable', { id })}</option>)}
        </select>
      ) : spec.input === 'select' ? (
        <select
          aria-label={t(spec.label)}
          value={values[spec.key] ?? ''}
          disabled={disabled}
          onChange={(event) => { onChange(spec.key, event.target.value) }}
        >
          {spec.options.map(option => <option key={option.id} value={option.id}>{t(option.label)}</option>)}
        </select>
      ) : (
        <input
          aria-label={t(spec.label)}
          value={values[spec.key] ?? ''}
          disabled={disabled}
          onChange={(event) => { onChange(spec.key, event.target.value) }}
        />
      )}
    </label>
  ))
}

function UpcomingRuns({ draft, limits, t }: {
  readonly draft: EditorDraft
  readonly limits: AutomationList['limits']
  readonly t: AutomationsTranslate
}): ReactNode {
  const runs = upcomingRuns(draft, limits, Date.now(), 3)
  return (
    <div>
      <p>{t('schedule.next')}</p>
      {runs.length === 0 ? <p>{t('schedule.nextNone')}</p> : <ul>{runs.map(at => <li key={at}>{formatTime(at)}</li>)}</ul>}
    </div>
  )
}

function TestResult({ result, t }: { readonly result: TestView; readonly t: AutomationsTranslate }): ReactNode {
  const ran = result.wouldRun.length === 0 ? t('testNone') : `${t('testWouldRun')} ${result.wouldRun.map(kind => kindLabel(t, 'action', kind)).join(', ')}`
  return (
    <div>
      <p>{t('dryRun')}</p>
      <p>{result.matched ? t('testMatched') : t('testUnmatched')}</p>
      <p>{result.conditionsPassed ? t('testConditionsPassed') : t('testConditionsFailed')}</p>
      <p>{ran}</p>
      <p>{result.needsApproval ? t('testNeedsApproval') : t('testNoApproval')}</p>
    </div>
  )
}

function History({ history, t, threshold }: {
  readonly history: HistoryState
  readonly t: AutomationsTranslate
  readonly threshold: number
}): ReactNode {
  if (history.status === 'idle' || history.status === 'loading') {
    return <div role="status" aria-label={t('loading')}><StateDot state="ongoing" /></div>
  }
  if (history.status === 'failed') return <p className={css.failure} role="alert">{t(history.key)}</p>
  if (history.view.runs.length === 0) return <p>{t('historyEmpty')}</p>
  return (
    <ul className={css.history} aria-label={t('history')} data-long={longAttribute(history.view.runs.length, threshold)}>
      {history.view.runs.map(run => (
        <li className={css.historyItem} key={run.id}>
          <p>{formatTime(run.startedAt)} {t(outcomeKey(run.outcome))}{run.manualBy === undefined ? '' : ` · ${t('run.manual')}`}</p>
          {run.finishedAt === undefined ? null : <p>{formatTime(run.finishedAt)}</p>}
          {run.reason === undefined ? null : <p>{run.reason}</p>}
          <ul className={css.receipts}>
            {run.receipts.map(receipt => (
              <li key={`${run.id}:${String(receipt.index)}`}>
                {receipt.durationMs === undefined ? null : <span> {t('receipt.duration', { ms: receipt.durationMs })}</span>}
                {receipt.sessionId === undefined ? null : <span> {t('receipt.session', { id: receipt.sessionId })}</span>}
                {receipt.detail === undefined
                  ? t('receipt.line', { index: receipt.index, kind: kindLabel(t, 'action', receipt.kind), status: t(statusKey(receipt.status)) })
                  : t('receipt.detail', {
                    index: receipt.index,
                    kind: kindLabel(t, 'action', receipt.kind),
                    status: t(statusKey(receipt.status)),
                    detail: receipt.detail,
                  })}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  )
}

/** A save with no stored card may have created the rule before the failure, so it asks for a refresh. */
function saveFailure(card: AutomationCard | undefined, key: AutomationsKey): AutomationsKey {
  return card === undefined && key === 'error.generic' ? 'error.createUnknown' : key
}

function writablePage(view: AutomationList): string {
  return view.pages.find(page => page.canWrite)?.id ?? ''
}

function firstPage(pages: readonly PageOption[]): string {
  return pages[0]?.id ?? ''
}
