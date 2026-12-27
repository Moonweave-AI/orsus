/** Custom theme builder: three core inputs, optional overrides, contrast warnings, and a live preview. */
import { useMemo, useState, type JSX } from 'react'
import { ErrorBar, Button, Dialog, Input, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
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

const DEFAULT_INK_HEX: HexColor = '#1b1b1e'
const DEFAULT_OVERRIDE: Record<keyof ThemeOverrides, HexColor> = {
  sidebar: DEFAULT_INK_HEX, text: DEFAULT_INK_HEX, success: '#1b7247', warning: '#855600', danger: '#b42b2b', selection: '#5b66d6', link: '#4a55bd',
}

/**
 * Render the builder dialog.
 * @param props - starting values and callbacks.
 * @returns the dialog.
 */
export function ThemeBuilder({ t, editing, initialName, initialSpec, takenNames, onSave, onClose }: ThemeBuilderProps) {
  const [name, setName] = useState(initialName)
  const [spec, setSpec] = useState<ThemeSpec>(initialSpec)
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
  const save = async (): Promise<void> => {
    setBusy(true)
    setFailure(undefined)
    try {
      const message = await onSave(trimmed, spec)
      if (message === undefined) onClose()
      else setFailure(message)
    } catch (error: unknown) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }
  const slider = (key: 'contrast' | 'saturation'): JSX.Element => (
    <div className={css.field}>
      <span>{t(`member.builder.${key}`)}</span>
      <kit.Slider
        className={css.slider}
        min={0}
        max={100}
        step={1}
        value={spec[key]}
        ariaLabel={t(`member.builder.${key}`)}
        formatValue={String}
        onChange={(value) => { setSpec({ ...spec, [key]: value }) }}
      />
    </div>
  )
  return (
    <Dialog soft onClose={onClose} size="lg" closeLabel={t('member.builder.cancel')}
      title={t(editing === undefined ? 'member.builder.new' : 'member.builder.edit')}
      className={css.body} dirty={dirty}
      discard={{ title: t('member.builder.discard'), body: t('member.builder.discardBody'), confirm: t('member.builder.discardAction'), cancel: t('member.builder.keepEditing') }}
      footer={<>
        <Button onClick={onClose}>{t('member.builder.cancel')}</Button>
        <Button variant="primary" disabled={nameError !== undefined || busy} onClick={() => { void save() }}>{t('member.builder.save')}</Button>
      </>}>
      <div className={css.layout}>
        <div className={css.controls}>
          <label className={css.field}>
            <span>{t('member.builder.name')}</span>
            <Input value={name} data-autofocus placeholder={t('member.builder.namePlaceholder')} maxLength={60} aria-invalid={(name !== '' && nameError !== undefined) || undefined}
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
                        onChange={(color) => { setOverride(key, key === 'sidebar' && Array.isArray(given) ? [color, given[1]] : color) }} />
                      {key === 'sidebar' && <>
                        <label className={css.inline}>
                          <input type="checkbox" checked={Array.isArray(given)} aria-label={t('member.builder.sidebarGradient')}
                            onChange={(event) => { setOverride('sidebar', event.target.checked ? [first, first] : first) }} />
                          {t('member.builder.sidebarGradient')}
                        </label>
                        {Array.isArray(given) && <ColorField label={t('member.builder.sidebarSecond')} value={given[1]}
                          onChange={(color) => { setOverride('sidebar', [given[0], color]) }} />}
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
          {failure !== undefined && <ErrorBar onDismiss={() => { setFailure(undefined) }}>{t('member.saveFailed', { message: failure })}</ErrorBar>}
        </div>
        <div className={css.previewColumn}>
          <span className={css.caption}>{t('member.builder.preview')}</span>
          <ThemePreview tokens={generated.tokens} large />
        </div>
      </div>
    </Dialog>
  )
}
