/**
 * Which later calls count as similar to a call a person allows "from now on", and how the approval card names them.
 *
 * A call maps to one or more keys. A stored answer covers a later call only when it covers every key of that call, so a
 * second command joined with `&&` is never carried along by an answer that was given for the first.
 * @module @moonweaveai/orsus-experimental-autonomy/similar
 */

import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { isWithinRoots } from './classifier.ts'
import type { LocalizedRiskReason, RiskAssessment, ShellSegmentAssessment } from './risk-policy.ts'

/** Reversible changes to files inside the working directory, by any command or file tool. */
const WORKSPACE_KEY = 'local:files'
/** Build, test, and project commands. */
const PROJECT_COMMANDS_KEY = 'local:project-commands'
/** Commands that only read local files. */
const LOCAL_READ_KEY = 'local:read'
/** Reading public pages, before any text from outside reached the model. */
const WEB_READ_KEY = 'web:read'

/** Rule of a write outside the working directory that touches no protected or credential path. */
const OUTSIDE_WORKSPACE_RULE = 'tier3:outside-workspace'

/** Rule of a write to a shared directory for temporary files. */
const TEMPORARY_FILE_RULE = 'tier2:temporary-file'

/** Rule of a command that the reviewer looks at although the rules follow it; the other parts of the command carry its keys. */
const NOT_INSTANT_RULE = 'tier2:not-instant'

/** High-tier rules that a person may allow from now on, for the one host or remote repository that the key names. */
const GRANTABLE_HIGH_TIER_RULES: ReadonlySet<string> = new Set(['tier3:git-push', 'tier3:upload'])

/** Shared directories for temporary files; a person may allow writing there although they sit right below the root. */
const TEMPORARY_DIRECTORIES: ReadonlySet<string> = new Set(['/tmp', '/private/tmp', '/var/tmp', resolve(tmpdir())])

/** Tools that change files through a path argument. */
const FILE_TOOLS: ReadonlySet<string> = new Set(['write', 'edit', 'str_replace_editor'])

/** What a stored answer to one call covers. */
export interface SimilarScope {
  /** Keys a later call must have covered, each at most once, in the order of the call. */
  readonly keys: readonly string[]
  /** Short phrase for the approval card. */
  readonly text: LocalizedRiskReason
}

/**
 * Whether a path is written out in full, without a variable, a pattern, or the home directory of another user.
 * @param path - path as written in a command.
 * @returns true when the path names one known place.
 */
