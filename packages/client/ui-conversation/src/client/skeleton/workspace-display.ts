/** Workspace display names for the Session header and composer. */
import { formatReadableWorkspaceName } from '@moonweaveai/orsus-api-session-controller/readable-names'
import type { ConversationSpaceTitleScope } from '../contract/slots.ts'

const SPACE_PATH_ID_RE = /(?:^|[/\\])(?:workspaces|spaces)[/\\]([^/\\]+)(?:[/\\]|$)/iu
const OPAQUE_PATH_SEGMENT_RE = new RegExp(
  '(?:^|[/\\\\])(?:'
  + '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
  + '|[0-9a-f]{32}|default-workspace|default|workspace'
  + ')(?:[/\\\\]|$)',
  'iu',
)

/**
 * Resolve the readable project name without exposing opaque Space path segments.
 * @param cwd - Session working directory.
 * @param defaultName - Localized default workspace name.
 * @param scope - Known Space display titles.
 * @returns The current project label.
 */
export function workspaceName(cwd: string, defaultName: string, scope?: ConversationSpaceTitleScope): string {
  const spaceMatch = SPACE_PATH_ID_RE.exec(cwd)
  const matchedId = spaceMatch?.[1]
  const matchedTitle = matchedId === undefined
    ? undefined
    : scope?.spaceTitlesById?.[matchedId]
      ?? (scope?.activeSpaceId != null && matchedId.toLowerCase() === scope.activeSpaceId.toLowerCase()
        ? (scope.activeSpaceTitle ?? undefined)
        : undefined)
  const spaceTitle = matchedTitle ?? scope?.activeSpaceTitle ?? undefined
  return formatReadableWorkspaceName(cwd, { spaceTitle, fallback: defaultName })
}

/**
 * Return the project path for hover, using the label for internal workspace paths.
 * @param cwd - Session working directory.
 * @param readableLabel - Project label.
 * @returns The display text for the path tooltip.
 */
export function workspaceHoverTitle(cwd: string, readableLabel: string): string {
  return OPAQUE_PATH_SEGMENT_RE.test(cwd) ? readableLabel : cwd
}
