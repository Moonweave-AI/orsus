/**
 * Full database / collection page wrapping {@link DatabaseSurface} inside {@link SpaceDocHeader}.
 * @module @moonweaveai/cantilune-experimental-client-ui-docs/DbPage
 */

import type { ReactNode } from 'react'
import type { DocsController, Outcome } from './controller.ts'
import { DatabaseSurface, formatDbDate, type OpenMode } from './DatabaseSurface.tsx'
import type { DocsT } from './locales.ts'
import { SpaceDocHeader } from './SpaceDocHeader.tsx'
import type { DocEntity, Person } from './types.ts'

export { formatDbDate, type OpenMode }

/** Props of {@link DbPage}. */
export interface DbPageProps {
  readonly t: DocsT
  readonly lang: string
  readonly now: number
  readonly commands: DocsController
  readonly doc: DocEntity
  readonly docs?: readonly DocEntity[]
  readonly people: readonly Person[]
  readonly report: (outcome: Outcome, done?: string) => void
  readonly onOpenDoc: (id: string) => void
}

/**
 * Render a full Notion-style database / collection page.
 * @param props - database doc, people, commands, and report callback.
 * @returns the database workspace wrapped in SpaceDocHeader.
 */
export function DbPage(props: DbPageProps): ReactNode {
  const { t, lang, now, commands, doc, docs, people, report, onOpenDoc } = props
  return (
    <SpaceDocHeader t={t} commands={commands} doc={doc} width="wide">
      <DatabaseSurface
        t={t}
        lang={lang}
        now={now}
        commands={commands}
        doc={doc}
        {...(docs === undefined ? {} : { docs })}
        people={people}
        report={report}
        onOpenDoc={onOpenDoc}
      />
    </SpaceDocHeader>
  )
}
