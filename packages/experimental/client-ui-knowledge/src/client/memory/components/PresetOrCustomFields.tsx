/**
 * Reusable Memory Settings fields that pair quick preset choices with free custom numeric,
 * text, or `provider/model` entry.
 */

import { Button, Input, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import css from './MemoryWorkspace.module.css'

/** One quick-pick preset button rendered above a custom input. */
export interface PresetOption<T extends number | string> {
  readonly value: T
  readonly label: string
}

/** Props for {@link PresetOrCustomNumberField}. */
export interface PresetOrCustomNumberFieldProps<T extends number | string = number> {
  readonly id: string
  readonly label: string
  readonly hint?: string | undefined
  readonly value: T
  readonly presets: readonly PresetOption<T>[]
  readonly min: number
  readonly max?: number | undefined
  readonly step?: number | undefined
  readonly unit?: string | undefined
  readonly placeholder?: string | undefined
  readonly applyLabel: string
  readonly disabled?: boolean | undefined
  readonly onChange: (next: T | number) => void
}

/**
 * Render quick preset pills alongside an inline custom integer input with optional unit suffix.
 * Clicking a preset applies immediately; typing a custom integer applies on Enter or Apply.
 * @param props - field identity, presets, bounds, unit, and change handler.
 * @returns labeled preset-or-custom numeric field.
 */
export function PresetOrCustomNumberField<T extends number | string = number>({
  id,
  label,
  hint,
  value,
  presets,
  min,
  max,
  step = 1,
  unit,
  placeholder,
  applyLabel,
  disabled = false,
  onChange,
}: PresetOrCustomNumberFieldProps<T>): ReactElement {
  const [draft, setDraft] = useState<string>(() => (typeof value === 'number' ? String(value) : ''))

  useEffect(() => {
    setDraft(typeof value === 'number' ? String(value) : '')
  }, [value])

  const trimmed = draft.trim()
  const parsed = trimmed === '' ? undefined : Number(trimmed)
  const valid = parsed !== undefined
    && Number.isSafeInteger(parsed)
    && parsed >= min
    && (max === undefined || parsed <= max)
  const invalid = trimmed !== '' && !valid
  const dirty = valid && parsed !== value

  const commit = (): void => {
    if (disabled || !valid || parsed === undefined || parsed === value) return
    onChange(parsed)
  }

  return (
    <div className={css.presetField} data-preset-field={id}>
      <label className={css.filterLabel} htmlFor={id}>{label}</label>
      <div className={css.presetPillRow} role="group" aria-label={label}>
        {presets.map((preset) => {
          const active = value === preset.value
          return (
            <button
              key={String(preset.value)}
              type="button"
              className={css.presetPill}
              data-active={active || undefined}
              aria-pressed={active}
              disabled={disabled}
              onClick={() => {
                if (!disabled && value !== preset.value) onChange(preset.value)
              }}
            >
              {preset.label}
            </button>
          )
        })}
      </div>
      <div className={css.customInputRow}>
        <Input
          id={id}
          type="number"
          min={min}
          max={max}
          step={step}
          className={css.customNumberInput}
          value={draft}
          placeholder={placeholder}
          aria-invalid={invalid}
          disabled={disabled}
          onChange={(e) => { setDraft(e.target.value) }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commit()
            }
          }}
        />
        {unit !== undefined && <span className={css.inputUnit}>{unit}</span>}
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled || !dirty}
          onClick={commit}
        >
          {applyLabel}
        </Button>
      </div>
      {hint !== undefined && <span className={css.inspSub}>{hint}</span>}
    </div>
  )
}

/** Props for {@link PresetOrCustomModelField}. */
export interface PresetOrCustomModelFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly defaultOptionLabel: string
  readonly extraOptions?: readonly { readonly id: string; readonly label: string }[] | undefined
  readonly outsideCatalogLabel?: ((model: string) => string) | undefined
  readonly modelRoutes: ReadonlyMap<string, string>
  readonly customPlaceholder: string
  readonly applyLabel: string
  readonly disabled?: boolean | undefined
  readonly onChange: (next: string) => void
}

/**
 * Render a catalog model dropdown paired with an inline custom `provider/model` text input.
 * @param props - field identity, current route, catalog routes, and change handler.
 * @returns labeled model selector with free-text override input.
 */
