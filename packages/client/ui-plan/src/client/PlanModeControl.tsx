import { useEffect, useRef, useState } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import { Button, IconCloseCircleFillRegular, IconCloseOutlineRegular, IconPlanOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
// Type-only: pulls the ui-conversation SlotMap merge (the input.plan seat and
// its {locked} owner share).
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type { PlanChipInjected } from './index.ts'
import css from './PlanModeControl.module.css'

/** Plan projection, composer lock, command callback, and translated labels. */
export type PlanChipProps =
  Pick<PropsRuntime<'conversation.input.plan'>, 'useProjection' | 'locked'> &
  InjectFace<PlanChipInjected> & PropsLocale<'plan'>

/**
 * Toggle the projected Plan mode when the Host declares the capability.
 * @param props - Session projection, composer lock, command callback, and locale.
 * @returns The Plan control and any command failure.
 */
export function PlanChip({ useProjection, locked, setPlanMode, t }: PlanChipProps) {
  const plan = useProjection('plan')
  const [switching, setSwitching] = useState(false)
  // Cause of the last refused change, shown as a tooltip of the plain sentence.
  const [cause, setCause] = useState<string | null>(null)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  if (plan === undefined) return null
  const target = plan.pending ? !plan.active : plan.active
  const toggle = (): void => {
    setSwitching(true)
    setCause(null)
    void setPlanMode(!target).then((failure) => {
      if (!aliveRef.current) return
      setSwitching(false)
      setCause(failure)
    }, (reason: unknown) => {
      if (!aliveRef.current) return
      setSwitching(false)
      setCause(reason instanceof Error ? reason.message : String(reason))
    })
  }

  return (
    <span className={css.wrap}>
      <Button variant="ghost" size="sm"
        className={css.chip}
        aria-label={t(target ? 'chip.on.aria' : 'chip.off.aria')}
        title={t(target ? 'chip.on.title' : 'chip.off.title')}
        aria-pressed={target}
        disabled={locked || switching}
        onClick={toggle}
      >
        <span className={css.glyph} aria-hidden>
          <IconPlanOutlineRegular className={css.restGlyph} size={14} />
          {target && <IconCloseCircleFillRegular className={css.hoverGlyph} size={14} />}
        </span>
        {t('chip.label')}
      </Button>
      {cause !== null && (
        <span className={css.error} role="status" title={cause}>
          <span>{t(target ? 'chip.exitFailed' : 'chip.enterFailed')}</span>
          <button
            type="button"
            className={css.dismiss}
            aria-label={t('chip.dismissError')}
            onClick={() => { setCause(null) }}
          >
            <IconCloseOutlineRegular size={12} />
          </button>
        </span>
      )}
    </span>
  )
}
