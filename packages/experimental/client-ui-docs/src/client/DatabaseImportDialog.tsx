/**
 * CSV import of database rows: paste or pick a file, preview the row count, then append one batch.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/DatabaseImportDialog
 */

import { useRef, useState, type ReactNode } from 'react'
import { Upload } from 'lucide-react'
import { Button, Dialog } from '@moonweaveai/orsus-client-ui-primitives'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { DocsT } from './locales.ts'
import css from './Docs.module.css'

/** Column names the placeholder and the hint line show. */
const HEADERS = ['title', 'status', 'owner', 'date', 'area', 'risk', 'note'] as const

/** Props of {@link DatabaseImportDialog}. */
export interface DatabaseImportDialogProps {
  readonly t: DocsT
  /** Turn CSV text into `importDbCsv` rows; empty when it has no header with a title column or no data line. */
  readonly parse: (csv: string) => readonly JsonValue[]
  readonly onImport: (rows: readonly JsonValue[]) => void
  readonly onClose: () => void
}

/**
 * Render the import dialog.
 * @param props - translator, parser and commands.
 * @returns the dialog.
 */
export function DatabaseImportDialog({ t, parse, onImport, onClose }: DatabaseImportDialogProps): ReactNode {
  const [text, setText] = useState('')
  const [unreadable, setUnreadable] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const rows = text.trim() === '' ? [] : parse(text)
  const status = unreadable
    ? t('db.csvUnreadable')
    : text.trim() !== '' && rows.length === 0
      ? t('db.csvInvalid')
      : rows.length > 0 ? t('db.csvCount', { count: rows.length }) : HEADERS.join(' · ')
  return (
    <Dialog
      title={t('db.csvTitle')}
      description={t('db.csvDesc')}
      size="sm"
      onClose={onClose}
      closeLabel={t('close')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" icon={<Upload size={14} />} disabled={rows.length === 0} onClick={() => { onImport(rows) }}>
            {rows.length === 0 ? t('db.csvImportAction') : t('db.csvImportCount', { count: rows.length })}
          </Button>
        </>
      }
    >
      <div className={css.dbImport}>
        <Button variant="secondary" size="sm" data-modal-autofocus="ring" onClick={() => { input.current?.click() }}>
          <Upload size={14} />
          {t('db.csvFile')}
        </Button>
        <input
          ref={input}
          type="file"
          accept=".csv,text/csv"
          hidden
          aria-label={t('db.csvFile')}
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file === undefined) return
            void file.text().then(
              (content) => { setText(content); setUnreadable(false) },
              () => { setUnreadable(true) },
            )
          }}
        />
        <textarea
          aria-label={t('db.csvContent')}
          placeholder={HEADERS.join(',')}
          spellCheck={false}
          value={text}
          onChange={(event) => { setText(event.target.value); setUnreadable(false) }}
        />
        <div className={css.caption} role="status" aria-live="polite">{status}</div>
      </div>
    </Dialog>
  )
}
