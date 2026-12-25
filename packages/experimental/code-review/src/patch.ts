/**
 * Reads unified diffs, from Git and from code servers, into the {@link WorkspaceFileDiff} form the pages draw.
 * @module
 */

import type { ReviewFile, WorkspaceFileDiff } from './views.ts'

/** One hunk of a text difference. */
type Hunk = Extract<WorkspaceFileDiff, { kind: 'text' }>['hunks'][number]

/** One file of a patch before limits apply. */
export interface PatchFile {
  /** Path after the change. */
  readonly path: string
  /** Path before a rename. */
  readonly previousPath?: string
  /** Kind of change. */
  readonly status: ReviewFile['status']
  /** True when Git reports a binary side. */
  readonly binary: boolean
  /** Hunks in file order. */
  readonly hunks: Hunk[]
}

const HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u

/**
 * Read the hunks of one file; lines before the first hunk header are skipped.
 * @param text - hunk text of one file, such as the `patch` field of a server.
 * @returns the hunks; a hunk ends after the number of lines its header states.
 */
export function parseHunks(text: string): Hunk[] {
  const hunks: Hunk[] = []
  let open: { hunk: Hunk; old: number; new: number } | undefined
  for (const line of text.split('\n')) {
    const header = HEADER.exec(line)
    if (header !== null && (open === undefined || (open.old <= 0 && open.new <= 0))) {
      const oldLines = Number(header[2] ?? 1)
      const newLines = Number(header[4] ?? 1)
      // Git writes a side without lines as the line before it; the view form starts it at 1.
      const hunk: Hunk = {
        oldStart: oldLines === 0 ? Number(header[1]) + 1 : Number(header[1]), oldLines,
        newStart: newLines === 0 ? Number(header[3]) + 1 : Number(header[3]), newLines, lines: [],
      }
      hunks.push(hunk)
      open = { hunk, old: oldLines, new: newLines }
      continue
    }
    if (open === undefined || line.startsWith('\\')) continue
    if (open.old <= 0 && open.new <= 0) continue
    // Some servers trim the trailing space of an empty context line.
    const kept = line === '' ? ' ' : line
    const mark = kept[0]
    if (mark === '+') open.new -= 1
    else if (mark === '-') open.old -= 1
    else if (mark === ' ') {
      open.old -= 1
      open.new -= 1
    } else continue
    open.hunk.lines.push(kept)
  }
  return hunks
}

/**
 * Undo Git's C-style quoting of a path with unusual characters.
 * @param path - path as written in a header.
 * @returns the path.
 */
