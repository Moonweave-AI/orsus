/** Import dialog: validates a pasted theme string or JSON file and previews it before saving. */
import { useMemo, useRef, useState } from 'react'
import { ErrorBar, Button, Dialog, Input } from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import { decodeThemeString, generateTheme, parseThemeSpec, type ThemeSpec } from '../theme-spec.ts'
import { ThemePreview } from './ThemePreview.tsx'
import css from './ThemeBuilder.module.css'

/** Longest theme name the Host accepts. */
const MAX_NAME_LENGTH = 60

/** Props of {@link ImportTheme}. */
export interface ImportThemeProps {
  /** Localized text. */
  t: TranslateNS<'settings.theme'>
  /** Names already taken, lower-cased. */
  takenNames: readonly string[]
  /** Save the previewed theme; resolves with a message when the Host refuses. */
  onSave: (name: string, spec: ThemeSpec) => Promise<string | undefined>
  /** Close the dialog. */
  onClose: () => void
}

/**
 * Parse pasted text as a theme string or an exported JSON file body.
 * @param text - pasted or file text.
 * @returns the spec and optional name, or the reason it was refused.
 */
export function parseImport(text: string): { ok: true; spec: ThemeSpec; name?: string } | { ok: false; error: string } {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{')) return decodeThemeString(trimmed)
  let json: object
  try {
    // Text that starts with `{` parses to an object or throws.
    json = JSON.parse(trimmed) as object
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'invalid JSON' }
  }
  const spec = parseThemeSpec('spec' in json ? json.spec : json)
  const name = 'name' in json && typeof json.name === 'string' ? json.name.trim().slice(0, MAX_NAME_LENGTH) : ''
  return spec.ok && name !== '' ? { ...spec, name } : spec
}

/**
 * Render the import dialog.
 * @param props - copy, taken names, and callbacks.
 * @returns the dialog.
 */
export function ImportTheme({ t, takenNames, onSave, onClose }: ImportThemeProps) {
  const [text, setText] = useState('')
  const [name, setName] = useState('')
  const [failure, setFailure] = useState<string>()
  const file = useRef<HTMLInputElement>(null)
  const parsed = useMemo(() => text.trim() === '' ? undefined : parseImport(text), [text])
  const ready = parsed?.ok === true ? parsed : undefined
  const chosen = name.trim() || ready?.name || t('member.import.defaultName')
  const unique = (base: string): string => {
    let candidate = base
    for (let n = 2; takenNames.includes(candidate.toLowerCase()); n++) {
      const suffix = ` ${n}`
      candidate = `${base.slice(0, MAX_NAME_LENGTH - suffix.length).trimEnd()}${suffix}`
    }
    return candidate
  }
  const save = async (accepted: { spec: ThemeSpec }): Promise<void> => {
    setFailure(undefined)
    try {
      const message = await onSave(unique(chosen), accepted.spec)
      if (message === undefined) onClose()
      else setFailure(message)
    } catch (error: unknown) {
      setFailure(error instanceof Error ? error.message : String(error))
    }
  }
  return (
    <Dialog soft onClose={onClose} title={t('member.import.title')} closeLabel={t('member.builder.cancel')}
      footer={<>
        <Button onClick={onClose}>{t('member.builder.cancel')}</Button>
        <Button variant="primary" disabled={ready === undefined} onClick={ready === undefined ? undefined : () => { void save(ready) }}>{t('member.import.save')}</Button>
      </>}>
      <div className={css.controls}>
        <p className={css.caption}>{t('member.import.hint')}</p>
        <textarea className={css.paste} rows={3} data-autofocus value={text} spellCheck={false} aria-label={t('member.import.title')}
          placeholder={t('member.import.placeholder')} aria-invalid={parsed?.ok === false || undefined}
          onChange={(event) => { setText(event.target.value); setFailure(undefined) }} />
        <input ref={file} type="file" accept="application/json,.json" hidden aria-label={t('member.import.file')}
          onChange={(event) => { void event.target.files?.[0]?.text().then(setText, () => { setFailure('unreadable file') }) }} />
        <Button size="sm" onClick={() => { file.current?.click() }}>{t('member.import.file')}</Button>
        {parsed?.ok === false && <p role="alert" className={css.error}>{t('member.import.invalid', { reason: parsed.error })}</p>}
        {ready !== undefined && <>
          <label className={css.field}>
            <span>{t('member.import.name')}</span>
            <Input value={name} placeholder={chosen} maxLength={MAX_NAME_LENGTH} onChange={(event) => { setName(event.target.value) }} />
          </label>
          <ThemePreview tokens={generateTheme(ready.spec).tokens} large />
        </>}
        {failure !== undefined && <ErrorBar onDismiss={() => { setFailure(undefined) }}>{t('member.saveFailed', { message: failure })}</ErrorBar>}
      </div>
    </Dialog>
  )
}
