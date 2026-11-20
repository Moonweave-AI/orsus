/** H1 general: appearance (theme, accent, density, font, language), working defaults, version and update. */
import { useState, useSyncExternalStore } from 'react'
import { Button, IconCheck, Notice, Segmented, Select, Switch } from '../../ds/index.ts'
import { shared, type Prefs } from '../../shared.ts'
import { useT } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { actions, useStore, store, type Settings } from '../../store/index.ts'
import { useEntry } from '../../store/domains/entry.ts'
import { Group, Row, Rows, useAutosave } from './frame.tsx'
import './i18n.ts'
import './i18n2.ts'
import css from './settings.module.css'

const ACCENTS: Prefs['accent'][] = ['indigo', 'violet', 'teal', 'green', 'amber', 'rose']
const PERMS: Settings['defaultPermission'][] = ['read-only', 'workspace-write', 'auto-review', 'full-access']

function useGeneral() {
  const t = useT()
  const prefs = useSyncExternalStore(shared.prefs.subscribe, () => shared.prefs.state)
  const settings = useStore((s) => s.settings)
  const family = useEntry((s) => s.fontFamily)
  const update = useEntry((s) => s.update)
  const [a, saveA] = useAutosave()
  const [w, saveW] = useAutosave()
  const setPref = (patch: Partial<Prefs>): void => { saveA(async () => { shared.prefs.set(patch) }) }
  const setSetting = (patch: Partial<Settings>): void => { saveW(() => actions.settings.update(patch)) }
  const canOpenFile = store.hasMethod('settings.openSettingsDocument')
  const sampleFont = family === 'serif' ? 'serif' : family === 'system' ? 'system-ui' : undefined
  return { t, prefs, settings, family, update, a, w, saveA, setPref, setSetting, canOpenFile, sampleFont }
}

/** Appearance: theme, accent, density, text size, font and language. */
export function AppearanceSection() {
  const { t, prefs, settings, family, a, saveA, setPref, setSetting, sampleFont } = useGeneral()
  return (
    <>
      <Group title="" desc={t('settings.g.appearanceDesc')} save={a}>
        <Rows>
          <Row label={t('settings.g.theme')} desc={t('settings.g.themeDesc')} id="set-theme">
            <Segmented label={t('settings.g.theme')} value={prefs.theme} onChange={(v) => { setPref({ theme: v }) }} options={[{ value: 'light', label: t('settings.theme.light') }, { value: 'dark', label: t('settings.theme.dark') }, { value: 'system', label: t('settings.theme.system') }]} />
          </Row>
          <Row label={t('settings.g.accent')} desc={t('settings.g.accentDesc')} id="set-accent">
            <div className={css.swatches} role="radiogroup" aria-label={t('settings.g.accent')}>
              {ACCENTS.map((x) => <button key={x} type="button" role="radio" aria-checked={prefs.accent === x} aria-label={t(`settings.accent.${x}`)} title={t(`settings.accent.${x}`)} className={`${css.swatch} ${css[`sw-${x}`] ?? ''}`} onClick={() => { setPref({ accent: x }) }}>{prefs.accent === x && <IconCheck size={12} />}</button>)}
            </div>
          </Row>
          <Row label={t('settings.g.density')} desc={t('settings.g.densityDesc')} id="set-density">
            <Segmented label={t('settings.g.density')} value={prefs.density} onChange={(v) => { setPref({ density: v }) }} options={[{ value: 'compact', label: t('settings.density.compact') }, { value: 'default', label: t('settings.density.default') }, { value: 'comfortable', label: t('settings.density.comfortable') }]} />
          </Row>
          <Row label={t('settings.g.fontSize')} desc={t('settings.g.fontSizeDesc')} id="set-fs">
            <Select aria-label={t('settings.g.fontSize')} className={css.numW ?? ''} value={String(settings.fontSize)} onChange={(v) => { setSetting({ fontSize: Number(v) }) }} options={[12, 13, 14, 15, 16, 18].map((n) => ({ value: String(n), label: `${n} px` }))} />
          </Row>
          <Row label={t('settings.g.fontFamily')} desc={t('settings.g.fontFamilyDesc')} id="set-ff">
            <Select aria-label={t('settings.g.fontFamily')} className={css.selectW ?? ''} value={family} onChange={(v) => { saveA(async () => { actions.entry.setFontFamily(v as 'inter') }) }} options={(['inter', 'system', 'serif'] as const).map((f) => ({ value: f, label: t(`settings.font.${f}`) }))} />
          </Row>
          <div className={css.preview} data-font={family}>
            <span className={css.previewText} style={{ '--fs': `${settings.fontSize}px`, ...(sampleFont ? { '--ff': sampleFont } : {}) } as React.CSSProperties}>{t('settings.g.preview')}</span>
          </div>
          <Row label={t('settings.g.language')} desc={t('settings.g.languageDesc')} id="set-lang">
            <Segmented label={t('settings.g.language')} value={prefs.lang} onChange={(v) => { setPref({ lang: v }) }} options={[{ value: 'zh', label: '中文' }, { value: 'en', label: 'English' }]} />
          </Row>
        </Rows>
      </Group>
    </>
  )
}

