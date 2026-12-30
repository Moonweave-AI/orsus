/** The model control of one CLI agent or worker: a compact ghost pill opening catalog choices and inline custom model entry. */
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Sparkles } from 'lucide-react'
import { isComposingKey } from '@moonweaveai/orsus-client-ui-primitives'
import type { HarnessModelOption } from '@moonweaveai/orsus-subagent/harness-types'
import css from './workers.module.css'

/** Controlled model choice; `null` selects the CLI's own default. */
export function ModelChoice({
  value,
  models,
  label,
  defaultLabel,
  customLabel,
  customPlaceholder,
  onChange,
}: {
  readonly value: string | undefined
  readonly models: readonly HarnessModelOption[] | undefined
  readonly label: string
  readonly defaultLabel: string
  readonly customLabel?: string | undefined
  readonly customPlaceholder?: string | undefined
  readonly onChange: (model: string | null) => void
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value ?? '')
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => { setDraft(value ?? '') }, [value])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent): void => {
      if (rootRef.current !== null && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const selectedCatalog = models?.find(model => model.id === value)
  const displayLabel = selectedCatalog?.name ?? (value !== undefined && value !== '' ? value : defaultLabel)

  const commitDraft = (): void => {
    const trimmed = draft.trim()
    if (trimmed !== (value ?? '')) onChange(trimmed === '' ? null : trimmed)
    setOpen(false)
  }

  return (
    <div ref={rootRef} className={css.modelMenu}>
      <button
        type="button"
        className={css.modelPill}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setOpen(current => !current)
          if (!open && (models === undefined || models.length === 0)) {
            window.setTimeout(() => { inputRef.current?.focus() }, 0)
          }
        }}
      >
        <Sparkles size={13} aria-hidden="true" className={css.modelPillIcon} />
        <span className={css.modelPillText}>{displayLabel}</span>
        <ChevronDown size={12} aria-hidden="true" className={css.modelPillChevron} />
      </button>
      {open && (
        <div className={css.modelPopover} role="dialog" aria-label={label}>
          <button
            type="button"
            className={css.modelOption}
            data-selected={value === undefined || value === '' || undefined}
            onClick={() => {
              onChange(null)
              setOpen(false)
            }}
          >
            <span className={css.modelOptionLabel}>{defaultLabel}</span>
            {(value === undefined || value === '') && <Check size={13} aria-hidden="true" />}
          </button>
          {models?.map(model => (
            <button
              key={model.id}
              type="button"
              className={css.modelOption}
              data-selected={value === model.id || undefined}
              onClick={() => {
                onChange(model.id)
                setOpen(false)
              }}
            >
              <span className={css.modelOptionLabel}>{model.name}</span>
              {value === model.id && <Check size={13} aria-hidden="true" />}
            </button>
          ))}
          <div className={css.modelCustomRow}>
            <input
              ref={inputRef}
              type="text"
              className={css.modelCustomInput}
              value={draft}
              aria-label={customLabel ?? label}
              placeholder={customPlaceholder ?? defaultLabel}
              onChange={(event) => { setDraft(event.currentTarget.value) }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !isComposingKey(event)) {
                  event.preventDefault()
                  commitDraft()
                }
              }}
            />
          </div>
        </div>
      )}
    </div>
  )
}
