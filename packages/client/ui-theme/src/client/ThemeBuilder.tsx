/** Custom theme builder: three core inputs, optional overrides, contrast warnings, and a live preview. */
import { useMemo, useState, type JSX } from 'react'
import { Button, Input, Modal } from '@moonweaveai/dsh-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import { OVERRIDE_KEYS, contrastWarnings, generateTheme, type HexColor, type ThemeOverrides, type ThemeSpec } from '../theme-spec.ts'
import { ColorField } from './ColorField.tsx'
import { ThemePreview } from './ThemePreview.tsx'
import css from './ThemeBuilder.module.css'

type T = TranslateNS<'settings.theme'>

/** Props of {@link ThemeBuilder}. */
export interface ThemeBuilderProps {
  /** Localized text. */
  t: T
  /** Theme being edited; absent for a new theme. */
  editing?: { id: string } | undefined
  /** Starting name. */
  initialName: string
  /** Starting spec. */
  initialSpec: ThemeSpec
  /** Names already taken by the member's other themes, lower-cased. */
  takenNames: readonly string[]
  /** Save; resolves with a message when the Host refuses. */
  onSave: (name: string, spec: ThemeSpec) => Promise<string | undefined>
  /** Close without saving. */
  onClose: () => void
}

const DEFAULT_OVERRIDE: Record<keyof ThemeOverrides, HexColor> = {
  sidebar: '#1d1c1a', text: '#1d1c1a', success: '#067647', warning: '#92400e', danger: '#b42318', selection: '#4f46e5', link: '#4f46e5',
}

/**
 * Render the builder dialog.
 * @param props - starting values and callbacks.
 * @returns the dialog.
 */
export function ThemeBuilder({ t, editing, initialName, initialSpec, takenNames, onSave, onClose }: ThemeBuilderProps) {
  const [name, setName] = useState(initialName)
  const [spec, setSpec] = useState<ThemeSpec>(initialSpec)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const dirty = name !== initialName || JSON.stringify(spec) !== JSON.stringify(initialSpec)
  const trimmed = name.trim()
  const nameError = trimmed === '' ? t('member.builder.nameRequired') : takenNames.includes(trimmed.toLowerCase()) ? t('member.builder.nameTaken') : undefined
  const generated = useMemo(() => generateTheme(spec), [spec])
  const warnings = useMemo(() => contrastWarnings(spec), [spec])
  const setOverride = (key: keyof ThemeOverrides, value: ThemeOverrides[keyof ThemeOverrides]): void => {
    const next: ThemeOverrides = { ...spec.overrides }
    if (value === undefined) Reflect.deleteProperty(next, key)
    else Object.assign(next, { [key]: value })
    const { overrides: _previous, ...rest } = spec
    setSpec(Object.keys(next).length === 0 ? rest : { ...rest, overrides: next })
  }
  const requestClose = (): void => { if (dirty) setAsking(true); else onClose() }
  const save = async (): Promise<void> => {
    if (nameError !== undefined || busy) return
    setBusy(true)
    const message = await onSave(trimmed, spec)
    setBusy(false)
    if (message === undefined) onClose()
    else setFailure(message)
  }
  const slider = (key: 'contrast' | 'saturation'): JSX.Element => (
    <label className={css.field}>
      <span>{t(`member.builder.${key}`)}</span>
      <input type="range" min={0} max={100} step={1} value={spec[key]} aria-label={t(`member.builder.${key}`)}
        onChange={(event) => { setSpec({ ...spec, [key]: Number(event.target.value) }) }} />
      <output>{spec[key]}</output>
    </label>
  )
  return (
    <Modal open onClose={requestClose} title={t(editing === undefined ? 'member.builder.new' : 'member.builder.edit')} closeLabel={t('member.builder.cancel')}
      contentClassName={css.body}
      footer={asking
        ? <>
          <span className={css.footNote}>{t('member.builder.discard')}</span>
          <Button onClick={() => { setAsking(false) }}>{t('member.builder.keepEditing')}</Button>
          <Button variant="primary" onClick={onClose}>{t('member.builder.discardAction')}</Button>
        </>
        : <>
          <Button onClick={requestClose}>{t('member.builder.cancel')}</Button>
          <Button variant="primary" disabled={nameError !== undefined || busy} onClick={() => { void save() }}>{t('member.builder.save')}</Button>
        </>}>
      <div className={css.layout}>
        <div className={css.controls}>
          <label className={css.field}>
            <span>{t('member.builder.name')}</span>
            <Input value={name} data-modal-autofocus placeholder={t('member.builder.namePlaceholder')} maxLength={60} aria-invalid={(name !== '' && nameError !== undefined) || undefined}
              onChange={(event) => { setName(event.target.value) }} />
          </label>
          {name !== '' && nameError !== undefined && <p role="alert" className={css.error}>{nameError}</p>}
          <div className={css.field}>
            <span>{t('member.builder.base')}</span>
            <ColorField label={t('member.builder.base')} value={spec.base} onChange={(base) => { setSpec({ ...spec, base }) }} />
          </div>
          <div className={css.field}>
            <span>{t('member.builder.accent')}</span>
            <ColorField label={t('member.builder.accent')} value={spec.accent} onChange={(accent) => { setSpec({ ...spec, accent }) }} />
          </div>
          {slider('contrast')}
          {slider('saturation')}
          <details className={css.overrides} open={spec.overrides !== undefined}>
            <summary>{t('member.builder.overrides')}</summary>
            {OVERRIDE_KEYS.map((key) => {
              const given = spec.overrides?.[key]
              const first = typeof given === 'string' || given === undefined ? given : given[0]
              return (
                <div key={key} className={css.field}>
                  <span>{t(`member.builder.override.${key}`)}</span>
                  {first === undefined
                    ? <Button size="sm" onClick={() => { setOverride(key, DEFAULT_OVERRIDE[key]) }}>{t('member.builder.auto')}</Button>
                    : <>
                      <ColorField label={t(`member.builder.override.${key}`)} value={first}
                        onChange={(color) => { setOverride(key, key === 'sidebar' && Array.isArray(given) ? [color, given[1] as HexColor] : color) }} />
                      {key === 'sidebar' && <>
                        <label className={css.inline}>
                          <input type="checkbox" checked={Array.isArray(given)} aria-label={t('member.builder.sidebarGradient')}
                            onChange={(event) => { setOverride('sidebar', event.target.checked ? [first, first] : first) }} />
                          {t('member.builder.sidebarGradient')}
                        </label>
                        {Array.isArray(given) && <ColorField label={t('member.builder.sidebarSecond')} value={given[1] as HexColor}
                          onChange={(color) => { setOverride('sidebar', [given[0] as HexColor, color]) }} />}
                      </>}
                      <Button size="sm" onClick={() => { setOverride(key, undefined) }}>{t('member.builder.reset')}</Button>
                    </>}
                </div>
              )
            })}
          </details>
          {warnings.map(warning => (
            <p key={warning.key} role="status" className={css.warning}>
              {t('member.builder.warning', { key: t(`member.builder.override.${warning.key}`), ratio: String(warning.ratio) })}
            </p>))}
          {failure !== undefined && <p role="alert" className={css.error}>{t('member.saveFailed', { message: failure })}</p>}
        </div>
        <div className={css.previewColumn}>
          <span className={css.caption}>{t('member.builder.preview')}</span>
          <ThemePreview tokens={generated.tokens} large />
        </div>
      </div>
    </Modal>
  )
}
