/** Work-detail choices with radio-group keyboard navigation. */
import type { KeyboardEvent, RefObject } from 'react'
import { Button, IconCheckCircleOutlineRegular, IconCheckOutlineRegular, IconListFilterOutlineRegular, IconListPenOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { OnboardingProcess } from '../onboarding-settings.ts'
import type { DesktopOnboardingProps } from './onboarding-contract.ts'
import css from './DesktopOnboarding.module.css'

const options = [
  { value: 'compact', titleKey: 'onboardingCompact', descriptionKey: 'onboardingCompactDescription', tint: 'emerald', Icon: IconCheckCircleOutlineRegular },
  { value: 'standard', titleKey: 'onboardingStandard', descriptionKey: 'onboardingStandardDescription', tint: 'amber', Icon: IconListFilterOutlineRegular },
  { value: 'detailed', titleKey: 'onboardingDetailed', descriptionKey: 'onboardingDetailedDescription', tint: 'violet', Icon: IconListPenOutlineRegular },
] as const

/** @param props - selected detail, localized copy and persistence callbacks. @returns the process step. */
export function OnboardingProcessStep({ t, heading, busy, process, onSelect, onComplete }: Pick<DesktopOnboardingProps, 't'> & {
  heading: RefObject<HTMLHeadingElement>
  busy: boolean
  process: OnboardingProcess | null
  onSelect: (value: OnboardingProcess) => void
  onComplete: () => void
}) {
  const onKeyDown = (event: KeyboardEvent, value: OnboardingProcess) => {
    if (busy) return
    const direction = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
    if (direction === 0) return
    event.preventDefault()
    const nextIndex = (options.findIndex(option => option.value === value) + direction + options.length) % options.length
    const next = options[nextIndex as 0 | 1 | 2]
    onSelect(next.value)
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-process="${next.value}"]`)?.focus()
  }
  return <>
    <header className={css.copy}>
      <h1 id="desktop-onboarding-title" ref={heading} tabIndex={-1}>{t('onboardingProcess')}</h1>
      <p>{t('onboardingProcessDescription')}</p>
    </header>
    <div className={css.options} role="radiogroup" aria-labelledby="desktop-onboarding-title">
      {options.map(({ value, titleKey, descriptionKey, tint, Icon }) => <button type="button" role="radio" key={value}
        data-process={value} data-tint={tint} aria-checked={process === value}
        tabIndex={process === value || (process === null && value === 'compact') ? 0 : -1}
        className={css.option} aria-disabled={busy} onClick={() => { if (!busy) onSelect(value) }}
        onKeyDown={(event) => { onKeyDown(event, value) }}>
        <span className={css.optionIcon} aria-hidden="true"><Icon size={18} /></span>
        <span className={css.optionText}><strong>{t(titleKey)}</strong><span>{t(descriptionKey)}</span></span>
        <span className={css.tick} aria-hidden="true"><IconCheckOutlineRegular size={14} /></span>
      </button>)}
    </div>
    <Button className={css.action} variant="primary" disabled={process === null} aria-disabled={busy || process === null}
      onClick={() => { if (process !== null && !busy) onComplete() }}>{t('onboardingEnter')}</Button>
  </>
}
