/**
 * Full database page: {@link DatabaseSurface} under the database head of {@link SpaceDocHeader}.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/DbPage
 */

import type { ReactNode } from 'react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { DocsController, Outcome } from './controller.ts'
import { DatabaseSurface, formatDbDate, type OpenMode } from './DatabaseSurface.tsx'
import type { DocsT } from './locales.ts'
import { SpaceDocHeader } from './SpaceDocHeader.tsx'
import type { DocEntity, Person } from './types.ts'
import css from './Docs.module.css'

const { InlineText } = kit

export { formatDbDate, type OpenMode }

/** Props of {@link DbPage}. */
export interface DbPageProps {
  readonly t: DocsT
  readonly lang: string
  readonly now: number
  readonly commands: DocsController
  readonly doc: DocEntity
  readonly docs: readonly DocEntity[]
  readonly people: readonly Person[]
  readonly report: (outcome: Outcome, done?: string) => void
  readonly onOpenDoc: (id: string) => void
  /** Open a task the row links to. */
  readonly onOpenTask?: (id: string) => void
  /** Stored description of the database (its Markdown body); absent while the body loads. */
  readonly description?: string
  /** Optional row id routed via `#/docs/<docId>/row/<rowId>` to open once rows load. */
  readonly routedRowId?: string
  /** The reader may not write the database. */
  readonly readOnly?: boolean
}

/**
 * Render a full Notion-style database / collection page.
 * @param props - database doc, people, commands, and report callback.
 * @returns the database workspace under its head.
 */
export function DbPage(props: DbPageProps): ReactNode {
  const { t, lang, now, commands, doc, docs, people, report, onOpenDoc, onOpenTask, description, routedRowId, readOnly = false } = props
  const saveDescription = async (next: string): Promise<void> => {
    commands.editRaw(doc.id, next)
    const outcome = await commands.flush()
    if (outcome !== undefined && !outcome.ok) report(outcome)
  }
  const header = (
    <SpaceDocHeader t={t} commands={commands} doc={doc} layout="db" readOnly={readOnly} report={report}>
      <div className={css.dbDesc} {...(description ? {} : { 'data-empty': true })}>
        {description === undefined ? null : (
          <InlineText
            as="p"
            multiline
            className={css.dbDescText}
            value={description}
            readOnly={readOnly}
            onCommit={(next) => { if (next !== description) void saveDescription(next) }}
            placeholder={t('db.descriptionPh')}
            ariaLabel={t('db.description')}
          />
        )}
      </div>
    </SpaceDocHeader>
  )
  return (
    <DatabaseSurface
      key={doc.id}
      header={header}
      t={t}
      lang={lang}
      now={now}
      commands={commands}
      doc={doc}
      docs={docs}
      people={people}
      report={report}
      readOnly={readOnly}
      onOpenDoc={onOpenDoc}
      {...(routedRowId === undefined ? {} : { routedRowId })}
      {...(onOpenTask === undefined ? {} : { onOpenTask })}
    />
  )
}
