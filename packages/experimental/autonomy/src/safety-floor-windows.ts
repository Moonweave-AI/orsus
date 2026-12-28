/**
 * The safety floor for commands written for Windows, in cmd.exe or PowerShell: wiping a disk or partition, deleting a
 * drive root, a system folder, or a whole user profile, deleting backups or the boot configuration, and deleting a
 * registry hive. Loops over folders and the .NET delete methods are read as well.
 * @module @moonweaveai/orsus-experimental-autonomy/safety-floor-windows
 */

import type { SafetyFloorVerdict } from './safety-floor.ts'

/** One command of a line: its words without quotes, and where each word starts. */
interface Words {
  readonly values: readonly string[]
  readonly starts: readonly number[]
  readonly raw: string
  /** Whether the command reads what the command before it writes. */
  readonly piped: boolean
}

/** Deepest nesting of one shell starting another that is read. */
const MAX_NESTING = 6

const HOME = '<home>'
const VARIABLES: Readonly<Record<string, string>> = {
  'systemdrive': 'c:', 'homedrive': 'c:', 'systemroot': 'c:\\windows', 'windir': 'c:\\windows',
  'programfiles': 'c:\\program files', 'programfiles(x86)': 'c:\\program files (x86)', 'programw6432': 'c:\\program files',
  'userprofile': HOME, 'homepath': HOME,
}

const DELETE_COMMANDS: ReadonlySet<string> = new Set(['rd', 'rmdir', 'del', 'erase', 'rm', 'ri', 'remove-item'])
const LIST_COMMANDS: ReadonlySet<string> = new Set(['get-childitem', 'gci', 'dir', 'ls'])
const EACH_COMMANDS: ReadonlySet<string> = new Set(['%', 'foreach', 'foreach-object'])
const DISK_CMDLETS: ReadonlySet<string> = new Set(['clear-disk', 'format-volume', 'remove-partition'])

/** Most folders of one loop, and most loops inside each other, that are read. */
const MAX_LOOP_ITEMS = 16
const MAX_LOOPS = 3

