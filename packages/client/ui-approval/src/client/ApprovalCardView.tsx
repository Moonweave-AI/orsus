/** Native card of one gated call: the exact change, message, package or purchase a human is asked to approve. */
import { useState } from 'react'
import { Button } from '@moonweaveai/cantilune-client-ui-primitives'
import { MAX_CARD_LINES, MAX_CARD_TEXT, type ApprovalCard, type ApprovalCardLine } from './approval-card.ts'
import type { ApprovalKey } from './locales.ts'
import css from './ApprovalCardView.module.css'

/** Translator of the `approval` namespace that the card reads its copy from. */
export type ApprovalCardTranslate = (key: ApprovalKey, params?: Record<string, string | number>) => string

/** Props of {@link ApprovalCardView}. */
export interface ApprovalCardViewProps {
  /** Card derived with `approvalCardOf`. */
  readonly card: ApprovalCard
  /** Translator of the `approval` namespace. */
  readonly t: ApprovalCardTranslate
  /** Opens the live view where a human completes the step; the takeover action shows only with it and a card that asks for one. */
  readonly onOpenTakeover?: (() => void) | undefined
  /** Compact floating preview mode: collapses multi-line bodies, diffs, and full JSON behind a Details toggle. */
  readonly compact?: boolean | undefined
}

const SIGN_LABEL = {
  '+': 'card.diff.add',
  '-': 'card.diff.remove',
  '~': 'card.diff.change',
  '=': 'card.diff.keep',
} as const satisfies Record<ApprovalCardLine['sign'], ApprovalKey>

/** Text of one value that shows its first {@link MAX_CARD_TEXT} characters and offers the rest on request. */
function ClippedText({ text, t }: { readonly text: string; readonly t: ApprovalCardTranslate }) {
  const [full, setFull] = useState(false)
  if (text.length <= MAX_CARD_TEXT) return <>{text}</>
  return (
    <>
      {full ? text : `${text.slice(0, MAX_CARD_TEXT)}…`}
      <Button variant="ghost" size="sm" className={css.expand} aria-expanded={full}
        onClick={() => { setFull(value => !value) }}>
        {t(full ? 'card.showLess' : 'card.showFull', { count: text.length })}
      </Button>
    </>
  )
}

/** The diff or list lines of a card; those past {@link MAX_CARD_LINES} appear on request. */
function CardLines({ lines, t }: { readonly lines: readonly ApprovalCardLine[]; readonly t: ApprovalCardTranslate }) {
  const [all, setAll] = useState(false)
  const hidden = Math.max(0, lines.length - MAX_CARD_LINES)
  const shown = all ? lines : lines.slice(0, MAX_CARD_LINES)
  return (
    <>
      <ul className={css.lines}>
        {shown.map((line, index) => (
          // Lines may repeat and never reorder, so the position is the identity.
          <li key={index} className={css.line} data-sign={line.sign}>
            <span className={css.sign} aria-hidden="true">{line.sign}</span>
            <span className={css.srOnly}>{t(SIGN_LABEL[line.sign])}</span>
            <ClippedText text={line.text} t={t} />
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <Button variant="ghost" size="sm" className={css.expand} aria-expanded={all} onClick={() => { setAll(value => !value) }}>
          {t(all ? 'card.showLess' : 'card.showMore', { count: hidden })}
        </Button>
      )}
    </>
  )
}

function compactSummaryOf(card: ApprovalCard): string | undefined {
  const firstRow = card.rows[0]
  if (firstRow !== undefined) return firstRow.value.replace(/\s+/gu, ' ').trim()
  const firstLine = card.lines[0]
  if (firstLine !== undefined) return `${firstLine.sign} ${firstLine.text}`.replace(/\s+/gu, ' ').trim()
  if (card.text !== undefined) return card.text.replace(/\s+/gu, ' ').trim()
  const firstExtra = card.extras[0]
  if (firstExtra !== undefined) return `${firstExtra.name}: ${firstExtra.value}`.replace(/\s+/gu, ' ').trim()
  return undefined
}

/**
 * Render the card of a gated call. Every value is shown as text; nothing from the call is interpreted as markup.
 * Long values and lines expand in place, argument fields that no row shows follow the rows, and the exact arguments
 * stay one disclosure away.
 * @param props - card, translator and optional takeover opener.
 * @returns the card body, without decision buttons.
 */
export function ApprovalCardView({ card, t, onOpenTakeover, compact = false }: ApprovalCardViewProps) {
  const [expanded, setExpanded] = useState(!compact)
  const summary = compactSummaryOf(card)

  if (compact && !expanded) {
    return (
      <div className={css.compactCard} data-approval-card={card.kind}>
        <div className={css.compactRow}>
          <span className={css.compactBadge}>{t(`card.${card.kind}`)}</span>
          {summary !== undefined && <span className={css.compactPreview} title={summary}>{summary}</span>}
          <button
            type="button"
            className={css.compactToggle}
            aria-expanded={false}
            onClick={() => { setExpanded(true) }}
          >
            {t('details')}
          </button>
        </div>
        {card.takeover && onOpenTakeover !== undefined && (
          <Button variant="outline" size="sm" className={css.takeover} onClick={onOpenTakeover}>{t('card.takeover')}</Button>
        )}
      </div>
    )
  }

  return (
    <div className={compact ? `${css.card} ${css.compactExpanded}` : css.card} data-approval-card={card.kind}>
      <div className={css.titleRow}>
        <h4 className={css.title}>{t(`card.${card.kind}`)}</h4>
        {compact && (
          <button
            type="button"
            className={css.compactToggle}
            aria-expanded={true}
            onClick={() => { setExpanded(false) }}
          >
            {t('hideDetails')}
          </button>
        )}
      </div>
      {card.rows.length > 0 && (
        <dl className={css.rows}>
          {card.rows.map(row => (
            <div key={row.label} className={css.pair}>
              <dt>{t(`card.row.${row.label}`)}</dt>
              <dd><ClippedText text={row.value} t={t} /></dd>
            </div>
          ))}
        </dl>
      )}
      {card.screenshot !== undefined && <img className={css.shot} src={card.screenshot} alt={t('card.screenshot')} />}
      {card.text !== undefined && <pre className={css.message}><ClippedText text={card.text} t={t} /></pre>}
      {card.lines.length > 0 && <CardLines lines={card.lines} t={t} />}
      {card.extras.length > 0 && (
        <dl className={css.rows} data-approval-extras="">
          {card.extras.map(field => (
            <div key={field.name} className={css.pair}>
              <dt className={css.fieldName}>{field.name}</dt>
              <dd><ClippedText text={field.value} t={t} /></dd>
            </div>
          ))}
        </dl>
      )}
      <details className={css.raw} data-approval-raw="">
        <summary>{t('card.raw')}</summary>
        <pre className={css.rawText}>{card.raw}</pre>
      </details>
      {card.takeover && onOpenTakeover !== undefined && (
        <Button variant="outline" className={css.takeover} onClick={onOpenTakeover}>{t('card.takeover')}</Button>
      )}
    </div>
  )
}
