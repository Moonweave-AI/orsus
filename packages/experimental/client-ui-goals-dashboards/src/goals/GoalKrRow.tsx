/** Key result row on the Goal detail page: progress bar with expected mark, inline edits, value+note check-in, and history. */
import { useState, type ReactNode } from 'react'
import {
  Button, ConfirmDialog, EntityRichText, IconEditOutlineRegular, IconHistoryOutlineRegular, IconTrashOutlineRegular,
  ProgressTrack, QuietField, Tag, kit,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { GoalKeyResultEntity } from './entity.ts'
import type { GoalPeekOps } from './GoalParts.tsx'
import {
  agoText, clampKrMagnitude, fmtNumber, goalDate, normalizeKeyResultDisplay, towardsTarget,
  type GoalsTranslate,
} from './model.ts'
import type { GoalPersonOption } from './NewGoalDialog.tsx'
import css from './Goals.module.css'

/** Props of {@link GoalKrRow}. */
export interface GoalKrRowProps {
  readonly t: GoalsTranslate
  readonly kr: GoalKeyResultEntity
  readonly index: number
  readonly count: number
  readonly expectedShare?: number | undefined
  readonly now: number
  readonly readOnly: boolean
  readonly personOf: (id: string | null | undefined) => GoalPersonOption | undefined
  readonly nameOf: (id: string) => string
  readonly ops: GoalPeekOps
}

const pct = (value: number): string => `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%`

/**
 * Render one measurable key result row with its progress bar, values, inline value+note recorder, and 60-point history.
 * @param props - key result entity, index, expected plan share, clock, permissions, and callbacks.
 * @returns key result row element.
 */
export function GoalKrRow({
  t, kr, index, count, expectedShare, now, readOnly, personOf, nameOf, ops,
}: GoalKrRowProps): ReactNode {
  const [rev, setRev] = useState(0)
  const [asking, setAsking] = useState(false)
  const [recording, setRecording] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const display = normalizeKeyResultDisplay(kr)
  const scaleFactor = display.isPercentScale && kr.target === 1 ? 0.01 : 1
  const [draftVal, setDraftVal] = useState(() => fmtNumber(display.current))
  const [draftNote, setDraftNote] = useState('')

  const locked = readOnly || kr.auto === true
  const history = kr.history ?? []

  const toRaw = (displayNum: number): number => (
    scaleFactor === 1 ? displayNum : Math.round(displayNum * scaleFactor * 10_000) / 10_000
  )

  const commitNumber = (field: 'current' | 'target') => (raw: string): void => {
    const parsed = Number.parseFloat(raw)
    if (Number.isFinite(parsed)) {
      const bounded = clampKrMagnitude(toRaw(parsed))
      const next = field === 'current'
        ? Math.min(Math.max(kr.start, kr.target), Math.max(Math.min(kr.start, kr.target), bounded))
        : bounded
      if ((field === 'current' || next !== kr.start) && next !== kr[field]) {
        ops.updateKr(kr, field === 'current' ? { current: next } : { target: next })
      }
    }
    setRev(r => r + 1)
  }

  const submitRecord = (): void => {
    const parsed = Number.parseFloat(draftVal)
    const note = draftNote.trim()
    if (!Number.isFinite(parsed)) return
    const bounded = clampKrMagnitude(toRaw(parsed))
    if (bounded === kr.current && note === '') {
      setRecording(false)
      return
    }
    ops.updateKr(kr, { current: bounded, ...(note === '' ? {} : { note }) })
    setDraftNote('')
    setRecording(false)
  }

  const updater = kr.updatedBy === undefined ? undefined : personOf(kr.updatedBy)
  const updaterName = kr.updatedBy === undefined ? undefined : (updater?.name ?? nameOf(kr.updatedBy))
  const ago = agoText(t, kr.updatedAt, now)
  const krBehind = expectedShare !== undefined && kr.progress + 0.05 < expectedShare

  return (
    <div className={css.krRowWrap} data-readonly={readOnly || undefined}>
      <div className={css.krMainRow}>
        <div className={css.krTitleCell}>
          <kit.InlineText
            key={`n${rev}`}
            className={css.krNameText}
            value={kr.name}
            ariaLabel={t('result.name')}
            readOnly={readOnly}
            onCommit={(value) => {
              const trimmed = value.trim()
              if (trimmed !== '' && trimmed !== kr.name) ops.updateKr(kr, { name: trimmed })
              setRev(r => r + 1)
            }}
          />
          {kr.auto === true && <Tag>{t('result.auto')}</Tag>}
        </div>

        <ProgressTrack
          value={kr.progress}
          expected={expectedShare}
          tone={krBehind ? 'warning' : 'data'}
          label={kr.name}
          valueText={pct(kr.progress)}
          className={css.krProgress}
        />

        <div className={`${css.krNums} ${css.tnum}`}>
          <kit.InlineText
            key={`c${rev}`}
            value={fmtNumber(display.current)}
            onCommit={commitNumber('current')}
            ariaLabel={t('result.current')}
            className={css.krEditCurrent}
            readOnly={locked}
          />
          <span className={css.metaMuted}>{towardsTarget(display)}</span>
          <kit.InlineText
            key={`t${rev}`}
            value={fmtNumber(display.target)}
            onCommit={commitNumber('target')}
            ariaLabel={t('result.targetValue')}
            className={css.krEditTarget}
            readOnly={locked}
          />
          {display.unit !== '' && <span className={css.metaMuted} data-attached={display.unit === '%' || undefined}>{display.unit}</span>}
        </div>

        <div className={css.krEndCell}>
          <span className={`${css.krPctLabel} ${css.tnum}`}>{pct(kr.progress)}</span>
          {!readOnly && (
            <span className={css.krActions}>
              {!locked && (
                <kit.IconButton
                  icon={IconEditOutlineRegular}
                  size="xs"
                  label={t('result.updateValue')}
                  onClick={() => {
                    setDraftVal(fmtNumber(display.current))
                    setRecording(open => !open)
                  }}
                />
              )}
              <kit.IconButton
                icon={kit.IconArrowUp}
                size="xs"
                label={t('result.moveUp')}
                disabled={index === 0}
                onClick={() => { ops.moveKr(kr.id, -1) }}
              />
              <kit.IconButton
                icon={kit.IconArrowDown}
                size="xs"
                label={t('result.moveDown')}
                disabled={index === count - 1}
                onClick={() => { ops.moveKr(kr.id, 1) }}
              />
              <kit.IconButton
                icon={IconTrashOutlineRegular}
                size="xs"
                label={t('result.delete', { name: kr.name })}
                onClick={() => { setAsking(true) }}
              />
            </span>
          )}
        </div>
      </div>

      <div className={css.krSubRow}>
        <span className={`${css.metaMuted} ${css.tnum}`}>
          {t('result.start')}: {fmtNumber(display.start)}{display.unit}
          {' · '}
          {updaterName !== undefined ? `${updaterName} · ${ago}` : ago}
        </span>
        {history.length > 0 && (
          <button
            type="button"
            className={css.krHistoryToggle}
            aria-expanded={historyOpen}
            onClick={() => { setHistoryOpen(open => !open) }}
          >
            <IconHistoryOutlineRegular size={12} />
            <span>{historyOpen ? t('result.historyHide') : t('result.history', { count: history.length })}</span>
          </button>
        )}
      </div>

      {recording && !locked && (
        <form
          className={css.krRecordForm}
          onSubmit={(event) => { event.preventDefault(); submitRecord() }}
        >
          <QuietField
            size="sm"
            width={88}
            autoFocus
            value={draftVal}
            label={t('quickCheckIn.valueLabel', { name: kr.name })}
            onChange={setDraftVal}
          />
          <div className={css.grow}>
            <QuietField
              size="sm"
              value={draftNote}
              maxLength={300}
              label={t('quickCheckIn.noteLabel', { name: kr.name })}
              placeholder={t('result.notePlaceholder')}
              onChange={setDraftNote}
            />
          </div>
          <Button size="xs" variant="primary" type="submit">{t('save')}</Button>
          <Button size="xs" variant="ghost" type="button" onClick={() => { setRecording(false) }}>{t('cancel')}</Button>
        </form>
      )}

      {historyOpen && history.length > 0 && (
        <ul className={css.krHistoryList} aria-label={t('result.history', { count: history.length })}>
          {[...history].reverse().map((point, idx) => {
            const val = Math.round(point.value * (scaleFactor === 1 ? 1 : 100) * 10) / 10
            const person = point.by === undefined ? undefined : personOf(point.by)
            const directName = point.by === undefined ? undefined : (person?.name ?? nameOf(point.by))
            const isAgentPoint = point.agentAuthored === true || person?.kind === 'agent'
            const forId = point.forMember
            const forName = isAgentPoint && forId !== undefined && forId !== ''
              ? (personOf(forId)?.name ?? nameOf(forId))
              : undefined
            const authorBase = point.agentAuthored === true && person?.kind !== 'agent' ? t('agent') : directName
            const author = authorBase !== undefined && forName !== undefined
              ? `${authorBase} · ${t('forMember', { name: forName })}`
              : authorBase
            return (
              <li key={`${point.at}:${idx}`} className={css.krHistoryItem}>
                <span className={`${css.krHistoryVal} ${css.tnum}`}>{fmtNumber(val)}{display.unit}</span>
                {point.note !== undefined && <span className={css.krHistoryNote}><EntityRichText text={point.note} /></span>}
                <span className={css.grow} />
                {author !== undefined && <span className={css.metaMuted}>{author}</span>}
                <span className={`${css.metaMuted} ${css.tnum}`}>{goalDate(t, point.at)}</span>
              </li>
            )
          })}
        </ul>
      )}

      {asking && (
        <ConfirmDialog
          danger
          title={t('result.deleteTitle', { name: kr.name })}
          confirmLabel={t('checkIn.delete')}
          cancelLabel={t('cancel')}
          closeLabel={t('close')}
          onClose={() => { setAsking(false) }}
          onConfirm={() => { setAsking(false); ops.deleteKr(kr.id, kr.name) }}
        >
          <p>{t('result.deleteLead', { count: Math.max(0, count - 1) })}</p>
        </ConfirmDialog>
      )}
    </div>
  )
}
