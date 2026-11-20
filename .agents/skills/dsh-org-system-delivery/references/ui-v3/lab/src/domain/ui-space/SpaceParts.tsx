/** Space identity parts: SpaceTile (icon on accent), SpaceIconPicker (letter or emoji) and the accent preset picker. Lands in ui-space. */
import { useState } from 'react'
import { IconCheck, TextInput, cx } from '../../ds/index.ts'
import { useT } from '../../i18n/index.ts'
import type { Accent } from '../../store/index.ts'
import css from './parts.module.css'

const ACCENTS: Accent[] = ['indigo', 'violet', 'teal', 'green', 'amber', 'rose']
const ICONS = ['🌙', '🪐', '🧭', '🧶', '🔭', '🌱', '⚙️', '📚', '🚀', '🎨']

/** Square tile showing the Space icon on its accent colour (the sidebar switcher uses the same tile). */
export function SpaceTile({ icon, accent, size = 24, className }: { icon: string; accent: Accent; size?: 20 | 24 | 28 | 32 | 40 | 56; className?: string }) {
  return <span className={cx(css.tile, className)} data-accent-tile={accent} style={{ '--tile': `${size}px` } as React.CSSProperties} aria-hidden="true">{icon}</span>
}

/** Preset icons plus a one-character custom field. */
export function IconPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const t = useT()
  const [custom, setCustom] = useState('')
  return (
    <div className={css.iconPicker}>
      <div className={css.iconGrid} role="radiogroup" aria-label={t('space.icon.label')}>
        {ICONS.map((i) => <button key={i} type="button" role="radio" aria-checked={value === i} aria-label={i} className={css.iconBtn} onClick={() => { onChange(i) }}>{i}</button>)}
      </div>
      <TextInput block={false} className={css.customIcon} value={custom} maxLength={2} placeholder={t('space.icon.custom')} aria-label={t('space.icon.custom')}
        onChange={(e) => { const v = Array.from(e.target.value).slice(0, 2).join(''); setCustom(v); if (v) onChange(v) }} />
    </div>
  )
}

/** Six accent presets (indigo default). Selection is shape + check, never colour alone. */
export function AccentPicker({ value, onChange, disabled = false }: { value: Accent; onChange: (v: Accent) => void; disabled?: boolean }) {
  const t = useT()
  return (
    <div className={css.accents} role="radiogroup" aria-label={t('space.new.accent')}>
      {ACCENTS.map((a) => (
        <button key={a} type="button" role="radio" aria-checked={value === a} disabled={disabled} aria-label={t(`settings.accent.${a}`)} title={t(`settings.accent.${a}`)} data-accent-tile={a} className={css.accentBtn} onClick={() => { onChange(a) }}>
          {value === a && <IconCheck size={14} />}
        </button>
      ))}
    </div>
  )
}
