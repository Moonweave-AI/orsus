/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion -- each pattern lists one group of programs or options on one line; each assertion reads a capture group that the matched pattern always has, or an entry whose presence the line above checks. */
/**
 * Risk of a whole shell command. Every command in it, every file it writes or removes, and every command that those start
 * gets a rating of its own, and the highest one decides.
 * @module @moonweaveai/orsus-experimental-autonomy/shell-risk
 */

import { posix } from 'node:path'
import { inspectPathGuardrail, insideRoots, type PathGuardVerdict } from './path-guard.ts'
import type { RiskImpactScope, RiskTier, ShellSegmentAssessment } from './risk-policy.ts'
import { understands, type CommandForm } from './shell-forms.ts'
import { rateGit } from './shell-git.ts'
import { isInstant } from './shell-instant.ts'
import { rateLocal } from './shell-local.ts'
import { readPlainLine } from './shell-plain.ts'
import { isRegenerable, needsPerson, needsReview, ratesCode, type CommandCall, type CommandRating } from './shell-rating.ts'
import { rateRemote } from './shell-remote.ts'
import { splitShellCommand, tokenizeShellSegment, type ShellPart } from './shell-split.ts'
import { expandKnownDirectory, looksLikeWindowsCommand, takeHereDocuments, unwrapCommandTokens, windowsToPosix, type UnwrappedCommand } from './shell-tokens.ts'
import { cmdletOf, rateWindows } from './shell-windows.ts'
import { inTemporaryDirectory, isLiteralPath } from './similar.ts'

/** Risk of a whole command. */
export interface ShellRisk {
  readonly tier: RiskTier
  readonly impactScope: RiskImpactScope
  readonly rule: string
  readonly reason: string
  readonly usesInternet: boolean
  readonly patternKey?: string
  readonly protectedPath?: string
  readonly segments: readonly ShellSegmentAssessment[]
}

/** Name of the rule for a command that only the reviewer can read. */
const NOT_UNDERSTOOD = 'not-understood'
/** Name of the rule for a command that the rules read completely, and that is still not one of the few that run at once. */
const NOT_INSTANT = 'not-instant'

