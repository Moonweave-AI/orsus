/**
 * Authenticated Git status, diff, and staging/discard handlers backed by `ctx.subprocess`.
 * Pure porcelain-v2, numstat, and unified-diff parsers are exported for deterministic unit testing.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/git
 */

import { readFile, rm, stat } from 'node:fs/promises'
import type { Context } from '@moonweaveai/cordis'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import { confinePath, PathConfinementError, resolveRecordedSessionCwd, resolveSessionCwd } from './cwd.ts'
import type {
  WorkbenchDiffHunk,
  WorkbenchDiffLine,
  WorkbenchGitActResponse,
  WorkbenchGitAction,
  WorkbenchGitDiffResponse,
  WorkbenchGitFileEntry,
  WorkbenchGitStatusResponse,
} from './types.ts'

const MAX_STDOUT_BYTES = 4 * 1024 * 1024
const MAX_STDERR_BYTES = 256 * 1024
const MAX_UNTRACKED_BYTES = 1024 * 1024
const GIT_GRACE_MS = 3_000
const VALID_ACTIONS = new Set<WorkbenchGitAction>(['stage', 'unstage', 'stage-all', 'unstage-all', 'discard'])

/** Parsed line counts for one path from `git diff --numstat -z`. */
export interface GitNumstatEntry {
  readonly added: number
  readonly deleted: number
  readonly binary: boolean
}

/** Parsed branch and entry lists from `git status --porcelain=v2 --branch -z`. */
export interface ParsedPorcelainStatus {
  readonly branch: string | null
  readonly upstream: string | null
  readonly ahead: number
  readonly behind: number
  readonly staged: readonly WorkbenchGitFileEntry[]
  readonly unstaged: readonly WorkbenchGitFileEntry[]
  readonly untracked: readonly WorkbenchGitFileEntry[]
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'Content-Type': 'application/json; charset=utf-8',
    },
  })
}

/**
 * Parse `git diff --numstat -z` output into a path-keyed map of added/deleted line counts.
 * @param stdout - raw NUL-delimited numstat output.
 * @returns map from POSIX repository-relative path to line counts.
 */
export function parseNumstatZ(stdout: string): Map<string, GitNumstatEntry> {
  const result = new Map<string, GitNumstatEntry>()
  const tokens = stdout.split('\0')
  let i = 0
  while (i < tokens.length) {
    const token = tokens[i]
    i += 1
    if (token === undefined || token.length === 0) continue
    const firstTab = token.indexOf('\t')
    const secondTab = firstTab === -1 ? -1 : token.indexOf('\t', firstTab + 1)
    if (firstTab === -1 || secondTab === -1) continue
    const addedRaw = token.slice(0, firstTab)
    const deletedRaw = token.slice(firstTab + 1, secondTab)
    const rest = token.slice(secondTab + 1)
    const binary = addedRaw === '-' || deletedRaw === '-'
    const added = binary ? 0 : Number.parseInt(addedRaw, 10) || 0
    const deleted = binary ? 0 : Number.parseInt(deletedRaw, 10) || 0
    let filePath = rest
    if (rest.length === 0) {
      // Rename/copy format in `-z`: `<add>\t<del>\t\0<oldPath>\0<newPath>\0`
      const newPath = tokens[i + 1]
      i += 2
      if (newPath !== undefined && newPath.length > 0) filePath = newPath
    }
    if (filePath.length > 0) {
      result.set(filePath, { added, deleted, binary })
    }
  }
  return result
}

/**
 * Parse `git status --porcelain=v2 --branch -z` output into branch metadata and file groups.
 * @param stdout - raw NUL-delimited porcelain-v2 status output.
 * @param stagedStats - optional staged numstat counts by path.
 * @param unstagedStats - optional unstaged numstat counts by path.
 * @returns structured branch metadata and staged, unstaged, and untracked entries.
 */
