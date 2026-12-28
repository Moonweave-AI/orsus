/**
 * Deterministic shell safety floor applied before automatic execution, including under Full access.
 * Catches catastrophic host-wipe commands (filesystem root/home deletion, raw disk formatting/overwrite,
 * and shell fork bombs, in POSIX and Windows forms) without interfering with ordinary development or research commands.
 * @module @moonweaveai/orsus-experimental-autonomy/safety-floor
 */

import { windowsFloorVerdict } from './safety-floor-windows.ts'

/** Stable identifier of a safety-floor rule violation. */
export type SafetyFloorRule = 'delete-root' | 'delete-home' | 'format-disk' | 'overwrite-disk' | 'fork-bomb'
  | 'delete-registry' | 'delete-backups' | 'unreadable-command'

/** Outcome when a shell command trips the deterministic safety floor. */
export interface SafetyFloorVerdict {
  readonly rule: SafetyFloorRule
  readonly label: string
}

const SHELL_COMMAND_TOOLS: ReadonlySet<string> = new Set(['bash', 'pwsh', 'terminal_send'])

const FORK_BOMB = /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;?\s*:/u
const RM_RECURSIVE = /\brm\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\b[^;&|\n]*/gu
const MKFS_DEVICE = /\bmkfs(?:\.[a-zA-Z0-9_-]+)?\s+[^;&|\n]*\/dev\/(?!loop|ram|zram|nbd)[a-zA-Z0-9/_-]+/u
const DISKUTIL_ERASE = /\bdiskutil\s+(?:apfs\s+)?(?:erasedisk|erasevolume|reformat)\b/iu
const DD_RAW_DISK = /\bdd\b[^;&|\n]*\bof=\/dev\/(?:r?disk\d+|sd[a-z]+|nvme\d+n\d+|hd[a-z]+|vd[a-z]+|xvd[a-z]+|mmcblk\d+)(?:\s|$|[;&|])/u

function hasCatastrophicRmTarget(segment: string): SafetyFloorVerdict | undefined {
  const tokens = segment.split(/\s+/u).slice(1).filter(token => token.length > 0 && !token.startsWith('-'))
  for (const raw of tokens) {
    const cleaned = raw.replace(/^['"]|['"]$/gu, '').replace(/\/+$/u, '') || '/'
    if (cleaned === '/' || cleaned === '/*' || /^\/(?:etc|usr|bin|sbin|var|boot|System|Library|Applications|Users)$/u.test(cleaned)) {
      return { rule: 'delete-root', label: `recursive delete of ${cleaned}` }
    }
    if (cleaned === '~' || cleaned === '~/*' || cleaned === '$HOME' || cleaned === '${HOME}') {
      return { rule: 'delete-home', label: 'recursive delete of the home directory' }
    }
  }
  return undefined
}

/**
 * Extract the command text from a shell/terminal tool call's arguments, if applicable.
 * @param toolName - registered tool name.
 * @param args - parsed tool arguments.
 * @returns command string when the tool runs shell text, otherwise undefined.
 */
export function shellCommandOf(toolName: string, args: unknown): string | undefined {
  if (!SHELL_COMMAND_TOOLS.has(toolName) || typeof args !== 'object' || args === null) return undefined
  const record = args as Readonly<Record<string, unknown>>
  for (const key of ['command', 'cmd', 'text']) {
    const value = record[key]
    if (typeof value === 'string' && value.trim().length > 0) return value
  }
  return undefined
}

/**
 * Inspect a shell command against the deterministic safety floor.
 * @param command - shell command string.
 * @returns a verdict when the command is catastrophically destructive, otherwise undefined.
 */
export function safetyFloorVerdict(command: string | undefined): SafetyFloorVerdict | undefined {
  if (command === undefined || command.trim().length === 0) return undefined
  if (FORK_BOMB.test(command)) return { rule: 'fork-bomb', label: 'a shell fork bomb' }
  if (DD_RAW_DISK.test(command)) return { rule: 'overwrite-disk', label: 'overwriting a raw disk device' }
  if (MKFS_DEVICE.test(command) || DISKUTIL_ERASE.test(command)) return { rule: 'format-disk', label: 'formatting a disk device' }
  for (const match of command.matchAll(RM_RECURSIVE)) {
    const hit = hasCatastrophicRmTarget(match[0])
    if (hit !== undefined) return hit
  }
  return windowsFloorVerdict(command)
}
