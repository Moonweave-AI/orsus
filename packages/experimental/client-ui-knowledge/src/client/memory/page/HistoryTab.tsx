/** History tab: what was true on a day, optionally as it was known then, with each fact's versions. */

import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import { Button, EmptyState, ErrorState, SkeletonRows, kit, Tag, Input, Menu } from '@moonweaveai/orsus-client-ui-primitives'
import type { MemoryExplorerFact, MemoryExplorerFactHistoryResult, MemoryExplorerListRequest } from '../../../types.ts'
import type { KnowledgePort } from '../../port.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import {
  dayValue, endOfDay, firstRecorded, isCurrent, scopeKey, scopeLabel, shortDate,
  shortDateTime, versionChains, versionNumber, type VersionChain,
} from './data.ts'
import { MemoryIcon } from '../design/icons.tsx'
import { Glyph } from './glyph.tsx'
import css from './MemoryPage.module.css'

/** Props of {@link HistoryTab}. */
export interface HistoryTabProps {
  readonly port: KnowledgePort
  readonly lease: AbortSignal
  readonly t: KnowledgeTranslate
  /** All loaded facts including replaced versions; supplies chains and quick dates. */
  readonly facts: readonly MemoryExplorerFact[]
  /** Display names of scopes, keyed by `<layer>:<id>`. */
  readonly scopeNames?: Readonly<Record<string, string>> | undefined
  /** Selected scope key, or `all`. */
  readonly scope: string
  /** Bumps after a mutation so the snapshot is read again. */
  readonly revision: number
  readonly initialFactId?: string | undefined
  readonly onOpenFact: (factId: string) => void
}

/**
 * Render the point-in-time list.
 * @param props - port, lease, translator, loaded facts, scope and fact opener.
 * @returns the History tab.
 */
