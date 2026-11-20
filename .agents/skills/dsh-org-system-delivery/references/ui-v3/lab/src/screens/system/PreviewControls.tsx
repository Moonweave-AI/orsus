/** Theme, accent, density and language switches for the standalone catalog (the lab chrome sets the same DOM contract). */
import { useEffect, useState } from 'react'
import { Segmented } from '../../ds/index.ts'
import { useTx } from './demo.tsx'
import css from './system.module.css'

const accents = ['indigo', 'violet', 'teal', 'green', 'amber', 'rose'] as const

function setTheme(mode: 'light' | 'dark') {
  document.documentElement.dataset.theme = mode
  document.body.toggleAttribute('data-ds-dark-theme', mode === 'dark')
}

/** Controls writing the documented attributes: html[data-theme|data-density|lang] and body[data-ds-dark-theme|data-accent]. */
export function PreviewControls() {
  const tx = useTx()
  const [theme, setT] = useState<'light' | 'dark'>(() => (document.body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light'))
  const [accent, setA] = useState<string>(() => document.body.dataset.accent ?? 'indigo')
  const [density, setD] = useState<string>(() => document.documentElement.dataset.density ?? 'default')
  const [lang, setL] = useState<'zh' | 'en'>(() => (document.documentElement.lang.startsWith('zh') ? 'zh' : 'en'))
  useEffect(() => { setTheme(theme) }, [theme])
  useEffect(() => { document.body.dataset.accent = accent }, [accent])
  useEffect(() => { document.documentElement.dataset.density = density }, [density])
  useEffect(() => { document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en' }, [lang])
  return (
    <div className={css.controls}>
      <Segmented label={tx('Theme', '主题')} value={theme} onChange={setT} options={[{ value: 'light', label: tx('Light', '浅色') }, { value: 'dark', label: tx('Dark', '深色') }]} />
      <Segmented label={tx('Density', '密度')} value={density} onChange={setD} options={[{ value: 'compact', label: tx('Compact', '紧凑') }, { value: 'default', label: tx('Default', '默认') }, { value: 'comfortable', label: tx('Comfortable', '宽松') }]} />
      <Segmented label={tx('Language', '语言')} value={lang} onChange={setL} options={[{ value: 'zh', label: '中文' }, { value: 'en', label: 'English' }]} />
      <div className={css.accents} role="radiogroup" aria-label={tx('Accent', '强调色')}>
        {accents.map(a => (
          <button key={a} type="button" role="radio" aria-checked={accent === a} aria-label={a} className={css.accentBtn} data-accent-preview={a} onClick={() => { setA(a) }} />
        ))}
      </div>
    </div>
  )
}
