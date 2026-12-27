/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion -- each pattern lists one group of programs or options on one line; each assertion reads a capture group that the matched pattern always has, or an entry whose presence the line above checks. */
/**
 * Ratings for PowerShell and cmd.exe commands.
 * @module @moonweaveai/orsus-experimental-autonomy/shell-windows
 */

import { classifyUrl } from './path-guard.ts'
import { changes, createsSettings, develops, everyday, needsPerson, needsReview, ratesCode, reads, type CommandCall, type CommandRating } from './shell-rating.ts'
import { quoteTokens } from './shell-tokens.ts'

/** Short names that PowerShell and cmd.exe have for a cmdlet and that no POSIX shell uses. */
const ALIASES: Readonly<Record<string, string>> = {
  del: 'remove-item', erase: 'remove-item', rd: 'remove-item', ri: 'remove-item', irm: 'invoke-restmethod', iwr: 'invoke-webrequest', iex: 'invoke-expression',
  gc: 'get-content', gci: 'get-childitem', gi: 'get-item', ni: 'new-item', md: 'new-item', sc: 'set-content', ac: 'add-content', clc: 'clear-content', copy: 'copy-item', cpi: 'copy-item',
  xcopy: 'copy-item', robocopy: 'copy-item', move: 'move-item', mi: 'move-item', ren: 'rename-item', rni: 'rename-item', saps: 'start-process', spps: 'stop-process', taskkill: 'stop-process',
  sl: 'set-location', chdir: 'set-location', sls: 'select-string', findstr: 'select-string', iwmi: 'invoke-wmimethod', icm: 'invoke-command', nsn: 'new-pssession',
}

/** Names that both a POSIX shell and PowerShell know; only PowerShell options tell them apart. */
const SHARED_ALIASES: Readonly<Record<string, string>> = {
  rm: 'remove-item', rmdir: 'remove-item', cp: 'copy-item', mv: 'move-item', cat: 'get-content', type: 'get-content', curl: 'invoke-webrequest', wget: 'invoke-webrequest', start: 'start-process',
  kill: 'stop-process', ls: 'get-childitem', dir: 'get-childitem', echo: 'write-output', mkdir: 'new-item', tee: 'tee-object', sort: 'sort-object',
}

const READING_CMDLET = /^(?:get-(?!credential|clipboard|secret|storedcredential)\w+|select-\w+|measure-\w+|where-object|where|sort-object|group-object|compare-object|format-(?:table|list|wide|custom|hex)|ft|fl|out-(?:string|host|null|default)|test-(?:path|connection|netconnection)|resolve-path|split-path|join-path|write-(?:output|host|verbose|warning|error|information|debug|progress)|convertto-\w+|convertfrom-(?!securestring)\w+|set-location|push-location|pop-location|start-sleep|show-\w+|find-\w+|ver|cls|tasklist|systeminfo|ipconfig|hostname|import-(?:csv|clixml))$/u
const SYSTEM_COMMAND = /^(?:schtasks|sc\.exe|bcdedit|diskpart|format|format-volume|format-disk|clear-disk|remove-partition|initialize-disk|vssadmin|wbadmin|cipher|takeown|icacls|cacls|netsh|rundll32|mshta|regsvr32|bitsadmin|cmstp|installutil|msiexec|wevtutil|clear-eventlog|fsutil|reagentc|secedit|gpupdate|setx|assoc|ftype|net1?|set-executionpolicy|new-service|set-service|stop-service|start-service|restart-service|remove-service|restart-computer|stop-computer|register-scheduledtask|unregister-scheduledtask|new-scheduledtask\w*|set-scheduledtask|enable-\w+|disable-\w+|set-mppreference|add-mppreference|new-localuser|set-localuser|add-localgroupmember|new-netfirewallrule|set-netfirewall\w+|set-acl|set-itemproperty|new-itemproperty|remove-itemproperty|sp|rp|add-type|invoke-wmimethod|invoke-cimmethod|new-psdrive|set-date|enter-pssession|new-pssession|invoke-command)$/u

/** Options of the common cmdlets that take no value. */
const SWITCHES = /^-(?:r|recurse|rec\w*|f|fo|for\w*|q|quiet|append|noclobber|passthru|confirm|whatif|raw|nonewline|usebasicparsing|useb|wait|nonewwindow|hidden|verbose|asjob|leaf|parent|container|update|asbytestream|notypeinformation|resolve|compress|wrap|autosize|descending|directory|file|unique|line|word|character|sum|average|maximum|minimum|simplematch|casesensitive|list|allmatches|notmatch)$/iu
/** Options of the common cmdlets that take one value. */
const VALUED = /^-(?:path|literalpath|filepath|destination|destinationpath|name|newname|itemtype|type|value|encoding|filter|include|exclude|depth|first|last|skip|index|property|expandproperty|pattern|context|totalcount|head|tail|delimiter|id|processname|module|erroraction|ea|pathtype|childpath|algorithm|format|uformat|seconds|s|milliseconds|separator|foregroundcolor|backgroundcolor|object|width|compressionlevel|outfile|uri|timeoutsec|localport)$/iu

