/** Work-purpose selection with controlled, independently selectable cards. */
import type { RefObject } from 'react'
import { Button, IconCheckOutlineRegular, IconCodeOutlineRegular, IconDocumentOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { OnboardingPurpose } from '../onboarding-settings.ts'
import type { DesktopOnboardingProps } from './onboarding-contract.ts'
import css from './DesktopOnboarding.module.css'

/** @param props - selected purposes, localized copy and persistence callbacks. @returns the purpose step. */
export function OnboardingPurposeStep({ t, heading, busy, purpose, onSelect, onContinue }: Pick<DesktopOnboardingProps, 't'> & {
  heading: RefObject<HTMLHeadingElement>
  busy: boolean
  purpose: OnboardingPurpose | null
  onSelect: (value: OnboardingPurpose | null) => void
  onContinue: () => void
}) {
  const selected = (value: 'office' | 'development') => purpose === value || purpose === 'both'
  const toggle = (value: 'office' | 'development') => {
    if (busy) return
    const office = value === 'office' ? !selected('office') : selected('office')
    const development = value === 'development' ? !selected('development') : selected('development')
    onSelect(office && development ? 'both' : office ? 'office' : development ? 'development' : null)
  }
  return <>
    <header className={css.copy}>
      <h1 id="desktop-onboarding-title" ref={heading} tabIndex={-1}>{t('onboardingPurposePrefix')} {t('onboardingBrand')} {t('onboardingPurposeSuffix')}</h1>
      <p>{t('onboardingPurposeDescription')}</p>
    </header>
    <div className={css.options}>
      {(['office', 'development'] as const).map(value => <PurposeCard key={value} purpose={value} checked={selected(value)} t={t} onToggle={() => { toggle(value) }} />)}
    </div>
    <Button className={css.action} variant="primary" disabled={purpose === null} aria-disabled={busy || purpose === null}
      onClick={() => { if (purpose !== null && !busy) onContinue() }}>{t(purpose === 'office' ? 'onboardingEnter' : 'onboardingContinue')}</Button>
  </>
}

function PurposeCard({ purpose, checked, t, onToggle }: {
  purpose: 'office' | 'development'
  checked: boolean
  t: DesktopOnboardingProps['t']
  onToggle: () => void
}) {
  const titleKey = purpose === 'office' ? 'onboardingOffice' : 'onboardingDevelopment'
  const Icon = purpose === 'office' ? IconDocumentOutlineRegular : IconCodeOutlineRegular
  return <label className={css.option} data-tint={purpose === 'office' ? 'rose' : 'sky'}>
    <input type="checkbox" aria-label={t(titleKey)} checked={checked} onChange={onToggle} />
    <span className={css.optionIcon} aria-hidden="true"><Icon size={18} /></span>
    <span className={css.optionText}><strong>{t(titleKey)}</strong>
      <span>{t(purpose === 'office' ? 'onboardingOfficeDescription' : 'onboardingDevelopmentDescription')}</span></span>
    <span className={css.tick} aria-hidden="true"><IconCheckOutlineRegular size={14} /></span>
  </label>
}