/** Autonomy: default permission and notifications. */
export function AutonomySection() {
  const { t, settings, w, setSetting } = useGeneral()
  return (
    <>
      <Group title="" desc={t('settings.g.workDesc')} save={w}>
        <Rows>
          <Row label={t('settings.g.permission')} desc={t('settings.g.permissionDesc')} id="set-perm">
            <Select aria-label={t('settings.g.permission')} className={css.selectW ?? ''} value={settings.defaultPermission} onChange={(v) => { setSetting({ defaultPermission: v as Settings['defaultPermission'] }) }} options={PERMS.map((p) => ({ value: p, label: t(`settings.perm.${p}`) }))} />
          </Row>
          {settings.defaultPermission === 'full-access' && <div className={css.conflict}><Notice tone="danger">{t('settings.perm.fullWarn')}</Notice></div>}
          <Row label={t('settings.g.notifications')} desc={t('settings.g.notificationsDesc')}><Switch hideLabel label={t('settings.g.notifications')} checked={settings.notifications} onChange={(v) => { setSetting({ notifications: v }) }} /></Row>
        </Rows>
      </Group>
    </>
  )
}

/** General: week start, version and update, config file. */
export function GeneralSection() {
  const { t, settings, update, canOpenFile, setSetting } = useGeneral()
  void settings
  return (
    <>
      <Group title={t('settings.g.work')}>
        <Rows>
          <Row label={t('settings.g.weekStart')} id="set-week">
            <Segmented label={t('settings.g.weekStart')} value={String(settings.weekStartsOn)} onChange={(v) => { setSetting({ weekStartsOn: Number(v) as 0 | 1 }) }} options={[{ value: '1', label: t('settings.week.1') }, { value: '0', label: t('settings.week.0') }]} />
          </Row>
        </Rows>
      </Group>
      <Group title={t('settings.g.about')}>
        <Rows>
          <Row label={t('settings.g.version')} desc={update.state === 'available' || update.state === 'ready' || update.state === 'downloading' ? t('settings.g.updateAvailable', { v: update.version }) : update.state === 'checking' ? t('settings.g.checking') : t('settings.g.upToDate')}>
            <span className={css.rowDesc}>0.2.1</span>
            {update.state === 'available' || update.state === 'downloading' || update.state === 'ready'
              ? <Button variant="accent" size="sm" onClick={() => { navigate('/system/chrome/update') }}>{t('settings.g.viewUpdate')}</Button>
              : <Button size="sm" loading={update.state === 'checking'} onClick={() => { void actions.desktop.checkForUpdates() }}>{t('settings.g.checkUpdates')}</Button>}
          </Row>
          <Row label={t('settings.g.configFile')} desc={canOpenFile ? t('settings.g.configFileDesc') : t('settings.g.openFileMissing')}><Button size="sm" disabled={!canOpenFile}>{t('settings.g.openFile')}</Button></Row>
        </Rows>
      </Group>
    </>
  )
}

const PRIVACY_KEY = 'cl-v5-privacy'
type PrivacyState = { usage: boolean; crash: boolean; index: boolean }
function readPrivacy(): PrivacyState {
  try { return { usage: false, crash: true, index: true, ...(JSON.parse(localStorage.getItem(PRIVACY_KEY) ?? '{}') as Partial<PrivacyState>) } } catch { return { usage: false, crash: true, index: true } }
}

/** Privacy: telemetry and indexing switches, kept per device. */
export function PrivacySection() {
  const t = useT()
  const [state, setState] = useState<PrivacyState>(readPrivacy)
  const [save, run] = useAutosave()
  const set = (patch: Partial<PrivacyState>): void => {
    const next = { ...state, ...patch }
    setState(next)
    run(async () => { try { localStorage.setItem(PRIVACY_KEY, JSON.stringify(next)) } catch (e) { void e /* storage unavailable: applies to this session only */ } })
  }
  return (
    <Group title="" desc={t('settings2.privacyDesc')} save={save}>
      <Rows>
        <Row label={t('settings2.p.usage')} desc={t('settings2.p.usageDesc')}><Switch hideLabel label={t('settings2.p.usage')} checked={state.usage} onChange={(v) => { set({ usage: v }) }} /></Row>
        <Row label={t('settings2.p.crash')} desc={t('settings2.p.crashDesc')}><Switch hideLabel label={t('settings2.p.crash')} checked={state.crash} onChange={(v) => { set({ crash: v }) }} /></Row>
        <Row label={t('settings2.p.index')} desc={t('settings2.p.indexDesc')}><Switch hideLabel label={t('settings2.p.index')} checked={state.index} onChange={(v) => { set({ index: v }) }} /></Row>
      </Rows>
    </Group>
  )
}