export function PresetOrCustomModelField({
  id,
  label,
  value,
  defaultOptionLabel,
  extraOptions = [],
  outsideCatalogLabel,
  modelRoutes,
  customPlaceholder,
  applyLabel,
  disabled = false,
  onChange,
}: PresetOrCustomModelFieldProps): ReactElement {
  const isCustomRoute = value.length > 0 && value !== 'mixed' && !modelRoutes.has(value)
  const [draft, setDraft] = useState<string>(value === 'mixed' ? '' : value)

  useEffect(() => {
    setDraft(value === 'mixed' ? '' : value)
  }, [value])

  const trimmed = draft.trim()
  const validFormat = trimmed === '' || /^[^/\s]+\/[^\s]+$/u.test(trimmed)
  const invalid = trimmed !== '' && !validFormat
  const dirty = validFormat && trimmed !== (value === 'mixed' ? '' : value)

  const commit = (): void => {
    if (disabled || !dirty) return
    onChange(trimmed)
  }

  const options: { readonly id: string; readonly label: string; readonly disabled: boolean }[] = [
    { id: '', label: defaultOptionLabel, disabled },
    ...extraOptions.map(option => ({ ...option, disabled })),
    ...(isCustomRoute
      ? [{ id: value, label: outsideCatalogLabel?.(value) ?? value, disabled }]
      : []),
    ...Array.from(modelRoutes, ([routeId, routeLabel]) => ({ id: routeId, label: routeLabel, disabled })),
  ]

  return (
    <div className={css.presetField} data-model-field={id}>
      <span className={css.filterLabel}>{label}</span>
      <kit.SelectMenu
        size="sm"
        triggerWidth="full"
        ariaLabel={label}
        value={value}
        options={options}
        onChange={onChange}
      />
      <div className={css.customInputRow}>
        <Input
          id={id}
          type="text"
          className={css.customNumberInput}
          value={draft}
          placeholder={customPlaceholder}
          aria-label={`${label} (${customPlaceholder})`}
          aria-invalid={invalid}
          disabled={disabled}
          onChange={(e) => { setDraft(e.target.value) }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commit()
            }
          }}
        />
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled || !dirty}
          onClick={commit}
        >
          {applyLabel}
        </Button>
      </div>
    </div>
  )
}

/** Props for {@link PresetOrCustomTextField}. */
export interface PresetOrCustomTextFieldProps {
  readonly id: string
  readonly label: string
  readonly hint?: string | undefined
  readonly value: string
  readonly presets: readonly PresetOption<string>[]
  readonly placeholder?: string | undefined
  readonly applyLabel: string
  readonly disabled?: boolean | undefined
  readonly onChange: (next: string) => void
}

/**
 * Render quick preset pills alongside a free-text input for URLs or directory paths.
 * @param props - field identity, presets, current string value, and change handler.
 * @returns labeled preset-or-custom text field.
 */
export function PresetOrCustomTextField({
  id,
  label,
  hint,
  value,
  presets,
  placeholder,
  applyLabel,
  disabled = false,
  onChange,
}: PresetOrCustomTextFieldProps): ReactElement {
  const [draft, setDraft] = useState(value)

  useEffect(() => {
    setDraft(value)
  }, [value])

  const trimmed = draft.trim()
  const dirty = trimmed !== value

  const commit = (): void => {
    if (disabled || !dirty) return
    onChange(trimmed)
  }

  return (
    <div className={css.presetField} data-preset-text-field={id}>
      <label className={css.filterLabel} htmlFor={id}>{label}</label>
      <div className={css.presetPillRow} role="group" aria-label={label}>
        {presets.map((preset) => {
          const active = value === preset.value
          return (
            <button
              key={preset.value || '__default'}
              type="button"
              className={css.presetPill}
              data-active={active || undefined}
              aria-pressed={active}
              disabled={disabled}
              onClick={() => {
                if (!disabled && value !== preset.value) onChange(preset.value)
              }}
            >
              {preset.label}
            </button>
          )
        })}
      </div>
      <div className={css.customInputRow}>
        <Input
          id={id}
          type="text"
          className={css.customNumberInput}
          value={draft}
          placeholder={placeholder}
          disabled={disabled}
          onChange={(e) => { setDraft(e.target.value) }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commit()
            }
          }}
        />
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled || !dirty}
          onClick={commit}
        >
          {applyLabel}
        </Button>
      </div>
      {hint !== undefined && <span className={css.inspSub}>{hint}</span>}
    </div>
  )
}
