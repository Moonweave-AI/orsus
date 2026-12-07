/** Welcome page with a required explicit start. */
import type { RefObject } from 'react'
import { Button, IconCheckOutlineRegular, IconShieldOutlineRegular, IconSparkleRegular } from '@moonweaveai/cantilune-client-ui-primitives'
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
    { title: t('onboardingFeatureSpace'), description: t('onboardingFeatureSpaceDescription'), Icon: IconSparkleRegular },
    { title: t('onboardingFeatureAccess'), description: t('onboardingFeatureAccessDescription'), Icon: IconShieldOutlineRegular },
  ]
  return <div className={css.content}>
    <div className={css.copy}>
      <h1 id="desktop-onboarding-title" ref={heading} tabIndex={-1}>{t('onboardingWelcome')} <em className={css.brand}>{t('onboardingBrand')}</em></h1>
      <p className={css.heroDescription}>{t('onboardingIntroduction')}</p>
      <ul className={css.features}>
        {features.map(({ title, description, Icon }) => <li key={title}><Icon size={18} />
          <div><strong>{title}</strong><p>{description}</p></div>
        </li>)}
      </ul>
      <Button variant="primary" className={`${css.action} ${css.start}`} disabled={busy} onClick={onStart}>{t('onboardingStart')}</Button>
    </div>
  </div>
}
