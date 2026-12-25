import { memo, useState } from 'react'
import { Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import css from './ToolRow.module.css'

/** Lines or characters above which a section starts capped behind "Show all". */
const CAP_LINES = 8
const CAP_CHARS = 800

/**
 * One gutter-labelled IN or OUT section. Long text starts capped and expands
 * through a Show all control.
 * @param props.label - gutter label.
 * @param props.text - section text.
 * @param props.error - render the text in the failure color.
 * @param props.t - conversation locale seat.
 * @returns the section and, for long text, its expansion control.
 */
export const ToolOutputSection = memo(function ToolOutputSection({ label, text, error, t }: {
  label: string
  text: string
  error?: boolean | undefined
  t: TranslateNS<'conversation'>
}) {
  const [all, setAll] = useState(false)
  const long = text.length > CAP_CHARS || text.split('\n', CAP_LINES + 1).length > CAP_LINES
  return (
    <>
      <div className={css.ioSection} data-all={all || undefined}>
        <span className={css.ioLabel}>{label}</span>
        <span className={css.ioText} data-error={error === true || undefined}>{text}</span>
      </div>
      {long && (
        <Button variant="ghost" size="xs" className={css.showAll} aria-expanded={all}
          onClick={() => { setAll(value => !value) }}>
          {all ? t('row.showLess') : t('row.showAll')}
        </Button>
      )}
    </>
  )
})
