/**
 * What a Codex approval request would do, read from the request's parameters and from the item the app-server
 * announced before it: a file change request names no files itself.
 *
 * @module @moonweaveai/orsus-subagent-codex/action
 */

import type { HarnessAction } from '@moonweaveai/orsus-subagent'

/** An app-server value as received: nothing about its fields is known. */
type WireObject = Readonly<Record<string, unknown>>

const object = (value: unknown): WireObject | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as WireObject : undefined

const text = (value: unknown): string | undefined => typeof value === 'string' && value !== '' ? value : undefined

/** A command line, or an argument vector joined into one. */
function commandText(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    return value.length > 0 && value.every(part => typeof part === 'string') ? value.join(' ') : undefined
  }
  return text(value)
}

/** Every file a file change item touches, the target of a move included. */
function changedPaths(item: WireObject | undefined): string[] {
  const changes = item?.['changes']
  if (!Array.isArray(changes)) return []
  return changes.flatMap((change) => {
    const entry = object(change)
    const kind = object(entry?.['kind'])
    return [text(entry?.['path']), text(kind?.['move_path'] ?? kind?.['movePath'])].filter(path => path !== undefined)
  })
}

/**
 * Name the action of one command or file change approval request.
 * @param toolName - which of the two approval requests arrived.
 * @param params - request parameters as received.
 * @param item - the `item/started` item with the request's `itemId`, when one arrived.
 * @returns the command, address, or files of the request, or `other` when neither names them.
 */
export function codexApprovalAction(
  toolName: 'commandExecution' | 'fileChange',
  params: WireObject,
  item: WireObject | undefined,
): HarnessAction {
  const other: HarnessAction = { kind: 'other', input: params }
  if (toolName === 'fileChange') {
    // `grantRoot` asks to write below a folder, so it is judged with the files.
    const root = text(params['grantRoot'])
    const paths = [...new Set([...changedPaths(item), ...root === undefined ? [] : [root]])]
    return paths.length === 0 ? other : { kind: 'write', paths }
  }
  const network = object(params['networkApprovalContext'])
  const host = text(network?.['host'])
  if (host !== undefined) {
    const protocol = text(network?.['protocol'])
    return { kind: 'fetch', url: protocol === undefined ? host : `${protocol}://${host}` }
  }
  const command = commandText(params['command']) ?? commandText(item?.['command'])
  if (command === undefined) return other
  const cwd = text(params['cwd']) ?? text(item?.['cwd'])
  return { kind: 'command', command, ...cwd === undefined ? {} : { cwd } }
}
