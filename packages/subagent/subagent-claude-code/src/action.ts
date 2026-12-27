/**
 * What a Claude Code tool call would do, read from the tool name and input its `canUseTool` callback receives.
 *
 * @module @moonweaveai/orsus-subagent-claude-code/action
 */

import type { HarnessAction } from '@moonweaveai/orsus-subagent'

const WRITE_FIELD: Readonly<Record<string, string>> = {
  Write: 'file_path',
  Edit: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
}

const text = (value: unknown): string | undefined => typeof value === 'string' && value !== '' ? value : undefined

/** A Glob pattern that can leave the searched folder names files by itself. */
const leavesFolder = (pattern: string): boolean =>
  /^(?:[/~\\]|[A-Za-z]:)/u.test(pattern) || pattern.split(/[/\\]/u).includes('..')

/**
 * Name the action of one tool call. A tool or input this adapter cannot read is `other`, never a narrower action.
 * @param toolName - Claude Code tool name.
 * @param input - tool input as the CLI sent it.
 * @param cwd - working folder of the run.
 * @returns the command, files, or address of the call, or `other` with the input.
 */
export function claudeCodeAction(toolName: string, input: unknown, cwd: string): HarnessAction {
  const other: HarnessAction = { kind: 'other', input }
  if (typeof input !== 'object' || input === null) return other
  const fields = input as Readonly<Record<string, unknown>>
  if (Object.hasOwn(WRITE_FIELD, toolName)) {
    const path = text(fields[WRITE_FIELD[toolName] as string])
    return path === undefined ? other : { kind: 'write', paths: [path] }
  }
  switch (toolName) {
    case 'Bash': {
      const command = text(fields['command'])
      return command === undefined ? other : { kind: 'command', command, cwd }
    }
    case 'Read': {
      const path = text(fields['file_path'])
      return path === undefined ? other : { kind: 'read', paths: [path] }
    }
    case 'Glob':
    case 'Grep':
    case 'LS': {
      const folder = text(fields['path']) ?? cwd
      const pattern = toolName === 'Glob' ? text(fields['pattern']) : undefined
      return { kind: 'read', paths: pattern !== undefined && leavesFolder(pattern) ? [folder, pattern] : [folder] }
    }
    case 'WebFetch': {
      const url = text(fields['url'])
      return url === undefined ? other : { kind: 'fetch', url }
    }
    default:
      return other
  }
}