export function HistoryTab({
  port, lease, t, facts, scopeNames, scope, revision, initialFactId, onOpenFact,
}: HistoryTabProps): ReactElement {
  const today = dayValue(new Date())
  const [validAt, setValidAt] = useState(today)
  const [useRecorded, setUseRecorded] = useState(false)
  const [recordedAt, setRecordedAt] = useState(today)
  const [expanded, setExpanded] = useState<string | null | undefined>(initialFactId)
  const [loaded, setLoaded] = useState<{ readonly days: string; readonly facts: readonly MemoryExplorerFact[] }>()
  const asked = useRecorded ? `${validAt} ${recordedAt}` : validAt
  // Rows read for other days are not shown under this caption.
  const rows = loaded?.days === asked ? loaded.facts : null
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([lease, controller.signal])
    setFailed(false)
    const request: MemoryExplorerListRequest = {
      layer: 'all',
      includeArchived: true,
      asOf: endOfDay(validAt),
      ...(useRecorded ? { recordedBy: endOfDay(recordedAt) } : {}),
      limit: 150,
    }
    // Every page is read before filtering: the request has no scope id, and a partial list would miscount.
    const read = async (): Promise<void> => {
      let result = await port.listMemories(request, signal)
      const all: MemoryExplorerFact[] = []
      while (!signal.aborted) {
        if (!result.ok) {
          setFailed(true)
          return
        }
        all.push(...result.value.facts)
        if (result.value.next === undefined) {
          setLoaded({ days: asked, facts: all })
          return
        }
        result = await port.listMemories({ ...request, after: result.value.next, lite: true }, signal)
      }
    }
    void read().catch((_readError: unknown) => {
      // A rejected read and a failed result show the same retry panel.
      if (!signal.aborted) setFailed(true)
    })
    return () => { controller.abort() }
  }, [port, lease, validAt, useRecorded, recordedAt, asked, revision, attempt])

  const chainOf = useMemo(() => versionChains(facts), [facts])
  const days = useMemo(() => [...new Set(facts.map(fact => dayValue(new Date(fact.validFrom))))]
    .filter(day => day < today)
    .sort(), [facts, today])
  const presets = days.slice(-3)
  const earliest = days[0]
  // Memories with several versions come first, then the latest start day.
  const shown = (rows ?? []).filter(fact => scope === 'all' || scopeKey(fact.scopeLayer, fact.scopeId) === scope)
    .sort((a, b) => Number(chainOf(b).length > 1) - Number(chainOf(a).length > 1) || b.validFrom.localeCompare(a.validFrom))
  const open = expanded === null
    ? undefined
    : shown.find(fact => fact.id === expanded)?.id
      ?? shown.find(fact => chainOf(fact).length > 1)?.id
      ?? shown[0]?.id

  const dateInput = (label: string, value: string, onChange: (day: string) => void): ReactElement => (
    <Input
      type="date"
      className={css.dateInput as string}
      aria-label={label}
      value={value}
      {...(earliest === undefined ? {} : { min: earliest })}
      max={today}
      onChange={(event) => { if (event.target.value !== '') onChange(event.target.value) }}
    />
  )

  return (
    <div className={css.stack}>
      <div className={css.asof}>
        <div className={css.asofRow}>
          <label className={css.dateField}>
            <Glyph name="calendar" size={14} />
            <span className={css.ui} data-tone="secondary">{t('memory.page.asOf')}</span>
            {dateInput(t('memory.page.asOfDate'), validAt, setValidAt)}
          </label>
          <div className={css.dateField}>
            <kit.Switch
              size="sm"
              checked={useRecorded}
              onChange={(next) => {
                setUseRecorded(next)
                if (next) setRecordedAt(validAt)
              }}
              label={t('memory.page.knewThen')}
            />
            <span className={css.uiReg} data-tone="secondary">{t('memory.page.knewThen')}</span>
            {useRecorded && dateInput(t('memory.page.recordedBy'), recordedAt, setRecordedAt)}
          </div>
        </div>
        <div className={css.presets} role="group" aria-label={t('memory.page.quickDates')}>
          {[...presets, today].map(day => (
            <kit.Chip
              key={day}
              on={validAt === day}
              onClick={() => {
                setValidAt(day)
                if (useRecorded) setRecordedAt(day)
              }}
            >
              {day === today
                ? t('memory.page.today', { date: shortDate(t, `${day}T12:00:00`, 'memory.page.quickDay') })
                : shortDate(t, `${day}T12:00:00`, 'memory.page.quickDay')}
            </kit.Chip>
          ))}
        </div>
        <p className={css.caption}>
          {useRecorded
            ? t('memory.page.showingKnown', { valid: validAt, recorded: recordedAt, count: shown.length })
            : t('memory.page.showing', { date: validAt, count: shown.length })}
        </p>
      </div>

      {failed
        ? (
          <ErrorState
            title={t('memory.page.errorTitle')}
            desc={t('memory.page.errorBody')}
            retryLabel={t('memory.page.retry')}
            onRetry={() => { setAttempt(value => value + 1) }}
          />
        )
        : rows === null
          ? <SkeletonRows rows={5} label={t('memory.page.loading')} />
          : shown.length === 0
            ? (
              <EmptyState
                illustration="history"
                title={t('memory.page.noneOnDate')}
                body={t('memory.page.noneOnDateBody')}
                action={validAt === today ? undefined : (
                  <Button size="md" variant="primary" onClick={() => { setValidAt(today); if (useRecorded) setRecordedAt(today) }}>
                    {t('memory.page.showToday')}
                  </Button>
                )}
              />
            )
            : (
              <div className={css.hlist} role="list">
                {shown.map((fact) => {
                  const chain = chainOf(fact)
                  const isOpen = open === fact.id
                  const end = fact.validTo ?? fact.invalidAt
                  return (
                    <div key={fact.id} className={css.hrow} role="listitem">
                      <button
                        type="button"
                        className={css.hrowButton}
                        aria-expanded={isOpen}
                        onClick={() => { setExpanded(isOpen ? null : fact.id) }}
                      >
                        <MemoryIcon name={isOpen ? 'chevron-down' : 'chevron-right'} size={14} />
                        <span className={css.grow}>
                          <span className={css.ui}>{fact.statement}</span>
                          <span className={css.captionNumeric}>
                            {t('memory.page.historyMeta', {
                              layer: scopeLabel(t, scopeNames, fact.scopeLayer, fact.scopeId),
                              version: versionNumber(chain, fact),
                              from: t('memory.page.historyFrom'),
                              start: shortDate(t, fact.validFrom),
                              end: end === undefined ? '' : ` – ${shortDate(t, end)}`,
                            })}
                          </span>
                        </span>
                        <span className={css.meta}>
                          {!isCurrent(fact) && <Tag tone="warning">{t('memory.page.replacedLater')}</Tag>}
                          {chain.length > 1 && <Tag tone="quiet">{t('memory.page.versions', { count: chain.length })}</Tag>}
                        </span>
                      </button>
                      {isOpen && (
                        <div className={css.hrowBody}>
                          <Versions port={port} lease={lease} t={t} fact={fact} chain={chain} />
                          <div className={css.end}>
                            <Button size="xs" variant="ghost" icon={<Glyph name="external-link" size={14} />} onClick={() => { onOpenFact(chain[0].id) }}>
                              {t('memory.page.openDetails')}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
    </div>
  )
}

function Versions({ port, lease, t, fact, chain }: {
  readonly port: KnowledgePort
  readonly lease: AbortSignal
  readonly t: KnowledgeTranslate
  readonly fact: MemoryExplorerFact
  readonly chain: VersionChain
}): ReactElement {
  const [history, setHistory] = useState<MemoryExplorerFactHistoryResult | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([lease, controller.signal])
    void port.getFactHistory({ factId: fact.id }, signal).then((result) => {
      if (!signal.aborted && result.ok) setHistory(result.value)
    }, (_readError: unknown) => {
      // The loaded chain below stays on screen without the excerpts.
    })
    return () => { controller.abort() }
  }, [port, lease, fact.id])

  const versions = history !== null && history.versions.length >= chain.length
    ? [...history.versions].sort((a, b) => b.validFrom.localeCompare(a.validFrom))
    : chain
  return (
    <ol className={css.timeline}>
      {versions.map((version) => {
        const current = isCurrent(version)
        const end = version.validTo ?? version.invalidAt
        const recorded = firstRecorded(version)
        const source = history?.sourceObservations?.find(item => item.sessionId === version.sourceSessionId)
        return (
          <li key={version.id} className={css.timelineItem}>
            <span className={css.timelineDot} data-active={current || undefined} />
            <div className={css.grow}>
              <div className={css.badges}>
                <span className={css.captionStrong} data-tone="primary">{t('memory.page.versionTag', { version: versionNumber(versions, version) })}</span>
                <span className={css.captionNumeric}>{`${shortDate(t, version.validFrom)} – ${end === undefined ? t('memory.page.present') : shortDate(t, end)}`}</span>
                {recorded !== undefined && (
                  <span className={css.captionNumeric}>{`${t('memory.page.recorded')} ${shortDateTime(t, recorded)}`}</span>
                )}
                {current && <Tag tone="success">{t('memory.page.current')}</Tag>}
                {!current && version.id === fact.id && <Tag tone="info">{t('memory.page.shownInSnapshot')}</Tag>}
              </div>
              <p className={css.statement}>{version.statement}</p>
              {(source !== undefined || version.sourceTitle !== undefined) && (
                <span className={css.caption}>
                  {source === undefined ? version.sourceTitle : `“${source.content}”${version.sourceTitle === undefined ? '' : ` · ${version.sourceTitle}`}`}
                </span>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/**
 * Render the dated history with its scope picker.
 * @param props - the history inputs; the scope is chosen here.
 * @returns the history view.
 */
export function HistoryView(props: Omit<HistoryTabProps, 'scope'>): ReactElement {
  const { t, facts, scopeNames } = props
  const [scope, setScope] = useState('all')
  const [open, setOpen] = useState(false)
  const scopes = [...new Map(facts.map(fact => [scopeKey(fact.scopeLayer, fact.scopeId), fact])).entries()]
    .map(([id, fact]) => ({ id, label: scopeLabel(t, scopeNames, fact.scopeLayer, fact.scopeId) }))
  return (
    <div className={css.body}>
      <div className={css.scopePick}>
        <Menu
          open={open}
          onClose={() => { setOpen(false) }}
          portal
          items={[{ id: 'all', label: t('memory.page.allScopes') }, ...scopes]}
          onSelect={(id) => { setScope(id); setOpen(false) }}
          anchor={
            <Button size="sm" variant="ghost" aria-label={t('memory.page.chooseScope')} aria-haspopup="menu" aria-expanded={open}
              onClick={() => { setOpen(o => !o) }}>
              {scopes.find(item => item.id === scope)?.label ?? t('memory.page.allScopes')}
            </Button>
          }
        />
      </div>
      <HistoryTab {...props} scope={scope} />
    </div>
  )
}