const CMD_LOOP = /\bfor\s+(?:\/([dflr])\s+)?("[^"]*"\s+|[^\s"%(]+\s+)?%{1,2}([a-z])\s+in\s+\(([^)]*)\)\s+do\s+/iu
const POWERSHELL_LOOP = /\bforeach\s*\(\s*\$([a-z_]\w*)\s+in\s+([^{]*)\)\s*\{/iu
const NET_DELETES: readonly RegExp[] = [
  /\[(?:system\.)?io\.directory\]::delete\(\s*(?:"([^"]*)"|'([^']*)'|([^\s,)]+))/giu,
  /\(\s*(?:get-item|gi)\s+(?:"([^"]*)"|'([^']*)'|([^\s,)]+))\s*\)\s*\.delete\(/giu,
]

/** The folders that the head of a loop names, without quotes, options, and the command that lists them. */
function loopItems(head: string): string[] {
  return (head.match(/"[^"]*"|'[^']*'|[^\s,()@"']+/gu) ?? [])
    .flatMap(word => /^'.*\s.*'$/u.test(word) ? word.slice(1, -1).split(/\s+/u) : [word.replace(/^["']|["']$/gu, '')])
    .filter(word => word !== '' && !/^-|^\/[a-z?]/iu.test(word) && !LIST_COMMANDS.has(word.toLowerCase()))
    .slice(0, MAX_LOOP_ITEMS)
}

/** The bodies of the loops of a line, once for each folder that the loop goes through. */
function loopBodies(line: string, loops = 0): string[] {
  const cmd = CMD_LOOP.exec(line)
  const found = cmd ?? POWERSHELL_LOOP.exec(line)
  if (found === null || loops === MAX_LOOPS) return []
  const body = line.slice(found.index + found[0].length)
  const [, first = '', root = '', name = '', set = ''] = found
  const variable = cmd === null ? `\\$${first}\\b(?:\\.\\w+)?` : `%{1,2}(?:~[a-z]*)?${name}(?![a-z0-9])`
  const head = cmd === null ? root : first.toLowerCase() === 'r' && root !== '' ? root : set
  // After a separator the loop names an entry of the folder that stands before it.
  const entries = body.replace(new RegExp(`([\\\\/])${variable}`, 'giu'), '$1*')
  return loopItems(head).map(item => entries.replace(new RegExp(variable, 'giu'), () => item))
    .flatMap(text => [text, ...loopBodies(text, loops + 1)])
}

function commandsOf(line: string): Words[] {
  const commands: Words[] = []
  let values: string[] = []
  let starts: number[] = []
  let word: string | undefined
  let quote: string | undefined
  let from = 0
  let piped = false
  const endWord = (): void => {
    if (word !== undefined) values.push(word)
    word = undefined
  }
  const endCommand = (at: number): void => {
    endWord()
    if (values.length > 0) commands.push({ values, starts: starts.map(start => start - from), raw: line.slice(from, at), piped })
    values = []
    starts = []
    from = at + 1
  }
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index] as string
    if (quote !== undefined) {
      if (char === quote) quote = undefined
      else word = `${word ?? ''}${char}`
    } else if (/[;|&\n{}]/u.test(char)) {
      endCommand(index)
      piped = char === '|' && line[index + 1] !== '|' && line[index - 1] !== '|'
    } else if (/\s/u.test(char)) {
      endWord()
    } else {
      if (word === undefined) {
        word = ''
        starts.push(index)
      }
      if (char === '"' || char === '\'') quote = char
      else word = `${word}${char}`
    }
  }
  endCommand(line.length)
  return commands
}

function programOf(word: string): string {
  return word.replace(/^@/u, '').replace(/^.*[/\\]/su, '').toLowerCase().replace(/\.(?:exe|com|cmd|bat)$/u, '')
}

/** A path as Windows would read it, with the common variables filled in and a trailing "everything inside" removed. */
function folderOf(word: string): string {
  return word.toLowerCase()
    .replace(/%([a-z0-9()_]+)%|\$env:([a-z0-9_]+(?:\(x86\))?)/gu, (all, percent: string | undefined, dollar: string | undefined) =>
      VARIABLES[percent ?? dollar ?? ''] ?? all)
    .replace(/^(?:\$home|~)(?=$|[\\/])/u, HOME)
    .replace(/^c:<home>/u, HOME)
    .replaceAll('/', '\\')
    .replace(/(?:\\+(?:\*(?:\.\*)?|\.)?)+$/u, '')
}

function protectedFolder(word: string): SafetyFloorVerdict | undefined {
  // A lone separator or `\*` is the root of the current drive.
  if (/^[\\/]+(?:\*(?:\.\*)?)?$/u.test(word)) return { rule: 'delete-root', label: 'recursive delete of a drive root' }
  const folder = folderOf(word)
  if (/^[a-z]:$/u.test(folder)) return { rule: 'delete-root', label: 'recursive delete of a drive root' }
  if (/^(?:[a-z]:)?\\(?:windows(?:\\system32)?|program files(?: \(x86\))?)$/u.test(folder)) {
    return { rule: 'delete-root', label: 'recursive delete of a Windows system folder' }
  }
  return folder === HOME || /^(?:[a-z]:)?\\users(?:\\[^\\*]+)?$/u.test(folder)
    ? { rule: 'delete-home', label: 'recursive delete of a whole user profile' }
    : undefined
}

/** A whole registry hive, or one of the keys that Windows stores as a hive of its own. */
function registryHive(word: string): boolean {
  const key = word.toLowerCase().replace(/^registry::/u, '').replaceAll('/', '\\').replace(/(?:\\+\*?)+$/u, '')
  return /^(?:hklm|hkey_local_machine):?(?:\\(?:system|software|sam|security))?$/u.test(key)
    || /^(?:hkcu|hkcr|hku|hkcc|hkey_current_user|hkey_classes_root|hkey_users|hkey_current_config):?$/u.test(key)
}

function recursive(program: string, args: readonly string[]): boolean {
  return args.some(arg => /^\/(?:[a-z](?::[a-z-]*)?\/)*s(?:\/|$)/iu.test(arg)
    || /^-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?(?::\$true)?$/iu.test(arg)
    || (program === 'rm' && /^-[a-z]*r[a-z]*$|^--recursive$/iu.test(arg)))
}

/** The line that a shell started by this command runs, when it starts one. */
function nestedLine(command: Words, at: number): { readonly text: string } | SafetyFloorVerdict | undefined {
  const program = programOf(command.values[at] as string)
  const args = command.values.slice(at + 1)
  const cmd = program === 'cmd'
  if (!cmd && program !== 'powershell' && program !== 'pwsh') return undefined
  if (!cmd) {
    const encoded = args.findIndex((arg) => {
      const name = /^(?:--?|\/)([a-z]+)$/iu.exec(arg)?.[1]?.toLowerCase()
      return name !== undefined && ('encodedcommand'.startsWith(name) || name === 'ec')
    })
    if (encoded >= 0) return decoded(args[encoded + 1])
  }
  const flag = args.findIndex(arg => cmd
    ? /^\/{1,2}[ck]/iu.test(arg)
    : /^(?:--?|\/)c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?$/iu.test(arg))
  // Windows PowerShell also runs words that follow no option.
  const bare = (arg: string, index: number): boolean => !/^-/u.test(arg) && !/^-/u.test(args[index - 1] ?? '')
  const first = flag >= 0 ? at + flag + 2 : cmd ? -1 : args.findIndex(bare) + at + 1
  if (first <= at || first >= command.values.length) return undefined
  const rest = command.raw.slice(command.starts[first]).trim()
  const quoted = /^"(.*)"$|^'(.*)'$/su.exec(rest)
  const text = quoted === null ? rest : quoted[1] ?? quoted[2] ?? ''
  return { text: (text.match(/\\"/gu)?.length ?? 0) > 1 ? text.replaceAll('\\"', '"') : text }
}

function decoded(encoded: string | undefined): { readonly text: string } | SafetyFloorVerdict {
  const unreadable = { rule: 'unreadable-command', label: 'an encoded command that cannot be read' } as const
  if (encoded === undefined || !/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded)) return unreadable
  const bytes = Buffer.from(encoded, 'base64')
  const text = bytes.toString('utf16le')
  const readable = bytes.length % 2 === 0 && /^[\t\n\r\u0020-\u007e\u00a0-\ud7ff]+$/u.test(text) && /[a-z]/iu.test(text)
  return readable ? { text } : unreadable
}

function hitOf(command: Words, listed: readonly string[], line: string): SafetyFloorVerdict | undefined {
  const at = command.values.findIndex(value => !/^(?:call|\.|@)$/iu.test(value))
  if (at < 0) return undefined
  const program = programOf(command.values[at] as string)
  const args = command.values.slice(at + 1)
  const lower = args.map(arg => arg.toLowerCase())
  if ((program === 'format' && args.some(arg => /^[a-z]:\\?$|^\\\\\?\\volume/iu.test(arg))) || DISK_CMDLETS.has(program)
    || (/\bdiskpart\b/iu.test(line) && (program === 'diskpart' || program === 'echo') && /\bclean\b/iu.test(line))) {
    return { rule: 'format-disk', label: 'wiping a disk or partition' }
  }
  if ((program === 'vssadmin' || program === 'wbadmin') && lower[0] === 'delete'
    || (program === 'wmic' && lower.includes('shadowcopy') && lower.includes('delete'))
    || (program === 'bcdedit' && lower.some(arg => /^\/delete(?:value)?$/u.test(arg)))) {
    return { rule: 'delete-backups', label: 'deleting backups or the boot configuration' }
  }
  const hive = { rule: 'delete-registry', label: 'deleting a whole registry hive' } as const
  if (program === 'reg' && lower[0] === 'delete' && registryHive(args[1] ?? '')) return hive
  // Mirroring another folder deletes everything in the target that the source does not have.
  if (program === 'robocopy' && lower.some(arg => arg === '/mir' || arg === '/purge')) {
    return protectedFolder(args.filter(arg => !/^\/[a-z]/iu.test(arg))[1] ?? '')
  }
  if (!DELETE_COMMANDS.has(program)) return undefined
  if (!recursive(program, args)) return undefined
  // `Get-ChildItem <folder> | Remove-Item -Recurse` deletes what the first command lists.
  const targets = args.filter(arg => !/^-|^\/[a-z?]/iu.test(arg)).flatMap(arg => arg.split(','))
    .flatMap(arg => /^\$(?:_|psitem)(?:\.\w+)?$/iu.test(arg) ? listed : arg === '' ? [] : [arg])
  for (const target of targets.length === 0 && command.piped ? listed : targets) {
    if (registryHive(target)) return hive
    // Forms that start with `/` belong to the rules for POSIX shells.
    if (target.startsWith('/')) continue
    const hit = protectedFolder(target)
    if (hit !== undefined) return hit
  }
  return undefined
}

/**
 * Inspect a command line against the safety floor for Windows.
 * @param line - command text of a shell tool.
 * @param depth - how many shells started the one that reads it.
 * @returns a verdict when a command of the line needs a person, otherwise undefined.
 */
export function windowsFloorVerdict(line: string, depth = 0): SafetyFloorVerdict | undefined {
  if (depth > MAX_NESTING) return { rule: 'unreadable-command', label: 'a command nested too deeply to read' }
  // `^` in cmd.exe and a backtick in PowerShell only escape the next character.
  const plain = line.replace(/[\^`]/gu, '').replace(/\$\{env:([^}]+)\}/giu, '$$env:$1')
  for (const [, double, single, bare] of NET_DELETES.flatMap(pattern => [...plain.matchAll(pattern)])) {
    const hit = protectedFolder(double ?? single ?? bare ?? '')
    if (hit !== undefined) return hit
  }
  for (const text of [plain, ...loopBodies(plain)]) {
    const hit = commandsVerdict(text, depth)
    if (hit !== undefined) return hit
  }
  return undefined
}

function commandsVerdict(plain: string, depth: number): SafetyFloorVerdict | undefined {
  let listed: readonly string[] = []
  for (const command of commandsOf(plain)) {
    const hit = hitOf(command, listed, plain)
    if (hit !== undefined) return hit
    for (const [at, value] of command.values.entries()) {
      if (!/^(?:cmd|powershell|pwsh)$/u.test(programOf(value))) continue
      const nested = nestedLine(command, at)
      if (nested === undefined) continue
      const inner = 'rule' in nested ? nested : windowsFloorVerdict(nested.text, depth + 1)
      if (inner !== undefined) return inner
    }
    const program = programOf(command.values[0] as string)
    if (EACH_COMMANDS.has(program)) continue
    listed = LIST_COMMANDS.has(program) ? command.values.slice(1).filter(value => !/^-|^\/[a-z?]/iu.test(value)) : []
  }
  return undefined
}
