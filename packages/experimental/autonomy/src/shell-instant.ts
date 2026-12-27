/* oxlint-disable @stylistic/max-len -- each pattern lists the options of one program on one line. */
/**
 * The few plain commands that run at once. Every other command, also one that the rules understand completely, goes to the
 * reviewer, who reads it in its context.
 * @module @moonweaveai/orsus-experimental-autonomy/shell-instant
 */

import type { CommandForm } from './shell-forms.ts'

/** What the arguments of a program may look like. */
interface Shape {
  /** Options that stand alone. */
  readonly options?: RegExp
  /** Options whose value is the next word. */
  readonly valued?: RegExp
  readonly value?: RegExp
  readonly word?: RegExp
  readonly least?: number
  readonly most?: number
}

const NONE = /(?!)/u
const ANY = /^/u
const NUMBER = /^\d+$/u
/** A path without spaces, patterns, network addresses, devices, streams, and names that Windows shortens (`GIT~1`, `.env.`). */
const PATH = /^(?:~|\$HOME|\$PWD|(?!\/(?:\/|(?:dev|proc|sys)\/))(?!.*\w\.(?:\/|$))(?:[A-Za-z]:(?=\/)|(?:~|\$HOME|\$PWD)(?=\/))?[\w@%+=,./][\w@%+=,./-]*)$/u
/** A place in the project, counted from the current folder. */
const LOCAL = /^(?!\/)(?!.*\w\.(?:\/|$))(?!(?:.*\/)?\.\.(?:\/|$))[\w@%+=,./][\w@%+=,./-]*$/u
/** The same, also as a pattern such as `src/**` that a tool of the project reads. */
const LOCAL_PATTERN = /^(?!\/)(?!(?:.*\/)?\.\.(?:\/|$))[\w@%+=,./*{}][\w@%+=,./*{}-]*$/u
/** Files with source text; settings and data can hold keys. */
const SOURCE_FILES = String.raw`\*\.(?:[cm]?[jt]sx?|md|txt|py|rs|go|java|cs|cpp|c|h|hpp|css|scss|html|sql|sh|ps1|rb|php|swift|kt|vue|svelte)`
const READABLE = new RegExp(String.raw`${PATH.source}|^(?!/)(?!.*\.\.)(?:[\w@.-]+/|\*\*/)*${SOURCE_FILES}$`, 'u')
const LISTABLE = new RegExp(String.raw`${PATH.source}|^(?!/)(?!.*\.\.)[\w@./*-]+$`, 'u')
/** A commit, a branch, or a file of the project; `HEAD:file` only for a file with source text. */
const REVISION = /^(?![/~])(?!(?:.*\/)?\.\.\/)(?:[\w@./^~-]+|[\w@./^~-]+:[\w@./-]+\.(?:[cm]?[jt]sx?|md|py|rs|go|java|css|html))$/u
const BRANCH = /^\w[\w./-]*$/u
const PACKAGE = /^(?:@[\w.-]+\/)?\w[\w.-]*(?:@[\w.^~-]+)?$/u
const RISKY = /release|publish|deploy|upload|destroy|delete|drop|wipe|purge|reset|flush|prod(?:uction)?\b/iu

function fits(args: readonly string[], shape: Shape): boolean {
  const { options = NONE, valued = NONE, value = NUMBER, word = NONE, least = 0, most = Infinity } = shape
  let words = 0
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    if (valued.test(arg)) {
      index += 1
      if (index >= args.length || !value.test(args[index] ?? '')) return false
    } else if (arg.startsWith('-')) {
      if (!options.test(arg)) return false
    } else {
      words += 1
      if (!word.test(arg)) return false
    }
  }
  return words >= least && words <= most
}

