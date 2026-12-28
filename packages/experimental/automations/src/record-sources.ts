/**
 * Records that are kept outside Space pages, such as the tasks of the Work pages.
 * @module @moonweaveai/orsus-experimental-automations/record-sources
 */

import type { AutomationSpacePort, RecordSource } from './types.ts'

/**
 * Read the records of other owners beside the pages of a Space. Data actions still change pages only.
 * @param space - the Space port.
 * @param sources - the attached owners; the set may change later.
 * @returns a port that finds the records of both.
 */
export function withRecordSources(space: AutomationSpacePort, sources: ReadonlySet<RecordSource>): AutomationSpacePort {
  const outside = (id: string) => {
    for (const source of sources) {
      const found = source.record(id)
      if (found !== undefined) return found
    }
    return undefined
  }
  return {
    record: id => outside(id) ?? space.record(id),
    // Every member who may read or write in the Space may do so with its tasks.
    canAct: (principal, id, action) => space.canAct(principal, outside(id)?.spaceId ?? id, action),
    execute: (principal, operation) => space.execute(principal, operation),
    owners: pageId => space.owners(outside(pageId)?.spaceId ?? pageId),
    mayGrantFullAccess: (pageId, principal) => space.mayGrantFullAccess(outside(pageId)?.spaceId ?? pageId, principal),
    legacyTriggers: () => space.legacyTriggers(),
    ...(space.pageChanged === undefined ? {} : { pageChanged: space.pageChanged.bind(space) }),
    dueRecords: (scopePage, beforeMs) => [
      ...space.dueRecords(scopePage, beforeMs),
      ...[...sources].flatMap(source => source.dueRecords(scopePage, beforeMs)),
    ],
  }
}