export function parsePorcelainV2Status(
  stdout: string,
  stagedStats: ReadonlyMap<string, GitNumstatEntry> = new Map(),
  unstagedStats: ReadonlyMap<string, GitNumstatEntry> = new Map(),
): ParsedPorcelainStatus {
  let branch: string | null = null
  let upstream: string | null = null
  let ahead = 0
  let behind = 0
  const staged: WorkbenchGitFileEntry[] = []
  const unstaged: WorkbenchGitFileEntry[] = []
  const untracked: WorkbenchGitFileEntry[] = []

  const tokens = stdout.split('\0')
  let i = 0
  while (i < tokens.length) {
    const entry = tokens[i]
    i += 1
    if (entry === undefined || entry.length === 0) continue

    if (entry.startsWith('# ')) {
      if (entry.startsWith('# branch.head ')) {
        const value = entry.slice('# branch.head '.length).trim()
        branch = value === '(detached)' ? 'HEAD' : value
      } else if (entry.startsWith('# branch.upstream ')) {
        upstream = entry.slice('# branch.upstream '.length).trim()
      } else if (entry.startsWith('# branch.ab ')) {
        const match = /\+(\d+)\s+-(\d+)/.exec(entry.slice('# branch.ab '.length))
        if (match !== null) {
          ahead = Number.parseInt(match[1] ?? '0', 10) || 0
          behind = Number.parseInt(match[2] ?? '0', 10) || 0
        }
      }
      continue
    }

    if (entry.startsWith('? ')) {
      const path = entry.slice(2)
      if (path.length > 0) {
        untracked.push({ path, status: '?', added: 0, deleted: 0 })
      }
      continue
    }

    const pushStatusEntry = (xy: string, path: string, oldPath?: string): void => {
      const x = xy[0] ?? '.'
      const y = xy[1] ?? '.'
      const extraOldPath = oldPath !== undefined && oldPath.length > 0 ? { oldPath } : {}
      if (x !== '.') {
        const statEntry = stagedStats.get(path)
        staged.push({
          path,
          ...extraOldPath,
          status: x,
          added: statEntry?.added ?? 0,
          deleted: statEntry?.deleted ?? 0,
          ...(statEntry?.binary === true ? { binary: true } : {}),
        })
      }
      if (y !== '.') {
        const statEntry = unstagedStats.get(path)
        unstaged.push({
          path,
          ...extraOldPath,
          status: y,
          added: statEntry?.added ?? 0,
          deleted: statEntry?.deleted ?? 0,
          ...(statEntry?.binary === true ? { binary: true } : {}),
        })
      }
    }

    if (entry.startsWith('1 ')) {
      // `1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>`
      const xy = entry.slice(2, 4)
      const path = nthSpaceTail(entry, 8)
      if (path === undefined) continue
      pushStatusEntry(xy, path)
      continue
    }

    if (entry.startsWith('2 ')) {
      // `2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>`
      const xy = entry.slice(2, 4)
      const path = nthSpaceTail(entry, 9)
      const oldPath = tokens[i]
      i += 1
      if (path === undefined) continue
      pushStatusEntry(xy, path, oldPath)
      continue
    }

    if (entry.startsWith('u ')) {
      // `u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>`
      const path = nthSpaceTail(entry, 10)
      if (path === undefined) continue
      const statEntry = unstagedStats.get(path)
      unstaged.push({
        path,
        status: 'U',
        added: statEntry?.added ?? 0,
        deleted: statEntry?.deleted ?? 0,
        ...(statEntry?.binary === true ? { binary: true } : {}),
      })
    }
  }

  return { branch, upstream, ahead, behind, staged, unstaged, untracked }
}

function nthSpaceTail(line: string, spaceCount: number): string | undefined {
  let index = -1
  for (let count = 0; count < spaceCount; count += 1) {
    index = line.indexOf(' ', index + 1)
    if (index === -1) return undefined
  }
  return line.slice(index + 1)
}

/**
 * Parse unified diff text from `git diff` into structured hunks with line numbers.
 * @param raw - raw unified diff text.
 * @returns parsed hunks and whether the diff indicates binary content.
 */