/**
 * Whether an argument is an option of the common cmdlets whose number of values is known.
 * @param arg - argument that starts with `-`.
 * @returns true for a full name; a shortened name or `-Name:value` can mean another option.
 */
export function isKnownOption(arg: string): boolean {
  return VALUED.test(arg) || (SWITCHES.test(arg) && !/^-(?:f|for\w+|rec\w+)$/iu.test(arg)) || /^-(?:force|recurse)$/iu.test(arg)
}

interface CmdletWords {
  readonly plain: readonly string[]
  readonly named: ReadonlyMap<string, string>
  readonly switches: ReadonlySet<string>
}

function readCmdlet(args: readonly string[]): CmdletWords {
  const plain: string[] = []
  const named = new Map<string, string>()
  const switches = new Set<string>()
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (/^\/[A-Za-z?]{1,2}(?::\S*)?$/u.test(arg) || SWITCHES.test(arg)) {
      switches.add(arg.replace(/^[-/]/u, '').toLowerCase())
    } else if (/^-[A-Za-z]/u.test(arg)) {
      const [name, joined] = arg.slice(1).split(/:(.*)/su) as [string, string | undefined]
      named.set(name.toLowerCase(), joined ?? args[index + 1] ?? '')
      if (joined === undefined) index += 1
    } else {
      plain.push(...arg.split(',').filter(part => part !== ''))
    }
  }
  return { plain, named, switches }
}

/** Value of an option that PowerShell also accepts shortened. */
function valueOf(words: CmdletWords, name: string, shortest = 2): string | undefined {
  for (const [given, value] of words.named) if (given.length >= shortest && name.startsWith(given)) return value
  return undefined
}

function rateRequest(command: string, words: CmdletWords): CommandRating {
  const address = valueOf(words, 'uri') ?? words.plain[0]
  const { kind, host } = address === undefined ? { kind: 'invalid' as const, host: undefined } : classifyUrl(/^https?:/iu.test(address) ? address : `http://${address}`)
  const output = valueOf(words, 'outfile', 4)
  const sent = valueOf(words, 'infile', 3)
  const method = valueOf(words, 'method')?.toUpperCase()
  const files = { writes: output === undefined ? [] : [output], reads: sent === undefined ? [] : [sent] }
  if (kind === 'local') return develops(command, files)
  if (host === '169.254.169.254') return needsPerson(command, 'metadata-address', 'credentials', 'Reading an address that holds sign-in data of this computer', { usesInternet: true })
  if (sent !== undefined || /get-content|\[io\.file\]/iu.test(valueOf(words, 'body') ?? '')) {
    return needsPerson(command, 'upload', 'external-send', `Sending files to ${host ?? 'another computer'}`, { ...files, usesInternet: true, ...host === undefined ? {} : { patternKey: `send:${host}` } })
  }
  const sends = (method !== undefined && method !== 'GET') || valueOf(words, 'body') !== undefined || valueOf(words, 'headers', 1) !== undefined || valueOf(words, 'credential', 4) !== undefined
  const extra = { ...files, usesInternet: true, ...host === undefined ? {} : { patternKey: `${sends ? 'send' : 'web'}:${host}` } }
  return sends || kind !== 'public'
    ? needsReview(command, `network-cli:${command}`, 'network-write', `Network command '${command}' requires review.`, extra)
    : everyday(command, `network-cli:${command}`, 'network-write', `Reads from ${host!} ('${command}').`, extra)
}

/** Whether an argument is an option of `powershell`, which accepts every beginning of a name and also `/` in front of it. */
function isStartOf(arg: string, name: string): boolean {
  return /^(?:--?|\/{1,2})[a-z]+$/iu.test(arg) && name.startsWith(arg.replace(/^[-/]+/u, '').toLowerCase())
}

