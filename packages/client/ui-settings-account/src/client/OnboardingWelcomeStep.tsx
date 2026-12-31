/** Welcome page with a required explicit start. */
import type { RefObject } from 'react'
import { Button, IconCheckOutlineRegular, IconFolderOpenOutlineRegular, IconShieldCheckOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { DesktopOnboardingProps } from './onboarding-contract.ts'
import css from './DesktopOnboarding.module.css'

/** @param props - localized content, focus target and navigation. @returns the welcome step. */
export function OnboardingWelcomeStep({ t, heading, busy, onStart }: Pick<DesktopOnboardingProps, 't' | 'locale'> & {
  heading: RefObject<HTMLHeadingElement>
  busy: boolean
  onStart: () => void
}) {
  const features = [
    { title: t('onboardingFeatureReview'), description: t('onboardingFeatureReviewDescription'), Icon: IconCheckOutlineRegular },
    { title: t('onboardingFeatureSpace'), description: t('onboardingFeatureSpaceDescription'), Icon: IconFolderOpenOutlineRegular },
    { title: t('onboardingFeatureAccess'), description: t('onboardingFeatureAccessDescription'), Icon: IconShieldCheckOutlineRegular },
  ]
  return <>
    <header className={css.copy}>
      <h1 id="desktop-onboarding-title" ref={heading} tabIndex={-1}>{t('onboardingWelcome')} {t('onboardingBrand')}</h1>
      <p>{t('onboardingIntroduction')}</p>
    </header>
    <ul className={css.features}>
      {features.map(({ title, description, Icon }) => <li key={title}><span aria-hidden="true"><Icon size={18} /></span>
        <div><strong>{title}</strong><p>{description}</p></div>
      </li>)}
    </ul>
    <Button variant="primary" className={css.action} disabled={busy} onClick={onStart}>{t('onboardingStart')}</Button>
  </>
}