export function parseUnifiedDiff(raw: string): { readonly hunks: readonly WorkbenchDiffHunk[]; readonly binary: boolean } {
  const hunks: WorkbenchDiffHunk[] = []
  let binary = false
  let current: {
    oldStart: number
    oldLines: number
    newStart: number
    newLines: number
    header: string
    lines: WorkbenchDiffLine[]
  } | undefined
  let oldLine = 0
  let newLine = 0

  const rawLines = raw.split('\n')
  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i] ?? ''
    if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      binary = true
      continue
    }
    const hunkMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line)
    if (hunkMatch !== null) {
      if (current !== undefined) hunks.push(current)
      const oldStart = Number.parseInt(hunkMatch[1] ?? '0', 10)
      const oldLines = hunkMatch[2] === undefined ? 1 : Number.parseInt(hunkMatch[2], 10)
      const newStart = Number.parseInt(hunkMatch[3] ?? '0', 10)
      const newLines = hunkMatch[4] === undefined ? 1 : Number.parseInt(hunkMatch[4], 10)
      oldLine = oldStart
      newLine = newStart
      current = {
        oldStart,
        oldLines,
        newStart,
        newLines,
        header: line,
        lines: [],
      }
      continue
    }
    if (current === undefined) continue
    if (line.startsWith('\\ No newline at end of file')) continue
    // Stop at trailing empty element produced by final newline.
    if (line.length === 0 && i === rawLines.length - 1) continue

    const prefix = line[0]
    const text = line.slice(1)
    if (prefix === '+') {
      current.lines.push({ type: 'add', newNo: newLine, text })
      newLine += 1
    } else if (prefix === '-') {
      current.lines.push({ type: 'del', oldNo: oldLine, text })
      oldLine += 1
    } else if (prefix === ' ') {
      current.lines.push({ type: 'ctx', oldNo: oldLine, newNo: newLine, text })
      oldLine += 1
      newLine += 1
    }
  }
  if (current !== undefined) hunks.push(current)
  return { hunks, binary }
}

/**
 * Construct an all-added unified diff and structured hunk for an untracked UTF-8 file.
 * @param relativePath - POSIX repository-relative path.
 * @param content - UTF-8 file content.
 * @returns raw unified diff text and structured hunks.
 */
export function buildUntrackedDiff(
  relativePath: string,
  content: string,
): { readonly raw: string; readonly hunks: readonly WorkbenchDiffHunk[] } {
  if (content.length === 0) {
    return {
      raw: `--- /dev/null\n+++ b/${relativePath}\n`,
      hunks: [],
    }
  }
  const normalized = content.endsWith('\n') ? content.slice(0, -1) : content
  const lines = normalized.split('\n')
  const header = `@@ -0,0 +1,${lines.length} @@`
  const hunkLines: WorkbenchDiffLine[] = lines.map((text, index) => ({
    type: 'add',
    newNo: index + 1,
    text,
  }))
  const raw = [
    '--- /dev/null',
    `+++ b/${relativePath}`,
    header,
    ...lines.map(text => `+${text}`),
    '',
  ].join('\n')
  return {
    raw,
    hunks: [{
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: lines.length,
      header,
      lines: hunkLines,
    }],
  }
}

interface GitExecResult {
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
}

/** Run Git in `cwd`. Path arguments are taken literally, so a name such as `[id].tsx` selects only that file. */
async function runGit(
  subprocess: SubprocessRuntime,
  cwd: string,
  args: readonly string[],
  signal?: AbortSignal,
): Promise<GitExecResult> {
  const gitBin = await subprocess.resolveExecutable('git', undefined, signal)
  const handle = subprocess.spawn({
    argv: [gitBin, '--literal-pathspecs', ...args],
    cwd,
    stdio: {
      stdin: 'ignore',
      stdout: { maxBytes: MAX_STDOUT_BYTES },
      stderr: { maxBytes: MAX_STDERR_BYTES },
    },
    graceMs: GIT_GRACE_MS,
    signal,
  })
  const outcome = await handle.done
  const stdout = handle.collected.stdout?.readFrom(0).text ?? ''
  const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
  return { exitCode: outcome.exitCode, stdout, stderr }
}

/** Rewrite entry paths from the repository root to the workspace folder at `prefix` inside it. */
function insideWorkspace(entries: readonly WorkbenchGitFileEntry[], prefix: string): WorkbenchGitFileEntry[] {
  return entries.map(entry => ({
    ...entry,
    path: entry.path.slice(prefix.length),
    ...(entry.oldPath === undefined ? {} : { oldPath: entry.oldPath.slice(prefix.length) }),
  }))
}

async function countUntrackedLines(cwd: string, relativePath: string): Promise<{ added: number; binary: boolean }> {
  try {
    const confined = await confinePath(cwd, relativePath)
    const info = await stat(confined.absolutePath)
    if (!info.isFile() || info.size > MAX_UNTRACKED_BYTES) {
      return { added: 0, binary: info.size > MAX_UNTRACKED_BYTES }
    }
    const bytes = await readFile(confined.absolutePath)
    if (bytes.includes(0)) return { added: 0, binary: true }
    const text = bytes.toString('utf8')
    if (text.length === 0) return { added: 0, binary: false }
    const normalized = text.endsWith('\n') ? text.slice(0, -1) : text
    return { added: normalized.split('\n').length, binary: false }
  } catch (_unreadable) {
    return { added: 0, binary: false }
  }
}

