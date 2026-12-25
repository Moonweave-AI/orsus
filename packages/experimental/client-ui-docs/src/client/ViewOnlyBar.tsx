/**
 * The bar of a page the reader may not write, with the request that asks the page's managers for write access.
 * @module @moonweaveai/orsus-experimental-client-ui-docs/ViewOnlyBar
 */

import { useEffect, useState, type ReactNode } from 'react'
import { ViewOnlyBar as AccessBar } from '@moonweaveai/orsus-client-ui-primitives'
import type { DocsController } from './controller.ts'
import type { DocsT } from './locales.ts'
import { personOf } from './people.ts'
import type { DocEntity, Person } from './types.ts'

/** Props of {@link ViewOnlyBar}. */
export interface ViewOnlyBarProps {
  readonly t: DocsT
  readonly commands: DocsController
  readonly doc: DocEntity
  readonly people: readonly Person[]
}

/**
 * Say the page is view-only and let the reader ask to edit it.
 * @param props - the page, its people and the request command.
 * @returns the bar.
 */
export function ViewOnlyBar({ t, commands, doc, people }: ViewOnlyBarProps): ReactNode {
  const [pending, setPending] = useState<boolean>()
  const ownerId = doc.owner ?? doc.by
  const name = ownerId === undefined ? undefined : personOf(people, ownerId).name
  useEffect(() => {
    let current = true
    void commands.editRequestPending(doc.id).then((value) => { if (current) setPending(value) },
      // Unknown: the Host still refuses a second request for the same page.
      (_unreachable: unknown) => undefined)
    return () => { current = false }
  }, [commands, doc.id])
  return (
    <AccessBar
      message={name === undefined ? t('bar.viewOnlyNoOwner') : t('bar.viewOnly', { name })}
      request={commands.canRequestEdit ? {
        label: t('bar.requestEdit'),
        pendingLabel: name === undefined ? t('bar.requested') : t('bar.waiting', { name }),
        failedText: t('bar.requestFailed'),
        pending,
        send: () => commands.requestEditAccess(doc.id),
      } : undefined}
    />
  )
}
