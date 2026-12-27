/**
 * Pure source-text checks and skill-file helpers shared by the packages that install extensions.
 * @module @moonweaveai/orsus-plugin-manager/extension-source
 */

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { renameWithRetry } from '@moonweaveai/orsus-atomic-write'

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c)/i

/** One rollback step that did not restore its state. */
export interface RollbackFailure {
  readonly id: string
  readonly error: string
}

/** Cordis-scoped rollback handle service that the workspace extension owner provides to installers. */
export interface ExtensionRollbackPort {
  /**
   * Run and forget the rollback behind a handle.
   * @param token - handle issued for one install.
   * @returns the failed steps, or `undefined` when the handle is unknown.
   */
  consume(token: string): Promise<readonly RollbackFailure[] | undefined>
  /**
   * Discard one pending rollback handle once installation succeeds or rejects.
   * @param token - handle issued for the install, when one was.
   */
  discard(token: string | undefined): void
  /**
   * Fail-closed deactivation of a workspace skill row and live registrar entry when override state is unreadable.
   * @param spaceId - Space owning the skill row.
   * @param skillId - skill to deactivate.
   */
  deactivateSkillFailClosed(spaceId: string, skillId: string): Promise<void>
  /**
   * Capture a restorer closing over the raw in-memory metadata hints of one skill before a local update.
   * @param spaceId - Space owning the skill.
   * @param skillId - skill whose hints are captured.
   * @returns restores the captured hints.
   */
  captureSkillMetaRestore?(spaceId: string, skillId: string): () => void
}

/**
 * Whether a remote path or URL fragment contains control characters, backslashes, or encoded traversal.
 * @param raw - path text as received.
 * @returns `true` when the text must be rejected.
 */
export function hasUnsafePathChars(raw: string): boolean {
  if (CONTROL_CHAR_RE.test(raw) || raw.includes('\\') || ENCODED_TRAVERSAL_RE.test(raw)) return true
  if (raw.includes('%')) {
    try {
      const decoded = decodeURIComponent(raw)
      if (CONTROL_CHAR_RE.test(decoded) || decoded.includes('\\') || decoded.split('/').includes('..')) return true
    } catch (_malformedPercentEncoding) {
      // Malformed percent-encoding cannot be verified safe against traversal.
      return true
    }
  }
  return false
}

/**
 * Split a command line into tokens, removing matching single or double quotes around a token.
 * @param commandLine - command text.
 * @returns the tokens in order.
 */
export function splitCommandTokens(commandLine: string): string[] {
  const parts = commandLine.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []
  return parts.map(part =>
    (part.startsWith('"') && part.endsWith('"')) || (part.startsWith("'") && part.endsWith("'"))
      ? part.slice(1, -1)
      : part,
  )
}

/**
 * Reduce a package or command name to a bounded MCP server name without `mcp`/`server` affixes.
 * @param value - raw name.
 * @returns at most 32 characters; applying it again returns the same text.
 */
export function stripServerAffixes(value: string): string {
  let stripped = value.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  // Bound length inside the loop so dotted, scoped, and truncated names converge to one fixed point.
  let prev: string
  do {
    prev = stripped
    stripped = stripped
      .replace(/^(?:mcp-server-|server-mcp-|server-|mcp-)/i, '')
      .replace(/(?:-mcp-server|-mcp|-server)$/i, '')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32)
      .replace(/^-+|-+$/g, '')
  } while (stripped !== prev)
  return stripped
}

/**
 * Home directory extension installs write skills under.
 * @param configured - explicit home, which wins over `ORSUS_HOME` and `DSH_HOME`.
 * @returns absolute home; an existing `~/.dsh` is used while `~/.orsus` does not exist.
 */
export function resolveExtensionHomeDir(configured?: string): string {
  const explicit = configured?.trim() || process.env['ORSUS_HOME']?.trim() || process.env['DSH_HOME']?.trim()
  if (explicit !== undefined && explicit !== '') {
    if (explicit === '~') return homedir()
    if (explicit.startsWith('~/') || explicit.startsWith('~\\')) return resolve(join(homedir(), explicit.slice(2)))
    return resolve(explicit)
  }
  const primary = join(homedir(), '.orsus')
  const legacy = join(homedir(), '.dsh')
  return resolve(!existsSync(primary) && existsSync(legacy) ? legacy : primary)
}

/**
 * Replace a skill file through a temporary sibling and `rename`.
 * @param filePath - destination file path whose parent directory exists.
 * @param content - UTF-8 file contents to persist.
 * @returns resolves once `rename` commits the new file.
 */
export async function writeSkillFileAtomic(filePath: string, content: string): Promise<void> {
  const tmpPath = join(dirname(filePath), `.skill-tmp-${randomUUID()}.md`)
  try {
    await writeFile(tmpPath, content, 'utf8')
    await renameWithRetry(tmpPath, filePath)
  } catch (error: unknown) {
    await rm(tmpPath, { force: true }).catch((_rmErr: unknown) => {
      // Preserve the primary write/rename error while best-effort cleaning the unpublished temp file.
    })
    throw error
  }
}