/** How deep one command may start another before a person looks at it. */
const MAX_DEPTH = 5
const SHELL = /^(?:sh|bash|zsh|dash|ksh|fish|csh|tcsh|ash|pwsh|powershell|cmd)$/u
const INTERPRETER = /^(?:python[\d.]*|node|nodejs|deno|bun|perl|ruby|php|lua|osascript)$/u
const DOWNLOADER = /^(?:curl|wget|fetch|http|https|httpie|xh|lwp-download|aria2c|invoke-webrequest|invoke-restmethod|iwr|irm)$/u
const HARMLESS_TARGET = /^(?:\/dev\/(?:null|stdout|stderr|tty|fd\/\d+)|NUL|\$null|\(.*)$/iu

/** Where a command runs. */
interface Place {
  readonly roots: readonly string[]
  /** Directories in which it may run: more than one after a `cd` that can fail, and undefined for one that is not known. */
  directories: readonly (string | undefined)[]
  /** Values of variables that the command itself sets to plain text. */
  readonly variables: Map<string, string>
  /** What earlier parts of the command did that changes how a later part counts. */
  readonly earlier: Set<'download' | 'move'>
  /** Functions that the command defines; their bodies are rated where they stand. */
  readonly functions: Set<string>
  readonly windows: boolean
  readonly depth: number
}

/** Names that Windows and POSIX shells give the home directory. */
function expandHome(path: string): string {
  return path
    .replace(/^(?:\$env:(?:USERPROFILE|HOME)|%USERPROFILE%|\$\{?HOME\}?)(?=$|\/)/iu, '~')
    .replace(/^(?:\$env:APPDATA|%APPDATA%)(?=$|\/)/iu, '~/AppData/Roaming')
    .replace(/^(?:\$env:LOCALAPPDATA|%LOCALAPPDATA%)(?=$|\/)/iu, '~/AppData/Local')
    .replace(/^\$PROFILE(?:\.\w+)?$/iu, '~/Documents/PowerShell/profile.ps1')
}

/** The key of a PowerShell variable, whose name ignores case. */
function powerShellVariable(name: string): string {
  return `$${name.replace(/^(?:global|local|private|script):/iu, '').toLowerCase()}`
}

/** Replace the variables whose value the command itself shows. */
function substitute(word: string, variables: ReadonlyMap<string, string>): string {
  return word.replace(/\$(?:\{(\w+)\}|(env:\w+|\w+))/giu, (whole, braced: string | undefined, plain: string | undefined) => {
    const name = braced ?? plain!
    return variables.get(name) ?? variables.get(powerShellVariable(name)) ?? whole
  })
}

/** Most groups in braces that one word may have. */
const MAX_BRACES = 3
/** Longest value of a variable, in characters, that later parts of the command use. */
const MAX_VALUE = 1000
/** Most directories in which a part of the command may run before the place counts as not known. */
const MAX_DIRECTORIES = 4

/** The words that `a{b,c}` stands for. */
function expandBraces(word: string): readonly string[] {
  const match = /^([^\s{}]*)\{([^\s{}]*,[^\s{}]*)\}(\S*)$/u.exec(word)
  // Each group multiplies the number of words; a word that keeps its braces counts as computed.
  if (match === null || word.length > 400 || word.startsWith('{') || word.split('{').length > MAX_BRACES + 1) return [word]
  return match[2]!.split(',').flatMap(choice => expandBraces(`${match[1]!}${choice}${match[3]!}`))
}

function isComputed(path: string): boolean {
  return /[$`]|%\w+%/u.test(path)
}

/** The places a path may name, counted from the first working directory; undefined where the current directory is not known. */
function locate(place: Place, path: string): readonly (string | undefined)[] {
  const known = expandHome(expandKnownDirectory(path))
  if (/^(?:[~/]|[A-Za-z]:\/|\$|%)/u.test(known)) return [known]
  return place.directories.map((directory) => {
    if (directory === undefined || directory === place.roots[0]) return directory && known
    const joined = posix.join(directory, known)
    // `cd ~` and then `../x` leaves the home directory for a place that this path no longer names.
    return directory.startsWith('~') && !joined.startsWith('~') ? undefined : joined
  })
}

function isInside(place: Place, path: string): boolean {
  return locate(place, path).every(at => at !== undefined && !isComputed(at) && !at.startsWith('~')
    && (insideRoots(place.roots, at) || inTemporaryDirectory(at) || inTemporaryDirectory(`${at}/x`)))
}

/** A path with every `..` resolved from a directory, with `/` on every system. */
function absolute(directory: string, path: string): string {
  const written = path.replaceAll('\\', '/')
  const whole = /^(?:\/|[A-Za-z]:\/)/u.test(written) ? posix.normalize(written) : posix.join(directory.replaceAll('\\', '/'), written)
  return whole.replace(/(?<=.)\/$/u, '')
}

/** The part of a command that a path rule rates. */
function guarded(raw: string, command: string, guard: PathGuardVerdict, extra: Partial<ShellSegmentAssessment> = {}): ShellSegmentAssessment {
  const { zhReason: _zhReason, ...verdict } = guard
  return { ...verdict, raw, command, usesInternet: false, ...extra }
}

/** Rate one file that a command writes; undefined for an ordinary file of the project. */
function rateWrite(place: Place, raw: string, command: string, path: string, at: string | undefined): ShellSegmentAssessment | undefined {
  const base = { raw, command, impactScope: 'external-file' as const, usesInternet: false }
  if (at === undefined || /^~[^/]/u.test(at)) {
    // Only the name is known, and a startup file has the same name everywhere.
    const named = inspectPathGuardrail(`~/${path}`, place.roots, 'write')
    if (named !== undefined && named.rule !== 'tier3:outside-workspace') return guarded(raw, command, named)
    return { ...base, tier: 3, rule: 'tier3:outside-workspace', reason: `Writes '${path}' in a directory that is not known.`, writePaths: ['$'], protectedPath: path }
  }
  const guard = inspectPathGuardrail(at, place.roots, 'write')
  if (isComputed(at)) {
    // The part of the path that is written out can already name a protected place.
    if (guard !== undefined && guard.tier >= 3 && guard.rule !== 'tier3:outside-workspace') return guarded(raw, command, guard)
    return { ...base, tier: 2, rule: 'tier2:computed-path', reason: `Writes a file whose place is computed ('${path}').`, writePaths: [at] }
  }
  if (guard === undefined) return undefined
  if (guard.rule !== 'tier3:outside-workspace') return guarded(raw, command, guard, guard.tier === 2 ? { everyday: true, writePaths: [at], patternKey: `config:${at}` } : {})
  if (inTemporaryDirectory(at)) {
    return { ...base, tier: 2, rule: 'tier2:temporary-file', reason: `Writes the temporary file '${path}'.`, everyday: true, writePaths: [at] }
  }
  return guarded(raw, command, guard, { writePaths: [at] })
}

/** Rate one file or folder that a command removes; undefined for one ordinary file of the project. */
function rateDelete(place: Place, raw: string, command: string, path: string, at: string | undefined, forced: boolean): ShellSegmentAssessment | undefined {
  const base = { raw, command, impactScope: 'destructive-shell' as const, usesInternet: false, protectedPath: path }
  const person: ShellSegmentAssessment = {
    ...base, tier: 3, rule: forced ? 'tier3:recursive-or-force-delete' : 'tier3:outside-delete', reason: `Removes '${path}'.`,
  }
  if (at === undefined || isComputed(at)) return person
  // `build/*` empties a folder, so the folder before the pattern counts; `*.log` removes only files with that ending.
  const whole = at.replace(/(?:\/\*+)?\/*$/u, '')
  const names = whole.split('/')
  const pattern = names.findIndex(part => /[*?[{]/u.test(part))
  const folder = pattern < 0 ? whole : names.slice(0, pattern).join('/')
  const named = pattern < 0 ? whole : /[\w-]/u.test(names[pattern]!.replace(/\[[^\]]*\]/gu, '')) ? `${folder === '' ? '.' : folder}/x` : folder
  const guard = [at, named === '' ? '.' : named].map(entry => inspectPathGuardrail(entry, place.roots, 'write')).find(found => found !== undefined && found.tier >= 3 && found.rule !== 'tier3:outside-workspace')
  if (guard !== undefined) return guarded(raw, command, guard)
  if (whole === '' || !isLiteralPath(named) || named.startsWith('~')) return person
  const temporary = inTemporaryDirectory(named)
  const root = place.roots[0]
  const inside = root !== undefined && insideRoots(place.roots, named) && !place.roots.some(entry => absolute(entry, '.') === absolute(root, named))
  if (!temporary && !inside) return person
  // A pattern can name many files.
  if (!forced && !/[*?[{]/u.test(at)) return undefined
  const local = root === undefined ? at : posix.relative(absolute(root, '.'), absolute(root, at))
  return {
    ...base, tier: 3, rule: 'tier3:recursive-or-force-delete', reason: `Removes '${path}'.`, // A folder that work was moved into holds more than what a build creates.
    ...((temporary || isRegenerable(local)) && !place.earlier.has('move') ? { everyday: true } : {}),
  }
}

function toSegment(raw: string, command: string, rating: CommandRating): ShellSegmentAssessment {
  const { tier, impactScope, rule, reason } = rating
  // The same text can mean something else next time when a part of it is computed.
  const exact = rating.oneTime === true || /[$`]/u.test(raw) ? undefined : `exact:${raw.trim()}`
  const patternKey = rating.patternKey ?? (tier >= 2 && tier < 3 ? exact : undefined)
  return {
    raw, command: rating.name ?? command, tier, impactScope, rule, reason, usesInternet: rating.usesInternet === true,
    ...patternKey === undefined ? {} : { patternKey },
    ...rating.everyday === true ? { everyday: true } : {},
  }
}

/** Names that the command before a pipe prints, as paths of the working directory. */
function printedItems(before: UnwrappedCommand | undefined): readonly string[] | undefined {
  if (before === undefined) return undefined
  const { command, args } = before
  const words = args.filter(arg => !arg.startsWith('-'))
  const folders = (paths: readonly string[]): readonly string[] => (paths.length === 0 ? ['.'] : paths).map(path => path.replace(/\/+$/u, ''))
  if (command === 'find') {
    const end = args.findIndex(arg => /^[-(!]/u.test(arg))
    const name = args[args.findIndex(arg => /^-i?name$/u.test(arg)) + 1]
    const roots = end < 0 ? args : args.slice(0, end)
    const names = args.filter(arg => /^-i?name$/u.test(arg)).length === 1 && name?.includes('/') === false ? name : '*'
    return folders(roots).map(path => `${path}/${names}`)
  }
  if (command === 'git' && /^(?:ls-files|diff|grep|status)$/u.test(words[0] ?? '')) return ['./*']
  if (/^(?:rg|grep|fd|fdfind)$/u.test(command)) return folders(words.slice(1)).map(path => `${path}/*`)
  if (command === 'echo' || command === 'printf') return words
  return undefined
}

/** Whether a program without a script runs what it reads from its input. */
function runsItsInput({ command, args }: UnwrappedCommand): boolean {
  if (!SHELL.test(command) && !INTERPRETER.test(command)) return false
  if (args.some(arg => /^-(?:[a-z]*c|e|m|p|pe|r|-eval|-print|command|file)$/iu.test(arg)) && !args.includes('-s')) return false
  return args.includes('-s') || args.every(arg => arg.startsWith('-'))
}

/** Rate what arrives at the input of a shell or an interpreter. */
function rateInput(place: Place, raw: string, unwrapped: UnwrappedCommand, upstream: readonly UnwrappedCommand[], texts: readonly string[]): readonly ShellSegmentAssessment[] {
  if (!runsItsInput(unwrapped)) return []
  if (upstream.some(({ command, args }) => DOWNLOADER.test(command) || (/^(?:base64|xxd|openssl|uudecode)$/u.test(command) && args.some(arg => /^-(?:[A-Za-z]*[dDr]|-decode)$/u.test(arg))))) {
    return [toSegment(raw, unwrapped.command, needsPerson(unwrapped.command, 'piped-remote-exec', 'remote-exec', 'Running a downloaded or encoded program', { usesInternet: true }))]
  }
  const printed = upstream.length === 1 && /^(?:echo|printf)$/u.test(upstream[0]!.command) ? [upstream[0]!.args.filter(arg => !/^-[neE]+$/u.test(arg)).join(' ')] : []
  return [...texts, ...printed].flatMap(text => SHELL.test(unwrapped.command)
    ? analyze(text, { ...place, depth: place.depth + 1 })
    : rateCode(place, raw, unwrapped.command, text))
}

function rateCode(place: Place, raw: string, command: string, code: string): readonly ShellSegmentAssessment[] {
  const rating = ratesCode(command, code)
  return [toSegment(raw, command, rating), ...rateReads(place, raw, command, rating.reads ?? [])]
}

/** Rate the secrets among the files that a command opens. */
function rateReads(place: Place, raw: string, command: string, paths: readonly string[]): readonly ShellSegmentAssessment[] {
  return paths.flatMap(path => locate(place, path).flatMap((at) => {
    const guard = inspectPathGuardrail(at ?? path, place.roots, 'read')
    return guard !== undefined && guard.tier >= 3 ? [guarded(raw, command, guard)] : []
  }))
}

/** Every argument that can name a file, also inside `--file=path`, `key=@path`, and `key=path`. */
function namedFiles(args: readonly string[]): readonly string[] {
  return args.flatMap((arg) => {
    if (/^https?:\/\//iu.test(arg)) return []
    const value = /^(?:-{1,2}[\w-]+|[\w.-]+)=@?(.+)$/su.exec(arg)?.[1] ?? /^-\w@(.+)$/su.exec(arg)?.[1]
    if (value !== undefined) return [value]
    return arg.startsWith('-') ? [] : [arg.replace(/^@/u, '')]
  }).filter(path => !/\s/u.test(path) || /[/$`]/u.test(path))
}

function rateUnknown(call: CommandCall): CommandRating {
  return needsReview(call.command, 'unknown-shell-command', 'unknown-command', `Unrecognized shell command '${call.command}' requires review before automatic execution.`)
}

/** Follow assignments and directory changes, which later parts of the command build on. A change is certain when they only run after it succeeded. */
function follow(place: Place, tokens: readonly string[], { command, args }: UnwrappedCommand, certain: boolean): void {
  const assignments = command === '' ? tokens : /^(?:export|local|declare|typeset|readonly|set)$/u.test(command) ? args : []
  for (const word of assignments) {
    const match = /^([A-Za-z_]\w*)=([\s\S]*)$/u.exec(word)
    if (match !== null) {
      const value = substitute(match[2]!, place.variables)
      if (value.length > MAX_VALUE || /[$`]/u.test(value.replace(/^\$\{?(?:HOME|TMPDIR|PWD)\}?/u, ''))) place.variables.delete(match[1]!)
      else place.variables.set(match[1]!, value)
    }
  }
  if (command === 'for' && args[1] === 'in') {
    // The body runs one time for each value, so only a single value is known.
    if (args.length === 3) place.variables.set(args[0]!, args[2]!)
    else place.variables.delete(args[0]!)
  }
  if (/^(?:cd|chdir|pushd|popd|set-location|sl|push-location|pop-location)$/u.test(command)) {
    const target = args.find(arg => (!arg.startsWith('-') || arg === '-') && !/^\/d$/iu.test(arg))
    // The value of an option such as `-ErrorAction` is no folder.
    const unclear = target === undefined || target === '-' || (place.windows && args.some(arg => /^-[A-Za-z]/u.test(arg)))
    const next = unclear ? [undefined] : locate(place, target).map(at => at === undefined || !isLiteralPath(at) || place.roots[0] === undefined
      ? undefined : at.startsWith('~') ? posix.normalize(at) : absolute(place.roots[0], at))
    const known = new Set([...next, ...certain ? [] : place.directories])
    place.directories = known.size > MAX_DIRECTORIES ? [undefined] : [...known]
  }
}

/** The part that sends a command to the reviewer because the rules do not follow all of it. */
function notUnderstood(raw: string, command: string): ShellSegmentAssessment {
  return toSegment(raw, command, needsReview(command, NOT_UNDERSTOOD, 'unknown-command', 'The rules do not fully understand this form of the command.'))
}

/** The part that sends a command to the reviewer although the rules follow all of it; one that only reads is similar to others with its program. */
function notInstant(raw: string, command: string, args: readonly string[], onlyReads: boolean): ShellSegmentAssessment {
  const program = /^(?:git|gh|docker|npm|pnpm|yarn|kubectl)$/u.test(command) ? [command, ...args.filter(arg => /^[a-z][\w-]*$/u.test(arg)).slice(0, 1)].join(' ') : command
  const { patternKey: _patternKey, ...part } = toSegment(raw, command, needsReview(command, NOT_INSTANT, 'unknown-command', 'This form of the command is not one of the few that run at once.'))
  return onlyReads && command !== '' ? { ...part, patternKey: `bash:${program}` } : part
}

/** With a key for exactly this command, because an option that no rule knows can change what the command does. */
function withOwnKey({ patternKey, ...part }: ShellSegmentAssessment, own: string | undefined): ShellSegmentAssessment {
  return patternKey === undefined || own === undefined || part.tier >= 3 ? part : { ...part, patternKey: own }
}

/** Name the folder in the key of a command that runs elsewhere, so that an answer for the project does not cover it. */
function withPlace(place: Place, { patternKey, ...part }: ShellSegmentAssessment, elsewhere: boolean): ShellSegmentAssessment {
  if (!elsewhere || patternKey === undefined || /^(?:web|ssh|remote-read):/u.test(patternKey)) return patternKey === undefined ? part : { ...part, patternKey }
  const [directory, ...others] = locate(place, '.')
  return directory === undefined || others.length > 0 || isComputed(directory) ? part : { ...part, patternKey: `${patternKey} (${directory})` }
}

/** Rate one command between two separators, with everything that it writes, removes, opens, and starts. */
function rateSegment(
  place: Place, { raw, pipedToNext, conditional }: ShellPart, upstream: readonly UnwrappedCommand[], texts: readonly string[],
): readonly ShellSegmentAssessment[] {
  if (/\$'(?:[^']*\\x[0-9a-fA-F]{2}){3,}/u.test(raw)) {
    return [toSegment(raw, 'obfuscated', needsPerson('obfuscated', 'obfuscated-shell', 'destructive-shell', 'Running text that hides its content'))]
  }
  const words = tokenizeShellSegment(raw)
  // PowerShell: `$name = value` sets a variable, and `$name = command` runs the command.
  const assignment = place.windows ? /^\$([\w:]+)\s*=(?!=)\s*([\s\S]*)$/u.exec(raw) : null
  const value = assignment !== null && /^(?:"[^"$`]*"|'[^']*'|[\d.]+|\$(?:true|false|null))$/iu.test(assignment[2]!) ? assignment[2]!.replace(/^["']|["']$/gu, '') : undefined
  if (assignment !== null) {
    if (value === undefined) place.variables.delete(powerShellVariable(assignment[1]!))
    else place.variables.set(powerShellVariable(assignment[1]!), value)
  }
  const given = assignment !== null && words.tokens[1] === '=' ? words.tokens.slice(2) : words.tokens
  const written = value === undefined
    ? given.flatMap(word => expandBraces(substitute(word, place.variables)))
    : [`${assignment![1]!.replace(/^\w+:/u, '').toUpperCase()}=${value}`]
  // A variable at the start holds the command and its first words.
  const holdsCommand = value === undefined && given[0]?.startsWith('$') === true && written[0] !== given[0]
  const tokens = holdsCommand ? [...written[0]!.split(/\s+/u), ...written.slice(1)] : written
  const unwrapped = unwrapCommandTokens(tokens)
  const { command, args } = unwrapped
  const inputs = words.inputRedirects.map(path => substitute(path, place.variables))
  const call: CommandCall = {
    raw, command, word: tokens[tokens.length - args.length - 1] ?? command, args, inputs, piped: upstream.length > 0, items: printedItems(upstream.findLast(({ command: before, args: given }) => !/^(?:sort|uniq|head|tail|grep)$/u.test(before) || (before === 'grep' && given.filter(arg => !arg.startsWith('-')).length > 1))), inside: path => isInside(place, path),
    rate: line => summarize(analyze(line, { ...place, variables: new Map(), depth: place.depth + 1 })),
  }
  const rated = unwrapped.privilegeEscalation !== undefined
    ? needsPerson(command, `privilege:${command}`, 'privilege-escalation', `Running a command with more rights ('${command}')`)
    : place.functions.has(command) ? { tier: 0, impactScope: 'read-only', rule: 'tier0:shell-function', reason: `Calls '${command}', which the command defines.` } as const
      : rateWindows(call, place.windows) ?? (command === 'git' ? rateGit(call) : rateRemote(call) ?? rateLocal(call) ?? rateUnknown(call))
  // Program text that is known gets a rating of its own, so the shell or interpreter that runs it adds nothing.
  const input = rateInput(place, raw, unwrapped, upstream, texts.concat(words.hereStrings))
  const rating: CommandRating = input.length === 0 ? rated : { ...rated, tier: 0, impactScope: 'read-only', rule: 'tier0:shell-wrapper', reason: `Starts '${command}'.` }
  const deletes = rating.deletes ?? []
  const reads = [...rating.reads ?? namedFiles(args), ...inputs]
  const writes = [...rating.writes ?? [], ...words.outputRedirects].map(path => substitute(path, place.variables))
  const own = writes.filter(path => path !== '' && !HARMLESS_TARGET.test(path))
  const located = (paths: readonly string[], rate: (path: string, at: string | undefined) => ShellSegmentAssessment | undefined) =>
    paths.flatMap(path => locate(place, path).map(at => ({ at, part: rate(path, at) })))
  const touched = [
    ...located(own, (path, at) => rateWrite(place, raw, command, path, at)),
    ...located(deletes, (path, at) => rateDelete(place, raw, command, path, at, rating.forced === true)),
  ]
  const effects = touched.flatMap(({ part }) => part ?? [])
  const local = touched.filter(({ part }) => part === undefined).map(({ at }) => at ?? '$')
  const elsewhere = !isInside(place, '.')
  const secrets = rateReads(place, raw, command, reads)
  let main = toSegment(raw, command, rating)
  if (main.tier === 0 && local.length > 0) {
    main = { ...main, tier: 1, impactScope: 'workspace', rule: 'tier1:workspace-redirect', reason: `Writes the output of '${command}' to a file.` }
  }
  if (main.tier === 1 && main.impactScope === 'workspace') {
    // When every file has a rating of its own, the command itself changes nothing more.
    main = touched.length > 0 && local.length === 0 ? { ...main, tier: 0, impactScope: 'read-only' } : { ...main, writePaths: local }
  }
  // Elsewhere, a project command works on another project.
  if (main.tier === 1 && main.impactScope === 'dev-command' && elsewhere) {
    main = { ...main, tier: 2, rule: 'tier2:other-project', reason: `Runs '${main.command}' in another folder than the working directory.`, elsewhere: true, ...isComputed(raw) ? {} : { patternKey: `exact:${raw.trim()}` } }
  }
  const prefix = tokens.slice(0, Math.max(0, tokens.length - args.length - (command === '' ? 0 : 1)))
  // `$x = "text"` in PowerShell only names a text.
  const names = value !== undefined && !/^env:/iu.test(assignment![1]!)
  const form: CommandForm = {
    command, word: call.word, args, prefix, windows: place.windows,
    redirects: [...inputs, ...words.outputRedirects], upstream: upstream.map(before => before.command),
    inside: path => isInside(place, path),
  }
  const cmdlet = cmdletOf(call.word, args, place.windows)
  const clear = names || understands(form, cmdlet)
  const unread = clear ? undefined : notUnderstood(raw, command)
  const slow = clear && !names && (main.tier < 2 || main.everyday === true) && !isInstant(form, cmdlet) ? notInstant(raw, command, args, main.tier === 0 && touched.length === 0) : undefined
  main = withPlace(place, unread === undefined ? main : withOwnKey(main, unread.patternKey), elsewhere)
  follow(place, tokens, unwrapped, conditional && !pipedToNext && upstream.length === 0)
  if (rating.usesInternet === true && (DOWNLOADER.test(command) || (command === 'git' && args.includes('clone')))) place.earlier.add('download')
  if ((rating.deletes ?? []).length > 0 && (rating.writes ?? []).length > 0) place.earlier.add('move')
  const parts = [main, ...effects, ...secrets, ...input, ...[unread, slow].flatMap(part => part === undefined ? [] : [withPlace(place, part, elsewhere)])]
  if (main.tier < 2 && reads.some(path => isComputed(expandHome(expandKnownDirectory(path)))) && rating.reads === undefined) {
    parts.push(toSegment(raw, command, { ...needsReview(command, 'computed-path', 'read-only', 'Opens a file whose name is computed.'), everyday: true }))
  }
  if (/\$'[^']*\\[xuU0-7]/u.test(raw)) parts.push(toSegment(raw, command, needsReview(command, 'escaped-text', 'unknown-command', 'Contains text written as character codes.')))
  if (unwrapped.executingVariable !== undefined) {
    parts.push(toSegment(raw, command, needsReview(command, 'program-variable', 'unknown-command', `The variable '${unwrapped.executingVariable}' makes the command run another program.`)))
  }
  if ((SHELL.test(command) || /^(?:\.|source)$/u.test(command)) && /[<$]\(|`/u.test(raw) && splitShellCommand(raw).subshells.some(line => DOWNLOADER.test(commandOf(line)))) {
    parts.push(toSegment(raw, command, needsPerson(command, 'subshell-remote-exec', 'remote-exec', 'Running a downloaded program', { usesInternet: true })))
  }
  if (rating.rule === 'tier2:script-file' && place.earlier.has('download')) {
    parts.push(toSegment(raw, command, needsPerson(command, 'downloaded-exec', 'remote-exec', 'Running a program after a download in the same command', { usesInternet: true })))
  }
  return [...parts, ...(rating.runs ?? []).flatMap(line => analyze(line, {
    ...place, variables: new Map(place.variables), depth: place.depth + 1, windows: rating.runsOn === undefined ? place.windows : rating.runsOn === 'windows',
  }))]
}

function commandOf(line: string): string {
  return unwrapCommandTokens(tokenizeShellSegment(splitShellCommand(line).segments[0]?.raw ?? '').tokens).command
}

/** Rate every part of a command line in one place. */
function analyze(text: string, place: Place): readonly ShellSegmentAssessment[] {
  if (place.depth > MAX_DEPTH) return [toSegment(text, 'nested', needsPerson('nested', 'obfuscated-shell', 'destructive-shell', 'Running a deeply nested command'))]
  const { windows } = place
  const here = { ...place }
  // A line that the reader follows completely has no comments, functions, or here-documents left.
  const plain = readPlainLine(text, windows)
  const { command, documents } = plain === undefined ? takeHereDocuments(text) : { command: plain, documents: [] }
  const joined = windows ? windowsToPosix(command) : command.replace(/\\\r?\n/gu, '')
  // A function body runs like any other command.
  const line = plain !== undefined ? joined : joined.replace(/(?:^|(?<=[\s;]))(?:function\s+)?([\w-]+)\s*\(\)\s*\{/gu, (_whole, name: string) => {
    place.functions.add(name.toLowerCase())
    return '{ '
  })
  const { segments, subshells } = splitShellCommand(line)
  const found: ShellSegmentAssessment[] = []
  let upstream: UnwrappedCommand[] = []
  let groups: { readonly id: number; readonly directories: Place['directories'] }[] = []
  // `cd a && b; c`: when `cd` fails, `c` still runs in the directory from before the chain.
  let before = here.directories
  let chained = false
  for (const segment of segments) {
    if (!chained) {
      here.directories = [...new Set([...here.directories, ...before])]
      if (here.directories.length > MAX_DIRECTORIES) here.directories = [undefined]
      before = here.directories
    }
    chained = segment.conditional || segment.pipedToNext
    // Leaving a group brings back the directory from before it.
    const left = groups.findIndex((group, index) => segment.groups[index] !== group.id)
    if (left >= 0) {
      here.directories = groups[left]!.directories
      groups = groups.slice(0, left)
    }
    for (const id of segment.groups.slice(groups.length)) groups.push({ id, directories: here.directories })
    const texts = documents.filter(document => segment.raw.includes('<<') && document.header.includes(segment.raw.slice(0, segment.raw.indexOf('<<')).trim())).map(document => document.body)
    // `cat <<EOF | sh` hands the text to the shell behind the pipe.
    const handed = upstream.length > 0 ? documents.filter(document => document.header.includes(segment.raw)).map(document => document.body) : []
    found.push(...rateSegment(here, segment, upstream, [...texts, ...handed]))
    upstream = segment.pipedToNext ? [...upstream, unwrapCommandTokens(tokenizeShellSegment(segment.raw).tokens)] : []
  }
  const inserted = documents.filter(document => document.expands).flatMap(document => splitShellCommand(`echo "${document.body.replaceAll('"', '')}"`).subshells)
  for (const nested of [...subshells, ...inserted]) found.push(...analyze(nested, { ...here, variables: new Map(here.variables), depth: place.depth + 1 }))
  return plain === undefined ? [...found, notUnderstood(text, commandOf(line))] : found
}

/** The part that decides about the whole: the highest tier, and among equals the one that fewest may allow. */
function summarize(segments: readonly ShellSegmentAssessment[]): ShellSegmentAssessment {
  const weight = (part: ShellSegmentAssessment): number => part.tier * 2 + (part.everyday === true ? 0 : 1)
  let highest = segments[0] ?? toSegment('', '', { tier: 0, impactScope: 'read-only', rule: 'tier0:shell-empty', reason: 'Empty shell command.' })
  for (const part of segments) if (weight(part) > weight(highest)) highest = part
  return highest
}

/**
 * Analyze a full shell command: all of its parts, the commands in `$(...)`, here-documents that a shell runs, and the
 * commands that `sh -c`, `find -exec`, `xargs`, and similar start.
 * @param command - command text of a POSIX shell, PowerShell, or cmd.exe.
 * @param writeRoots - directories the command may change; the first is the current one.
 * @param options - `directory` when the command starts elsewhere, `windows` when it is known to be PowerShell, and
 * `windowsHost` when a Windows computer runs it, where a backslash may separate folders.
 * @returns the rating of every part and the highest one.
 */
export function analyzeShellCommand(
  command: string, writeRoots: readonly string[], options: { readonly directory?: string | undefined; readonly windows?: boolean; readonly windowsHost?: boolean } = {},
): ShellRisk {
  const read = (windows: boolean): readonly ShellSegmentAssessment[] => analyze(command, {
    roots: writeRoots, directories: ['directory' in options ? options.directory : writeRoots[0]],
    variables: new Map(), earlier: new Set(), functions: new Set(), windows, depth: 0,
  })
  const windows = options.windows === true
  // Command-line agents hand over PowerShell text without saying so; both readings count then.
  const unsure = looksLikeWindowsCommand(command) || (options.windowsHost === true && command.includes('\\'))
  const segments = !windows && unsure ? [...read(false), ...read(true)] : read(windows)
  const { tier, impactScope, rule, reason, patternKey, protectedPath } = summarize(segments)
  return {
    tier, impactScope, rule, reason, usesInternet: segments.some(part => part.usesInternet), segments,
    ...patternKey === undefined ? {} : { patternKey }, ...protectedPath === undefined ? {} : { protectedPath },
  }
}
