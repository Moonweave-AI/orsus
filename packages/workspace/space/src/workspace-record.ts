/**
 * Reads of a Workspace registry record held through a structural port, where either of two field names may be set.
 * @module @moonweaveai/orsus-space/workspace-record
 */

/** Fields of a Workspace registry record that name its directory and identity. */
export interface WorkspaceRecordFields {
  readonly id?: string
  readonly workspaceId?: string
  readonly path?: string
  readonly cwd?: string
}

/**
 * Read a record's directory: `path`, else `cwd`.
 * @param record - registry record, if one was found.
 * @returns the trimmed non-blank directory, or undefined.
 */
export function workspaceRecordPath(record: WorkspaceRecordFields | undefined): string | undefined {
  if (record === undefined) return undefined
  if (typeof record.path === 'string' && record.path.trim() !== '') return record.path.trim()
  if (typeof record.cwd === 'string' && record.cwd.trim() !== '') return record.cwd.trim()
  return undefined
}

/**
 * Read a record's identity: `id`, else `workspaceId`.
 * @param record - registry record, if one was found.
 * @returns the trimmed non-blank identity, or undefined.
 */
export function workspaceRecordId(record: WorkspaceRecordFields | undefined): string | undefined {
  if (record === undefined) return undefined
  if (typeof record.id === 'string' && record.id.trim() !== '') return record.id.trim()
  if (typeof record.workspaceId === 'string' && record.workspaceId.trim() !== '') return record.workspaceId.trim()
  return undefined
}