/** Programs that print, compare, or list. */
const READS: Readonly<Record<string, Shape>> = {
  ls: { options: /^-[aAlhrtRSF1d]+$/u, word: LISTABLE },
  cat: { options: /^-[nb]$/u, word: READABLE },
  head: { options: /^-(?:\d+|[nc]\d+)$/u, valued: /^-[nc]$/u, word: READABLE },
  tail: { options: /^-(?:\d+|[nc]\d+)$/u, valued: /^-[nc]$/u, value: /^\+?\d+$/u, word: READABLE },
  wc: { options: /^-[lwcm]+$/u, word: READABLE },
  sort: { options: /^-(?:[nrufV]+|k\d[\d,nr]*)$/u, word: PATH },
  uniq: { options: /^-[cd]$/u, word: PATH, most: 1 },
  cut: { options: /^-(?:d.|[fc][\d,-]+)$/u, valued: /^-[dfc]$/u, value: /^(?:.|[\d,-]+)$/u, word: PATH },
  tr: { options: /^-[cds]+$/u, word: /^[^$`]+$/u, most: 2 },
  diff: { options: /^-(?:[uwbBq]+|U\d+)$/u, word: PATH, least: 2, most: 2 },
  stat: { word: PATH }, file: { word: PATH }, basename: { word: PATH }, dirname: { word: PATH }, realpath: { word: PATH },
  du: { options: /^-(?:[shkm]+|d\d)$/u, valued: /^-d$/u, word: PATH }, df: { options: /^-h$/u, word: PATH },
  tree: { options: /^-(?:[ad]|L\d)$/u, valued: /^-[LI]$/u, value: /^[\w.*|-]+$/u, word: PATH },
  which: { word: /^[\w.+-]+$/u }, pwd: {}, whoami: {}, true: {}, false: {}, uname: { options: /^-[asmr]$/u },
  date: { options: /^-u$/u, word: /^\+[\w%:. /-]+$/u }, sleep: { word: /^\d+(?:\.\d+)?$/u, least: 1, most: 1 },
  ps: { options: /^-(?:ef|A)$/u, valued: /^-p$/u, word: /^aux$/u },
  lsof: { options: /^-(?:[nPt]+|[nPt]*i(?:TCP)?(?::\d+)?|sTCP:LISTEN)$/u, word: /^:\d+$/u, least: 0, most: 1 },
}

/** Programs that change files of the project. */
const CHANGES: Readonly<Record<string, Shape>> = {
  mkdir: { options: /^-p$/u, word: PATH, least: 1 }, touch: { word: PATH, least: 1 },
  cp: { options: /^-[rRpv]+$/u, word: PATH, least: 2 }, mv: { options: /^-[nv]$/u, word: PATH, least: 2 },
  rm: { options: /^-(?:[rR]|f|v|[rR]f|f[rR])$/u, word: LOCAL, least: 1 },
}

const GIT_CHANGE_SUMMARY = String.raw`stat|cached|staged|name-only|name-status|numstat|shortstat|check|oneline|graph|decorate|all|no-merges|reverse|follow|no-color`
const HISTORY: Shape = {
  options: new RegExp(String.raw`^(?:-(?:\d+|p|w|n\d+|U\d+)|--|--(?:${GIT_CHANGE_SUMMARY})|--(?:format|pretty|since|until|author|max-count|date)=[^$\x60]*)$`, 'u'),
  valued: /^-[nSG]$/u, value: /^[^$`]+$/u, word: REVISION,
}
const GIT: Readonly<Record<string, Shape>> = {
  'status': { options: /^(?:-(?:s|b|sb|uno|uall)|--|--(?:short|branch|porcelain))$/u, word: LOCAL },
  'diff': { ...HISTORY, valued: NONE }, 'log': HISTORY, 'show': HISTORY,
  'rev-parse': { options: /^--(?:abbrev-ref|show-toplevel|short|verify|git-dir|is-inside-work-tree)$/u, word: REVISION },
  'ls-files': { options: /^(?:-[mo]|--(?:others|modified|exclude-standard))$/u, word: LOCAL_PATTERN },
  'blame': { valued: /^-L$/u, value: /^\d+,\+?\d+$/u, word: LOCAL }, 'merge-base': { word: REVISION },
  'rev-list': { options: /^--count$/u, word: REVISION }, 'describe': { options: /^--(?:tags|always|dirty)$/u },
  'branch': { options: /^(?:-(?:[arv]|vv)|--(?:show-current|list|all))$/u }, 'tag': { options: /^(?:-l|--list)$/u },
  'remote': { options: /^-v$/u }, 'stash': { word: /^list$/u, least: 1, most: 1 }, 'worktree': { word: /^list$/u, least: 1, most: 1 },
  'add': { options: /^(?:-[Au]|--(?:all|update)?)$/u, word: LOCAL },
  'commit': { options: /^(?:-[qs]|--(?:amend|no-edit|allow-empty|quiet|signoff))$/u, valued: /^(?:-a?m|--message)$/u, value: ANY },
  'fetch': { options: /^(?:-[pq]|--(?:all|prune|tags|quiet))$/u, word: BRANCH, most: 2 },
  'pull': { options: /^(?:-q|--(?:rebase|ff-only|quiet))$/u, word: BRANCH, most: 2 },
  'restore': { options: /^--staged$/u, word: LOCAL, least: 1 },
  'switch': { options: /^-c$/u, word: BRANCH, least: 1, most: 1 },
  'init': { options: /^(?:-q|--quiet)$/u, word: LOCAL, most: 1 },
}

const TOOL_OPTION = /^(?:-[wuiqvxs]|--(?:noEmit|fix|check|write|watch|run|coverage|quiet|cache|bail|ci|verbose|update|runInBand|passWithNoTests|headed|strict|skipLibCheck|no-cache|tb=\w+|reporter=\w+|workers=\d+|max-warnings=\d+|project=[\w-]+))$/u
const TOOL_VALUED = /^(?:-[tkp]|--(?:grep|testNamePattern|project|max-warnings))$/u
/** Tools that check, format, or test the project. */
const PROJECT_TOOL = /^(?:vitest|jest|mocha|playwright|tsc|vue-tsc|eslint|oxlint|prettier|biome|stylelint|svelte-check|pytest|mypy|ruff|black|flake8|isort)$/u
const TOOL: Shape = { options: TOOL_OPTION, valued: TOOL_VALUED, value: /^(?!\/|.*:\/\/)[^$`~]+$/u, word: LOCAL_PATTERN }

const PROJECT_SCRIPT = /^(?:(?:pre|post)?(?:tests?|unit|e2e|spec|coverage|bench|build|compile|bundle|lint|format|fmt|prettier|eslint|type-?check|types|tsc|check|verify|validate|ci|dev|start|serve|watch|preview|storybook|docs?|gen|generate|codegen|stop))(?:[:._-][\w:.-]+)?$/u
const PACKAGE_INSTALL: Shape = {
  options: /^(?:-[DEw]|--(?:save-dev|save-exact|frozen-lockfile|legacy-peer-deps|no-audit|no-fund|prefer-offline|offline|ignore-scripts|silent))$/u, word: PACKAGE,
}

function packages(args: readonly string[]): boolean {
  let index = 0
  while (/^(?:-[srw]|--(?:silent|recursive|if-present|filter=[\w@./-]+)|--filter)$/u.test(args[index] ?? '')) {
    if (args[index] === '--filter') {
      index += 1
      if (!/^[\w@./-]+$/u.test(args[index] ?? '')) return false
    }
    index += 1
  }
  const verb = args[index] ?? ''
  const rest = args.slice(index + 1)
  if (/^(?:install|i|ci|add)$/u.test(verb)) return fits(rest, PACKAGE_INSTALL)
  if (/^(?:ls|list|outdated|why|view|info)$/u.test(verb)) return fits(rest, { options: /^--(?:json|depth=\d+)$/u, word: PACKAGE })
  if (verb === 'init') return fits(rest, { options: /^-y$/u })
  if (verb === 'exec') return tool(rest)
  const [script, own] = verb === 'run' ? [rest[0] ?? '', rest.slice(1)] : [verb, rest]
  if (PROJECT_TOOL.test(script) && verb !== 'run') return tool([script, ...own])
  return PROJECT_SCRIPT.test(script) && !RISKY.test(script) && fits(own.filter(arg => arg !== '--'), TOOL)
}

function tool([program = '', ...args]: readonly string[]): boolean {
  return PROJECT_TOOL.test(program) && fits(args, TOOL)
}

/** A search whose pattern is a real word, in named files or in folders of the project. */
function search(args: readonly string[], { inside, command, upstream }: CommandForm): boolean {
  const words: string[] = []
  let everywhere = command === 'rg'
  let limited = false
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    if (/^-[ABCm]$/u.test(arg)) {
      index += 1
      if (!NUMBER.test(args[index] ?? '')) return false
    } else if (new RegExp(String.raw`^--include=${SOURCE_FILES}$`, 'u').test(arg)) {
      limited = true
    } else if (arg.startsWith('--')) {
      if (!/^--(?:exclude-dir=[\w.-]+|color=never)$/u.test(arg)) return false
    } else if (arg.startsWith('-')) {
      if (!(command === 'rg' ? /^-(?:[nilcwFo]+|[ABCm]\d+)$/u : /^-(?:[nrRilcwEFohH]+|[ABCm]\d+)$/u).test(arg)) return false
      if (/^-[A-Za-z]*[rR]/u.test(arg)) everywhere = true
    } else {
      words.push(arg)
    }
  }
  const [pattern = '', ...files] = words
  if (!/[\p{L}\p{N}_]{3}/u.test(pattern) || /key|token|secret|passw|credential|auth|\$[\w{(]|`/iu.test(pattern)) return false
  if (!everywhere || (files.length === 0 && upstream.length > 0)) return files.every(file => READABLE.test(file))
  // A search through the whole project also reads the files with its keys; `rg` leaves out hidden and ignored ones.
  if (command !== 'rg' && !limited && (files.length === 0 || files.some(file => /^[./]*$/u.test(file)))) return false
  return (files.length === 0 ? ['.'] : files).every(file => LOCAL.test(file) && inside(file))
}

function find(args: readonly string[]): boolean {
  const first = args.findIndex(arg => /^[-(!]/u.test(arg))
  const start = first < 0 ? args.length : first
  if (!args.slice(0, start).every(arg => LOCAL.test(arg))) return false
  for (let index = start; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    if (/^(?:\(|\)|!|-not|-o)$/u.test(arg)) continue
    index += 1
    if (!/^-(?:name|iname|path|type|maxdepth|mindepth)$/u.test(arg) || !/^[\w@.*/-]+$/u.test(args[index] ?? '')) return false
  }
  return true
}

const JQ_FILTER = /^(?!.*\b(?:env|inputs?|input_filename|import|include)\b)[\w\s.[\]|,:"'?(){}=!<>+-]+$/u
const SCRIPT_ARGUMENT: Shape = { options: /^--?\w[\w-]*(?:=[\w@%+,.][\w@%+,./-]*)?$/u, word: LOCAL }

function script([file = '', ...args]: readonly string[], ending: RegExp): boolean {
  return LOCAL.test(file) && ending.test(file) && !args.some(arg => RISKY.test(arg)) && fits(args, SCRIPT_ARGUMENT)
}

const READ_SERVICE: Readonly<Record<string, RegExp>> = {
  docker: /^(?:ps(?: -a)?|images|version|info|compose ps|(?:compose )?logs(?: --tail(?:=| )\d+)? [\w.-]+)$/u,
  gh: /^(?:(?:pr|issue|run) (?:view|list|status|checks|diff)|repo view)(?: (?:\d+|--(?:json|limit|state)[= ][\w,]+))*$/u,
}

function program(form: CommandForm): boolean {
  const { command, args, inside } = form
  const reads = READS[command]
  if (reads !== undefined) return fits(args, reads)
  const changes = CHANGES[command]
  if (changes !== undefined) return fits(args, changes) && args.every(arg => arg.startsWith('-') || inside(arg))
  if (PROJECT_TOOL.test(command)) return tool([command, ...args])
  switch (command) {
    case 'echo': return true
    case 'printf': return /^[^-]/u.test(args[0] ?? '') && !args.some(arg => /\$[^\w?]|`/u.test(arg))
    case 'test': case '[':
      return args.every(arg => /^(?:!|\]|=|!=|-[fdeszn])$/u.test(arg) || PATH.test(arg))
    case 'command': return args.length === 2 && args[0] === '-v' && /^[\w.+-]+$/u.test(args[1] ?? '')
    case 'printenv': return /^(?:PATH|HOME|SHELL|LANG|USER|PWD|NODE_ENV|CI)$/u.test(args.join(' '))
    case 'cd': return args.length === 1 && PATH.test(args[0] ?? '')
    case 'set': return /^(?:-(?:e|u|eu|x)|-euo pipefail|-o pipefail)$/u.test(args.join(' '))
    case 'grep': case 'egrep': case 'rg': return search(args, form)
    case 'sed': return args[0] === '-n' && /^\d+(?:,(?:\d+|\$))?p$/u.test(args[1] ?? '') && args.slice(2).every(arg => PATH.test(arg))
    case 'find': return find(args)
    case 'jq': {
      const words = args.filter(arg => !/^-[rcSe]+$/u.test(arg))
      return JQ_FILTER.test(words[0] ?? '') && words.slice(1).every(arg => PATH.test(arg))
    }
    case 'git': {
      if (args[0] === 'restore' && args[1] !== '--staged') return false
      const shape = args[0] === 'checkout' && args[1] === '-b' ? GIT['switch'] : GIT[args[0] ?? '']
      return shape !== undefined && inside('.') && fits(args[0] === 'checkout' ? args.slice(2) : args.slice(1), shape)
    }
    case 'npm': case 'pnpm': case 'yarn': case 'bun': return packages(args)
    case 'npx': return tool(args[0] === '--no-install' ? args.slice(1) : args)
    case 'uv': case 'poetry': return args[0] === 'run' && args.length > 1 && isInstant({ ...form, command: args[1] ?? '', word: args[1] ?? '', args: args.slice(2) }, args[1] ?? '')
    case 'pip': case 'pip3': return args[0] === 'install' ? fits(args.slice(1), { options: /^-q$/u, word: /^\w[\w.-]*(?:==[\w.]+)?$/u, least: 1 }) : /^(?:list|freeze)$/u.test(args.join(' '))
    case 'python': case 'python3': return args[0] === '-m' ? args[1] === 'unittest' || tool(args.slice(1)) : script(args, /\.py$/u)
    case 'node': return script(args, /\.[cm]?js$/u)
    case 'sh': case 'bash': case 'zsh':
      // The text behind `-c` gets a rating of its own.
      return (args.length === 2 && /^-l?c$/u.test(args[0] ?? '')) || script(args, /\.sh$/u)
    case 'make': return args.every(arg => /^-j\d*$/u.test(arg) || (PROJECT_SCRIPT.test(arg) && !RISKY.test(arg)))
    case 'cargo': return /^(?:build|check|test|clippy|fmt|run|doc|bench|tree)$/u.test(args[0] ?? '') && fits(args.slice(1), { options: /^(?:-q|--(?:release|workspace|all|check|all-targets|all-features|locked|offline)?)$/u, valued: /^-p$/u, value: /^[\w-]+$/u, word: /^[\w:]+$/u })
    case 'go': return args.join(' ') === 'mod tidy' || (/^(?:build|test|vet|fmt|list|version)$/u.test(args[0] ?? '') && fits(args.slice(1), { options: /^-(?:v|race|short|cover|count=\d+)$/u, valued: /^-run$/u, value: /^[\w/|^$-]+$/u, word: LOCAL }))
    case 'curl': return fits(args, { options: /^-(?:[sSfLIiv]+)$/u, word: /^(?:http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?|https:\/\/[\w-]+(?:\.[\w-]+)+)(?:\/[\w./?=&%~+,-]*)?$/u, least: 1, most: 1 })
    case 'docker': case 'gh': return READ_SERVICE[command]?.test(args.join(' ')) === true
  }
  return false
}

const FILE_ARGUMENT = /^-(?:path|destination)$/iu
/** PowerShell commands; the names of options ignore case. */
const CMDLETS: Readonly<Record<string, Shape>> = {
  'get-childitem': { options: /^-(?:recurse|file|directory|name|force)$/iu, valued: /^-(?:path|filter|include|depth)$/iu, value: LISTABLE, word: LISTABLE },
  'get-content': { options: /^-raw$/iu, valued: /^-(?:path|totalcount|tail|encoding)$/iu, value: PATH, word: PATH, most: 1 },
  'test-path': { valued: /^-path$/iu, value: PATH, word: PATH, most: 1 }, 'get-location': {}, 'get-date': {},
  'set-location': { valued: /^-path$/iu, value: PATH, word: PATH, most: 1 },
  'select-object': { valued: /^-(?:first|last|skip|index|property|expandproperty)$/iu, value: /^[\w,]+$/u, word: /^[\w,]+$/u },
  'measure-object': { options: /^-(?:line|word|character)$/iu }, 'sort-object': { options: /^-(?:descending|unique)$/iu, word: /^[\w,]+$/u },
  'get-process': { valued: /^-name$/iu, value: /^\w+$/u, word: /^\w+$/u }, 'start-sleep': { valued: /^-(?:s|seconds)$/iu, word: NUMBER },
  'new-item': { options: /^-force$/iu, valued: /^-(?:path|itemtype|type)$/iu, value: PATH, word: PATH, most: 1 },
  'copy-item': { options: /^-(?:recurse|force)$/iu, valued: FILE_ARGUMENT, value: PATH, word: PATH, most: 2 },
  'move-item': { options: /^-force$/iu, valued: FILE_ARGUMENT, value: PATH, word: PATH, most: 2 },
  'remove-item': { options: /^-(?:recurse|force)$/iu, valued: /^-path$/iu, value: LOCAL, word: LOCAL, most: 1 },
}

/** Whether a PowerShell command is on the list; undefined for a program that both kinds of shell start. */
function cmdletForm(form: CommandForm, cmdlet: string): boolean | undefined {
  const args = form.args.map(arg => arg.replaceAll('\\', '/'))
  if (/^write-(?:output|host)$/u.test(cmdlet)) return args.every(arg => !/^-(?!foregroundcolor$)/iu.test(arg))
  if (cmdlet === 'select-string') {
    const at = args.findIndex(arg => /^-pattern$/iu.test(arg))
    const pattern = args[at + 1] ?? ''
    return at >= 0 && /[\p{L}\p{N}_]{3}/u.test(pattern) && !/key|token|secret|passw|credential|auth/iu.test(pattern) && form.upstream.length === 0
      && fits([...args.slice(0, at), ...args.slice(at + 2)], { options: /^-(?:simplematch|casesensitive)$/iu, valued: /^-path$/iu, value: READABLE })
  }
  if (cmdlet === 'set-content' || cmdlet === 'add-content') {
    return args.length === 4 && /^-path$/iu.test(args[0] ?? '') && LOCAL.test(args[1] ?? '') && /^-value$/iu.test(args[2] ?? '')
  }
  if (form.command === 'dir' && args.some(arg => /^\/[bs]$/iu.test(arg))) return args.every(arg => /^\/[bs]$/iu.test(arg) || LOCAL.test(arg))
  const shape = CMDLETS[cmdlet]
  if (shape === undefined) return /^\w+-\w+$/u.test(cmdlet) || /^(?:cmd|pwsh|powershell)$/u.test(form.command) ? false : undefined
  if (cmdlet === 'get-content' && form.upstream.length > 0) return false
  // PowerShell reads a file name from the option or from its place, and the two together name another file.
  const named = args.filter(arg => FILE_ARGUMENT.test(arg)).length
  const changes = /^(?:new|copy|move|remove)-item$/u.test(cmdlet)
  return fits(args, shape) && (named === 0 || !args.some((arg, index) => !arg.startsWith('-') && !/^-/u.test(args[index - 1] ?? '')))
    && (!changes || args.every((arg, index) => arg.startsWith('-') || /^-(?:item)?type$/iu.test(args[index - 1] ?? '') || form.inside(arg)))
}

/** A setting of the command or a time limit in front of it. */
const PREFIX = /^(?:(?:CI|NODE_ENV|DEBUG|FORCE_COLOR|NO_COLOR|LOG_LEVEL|RUST_BACKTRACE)=[\w.:*,-]*|PORT=\d+|NODE_OPTIONS=--max-old-space-size=\d+|timeout|\d+[sm]?)$/u

/**
 * Whether a command is one of the few plain ones that need no reviewer.
 * @param form - the command with its place; its rating has already found the files that it opens and changes.
 * @param cmdlet - full name of the PowerShell command that it stands for, or its own name.
 * @returns true only when every argument is on the list of its program.
 */
export function isInstant(form: CommandForm, cmdlet: string): boolean {
  const { args, command, prefix, redirects, windows, word } = form
  if (!prefix.every(part => PREFIX.test(part)) || word.toLowerCase() !== command) return false
  if (!redirects.every(path => /^(?:\/dev\/null|\$null)$/u.test(path) || PATH.test(path.replaceAll('\\', '/')))) return false
  if (command === '' || (args.length === 1 && args[0] === '--version')) return true
  const known = windows ? cmdletForm(form, cmdlet) : undefined
  return known ?? program(windows ? { ...form, args: args.map(arg => /^[\w.\\/:-]+$/u.test(arg) ? arg.replaceAll('\\', '/') : arg) } : form)
}
