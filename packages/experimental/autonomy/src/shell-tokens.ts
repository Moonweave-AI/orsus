/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion -- each pattern lists one group of programs or options on one line; each assertion reads a capture group that the matched pattern always has, or an entry whose presence the line above checks. */
/**
 * Words of a shell command: quoting them back, finding the command behind wrappers, and reading Windows forms.
 * @module @moonweaveai/orsus-experimental-autonomy/shell-tokens
 */

import { tmpdir } from 'node:os'
import { posix } from 'node:path'

/** Commands that run the rest of the line with more rights. */
const PRIVILEGE_COMMANDS: ReadonlySet<string> = new Set(['sudo', 'su', 'doas', 'pkexec', 'runas', 'gsudo'])

/** Commands and shell words that only run the command after them, with the options that take a separate value. */
const WRAPPERS: ReadonlyMap<string, ReadonlySet<string>> = new Map(Object.entries({
  'env': ['-u', '--unset', '-C', '--chdir'],
  'nice': ['-n', '--adjustment'],
  'ionice': ['-c', '-n', '-p'],
  'timeout': ['-s', '--signal', '-k', '--kill-after'],
  'gtimeout': ['-s', '--signal', '-k', '--kill-after'],
  'stdbuf': ['-i', '-o', '-e'],
  'time': ['-o', '-f'],
  'caffeinate': ['-t', '-w'],
  'exec': ['-a'],
  'command': [], 'builtin': [], 'nohup': [], 'setsid': [], 'arch': [], 'winpty': [], 'unbuffer': [],
  'then': [], 'do': [], 'else': [], 'if': [], 'elif': [], 'while': [], 'until': [], '!': [], '{': [],
}).map(([name, flags]) => [name, new Set(flags)]))

/** Variables whose value makes another program run code. */
const EXECUTING_VARIABLES = /^(?:LD_PRELOAD|LD_LIBRARY_PATH|DYLD_\w+|GIT_SSH|GIT_SSH_COMMAND|GIT_EXTERNAL_DIFF|GIT_PAGER|PAGER|GIT_EDITOR|GIT_SEQUENCE_EDITOR|EDITOR|VISUAL|BASH_ENV|ENV|NODE_OPTIONS|PYTHONSTARTUP|PERL5OPT|RUBYOPT|PROMPT_COMMAND)$/u

/** Values of such variables that run nothing of the caller's choice. */
const HARMLESS_VALUE = /^(?:|cat|true|:|less|more|vi|vim|nano|--max[-_]old[-_]space[-_]size=\d+|--no-warnings|--enable-source-maps)$/u

/** The command of one segment, without wrappers. */
export interface UnwrappedCommand {
  /** Lower-case program name without directory and `.exe`; empty when the segment runs nothing. */
  readonly command: string
  readonly args: readonly string[]
  /** Set when the segment asks for more rights. */
  readonly privilegeEscalation?: string
  /** Set when a variable in front of the command makes it run other code. */
  readonly executingVariable?: string
}

/**
 * Read the program name from the first word of a command.
 * @param token - word as written.
 * @returns the lower-case name without directory, grouping characters, and `.exe`.
 */
export function programName(token: string): string {
  const name = posix.basename(token.replaceAll('\\', '/')).toLowerCase().replace(/^[({@&]+(?=.)/u, '')
  return name.replace(/\.(?:exe|cmd|bat)$/u, '')
}

/**
 * Find the command behind assignments and wrappers.
 * @param tokens - words of one segment.
 * @returns the command, its arguments, and what the prefix adds.
 */
export function unwrapCommandTokens(tokens: readonly string[]): UnwrappedCommand {
  let executingVariable: string | undefined
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index]!
    const assignment = /^([A-Za-z_]\w*)=([\s\S]*)$/u.exec(token)
    if (assignment !== null) {
      if (EXECUTING_VARIABLES.test(assignment[1]!) && !HARMLESS_VALUE.test(assignment[2]!)) executingVariable ??= assignment[1]!
      index += 1
      continue
    }
    const name = programName(token)
    const rest = tokens.slice(index + 1)
    const found = { command: name, args: rest, ...executingVariable === undefined ? {} : { executingVariable } }
    if (PRIVILEGE_COMMANDS.has(name)) return { ...found, privilegeEscalation: name }
    const valued = WRAPPERS.get(name)
    // `command -v node` and `exec` without a program only look something up.
    if (valued === undefined || (name === 'command' && /^-[vV]$/u.test(rest[0] ?? ''))) return found
    if (name === 'env' && rest.length === 0) return found
    index += 1
    while (tokens[index]?.startsWith('-') === true) {
      const flag = tokens[index]!
      // `env -S "sudo x"` hands over a whole command line in one word.
      if (name === 'env' && /^(?:-S|--split-string)/u.test(flag)) return { ...found, command: 'eval', args: tokens.slice(index) }
      index += valued.has(flag) ? 2 : 1
    }
    if (name === 'timeout' || name === 'gtimeout') index += 1
  }
  return { command: '', args: [], ...executingVariable === undefined ? {} : { executingVariable } }
}