function rateNestedShell(call: CommandCall): CommandRating | undefined {
  const cmd = call.command === 'cmd'
  const at = call.args.findIndex(arg => cmd ? /^\/{1,2}[ck]$/iu.test(arg) : isStartOf(arg, 'command'))
  if (!cmd && call.args.some(arg => isStartOf(arg, 'encodedcommand') || /^[-/]ec$/iu.test(arg))) return needsPerson(call.command, 'obfuscated-shell', 'destructive-shell', 'Running an encoded command')
  // Windows PowerShell also runs words that follow no option.
  const start = at >= 0 ? at + 1 : cmd || /^-|\.ps1$/iu.test(call.args[0] ?? '-') ? -1 : 0
  if (start >= 0) {
    const text = call.args.slice(start).join(' ')
    const shell = { reads: [], runs: [text], runsOn: 'windows' } as const
    // A single quote is an ordinary character for cmd.exe.
    return cmd && text.includes('\'') ? needsReview('cmd', 'cmd-quotes', 'unknown-command', 'Runs a command with single quotes in cmd.exe.', shell) : { ...reads(call.command), rule: 'tier0:shell-wrapper', ...shell }
  }
  if (cmd) return undefined
  const script = call.args.find(arg => /\.ps1$/iu.test(arg))
  if (script === undefined) return undefined
  const review = call.inside(script) ? everyday : needsReview
  return review(call.command, 'script-file', 'unknown-command', `Runs the script '${script}'.`, { patternKey: `bash:${call.command} ${script}` })
}

/** Rate `wsl`, whose own options come before the command that Linux runs. */
function rateLinux({ args }: CommandCall): CommandRating {
  let index = 0
  while (args[index]?.startsWith('-') === true && args[index] !== '--') {
    const option = args[index]!
    if (/^(?:-u|--user)$/u.test(option) && args[index + 1] === 'root') return needsPerson('wsl', 'privilege:wsl', 'privilege-escalation', 'Running a Linux command as root')
    if (/^--(?:unregister|import|install|update|shutdown|terminate|set-\w+|mount|unmount|manage)/u.test(option)) return needsPerson('wsl', 'system-change', 'privilege-escalation', 'Changing the Linux systems of this computer')
    if (/^(?:-e|--exec)$/u.test(option)) { index += 1; break }
    index += /^(?:-[du]|--(?:distribution|user|cd))$/u.test(option) ? 2 : 1
  }
  const line = args.slice(args[index] === '--' ? index + 1 : index)
  return { ...reads('wsl'), reads: [], ...line.length === 0 ? {} : { runs: [quoteTokens(line)], runsOn: 'posix' } }
}

/**
 * Name of the cmdlet that a word stands for.
 * @param word - program as written.
 * @param args - its arguments.
 * @param windows - whether PowerShell or cmd.exe runs the line, so that shared names mean the cmdlet.
 * @returns the full name in lower case, or the name of the program itself.
 */
export function cmdletOf(word: string, args: readonly string[], windows: boolean): string {
  const name = word.replace(/^.*[/\\]/su, '').toLowerCase()
  // `curl.exe` and options such as `-fsSL` belong to the program and not to the cmdlet.
  if (/^(?:curl|wget)(?:\.exe)?$/u.test(name) && (name.endsWith('.exe') || args.some(arg => /^--\w|^-(?:[sSLfkIvGq]+|[sSLfk]*[XHoduTFOK])$/u.test(arg)))) return name.replace(/\.exe$/u, '')
  const command = name.replace(/\.(?:exe|cmd|bat)$/u, '')
  return ALIASES[command] ?? (windows ? SHARED_ALIASES[command] ?? command : command)
}

/**
 * Rate a PowerShell or cmd.exe command.
 * @param call - the command, with `/` as the folder separator.
 * @param windows - whether the whole line is written for Windows, so that shared names mean the cmdlet.
 * @returns its rating, or undefined for a command that is not one of Windows.
 */
