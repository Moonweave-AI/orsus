/**
 * Publication of one linked-file replacement through the Data Tree, so the file keeps its identity and
 * history and the save is receipted under its actor.
 * @module @moonweaveai/cantilune-api-space-controller/src/project-save
 */

import { randomUUID } from 'node:crypto'
import type { DataAccess, DataChangeRequest, DataFailure, DataObject } from '@moonweaveai/cantilune-data-tree'
import type DataTree from '@moonweaveai/cantilune-data-tree'

/**
 * Result of one recorded save. `saved` published the text and recorded its file revision. `refused`
 * published nothing. `unconfirmed` means the file and its history may or may not have changed.
 */
export type ProjectSaveRecord =
  | { readonly status: 'saved' }
  | { readonly status: 'refused'; readonly failure: DataFailure }
  | { readonly status: 'unconfirmed'; readonly cause: unknown }

/**
 * Replace a located file's text as a conditional Data Tree edit. An unconfirmed source write is
 * reconciled once under the same request identity; reconciliation inspects the source and never
 * repeats the write.
 * @param dataTree - change coordinator owning the receipt.
 * @param access - fresh permissions carrying the actor recorded on the receipt.
 * @param file - identity and observed version the edit is conditional on.
 * @param text - complete replacement text; the caller and the file source bound its size.
 * @returns whether the revision was recorded, refused without publication, or left unconfirmed.
 */
export async function recordProjectSave(dataTree: DataTree, access: DataAccess, file: DataObject,
  text: string): Promise<ProjectSaveRecord> {
  // JSON escaping expands one text byte to at most six; the second term admits the other request fields.
  const limits = { maxRequestBytes: Buffer.byteLength(text) * 6 + 4096 }
  const request: DataChangeRequest = { requestId: `space-project-save:${randomUUID()}`, operations: [{ operationId: 'save',
    type: 'edit', target: file.target, expectedVersion: file.version.versionId, content: text, encoding: 'utf8' }] }
  try {
    let result = await dataTree.apply(access, request, limits)
    // An admission failure precedes the source write.
    if (result.status !== 'resolved') return { status: 'refused', failure: result }
    if (result.value.operations[0]?.status === 'unknown_outcome') {
      result = await dataTree.apply(access, request, limits)
      if (result.status !== 'resolved') return { status: 'unconfirmed', cause: result }
    }
    const operation = result.value.operations[0]
    if (operation?.status === 'complete') return { status: 'saved' }
    if (operation?.status === 'failed' && operation.failure !== undefined) return { status: 'refused', failure: operation.failure }
    return { status: 'unconfirmed', cause: operation?.failure ?? result.value.status }
  } catch (error) {
    // A coordinator or storage rejection does not establish whether the source write ran.
    return { status: 'unconfirmed', cause: error }
  }
}
