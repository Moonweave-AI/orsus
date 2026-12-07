import { useEffect, useRef, useState } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import { IconCloseCircleFillRegular, IconPlanOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
// Type-only: pulls the ui-conversation SlotMap merge (the input.plan seat and
// its {locked} owner share).
import type {} from '@moonweaveai/cantilune-client-ui-conversation/client'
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
  const [error, setError] = useState<string | null>(null)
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
    setError(null)
    void setPlanMode(!target).then((failure) => {
      if (!aliveRef.current) return
      setSwitching(false)
      setError(failure)
    }, (reason: unknown) => {
      if (!aliveRef.current) return
      setSwitching(false)
      setError(reason instanceof Error ? reason.message : String(reason))
    })
  }

  return (
    <span className={css.wrap}>
      <button
        type="button"
        className={css.chip}
        aria-label={t(target ? 'chip.on.aria' : 'chip.off.aria')}
        title={t(target ? 'chip.on.title' : 'chip.off.aria')}
        aria-pressed={target}
        disabled={locked || switching}
        onClick={toggle}
      >
        <span className={css.glyph} aria-hidden>
          <IconPlanOutlineRegular className={css.restGlyph} size={14} />
          {target && <IconCloseCircleFillRegular className={css.hoverGlyph} size={14} />}
        </span>
        {t('chip.label')}
      </button>
      {error !== null && <span className={css.error} role="status" title={error}>{t(target ? 'chip.exitFailed' : 'chip.enterFailed')}</span>}
    </span>
  )
}