export function isLiteralPath(path: string): boolean {
  return path !== '' && path !== '-' && !/[$`*?{}[\]]/u.test(path) && !/^~[^/\\]/u.test(path)
}

/**
 * Whether a path lies strictly inside a shared directory for temporary files.
 * @param path - path as written in a command.
 * @returns true for an absolute path below such a directory.
 */
export function inTemporaryDirectory(path: string): boolean {
  return isAbsolute(path) && !TEMPORARY_DIRECTORIES.has(resolve(path)) && isWithinRoots([...TEMPORARY_DIRECTORIES], path)
}

/** The directory a write outside the workspace may be allowed in; undefined for a home, root, or computed path. */
function grantableDirectory(path: string | undefined, writeRoots: readonly string[]): string | undefined {
  if (path === undefined || !isLiteralPath(path)) return undefined
  const home = homedir()
  const written = path === '~' || path.startsWith('~/') ? `${home}${path.slice(1)}` : path
  const root = writeRoots[0]
  if (!isAbsolute(written) && root === undefined) return undefined
  const directory = dirname(resolve(root ?? '/', written))
  if (TEMPORARY_DIRECTORIES.has(directory)) return directory
  // A directory that holds the home directory, or sits right below the root, holds far more than the call named.
  if (!relative(directory, home).startsWith('..') || dirname(directory) === dirname(dirname(directory))) return undefined
  return directory
}

/** The keys of one segment, none when it only reads, or undefined when it may be allowed only one time. */
function segmentKeys(segment: ShellSegmentAssessment, writeRoots: readonly string[]): readonly string[] | undefined {
  if (segment.rule === OUTSIDE_WORKSPACE_RULE || segment.rule === TEMPORARY_FILE_RULE) {
    if (segment.writePaths === undefined || segment.writePaths.length === 0) return undefined
    const directories = segment.writePaths.map(path => grantableDirectory(path, writeRoots))
    return directories.every(directory => directory !== undefined) ? directories.map(directory => `files:${directory}`) : undefined
  }
  if (segment.tier >= 3) {
    return segment.patternKey !== undefined && GRANTABLE_HIGH_TIER_RULES.has(segment.rule) ? [segment.patternKey] : undefined
  }
  if (segment.rule === NOT_INSTANT_RULE) return segment.patternKey === undefined ? [] : [segment.patternKey]
  if (segment.tier === 2 || segment.usesInternet) return segment.patternKey === undefined ? undefined : [segment.patternKey]
  if (segment.tier === 0) return []
  if (segment.impactScope === 'dev-command') return [PROJECT_COMMANDS_KEY]
  return segment.writePaths?.every(isLiteralPath) === false ? undefined : [WORKSPACE_KEY]
}

function hostOf(args: unknown): string | undefined {
  const url: unknown = typeof args === 'object' && args !== null ? Reflect.get(args, 'url') : undefined
  if (typeof url !== 'string' || !URL.canParse(url)) return undefined
  return new URL(url).host
}

function keysOf(
  toolName: string, args: unknown, assessment: RiskAssessment, writeRoots: readonly string[], outsideContentRead: boolean,
): readonly string[] | undefined {
  if (assessment.shellSegments !== undefined) {
    // The working directory of the call itself is outside: no part of the command says so.
    if (assessment.tier >= 3 && assessment.shellSegments.every(segment => segment.tier < 3)) return undefined
    // Text for a running program, such as `yes`, answers another question the next time.
    if (toolName === 'terminal_send' && assessment.shellSegments.some(segment => segment.rule === 'tier2:not-understood')) return undefined
    const keys = new Set<string>()
    for (const segment of assessment.shellSegments) {
      const found = segmentKeys(segment, writeRoots)
      if (found === undefined) return undefined
      for (const key of found) keys.add(key)
    }
    return keys.size === 0 ? [LOCAL_READ_KEY] : [...keys]
  }
  if (FILE_TOOLS.has(toolName)) {
    if (assessment.tier === 1) return [WORKSPACE_KEY]
    if (assessment.tier >= 3) {
      const directory = assessment.rule === OUTSIDE_WORKSPACE_RULE ? grantableDirectory(assessment.protectedPath, writeRoots) : undefined
      return directory === undefined ? undefined : [`files:${directory}`]
    }
  }
  // Without an address the rules do not know which page a browser action changes.
  if (assessment.tier >= 3 || (assessment.rule === 'tier2:browser-mutation' && assessment.patternKey === undefined)) return undefined
  if (assessment.tier <= 1 && assessment.impactScope === 'web-read') {
    // An address can carry data out, so after outside text reached the model each host needs its own answer.
    if (!outsideContentRead) return [WEB_READ_KEY]
    const host = hostOf(args)
    return [host === undefined ? `tool:${toolName}` : `web:${host}`]
  }
  return [assessment.patternKey ?? `tool:${toolName}`]
}

/** Longest part of a command, in characters, that the approval card shows. */
const MAX_SHOWN_LENGTH = 80

function shorten(value: string): string {
  return value.length <= MAX_SHOWN_LENGTH ? value : `${value.slice(0, MAX_SHOWN_LENGTH)}…`
}

/**
 * Whether a stored entry is the key of an answer and not a pattern that a person wrote.
 * @param entry - entry of the Session memory.
 * @returns true for a key without a wildcard.
 */
export function isAnswerKey(entry: string): boolean {
  return /^(?:bash|browser|config|exact|files|git-push|local|remote-read|send|ssh|tool|web):/u.test(entry) && (!entry.includes('*') || entry.startsWith('exact:'))
}

function describe(key: string): { readonly en: string; readonly zh: string } {
  switch (key) {
    case WORKSPACE_KEY: return { en: 'changes to files in this folder', zh: '修改这个文件夹里的文件' }
    case PROJECT_COMMANDS_KEY: return { en: 'build, test, and project commands', zh: '构建、测试和项目命令' }
    case LOCAL_READ_KEY: return { en: 'commands that only read files', zh: '只读取文件的命令' }
    case WEB_READ_KEY: return { en: 'reading public web pages', zh: '读取公开网页' }
  }
  const at = key.indexOf(':')
  const kind = key.slice(0, at)
  const value = shorten(key.slice(at + 1))
  switch (kind) {
    case 'bash': return { en: `commands with “${value.replace(':', ' ')}”`, zh: `使用「${value.replace(':', ' ')}」的命令` }
    case 'exact': return { en: `the command “${value.replace(/\s+/gu, ' ')}”`, zh: `命令「${value.replace(/\s+/gu, ' ')}」` }
    case 'send': return { en: `sending data to ${value}`, zh: `向 ${value} 发送数据` }
    case 'ssh': return { en: `commands and copies on ${value} over SSH`, zh: `通过 SSH 在 ${value} 上运行命令和复制文件` }
    case 'git-push': return { en: `pushing commits to “${value}”`, zh: `把提交推送到「${value}」` }
    case 'remote-read': return { en: `reading with “${value}”`, zh: `用「${value}」读取信息` }
    case 'config': return { en: `changes to ${value}`, zh: `修改 ${value}` }
    case 'files': return { en: `changes to files in ${value}`, zh: `修改 ${value} 里的文件` }
    case 'web': return { en: `reading pages from ${value}`, zh: `读取 ${value} 的网页` }
    case 'browser': return { en: `browser actions on ${value}`, zh: `在 ${value} 上的浏览器操作` }
    case 'tool': return { en: `the tool “${value}”`, zh: `工具「${value}」` }
    default: return { en: `“${kind}” for ${value}`, zh: `对 ${value} 使用「${kind}」` }
  }
}

/**
 * Name the calls that a lasting answer to this call covers.
 * @param toolName - tool being called.
 * @param args - parsed arguments.
 * @param assessment - risk rating of the call.
 * @param writeRoots - directories the agent may write to; the first resolves relative paths.
 * @param outsideContentRead - whether text from outside reached the model since the last human message.
 * @returns the keys and their description, or undefined when the call may only be allowed one time.
 */
export function similarScopeOf(
  toolName: string, args: unknown, assessment: RiskAssessment, writeRoots: readonly string[], outsideContentRead: boolean,
): SimilarScope | undefined {
  const keys = keysOf(toolName, args, assessment, writeRoots, outsideContentRead)
  return keys === undefined ? undefined : scopeOfKeys(keys)
}

function scopeOfKeys(keys: readonly string[]): SimilarScope {
  return { keys, text: similarTextOf(keys) }
}

/**
 * Name the calls that keys cover, as a person reads it.
 * @param keys - keys of a stored answer or of a pending call.
 * @returns the calls in every supported language.
 */
export function similarTextOf(keys: readonly string[]): LocalizedRiskReason {
  const parts = keys.map(describe)
  const zh = parts.map(part => part.zh).join('、')
  return { en: parts.map(part => part.en).join(', '), zh, 'zh-CN': zh }
}

/**
 * Join the scopes of the parts of one action.
 * @param scopes - scope of each part; undefined for a part that may only be allowed one time.
 * @returns one scope with every key, or undefined when a part may only be allowed one time.
 */
export function similarScopeOfAll(scopes: readonly (SimilarScope | undefined)[]): SimilarScope | undefined {
  const keys = new Set<string>()
  for (const scope of scopes) {
    if (scope === undefined) return undefined
    for (const key of scope.keys) keys.add(key)
  }
  return scopeOfKeys([...keys])
}

/**
 * Whether one stored key covers one key of a later call: the same key, or for files a directory above it.
 * @param stored - key a person allowed.
 * @param key - key of the pending call.
 * @returns true when the stored key covers it.
 */
export function similarKeyCovers(stored: string, key: string): boolean {
  if (stored === key) return true
  if (!stored.startsWith('files:') || !key.startsWith('files:')) return false
  const inside = relative(stored.slice('files:'.length), key.slice('files:'.length))
  return !inside.startsWith('..') && !isAbsolute(inside)
}

/**
 * Whether stored keys together cover every key of a call.
 * @param stored - keys a person allowed.
 * @param keys - keys of the pending call.
 * @returns true when each key is covered.
 */
export function similarKeysCover(stored: readonly string[], keys: readonly string[]): boolean {
  return keys.length > 0 && keys.every(key => stored.some(entry => similarKeyCovers(entry, key)))
}