/**
 * Handle `GET /api/workbench.git.status?sessionId=...`. Only files inside the Session's workspace folder are
 * reported, with paths relative to it, also when the repository starts above that folder.
 * @param request - authenticated incoming HTTP request.
 * @param ctx - Host Cordis context with `subprocess`.
 * @returns JSON status response with branch and per-file numstat counts.
 */
export async function handleWorkbenchGitStatus(request: Request, ctx: Context): Promise<Response> {
  const sessionId = new URL(request.url).searchParams.get('sessionId') ?? ''
  const cwd = await resolveSessionCwd(ctx, sessionId)
  if (cwd === undefined) {
    return jsonResponse({ ok: false, error: 'session workspace directory not found' } satisfies WorkbenchGitStatusResponse, 404)
  }
  try {
    const statusRun = await runGit(ctx.subprocess, cwd, ['status', '--porcelain=v2', '--branch', '-z', '--', '.'], request.signal)
    if (statusRun.exitCode !== 0) {
      if (/not a git repository/i.test(statusRun.stderr)) {
        return jsonResponse({
          ok: true,
          isRepo: false,
          branch: null,
          upstream: null,
          ahead: 0,
          behind: 0,
          staged: [],
          unstaged: [],
          untracked: [],
        } satisfies WorkbenchGitStatusResponse)
      }
      return jsonResponse({ ok: false, error: statusRun.stderr.trim() || 'git status failed' } satisfies WorkbenchGitStatusResponse, 500)
    }

    const [unstagedNumstat, stagedNumstat, prefixRun] = await Promise.all([
      runGit(ctx.subprocess, cwd, ['diff', '--numstat', '-z', '--', '.'], request.signal),
      runGit(ctx.subprocess, cwd, ['diff', '--cached', '--numstat', '-z', '--', '.'], request.signal),
      runGit(ctx.subprocess, cwd, ['rev-parse', '--show-prefix'], request.signal),
    ])
    if (prefixRun.exitCode !== 0) {
      return jsonResponse({ ok: false, error: prefixRun.stderr.trim() || 'git rev-parse failed' } satisfies WorkbenchGitStatusResponse, 500)
    }
    const prefix = prefixRun.stdout.replace(/\n$/u, '')
    const parsed = parsePorcelainV2Status(
      statusRun.stdout,
      stagedNumstat.exitCode === 0 ? parseNumstatZ(stagedNumstat.stdout) : new Map(),
      unstagedNumstat.exitCode === 0 ? parseNumstatZ(unstagedNumstat.stdout) : new Map(),
    )
    const untracked = await Promise.all(insideWorkspace(parsed.untracked, prefix).map(async (entry) => {
      const counts = await countUntrackedLines(cwd, entry.path)
      return {
        ...entry,
        added: counts.added,
        ...(counts.binary ? { binary: true } : {}),
      }
    }))

    return jsonResponse({
      ok: true,
      isRepo: true,
      branch: parsed.branch,
      upstream: parsed.upstream,
      ahead: parsed.ahead,
      behind: parsed.behind,
      staged: insideWorkspace(parsed.staged, prefix),
      unstaged: insideWorkspace(parsed.unstaged, prefix),
      untracked,
    } satisfies WorkbenchGitStatusResponse)
  } catch (error: unknown) {
    return jsonResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'git status failed',
    } satisfies WorkbenchGitStatusResponse, 500)
  }
}

/**
 * Handle `GET /api/workbench.git.diff?sessionId=...&path=...&staged=0|1`.
 * @param request - authenticated incoming HTTP request.
 * @param ctx - Host Cordis context with `subprocess`.
 * @returns JSON diff response with structured hunks and raw unified diff.
 */