export function unquotePath(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"')) return path
  const bytes: number[] = []
  const body = path.slice(1, -1)
  const simple: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 }
  for (let index = 0; index < body.length; index++) {
    const octal = body[index] === '\\' ? /^[0-7]{3}/u.exec(body.slice(index + 1))?.[0] : undefined
    if (octal !== undefined) {
      bytes.push(Number.parseInt(octal, 8))
      index += 3
    } else if (body[index] === '\\') {
      index += 1
      bytes.push(simple[body[index] ?? ''] ?? (body.charCodeAt(index)))
    } else {
      const point = body.codePointAt(index) ?? 0
      const character = String.fromCodePoint(point)
      bytes.push(...Buffer.from(character))
      index += character.length - 1
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

const strip = (path: string): string => unquotePath(path.replace(/\t$/u, '')).replace(/^[ab]\//u, '')

/** Both paths of a `diff --git` line. It is exact unless an unquoted renamed path holds ` b/`; rename lines override it. */
function headerPaths(rest: string): [string, string] {
  if (rest.startsWith('"')) {
    const end = /^"(?:[^"\\]|\\.)*"/u.exec(rest)?.[0] ?? rest
    return [strip(end), strip(rest.slice(end.length + 1))]
  }
  // Without a rename both sides are equal, so the middle splits them even when the path holds spaces.
  const half = (rest.length - 1) / 2
  if (Number.isInteger(half) && rest.slice(2, half) === rest.slice(half + 3))
    return [strip(rest.slice(0, half)), strip(rest.slice(half + 1))]
  const at = rest.indexOf(' b/')
  return at < 0 ? [strip(rest), strip(rest)] : [strip(rest.slice(0, at)), strip(rest.slice(at + 1))]
}

/**
 * Read a whole unified diff of several files.
 * @param text - output of `git diff` or a server's `.diff`.
 * @returns the files in patch order.
 */
export function parsePatch(text: string): PatchFile[] {
  const starts = [...text.matchAll(/^diff --git /gmu)].map(match => match.index)
  return starts.map((start, index) => {
    const section = text.slice(start, starts[index + 1] ?? text.length)
    const hunkAt = /^@@ /mu.exec(section)?.index ?? section.length
    const head = section.slice(0, hunkAt).split('\n')
    let [previous, path] = headerPaths((head[0] ?? '').slice('diff --git '.length))
    const has = (...starts: string[]): boolean => head.some(line => starts.some(start => line.startsWith(start)))
    const status: ReviewFile['status'] = has('rename to ') ? 'renamed'
      : has('new file mode', 'copy to ') ? 'added' : has('deleted file mode') ? 'deleted' : 'modified'
    let binary = false
    for (const line of head.slice(1)) {
      if (line.startsWith('rename from ')) previous = unquotePath(line.slice('rename from '.length))
      else if (line.startsWith('rename to ')) path = unquotePath(line.slice('rename to '.length))
      else if (line.startsWith('copy to ')) path = unquotePath(line.slice('copy to '.length))
      else if (line.startsWith('+++ ') && !line.startsWith('+++ /dev/null')) path = strip(line.slice(4))
      else if (line.startsWith('--- ') && !line.startsWith('--- /dev/null')) previous = strip(line.slice(4))
      else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) binary = true
    }
    if (status === 'deleted') path = previous
    return {
      path,
      ...status === 'renamed' && previous !== path ? { previousPath: previous } : {},
      status,
      binary,
      hunks: parseHunks(section.slice(hunkAt)),
    }
  })
}

const GENERATED = new RegExp([
  String.raw`(^|/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Gemfile\.lock|composer\.lock|go\.sum)$`,
  String.raw`\.(min\.js|min\.css|map|snap)$`,
  String.raw`(^|/)(dist|build|vendor|node_modules|__snapshots__|generated)/`,
  String.raw`\.(generated|gen)\.[a-z]+$`,
].join('|'), 'u')

/**
 * Report whether a repository path matches known lockfiles, build outputs, snapshots, or generated files.
 * @param path - repository path.
 * @returns whether the file is usually written by a tool.
 */
export function isGenerated(path: string): boolean {
  return GENERATED.test(path)
}

/**
 * Turn one parsed or listed file into the view form.
 * @param file - paths, status, and hunks; `additions` and `deletions` override the counted lines.
 * @param maxLines - most hunk lines served; a longer file is reported as oversized.
 * @returns the view.
 */
export function reviewFile(
  file: PatchFile & { readonly additions?: number; readonly deletions?: number; readonly oversized?: boolean },
  maxLines: number,
): ReviewFile {
  let additions = 0
  let deletions = 0
  let lines = 0
  for (const hunk of file.hunks) {
    lines += hunk.lines.length
    for (const line of hunk.lines) {
      if (line.startsWith('+')) additions++
      else if (line.startsWith('-')) deletions++
    }
  }
  const base = { path: file.path, display: file.path }
  const diff: WorkspaceFileDiff = file.binary
    ? { kind: 'binary', ...base }
    : file.oversized === true || lines > maxLines
      ? { kind: 'oversized', ...base }
      : { kind: 'text', ...base, before: file.status !== 'added', after: file.status !== 'deleted', hunks: file.hunks, coarse: false }
  return {
    path: file.path,
    ...file.previousPath === undefined ? {} : { previousPath: file.previousPath },
    status: file.status,
    additions: file.additions ?? additions,
    deletions: file.deletions ?? deletions,
    generated: isGenerated(file.path),
    diff,
  }
}