export function rateWindows(call: CommandCall, windows: boolean): CommandRating | undefined {
  if (/^(?:pwsh|powershell|cmd)$/u.test(call.command)) return rateNestedShell(call)
  const command = cmdletOf(call.word, call.args, windows)
  if (/^(?:curl|wget)$/u.test(command)) return undefined
  if (command === 'set-content' && /^(?:query|config|create|delete|start|stop|failure|sdset|qc)$/iu.test(call.args[0] ?? '')) {
    return /^(?:query|qc)$/iu.test(call.args[0]!) ? reads('sc') : needsPerson('sc', 'system-change', 'privilege-escalation', 'Changing a system service')
  }
  // `sls` is also the name of a deployment tool.
  if (command === 'select-string' && call.command === 'sls' && !windows) return undefined
  const words = readCmdlet(call.args)
  const [first, second] = words.plain
  const path = valueOf(words, 'path') ?? valueOf(words, 'literalpath') ?? valueOf(words, 'filepath') ?? first
  const target = valueOf(words, 'destination', 3) ?? valueOf(words, 'destinationpath', 3) ?? (valueOf(words, 'path') === undefined ? second : first)
  const name = call.command
  switch (command) {
    case 'invoke-restmethod': case 'invoke-webrequest': return rateRequest(name, words)
    case 'invoke-expression': return needsPerson(name, 'shell-eval', 'destructive-shell', 'Running text as a command')
    case 'remove-item': {
      const deep = [...words.switches].some(flag => /^(?:r|rec|f|fo|s|q)/u.test(flag))
      const named = valueOf(words, 'path') ?? valueOf(words, 'literalpath')
      const paths = [...named === undefined ? [] : named.split(','), ...words.plain]
      if (paths.some(item => /^(?:HK\w+|Registry):/iu.test(item))) return needsPerson(name, 'system-change', 'privilege-escalation', 'Changing the Windows registry')
      return { ...changes(name, [], { deletes: paths.length === 0 ? ['$_'] : paths, forced: deep, reads: [] }), rule: 'tier1:workspace-file-remove' }
    }
    case 'set-content': case 'add-content': case 'out-file': case 'tee-object': case 'clear-content': case 'new-item': case 'export-csv': case 'export-clixml':
      return changes(name, [path ?? '$path', ...valueOf(words, 'name') === undefined ? [] : [`${path ?? '.'}/${valueOf(words, 'name')!}`]], { reads: [] })
    case 'copy-item':
      if (path !== undefined && target !== undefined && createsSettings(path, target) && call.inside(target)) {
        return needsReview(name, 'env-from-example', 'config-mutation', 'Creates a settings file from its example.', { reads: [] })
      }
      return changes(name, [target ?? '.'], { reads: path === undefined ? [] : [path] })
    case 'move-item': case 'rename-item': {
      return changes(name, [target ?? '.'], { reads: [], deletes: [path ?? '$_'] })
    }
    case 'expand-archive': case 'compress-archive': return changes(name, [target ?? '.'], { reads: path === undefined ? [] : [path] })
    case 'start-process': {
      if (words.named.get('verb')?.toLowerCase() === 'runas') return needsPerson(name, 'privilege:runas', 'privilege-escalation', 'Starting a program as administrator')
      if (call.command === 'start' && !windows) return undefined
      return needsReview(name, 'start-process', 'unknown-command', 'Starts another program.')
    }
    case 'stop-process': return needsReview(name, 'stop-process', 'unknown-command', 'Stops a running program.')
    case 'reg':
      return /^query$/iu.test(first ?? '') ? reads(name) : needsPerson(name, 'system-change', 'privilege-escalation', 'Changing the Windows registry')
    case 'certutil': return needsReview(name, 'certutil', 'unknown-command', 'Downloads, encodes, or installs a certificate.', { usesInternet: true })
    case 'cmdkey': case 'get-credential': case 'get-secret': case 'get-storedcredential': case 'convertfrom-securestring':
      return needsPerson(name, 'secrets-command', 'credentials', 'Reading stored sign-in data')
    case 'foreach-object': case '%': case 'foreach':
      return { ...reads(name), reads: [], runs: [call.args.join(' ').replace(/^[\s{(]+|[\s})]+$/gu, '')] }
    case 'install-module': case 'install-package': case 'install-script':
      return everyday(name, 'package-install', 'package-install', 'Installs a PowerShell package.', { usesInternet: true, patternKey: `bash:${name}` })
    case 'import-module': return call.args.some(arg => /[/\\]/u.test(arg)) ? undefined : develops(name)
    case 'wsl': return rateLinux(call)
  }
  if (command === 'schtasks' && [...words.switches].some(flag => flag.startsWith('query'))) return reads(name)
  if (SYSTEM_COMMAND.test(command) && (command !== 'format' || windows)) return needsPerson(name, 'system-change', 'privilege-escalation', `Changing Windows or its protection ('${name}')`)
  if (/^get-(?:childitem|item|content)$/u.test(command) && call.args.some(arg => /^env:/iu.test(arg))) {
    return needsReview(name, 'environment-dump', 'credentials', 'Prints environment variables, which can hold keys.', { reads: [] })
  }
  if (READING_CMDLET.test(command)) {
    // `Test-Path .env` and `Write-Output` name a file without opening it.
    const opens = !/^(?:test-path|write-|split-path|join-path|resolve-path|set-location)/u.test(command)
    return reads(name, opens ? command === 'select-string' ? { reads: [...words.plain.slice(1), ...valueOf(words, 'path') === undefined ? [] : [valueOf(words, 'path')!]] } : {} : { reads: [] })
  }
  if (/^\[/u.test(call.raw.trim()) && windows) return ratesCode('powershell', call.raw)
  return undefined
}