export async function handleWorkbenchGitDiff(request: Request, ctx: Context): Promise<Response> {
  const url = new URL(request.url)
  const sessionId = url.searchParams.get('sessionId') ?? ''
  const targetPath = url.searchParams.get('path') ?? ''
  const stagedParam = url.searchParams.get('staged')
  const staged = stagedParam === '1' || stagedParam === 'true'
  if (sessionId.length === 0 || targetPath.length === 0) {
    return jsonResponse({ ok: false, error: 'sessionId and path are required' } satisfies WorkbenchGitDiffResponse, 400)
  }
  const cwd = await resolveSessionCwd(ctx, sessionId)
  if (cwd === undefined) {
    return jsonResponse({ ok: false, error: 'session workspace directory not found' } satisfies WorkbenchGitDiffResponse, 404)
  }
  try {
    const confined = await confinePath(cwd, targetPath)
    if (confined.relativePath.length === 0) {
      return jsonResponse({ ok: false, error: 'file path required' } satisfies WorkbenchGitDiffResponse, 400)
    }
    const diffArgs = staged
      ? ['diff', '--no-color', '--unified=3', '--cached', '--', confined.relativePath]
      : ['diff', '--no-color', '--unified=3', '--', confined.relativePath]
    const diffRun = await runGit(ctx.subprocess, cwd, diffArgs, request.signal)
    if (diffRun.exitCode !== 0) {
      return jsonResponse({ ok: false, error: diffRun.stderr.trim() || 'git diff failed' } satisfies WorkbenchGitDiffResponse, 500)
    }
    if (diffRun.stdout.length > 0) {
      const parsed = parseUnifiedDiff(diffRun.stdout)
      return jsonResponse({
        ok: true,
        path: confined.relativePath,
        staged,
        raw: diffRun.stdout,
        hunks: parsed.hunks,
        ...(parsed.binary ? { binary: true } : {}),
      } satisfies WorkbenchGitDiffResponse)
    }
    // Check if the file is untracked when unstaged diff is empty.
    if (!staged) {
      const tracked = await runGit(ctx.subprocess, cwd, ['ls-files', '--error-unmatch', '--', confined.relativePath], request.signal)
      if (tracked.exitCode !== 0) {
        const info = await stat(confined.absolutePath).catch(() => undefined)
        if (info?.isFile() === true) {
          if (info.size > MAX_UNTRACKED_BYTES) {
            return jsonResponse({
              ok: true,
              path: confined.relativePath,
              staged: false,
              raw: '',
              hunks: [],
              binary: true,
            } satisfies WorkbenchGitDiffResponse)
          }
          const bytes = await readFile(confined.absolutePath)
          if (bytes.includes(0)) {
            return jsonResponse({
              ok: true,
              path: confined.relativePath,
              staged: false,
              raw: '',
              hunks: [],
              binary: true,
            } satisfies WorkbenchGitDiffResponse)
          }
          const built = buildUntrackedDiff(confined.relativePath, bytes.toString('utf8'))
          return jsonResponse({
            ok: true,
            path: confined.relativePath,
            staged: false,
            raw: built.raw,
            hunks: built.hunks,
          } satisfies WorkbenchGitDiffResponse)
        }
      }
    }
    return jsonResponse({
      ok: true,
      path: confined.relativePath,
      staged,
      raw: '',
      hunks: [],
    } satisfies WorkbenchGitDiffResponse)
  } catch (error: unknown) {
    if (error instanceof PathConfinementError) {
      return jsonResponse({ ok: false, error: error.message } satisfies WorkbenchGitDiffResponse, error.code === 'OUTSIDE_WORKSPACE' ? 403 : 400)
    }
    return jsonResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'git diff failed',
    } satisfies WorkbenchGitDiffResponse, 500)
  }
}

function isGitAction(value: unknown): value is WorkbenchGitAction {
  return typeof value === 'string' && VALID_ACTIONS.has(value as WorkbenchGitAction)
}

/**
 * Handle `POST /api/workbench.git.act` for stage, unstage, stage-all, unstage-all, and discard.
 * @param request - authenticated incoming HTTP request.
 * @param ctx - Host Cordis context with `subprocess`.
 * @returns JSON acknowledgement or error response.
 */
