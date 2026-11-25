/**
 * H1 settings (native SettingsRoot layout): section list on the left in native order, content column on the right with
 * the section title, "Open config file" and a close button. Opens in the main column from the account menu or ⌘,.
 * One section per route (`/settings/:section`; `/settings` shows Account & usage).
 */
import { useEffect } from 'react'
import { useT } from '../../i18n/index.ts'
import { navigate, settingsReturn, useRoute } from '../../app/router.ts'
import type { ScreenProps } from '../../app/registry.ts'
import { Button, IconBot, IconClose, IconPuzzle, IconSettings, IconShield, IconSparkle, IconUser, IconZap, IconEye, Tooltip, cx } from '../../ds/index.ts'
import { IconKeyboard } from '../../app/_pending/icons.tsx'
import { chrome } from '../../app/chrome.ts'
import { store } from '../../store/index.ts'
import { AppearanceSection, AutonomySection, GeneralSection, PrivacySection } from './General.tsx'
import { AccountSection } from './Account.tsx'
import { ModelsSection } from './Models.tsx'
import { BuiltinSection } from './Builtin.tsx'
import { PresetsSection } from './Presets.tsx'
import { ShortcutsSection } from './Shortcuts.tsx'
import './i18n.ts'
import './i18n2.ts'
import css from './settings.module.css'

/** Section ids in native order. */
export const SECTIONS = ['account', 'appearance', 'autonomy', 'privacy', 'general', 'models', 'plugins', 'presets', 'shortcuts'] as const
const NAV_ICON = { account: IconUser, appearance: IconEye, autonomy: IconZap, privacy: IconShield, general: IconSettings, models: IconSparkle, plugins: IconPuzzle, presets: IconBot, shortcuts: IconKeyboard } as const
export type SectionId = (typeof SECTIONS)[number]

export function SettingsScreen({ query }: ScreenProps) {
  const t = useT()
  const raw = useRoute().path.split('/')[2] ?? 'account'
  const section: SectionId = (SECTIONS as readonly string[]).includes(raw) ? (raw as SectionId) : 'account'
  const close = (): void => { navigate(settingsReturn()) }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = e.target as HTMLElement | null
      if (e.defaultPrevented || chrome.state.drawer) return
      if (e.key === 'Escape' && !(el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) && document.querySelector('[role="dialog"]') === null) close()
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [])
  const canOpenFile = store.hasMethod('settings.openSettingsDocument')
  return (
    <div className={css.shell}>
      <nav className={css.rail} aria-label={t('settings.navLabel')}>
        <h1 className={css.railTitle}>{t('settings2.title')}</h1>
        <div className={css.railList}>
          {SECTIONS.map((s) => { const I = NAV_ICON[s]; return <button key={s} type="button" className={css.navItem} aria-current={s === section ? 'page' : undefined} onClick={() => { navigate(`/settings/${s}`) }}><span className={css.navIcon}><I size={16} /></span><span className={css.navLabel}>{t(`settings2.nav.${s}`)}</span></button> })}
        </div>
      </nav>
      <section className={css.pane} aria-label={t(`settings2.nav.${section}`)}>
        <header className={css.paneHead}>
          <h2 className={css.paneTitle}>{t(`settings2.nav.${section}`)}</h2>
          <div className={css.paneActions}>
            <Button variant="secondary" size="sm" disabled={!canOpenFile} title={canOpenFile ? undefined : t('settings.g.openFileMissing')}>{t('settings2.openConfig')}</Button>
            <Tooltip label={t('settings2.close')} shortcutKeys={['Esc']}><Button variant="ghost" size="sm" iconOnly icon={<IconClose size={16} />} aria-label={t('settings2.close')} onClick={close} /></Tooltip>
          </div>
        </header>
        <div className={cx(css.content, section === 'account' && css.contentCenter)}>
          {section === 'account' && <AccountSection />}
          {section === 'appearance' && <AppearanceSection />}
          {section === 'autonomy' && <AutonomySection />}
          {section === 'privacy' && <PrivacySection />}
          {section === 'general' && <GeneralSection />}
          {section === 'models' && <ModelsSection />}
          {section === 'plugins' && <BuiltinSection {...(query.get('tab') ? { initial: query.get('tab') as string } : {})} />}
          {section === 'presets' && <PresetsSection />}
          {section === 'shortcuts' && <ShortcutsSection />}
        </div>
      </section>
    </div>
  )
}
