/**
 * Canonical readable naming helpers that prevent raw internal identifiers
 * (UUIDs, resident/session prefixes, and automatic default-workspace directory names)
 * from leaking into user-facing titles and workspace labels.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
const COMPACT_UUID_PATTERN = /^[0-9a-f]{32}$/iu
const OPAQUE_PREFIX_PATTERN = /^(?:resident|session|ses|sess|local-owner|account)-.+$/iu
const OPAQUE_CHANNEL_PATTERN = /^chat:.+$/iu
const OPAQUE_EXACT_NAMES = new Set(['default-workspace', 'default', 'workspace'])

/** Options for formatting a human-readable workspace label. */
export interface ReadableWorkspaceNameOptions {
  /** Owning Space title used when the workspace directory name is opaque or automatic. */
  readonly spaceTitle?: string | undefined
  /** Localized fallback label used when neither name nor Space title is readable. */
  readonly fallback?: string | undefined
}

/**
 * Determine whether a candidate label is an opaque internal identifier rather
 * than human-authored text.
 * @param value - raw session title, workspace title, or path basename.
 * @returns true when `value` matches a UUID, internal entity prefix, chat handle, or automatic default workspace name.
 */
export function isOpaqueIdentifier(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed === '') return false
  if (OPAQUE_EXACT_NAMES.has(trimmed.toLowerCase())) return true
  if (UUID_PATTERN.test(trimmed) || COMPACT_UUID_PATTERN.test(trimmed)) return true
  if (OPAQUE_PREFIX_PATTERN.test(trimmed) || OPAQUE_CHANNEL_PATTERN.test(trimmed)) return true
  return false
}

/**
 * Sanitize a raw session title for user-facing surfaces.
 * @param title - stored or projected session title.
 * @param fallback - label returned when `title` is absent, blank, or opaque.
 * @returns trimmed human-readable title, or `fallback` (empty string by default).
 */
export function formatReadableSessionTitle(title: string | undefined, fallback = ''): string {
  if (title === undefined) return fallback
  const trimmed = title.trim().replace(/(?:^|\s*·\s*)automation:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu, '').trim()
  if (trimmed === '' || isOpaqueIdentifier(trimmed)) return fallback
  return trimmed
}

function isPathLike(value: string): boolean {
  return value.startsWith('/')
    || value.startsWith('~')
    || value.startsWith('./')
    || value.startsWith('../')
    || value.startsWith('\\\\')
    || /^[A-Za-z]:[/\\]/u.test(value)
    || value.includes('\\')
    || value.endsWith('/')
}

function leafSegmentOfPath(rawPath: string): string {
  const normalized = rawPath.replace(/[/\\]+$/u, '')
  if (normalized === '') return rawPath.startsWith('\\') ? '\\' : '/'
  const parts = normalized.split(/[/\\]+/u).filter(part => part.length > 0)
  return parts.at(-1) ?? normalized
}

/**
 * Format a workspace title or directory path into a clean user-facing name,
 * mapping `default-workspace` and internal Space directory UUIDs to the owning
 * Space title or localized fallback.
 * @param nameOrPath - stored workspace title or filesystem directory path.
 * @param options - optional Space title and localized fallback.
 * @returns human-readable workspace label, or empty string when none is supplied.
 */
export function formatReadableWorkspaceName(
  nameOrPath: string | undefined,
  options?: ReadableWorkspaceNameOptions,
): string {
  const fallback = formatReadableSessionTitle(options?.spaceTitle) || (options?.fallback ?? '')
  if (nameOrPath === undefined) return fallback
  const trimmed = nameOrPath.trim()
  if (trimmed === '') return fallback
  const candidate = isPathLike(trimmed) ? leafSegmentOfPath(trimmed) : trimmed
  if (candidate === '' || isOpaqueIdentifier(candidate)) return fallback
  return candidate
}
