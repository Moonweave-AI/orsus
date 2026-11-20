/** Lab chrome (top window): slim bar, index, device stage, flow bar, inspector. */
import { appUrl } from '../shared.ts'
import { useEffect, useState } from 'react'
import { DsHost, DsLabelsProvider, IconSidebar, IconSparkle, Segmented, Select, Tooltip, cx } from '../ds/index.ts'
import { IconExternal } from '../app/_pending/icons.tsx'
import { shared, type Density, type Device, type Theme } from '../shared.ts'
import { useLang, useT } from '../i18n/index.ts'
import { bindPrefs } from '../app/prefsApply.ts'
import { usePrefs } from '../app/usePrefs.ts'
import { getScreen } from '../app/registry.ts'
import { FlowBar } from './FlowBar.tsx'
import { IndexPanel } from './IndexPanel.tsx'
import { Inspector } from './Inspector.tsx'
import { Stage } from './Stage.tsx'
import { useLabBus } from './useLabState.ts'
import css from './Lab.module.css'

const ACCENTS = ['indigo', 'violet', 'teal', 'green', 'amber', 'rose'] as const
const DEVICES: Device[] = ['fit', 'desktop', 'laptop', 'tablet', 'phone']
type Accent = (typeof ACCENTS)[number]

export function LabRoot() {
  const t = useT()
  const lang = useLang()
  const prefs = usePrefs()
  const bus = useLabBus()
  const [indexOpen, setIndexOpen] = useState(true)
  useEffect(() => bindPrefs(document), [])
  const screen = getScreen(bus.screenId)
  const labels = { close: t('common.close'), search: t('common.search'), cancel: t('common.cancel'), confirm: t('common.confirm') }
  return (
    <DsLabelsProvider labels={labels}>
      <div className={css.lab}>
        <header className={css.bar}>
          <button type="button" className={css.barBtn} aria-pressed={indexOpen} aria-label={t('lab.screens')} onClick={() => { setIndexOpen(!indexOpen) }}><IconSidebar size={16} /></button>
          <span className={css.brand}><IconSparkle size={14} />{t('lab.title')}</span>
          <span className={css.current}>{screen ? t(screen.title) : ''}</span>
          <span className={css.grow} />
          <Segmented label={t('lab.theme')} value={prefs.theme} onChange={(v: Theme) => { shared.prefs.set({ theme: v }) }} options={(['light', 'dark', 'system'] as const).map((v) => ({ value: v, label: t(`lab.theme.${v}`) }))} />
          <Segmented label={t('lab.language')} value={lang} onChange={(v: 'zh' | 'en') => { shared.prefs.set({ lang: v }) }} options={[{ value: 'zh', label: '中文' }, { value: 'en', label: 'EN' }]} />
          <div className={css.accents} role="radiogroup" aria-label={t('lab.accent')}>
            {ACCENTS.map((a: Accent) => <button key={a} type="button" role="radio" aria-checked={prefs.accent === a} aria-label={t(`lab.accent.${a}`)} title={t(`lab.accent.${a}`)} data-accent={a} className={cx(css.swatch, prefs.accent === a && css.swatchOn)} onClick={() => { shared.prefs.set({ accent: a }) }} />)}
          </div>
          <Select aria-label={t('lab.density')} className={css.sel} value={prefs.density} onChange={(v) => { shared.prefs.set({ density: v as Density }) }} options={(['compact', 'default', 'comfortable'] as const).map((v) => ({ value: v, label: t(`lab.density.${v}`) }))} />
          <Select aria-label={t('lab.device')} className={css.sel} value={prefs.device} onChange={(v) => { shared.prefs.set({ device: v as Device }) }} options={DEVICES.map((v) => ({ value: v, label: t(`lab.device.${v}`) }))} />
          <Tooltip label={t('lab.openApp')}><a className={css.barBtn} href={appUrl(location.hash)} target="_blank" rel="noreferrer" aria-label={t('lab.openApp')}><IconExternal size={16} /></a></Tooltip>
          <button type="button" className={cx(css.barBtn, css.barText)} aria-pressed={prefs.inspector} onClick={() => { shared.prefs.set({ inspector: !prefs.inspector }) }}>{t('lab.inspector')}</button>
        </header>
        <div className={css.main} data-index={indexOpen || undefined} data-inspector={prefs.inspector || undefined}>
          {indexOpen && <IndexPanel />}
          <div className={css.center}><Stage /><FlowBar /></div>
          {prefs.inspector && <Inspector />}
        </div>
      </div>
      <DsHost />
    </DsLabelsProvider>
  )
}