export async function handleWorkbenchGitAct(request: Request, ctx: Context): Promise<Response> {
  let payload: unknown
  try {
    payload = await request.json()
  } catch (_badJson) {
    return jsonResponse({ ok: false, error: 'invalid JSON body' } satisfies WorkbenchGitActResponse, 400)
  }
  if (typeof payload !== 'object' || payload === null) {
    return jsonResponse({ ok: false, error: 'JSON object body required' } satisfies WorkbenchGitActResponse, 400)
  }
  const record = payload as Record<string, unknown>
  const sessionId = typeof record['sessionId'] === 'string' ? record['sessionId'] : ''
  const action = record['action']
  const targetPath = typeof record['path'] === 'string' ? record['path'] : undefined
  if (sessionId.length === 0 || !isGitAction(action)) {
    return jsonResponse({ ok: false, error: 'sessionId and valid action are required' } satisfies WorkbenchGitActResponse, 400)
  }
  // These actions change files, so they need the directory the Session itself records.
  const cwd = await resolveRecordedSessionCwd(ctx, sessionId)
  if (cwd === undefined) {
    return jsonResponse({ ok: false, error: 'session workspace directory not found' } satisfies WorkbenchGitActResponse, 404)
  }

  try {
    switch (action) {
      case 'stage-all': {
        const res = await runGit(ctx.subprocess, cwd, ['add', '-A', '--', '.'], request.signal)
        if (res.exitCode !== 0) return jsonResponse({ ok: false, error: res.stderr.trim() || 'git add failed' }, 500)
        return jsonResponse({ ok: true } satisfies WorkbenchGitActResponse)
      }
      case 'unstage-all': {
        const res = await runGit(ctx.subprocess, cwd, ['restore', '--staged', '--', '.'], request.signal)
        if (res.exitCode !== 0) {
          const fallback = await runGit(ctx.subprocess, cwd, ['rm', '--cached', '-r', '--', '.'], request.signal)
          if (fallback.exitCode !== 0) {
            return jsonResponse({ ok: false, error: res.stderr.trim() || 'git unstage-all failed' }, 500)
          }
        }
        return jsonResponse({ ok: true } satisfies WorkbenchGitActResponse)
      }
      case 'stage': {
        if (targetPath === undefined || targetPath.length === 0) {
          return jsonResponse({ ok: false, error: 'path is required for stage' }, 400)
        }
        const confined = await confinePath(cwd, targetPath)
        const res = await runGit(ctx.subprocess, cwd, ['add', '--', confined.relativePath], request.signal)
        if (res.exitCode !== 0) return jsonResponse({ ok: false, error: res.stderr.trim() || 'git add failed' }, 500)
        return jsonResponse({ ok: true } satisfies WorkbenchGitActResponse)
      }
      case 'unstage': {
        if (targetPath === undefined || targetPath.length === 0) {
          return jsonResponse({ ok: false, error: 'path is required for unstage' }, 400)
        }
        const confined = await confinePath(cwd, targetPath)
        const res = await runGit(ctx.subprocess, cwd, ['restore', '--staged', '--', confined.relativePath], request.signal)
        if (res.exitCode !== 0) {
          const fallback = await runGit(ctx.subprocess, cwd, ['rm', '--cached', '--', confined.relativePath], request.signal)
          if (fallback.exitCode !== 0) {
            return jsonResponse({ ok: false, error: res.stderr.trim() || 'git unstage failed' }, 500)
          }
        }
        return jsonResponse({ ok: true } satisfies WorkbenchGitActResponse)
      }
      case 'discard': {
        if (targetPath === undefined || targetPath.length === 0) {
          return jsonResponse({ ok: false, error: 'path is required for discard' }, 400)
        }
        const confined = await confinePath(cwd, targetPath)
        if (confined.relativePath.length === 0) {
          return jsonResponse({ ok: false, error: 'cannot discard workspace root' }, 400)
        }
        const tracked = await runGit(ctx.subprocess, cwd, ['ls-files', '--error-unmatch', '--', confined.relativePath], request.signal)
        if (tracked.exitCode === 0) {
          const res = await runGit(ctx.subprocess, cwd, ['restore', '--worktree', '--', confined.relativePath], request.signal)
          if (res.exitCode !== 0) return jsonResponse({ ok: false, error: res.stderr.trim() || 'git discard failed' }, 500)
        } else {
          await rm(confined.absolutePath, { recursive: false, force: false })
        }
        return jsonResponse({ ok: true } satisfies WorkbenchGitActResponse)
      }
    }
  } catch (error: unknown) {
    if (error instanceof PathConfinementError) {
      return jsonResponse({ ok: false, error: error.message } satisfies WorkbenchGitActResponse, error.code === 'OUTSIDE_WORKSPACE' ? 403 : 400)
    }
    return jsonResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'git action failed',
    } satisfies WorkbenchGitActResponse, 500)
  }
}
