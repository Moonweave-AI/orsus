/** Opens the raw call behind a Cordis card. */
import { Button, IconInspectOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import css from './CordisRunRow.module.css'

/**
 * Render the inspect button of a Cordis card.
 * @param props.inspect - opens the raw call; absent when the host offers no inspector.
 * @param props.t - Cordis translator.
 * @returns the button, or null without an inspector.
 */
export function CordisInspectButton({ inspect, t }: PropsLocale<'cordis'> & { inspect: (() => void) | undefined }) {
  if (inspect === undefined) return null
  return (
    <Button variant="ghost" size="xs" className={css.inspect} aria-label={t('action.inspect')} onClick={inspect}>
      <IconInspectOutlineRegular />
    </Button>
  )
}
