/** H1 settings frame (P37): sticky left sub-nav, one section per route (`/settings/:section`). */
import { useT } from '../../i18n/index.ts'
import { Page } from '../../app/Page.tsx'
import { navigate, useRoute } from '../../app/router.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { cx } from '../../ds/index.ts'
import { GeneralSection } from './General.tsx'
import { AccountSection } from './Account.tsx'
import { ModelsSection } from './Models.tsx'
import { BuiltinSection } from './Builtin.tsx'
import { PresetsSection } from './Presets.tsx'
import { ShortcutsSection } from './Shortcuts.tsx'
import './i18n.ts'
import css from './settings.module.css'

export const SECTIONS = ['general', 'account', 'models', 'plugins', 'presets', 'shortcuts'] as const
export type SectionId = (typeof SECTIONS)[number]

export function SettingsScreen({ query }: ScreenProps) {
  const t = useT()
  const raw = useRoute().path.split('/')[2] ?? 'general'
  const section: SectionId = (SECTIONS as readonly string[]).includes(raw) ? (raw as SectionId) : 'general'
  return (
    <Page title={t('settings.title')} subtitle={t('settings.subtitle')} width="wide">
      <div className={css.layout}>
        <nav className={css.nav} aria-label={t('settings.navLabel')}>
          {SECTIONS.map((s) => <button key={s} type="button" className={cx(css.navItem)} aria-current={s === section ? 'page' : undefined} onClick={() => { navigate(`/settings/${s}`) }}>{t(`settings.nav.${s}`)}</button>)}
        </nav>
        <div className={css.content}>
          {section === 'general' && <GeneralSection />}
          {section === 'account' && <AccountSection />}
          {section === 'models' && <ModelsSection />}
          {section === 'plugins' && <BuiltinSection {...(query.get('tab') ? { initial: query.get('tab') as string } : {})} />}
          {section === 'presets' && <PresetsSection />}
          {section === 'shortcuts' && <ShortcutsSection />}
        </div>
      </div>
    </Page>
  )
}