/**
 * Write words as a command again.
 * @param tokens - words of a command.
 * @returns text that splits into the same words.
 */
export function quoteTokens(tokens: readonly string[]): string {
  return tokens.map(token => /^[\w./:@%+=,~{}-]+$/u.test(token) ? token : `'${token.replaceAll('\'', '\'\\\'\'')}'`).join(' ')
}

/**
 * Positional words of a command.
 * @param args - arguments.
 * @param valued - options that take a separate value.
 * @returns the arguments that are neither options nor option values.
 */
export function positionals(args: readonly string[], valued: ReadonlySet<string> = new Set()): string[] {
  const found: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (arg === '--') return [...found, ...args.slice(index + 1)]
    if (arg.startsWith('-') && arg !== '-') {
      if (valued.has(arg)) index += 1
    } else {
      found.push(arg)
    }
  }
  return found
}

/**
 * Values of one option, written as `-o value`, `-ovalue`, `--option value`, or `--option=value`.
 * @param args - arguments.
 * @param names - spellings of the option.
 * @returns the values in order.
 */
export function optionValues(args: readonly string[], names: readonly string[]): string[] {
  const found: string[] = []
  for (const [index, arg] of args.entries()) {
    for (const name of names) {
      if (arg === name) {
        const value = args[index + 1]
        if (value !== undefined) found.push(value)
      } else if (name.startsWith('--') ? arg.startsWith(`${name}=`) : /^-\w$/u.test(name) && arg.startsWith(name)) {
        found.push(arg.slice(name.length).replace(/^=/u, ''))
      }
    }
  }
  return found
}

const WORKING_DIRECTORY = /^(?:\$PWD|\$\{PWD\}|\$\(pwd\)|`pwd`|%CD%)(?=$|[/\\])/iu
const TEMPORARY_VARIABLE = /^(?:\$\{?(?:TMPDIR|TMP|TEMP|RUNNER_TEMP)(?::-[^}]*)?\}?|\$env:(?:TEMP|TMP)|%(?:TEMP|TMP)%)(?=$|[/\\])/iu

/**
 * Replace a variable that names the working directory or the directory for temporary files.
 * @param path - path as written.
 * @returns the path with the known directory in place of the variable.
 */
export function expandKnownDirectory(path: string): string {
  return path.replace(WORKING_DIRECTORY, '.').replace(TEMPORARY_VARIABLE, tmpdir().replaceAll('\\', '/').replace(/\/$/u, ''))
}

/**
 * Whether a command is written for PowerShell or cmd.exe, where a backslash separates folders.
 * @param command - command text.
 * @returns true when the text has a cmdlet, a Windows variable, or a drive path.
 */
export function looksLikeWindowsCommand(command: string): boolean {
  // `Get-Content` is a cmdlet; `docker-compose` is an ordinary program.
  return /(?:^|[\s;|({&])[A-Z][a-z]+-[A-Z][A-Za-z]+\b/u.test(command)
    || /(?:^|[\s;|({&])(?:irm|iwr|iex|del|erase|rd|reg|schtasks|sc)\s|\$env:|\$PROFILE\b|%[a-z_]\w{2,}%|(?:^|[\s"'=(@])[a-z]:\\/iu.test(command)
}

/**
 * Rewrite a PowerShell or cmd.exe command so that the POSIX splitter reads it correctly.
 * @param command - command text.
 * @returns text with `/` as the folder separator and without backtick or caret escapes.
 */
export function windowsToPosix(command: string): string {
  return command.replace(/`\r?\n/gu, ' ').replace(/[`^](?=\S)/gu, '').replaceAll('\\', '/')
}

/** Text that a command reads from the lines below it. */
export interface HereDocument {
  /** The line that starts it. */
  readonly header: string
  readonly body: string
  /** Whether the shell runs `$(...)` in the text. */
  readonly expands: boolean
}

/**
 * Take the texts of here-documents out of a command, because they are data and not commands of this shell.
 * @param command - command text.
 * @returns the command without the texts, and the texts.
 */
export function takeHereDocuments(command: string): { readonly command: string; readonly documents: readonly HereDocument[] } {
  if (!command.includes('<<')) return { command, documents: [] }
  const documents: HereDocument[] = []
  const kept: string[] = []
  const lines = command.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const header = lines[index]!
    kept.push(header)
    for (const match of header.matchAll(/(?<!<)<<(-?)\s*(?:'([^']+)'|"([^"]+)"|\\?([A-Za-z_]\w*))/gu)) {
      const word = match[2] ?? match[3] ?? match[4]!
      const end = lines.findIndex((line, at) => at > index && (match[1] === '-' ? line.replace(/^\t+/u, '') : line) === word)
      // Without an end line this is not a here-document, so its text stays part of the command.
      if (end < 0) continue
      documents.push({ header, body: lines.slice(index + 1, end).join('\n'), expands: match[4] !== undefined && !match[0].includes('\\') })
      index = end
    }
  }
  return { command: kept.join('\n'), documents }
}
