/** The folder a sandbox-refused shell command tried to write outside its Session workspace. */

const REFUSAL_MODE = '[sandbox: file access denied under workspace-write mode]'

/** `cp: ~/backup/.env: Operation not permitted`, `touch: cannot touch '/x/y': Permission denied`, and alike. */
const REFUSED_PATH = new RegExp(
  String.raw`^[^:\n]+: (?:cannot [a-z ]+ )?'?((?:~|/)[^':\n]*?)'?: (?:Operation not permitted|Permission denied|Read-only file system)$`,
  'm',
)

/**
 * Read the refused folder from the output of a command the workspace sandbox blocked.
 * @param output - recorded command output, including the denial marker.
 * @param cwd - the Session workspace; paths inside it are not an outside folder.
 * @returns the folder of the first refused path outside the workspace, or undefined when the output names none.
 */
export function refusedFolder(output: string, cwd: string | undefined): string | undefined {
  if (!output.includes(REFUSAL_MODE)) return undefined
  const path = REFUSED_PATH.exec(output)?.[1]
  if (path === undefined) return undefined
  const folder = path.endsWith('/') ? path.slice(0, -1) : path.slice(0, path.lastIndexOf('/'))
  if (folder === '' || folder === '~') return undefined
  if (cwd !== undefined && (folder === cwd || folder.startsWith(`${cwd}/`))) return undefined
  return folder
}
