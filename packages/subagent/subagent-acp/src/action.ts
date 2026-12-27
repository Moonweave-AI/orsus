/**
 * What an ACP permission request would do, read from the tool call's `kind`, `rawInput`, `locations`, and diff
 * content. `rawInput` differs from harness to harness, so only fields that name their meaning are used.
 *
 * @module @moonweaveai/orsus-subagent-acp/action
 */

import type { HarnessAction } from '@moonweaveai/orsus-subagent'

/** An ACP value as received: nothing about its fields is known. */
type WireObject = Readonly<Record<string, unknown>>

const PATH_FIELDS = ['path', 'file_path', 'filePath', 'abs_path', 'source', 'destination', 'old_path', 'new_path'] as const

const object = (value: unknown): WireObject | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as WireObject : undefined

const text = (value: unknown): string | undefined => typeof value === 'string' && value !== '' ? value : undefined

const list = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : []

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(part => typeof part === 'string')

/** The command line the harness sent, with separate arguments appended; nothing when any part is unreadable. */
function commandText(input: WireObject): string | undefined {
  const command = input['command']
  const args = input['args']
  const line = strings(command) ? command.join(' ') : text(command)
  if (line === undefined || line === '' || (args !== undefined && !strings(args))) return undefined
  return [line, ...args ?? []].join(' ')
}

/**
 * Name the action of one permission request. A command is named only when the harness sent one.
 * @param toolCall - the request's tool call, completed with what earlier session updates said about it.
 * @param kind - ACP tool kind of the call.
 * @returns the command, files, or address of the call, or `other` with the raw input.
 */
export function acpAction(toolCall: WireObject, kind: string): HarnessAction {
  const rawInput = toolCall['rawInput']
  const input = object(rawInput) ?? {}
  const other: HarnessAction = { kind: 'other', input: rawInput }
  if (kind === 'execute') {
    const command = commandText(input)
    if (command === undefined) return other
    const cwd = text(input['cwd'])
    return { kind: 'command', command, ...cwd === undefined ? {} : { cwd } }
  }
  const diffs = list(toolCall['content']).map(object).filter(part => part?.['type'] === 'diff')
  const paths = [...new Set([
    ...diffs.map(part => text(part?.['path'])),
    ...list(toolCall['locations']).map(location => text(object(location)?.['path'])),
    ...PATH_FIELDS.map(field => text(input[field])),
  ].filter(path => path !== undefined))]
  if (diffs.length > 0 || kind === 'edit' || kind === 'delete' || kind === 'move') {
    return paths.length === 0 ? other : { kind: 'write', paths }
  }
  if (kind === 'fetch') {
    const url = text(input['url'])
    return url === undefined ? other : { kind: 'fetch', url }
  }
  if (kind === 'read' || kind === 'search') return paths.length === 0 ? other : { kind: 'read', paths }
  return other
}
