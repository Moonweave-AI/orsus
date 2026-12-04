/** Native card of one gated call: the exact change, message, package or purchase a human is asked to approve. */
import { Button } from '@moonweaveai/dsh-client-ui-primitives'
import type { ApprovalCard, ApprovalCardLine } from './approval-card.ts'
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
}

const SIGN_LABEL = {
  '+': 'card.diff.add',
  '-': 'card.diff.remove',
  '~': 'card.diff.change',
  '=': 'card.diff.keep',
} as const satisfies Record<ApprovalCardLine['sign'], ApprovalKey>

/**
 * Render the card of a gated call. Every value is shown as text; nothing from the call is interpreted as markup.
 * @param props - card, translator and optional takeover opener.
 * @returns the card body, without decision buttons.
 */
export function ApprovalCardView({ card, t, onOpenTakeover }: ApprovalCardViewProps) {
  return (
    <div className={css.card} data-approval-card={card.kind}>
      <h4 className={css.title}>{t(`card.${card.kind}`)}</h4>
      {card.rows.length > 0 && (
        <dl className={css.rows}>
          {card.rows.map(row => (
            <div key={row.label} className={css.pair}>
              <dt>{t(`card.row.${row.label}`)}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {card.screenshot !== undefined && <img className={css.shot} src={card.screenshot} alt={t('card.screenshot')} />}
      {card.text !== undefined && <pre className={css.message}>{card.text}</pre>}
      {card.lines.length > 0 && (
        <ul className={css.lines}>
          {card.lines.map((line, index) => (
            // Lines may repeat and never reorder, so the position is the identity.
            <li key={index} className={css.line} data-sign={line.sign}>
              <span className={css.sign} aria-hidden="true">{line.sign}</span>
              <span className={css.srOnly}>{t(SIGN_LABEL[line.sign])}</span>
              {line.text}
            </li>
          ))}
        </ul>
      )}
      {card.omitted > 0 && <span className={css.more}>{t('card.omitted', { count: card.omitted })}</span>}
      {card.takeover && onOpenTakeover !== undefined && (
        <Button variant="outline" className={css.takeover} onClick={onOpenTakeover}>{t('card.takeover')}</Button>
      )}
    </div>
  )
}
