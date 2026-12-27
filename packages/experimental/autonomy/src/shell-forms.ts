/* oxlint-disable @stylistic/max-len -- each pattern lists the options of one program on one line. */
/**
 * Forms of common commands that the rules understand completely. Only these may run without the reviewer; an option, a program,
 * or a combination that is not listed here makes the reviewer decide.
 * @module @moonweaveai/orsus-experimental-autonomy/shell-forms
 */

import { isHarmlessSetting } from './shell-plain.ts'
import { isKnownOption } from './shell-windows.ts'

/** One command as a form sees it. */
export interface CommandForm {
  readonly command: string
  /** Arguments without quotes. */
  readonly args: readonly string[]
  /** Program as written, with its folder. */
  readonly word: string
  /** Words before the command, such as `timeout 5`. */
  readonly prefix: readonly string[]
  readonly windows: boolean
  /** Files that the command reads from or writes to with `<` and `>`. */
  readonly redirects: readonly string[]
  /** Commands before it in the same pipe. */
  readonly upstream: readonly string[]
  /** Whether a path lies inside the working directory or a directory for temporary files. */
  readonly inside: (path: string) => boolean
}

/** Options of a program: letters that stand alone, letters that take a value, and long names. */
interface Options {
  readonly letters?: string
  readonly values?: string
  readonly long?: RegExp
  /** Whether `-20` is a number of lines. */
  readonly numbers?: boolean
  /** A further condition on the words that are not options. */
  readonly words?: (words: readonly string[], args: readonly string[]) => boolean
}

const NO_OPTIONS: Options = {}
const ALONE: Options = { words: words => words.length === 0 }
const NUMBERS: Options = { words: words => words.every(word => /^[\d.]+[smh]?$/u.test(word)) }
const LITERAL = /^[\w@%+=:,./~*?[\]{}!-]*$/u

/** Read the words of a command that are not options; undefined when an option is not listed. */
function wordsOf(args: readonly string[], options: Options): readonly string[] | undefined {
  const words: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    if (arg === '--') return [...words, ...args.slice(index + 1)]
    if (arg === '-' || !arg.startsWith('-')) {
      words.push(arg)
    } else if (arg.startsWith('--')) {
      if (options.long?.test(arg.slice(2)) !== true) return undefined
    } else if (!(options.numbers === true && /^-\d+$/u.test(arg))) {
      for (let at = 1; at < arg.length; at += 1) {
        const letter = arg[at] ?? ''
        if (options.values?.includes(letter) === true) {
          // The value is the rest of the word or the next word.
          if (at === arg.length - 1) index += 1
          break
        }
        if (options.letters?.includes(letter) !== true) return undefined
      }
    }
  }
  return words
}

const SED_ADDRESS = String.raw`(?:\d+|\$|/(?:[^/\\\n]|\\.)*/)`
const SED_COMMAND = String.raw`(?:${SED_ADDRESS}(?:,${SED_ADDRESS})?\s*!?\s*)?(?:[pdq=]|s/(?:[^/\\\n]|\\.)*/(?:[^/\\\n]|\\.)*/[gpiI\d]*|s\|(?:[^|\\\n]|\\.)*\|(?:[^|\\\n]|\\.)*\|[gpiI\d]*|s#(?:[^#\\\n]|\\.)*#(?:[^#\\\n]|\\.)*#[gpiI\d]*)`
const SED_SCRIPT = new RegExp(String.raw`^\s*${SED_COMMAND}(?:\s*;\s*${SED_COMMAND})*\s*;?\s*$`, 'u')

function sedForm(args: readonly string[]): boolean {
  const scripts: string[] = []
  const words: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    if (arg === '-e' || arg === '--expression') {
      scripts.push(args[index + 1] ?? '')
      index += 1
    } else if (/^-(?:[nEr]+|[nEr]*i(?:\.\w+)?)$/u.test(arg)) {
      // BSD `sed -i ''` names an empty suffix.
      if (args[index + 1] === '') index += 1
    } else if (arg.startsWith('-')) {
      return false
    } else {
      words.push(arg)
    }
  }
  return (scripts.length > 0 ? scripts : words.slice(0, 1)).every(script => SED_SCRIPT.test(script)) && (scripts.length > 0 || words.length > 0)
}

const FIND_TEST = /^-(?:name|iname|path|ipath|wholename|type|maxdepth|mindepth|size|mtime|mmin|atime|ctime|newer|empty|print|print0|L|H|E|user|executable|readable|writable|xdev)$/u

/** A search that only lists names; one that removes files or starts a program goes to the reviewer. */
function findForm(args: readonly string[]): boolean {
  return args.every((arg, index) => !/^[-(!)]/u.test(arg) || FIND_TEST.test(arg) || /^(?:-not|!|-o|-or|-prune|-and|-a|\(|\))$/u.test(arg)
    || /^-(?:name|iname|path|size|mtime|mmin)$/u.test(args[index - 1] ?? ''))
}

/** Whether every word may be a part of the project: no program text, no address, and no place outside. */
function staysInProject({ args, inside }: CommandForm): boolean {
  return args.every((arg, index) => {
    // The name of a test may hold any text.
    if (/^(?:-t|-k|-g|-m|-run|--grep|--testNamePattern|--test-name-pattern|--filter)$/u.test(args[index - 1] ?? '') && !/[`$]/u.test(arg)) return true
    if (!LITERAL.test(arg) || /:\/\/(?!localhost\b|127\.0\.0\.1\b)/u.test(arg)) return false
    // Settings of the project that start programs or hold keys.
    if (/(?:^|[=:,@/\\])\.(?:git|env|claude|codex|agents|orsus|husky|npmrc|ssh|aws)/iu.test(arg)) return false
    if (/(?:^|[=:,@/\\])\.\.(?:[/\\]|$)/u.test(arg)) return inside(arg.replace(/^-[^=]*=/u, '')) && !/[:,@]/u.test(arg)
    const path = /(?:^|[=:,@]|^-\w)((?:~|\/|[A-Za-z]:[\\/]).*)$/u.exec(arg)?.[1]
    return path === undefined || inside(path)
  })
}

const EVAL_FLAG = /^(?:-e|-p|-r|-c|-x|--eval|--print|--exec|--exec-path|--require|--import|--loader|--script-shell|--shell|--config-env)(?:=|$)/u

/** Build, test, and format tools, which run the project's own code. */
const PROJECT_TOOL = /^(?:vitest|jest|mocha|ava|playwright|cypress|tsc|esbuild|vite|webpack|rollup|tsdown|tsup|swc|vue-tsc|svelte-check|eslint|oxlint|oxfmt|biome|prettier|stylelint|dprint|knip|publint|madge|depcheck|typedoc|c8|nyc|pytest|mypy|ruff|black|flake8|isort|pyright|pylint|coverage|tox|nox|gofmt|golangci-lint|staticcheck|rustfmt|rspec|rubocop|phpunit|phpstan|ctest|ninja|shellcheck|shfmt|hadolint|actionlint|yamllint|markdownlint|swiftlint|swiftformat|rimraf)$/u

const PACKAGE_OPTION = /^(?:-[srwFDdEgPyOSLvh]|--(?:silent|recursive|workspaces?|workspace-root|filter|if-present|parallel|stream|save(?:-dev|-exact|-optional|-peer)?|dev|global|prod|production|omit|include|no-audit|no-fund|frozen-lockfile|prefer-offline|offline|ignore-scripts|legacy-peer-deps|yes|run|no-save|reporter|loglevel|json|depth|latest|version|help|no-optional|lockfile-only|workspace-concurrency|no-bail|immutable|no-install))(?:=.*)?$/u
const PACKAGE_OPTION_WITH_VALUE = /^(?:-w|-F|--filter|--workspace|--omit|--include|--reporter|--loglevel|--depth|--workspace-concurrency)$/u

const PACKAGE_INSTALL = /^(?:install|i|ci|add|remove|rm|uninstall|un|update|up|upgrade)$/u
const PACKAGE_READ = /^(?:ls|list|la|ll|why|outdated|audit|view|show|info|search|root|bin|prefix|ping|help|explain|licenses|pack|version|config|get)$/u
/** Names of scripts that build, check, or start the project; any other name goes to the reviewer. */
const PROJECT_SCRIPT = /^(?:(?:pre|post)?(?:tests?|unit|e2e|spec|coverage|bench|build|compile|bundle|lint|format|fmt|prettier|eslint|type-?check|types|tsc|check|verify|validate|ci|dev|start|serve|watch|preview|storybook|docs?|gen|generate|codegen|clean|fix|stop|restart))(?:[:._-][\w:.-]+)?$/u
/** A package of the registry; `owner/name` would be a repository. */
const PACKAGE_NAME = /^(?:@[\w.-]+\/)?\w[\w.-]*(?:@[\w.^~<>=*-]+)?$/u

function packageForm(form: CommandForm): boolean {
  const { command, args } = form
  let index = 0
  while (args[index]?.startsWith('-') === true) {
    if (!PACKAGE_OPTION.test(args[index] ?? '')) return false
    // `-w` names a workspace for npm and the whole workspace for pnpm.
    index += PACKAGE_OPTION_WITH_VALUE.test(args[index] ?? '') && (args[index] !== '-w' || command === 'npm') ? 2 : 1
  }
  const verb = args[index]
  const rest = args.slice(index + 1)
  if (verb === undefined) return true
  if (/^(?:npx|pnpx|bunx)$/u.test(command) || /^(?:exec|dlx|x)$/u.test(verb)) {
    const program = /^(?:npx|pnpx|bunx)$/u.test(command) ? args.slice(index) : rest[0] === '--' ? rest.slice(1) : rest
    // Text that is not a plain name, or an option before the program, can bring in another package.
    return PACKAGE_NAME.test(program[0] ?? '') && staysInProject({ ...form, args: program }) && !program.some(arg => EVAL_FLAG.test(arg) && !/^-[cepx]$/u.test(arg))
  }
  if (!staysInProject(form) || !/^[\w:.@/-]+$/u.test(verb)) return false
  const script = /^run(?:-script)?$/u.test(verb) ? rest.find(arg => !arg.startsWith('-')) : verb
  // With a name, `init` runs a package.
  if (verb === 'init') return rest.every(arg => /^(?:-y|--yes|--private)$/u.test(arg))
  if (!PACKAGE_INSTALL.test(verb) && !PACKAGE_READ.test(verb) && !PROJECT_SCRIPT.test(script ?? 'test') && !PROJECT_TOOL.test(verb)) return false
  if (PACKAGE_INSTALL.test(verb) && rest.some(arg => !arg.startsWith('-') && !PACKAGE_NAME.test(arg))) return false
  const separator = rest.indexOf('--')
  // npm reads options behind the script name itself, and the other managers hand them on.
  const own = separator >= 0 ? rest.slice(0, separator) : rest
  return own.every((arg, at) => !arg.startsWith('-') || PACKAGE_OPTION.test(arg) || (command !== 'npm' && !PACKAGE_INSTALL.test(verb) && !EVAL_FLAG.test(arg) && (verb !== 'run' || at > 0)))
}

const GIT_READ_OPTION = /^(?:-(?:\d+|[nspbvzaruwilcdmhoUMCq]|vv|uno|uall|U\d+|n\d+|L\S+|S.*|G.*)|--(?:oneline|graph|decorate|all|stat|name-only|name-status|numstat|shortstat|cached|staged|patch|no-patch|max-count|since|until|after|before|author|grep|format|pretty|abbrev|abbrev-ref|abbrev-commit|short|porcelain|branch|untracked-files|show-toplevel|show-prefix|is-inside-work-tree|git-dir|verify|quiet|verbose|list|contains|merged|no-merged|sort|follow|unified|word-diff|color|no-color|diff-filter|reverse|tags|always|dirty|count|left-right|merge-base|others|exclude-standard|modified|deleted|heads|first-parent|no-merges|merges|date|exit-code|check|raw|full-index|ignored|show-current|get|get-all|summary|ignore-all-space|ignore-space-change|minimal|patience|histogram|find-renames|line-number|no-index|root|symbolic-full-name)(?:=.*)?)$/u
const GIT_LIST_OPTION = /^(?:-(?:[arvlqu]|vv|n\d*)|--(?:all|list|show-current|remotes|verbose|contains|no-contains|merged|no-merged|sort|format|points-at|set-upstream-to|column|no-column)(?:=.*)?)$/u
const GIT_READ = /^(?:status|diff|log|show|rev-parse|describe|ls-files|ls-tree|blame|shortlog|grep|cat-file|rev-list|merge-base|for-each-ref|show-ref|check-ignore|count-objects|reflog|branch|tag|version|diff-tree)$/u

const GIT_FORMS: Readonly<Record<string, RegExp>> = {
  'add': /^(?:-[Aupvn]|--all|--update|--verbose|--dry-run|--intent-to-add)$/u,
  'commit': /^(?:-(?:a?s?m|a|s|q|v)|--(?:message(?:=.*)?|all|amend|no-edit|allow-empty|signoff|quiet))$/u,
  'stash': /^(?:-[umqkp]|--(?:include-untracked|keep-index|message|quiet|stat|patch))$/u,
  'switch': /^(?:-[ctq]|--(?:create|track|quiet|detach))$/u,
  'checkout': /^(?:-[btq]|--(?:track|quiet))$/u,
  'restore': /^(?:-S|--staged)$/u,
  'merge': /^(?:-[qn]|--(?:abort|continue|no-ff|ff-only|ff|no-edit|squash|quiet|stat))$/u,
  'rebase': /^(?:-q|--(?:abort|continue|skip|autostash|quiet))$/u,
  'cherry-pick': /^(?:-[xns]|--(?:abort|continue|skip|no-commit|quit))$/u,
  'revert': /^(?:-n|--(?:abort|continue|skip|no-edit|no-commit))$/u,
  'reset': /^(?:-q|--(?:soft|mixed|quiet))$/u,
  'tag': /^(?:-[aml])$/u,
  'branch': /^(?:-[dm]|--(?:delete|move))$/u,
  'fetch': /^(?:-[pqtv]|--(?:all|prune|tags|quiet|verbose|depth(?:=\d+)?))$/u,
  'pull': /^(?:-[qrv]|--(?:rebase|ff-only|no-rebase|quiet|autostash|prune))$/u,
  'clone': /^(?:-[qb]|--(?:depth(?:=\d+)?|branch(?:=.*)?|single-branch|quiet|recurse-submodules|filter=blob:none))$/u,
  'push': /^(?:-[uqv]|--(?:set-upstream|quiet|verbose|tags|follow-tags))$/u,
  'rm': /^(?:-q|--(?:cached|quiet))$/u,
  'init': /^(?:-[qb]|--(?:quiet|initial-branch(?:=.*)?))$/u,
  'config': /^--(?:get|local|get-all)$/u,
}

function gitForm({ args, inside }: CommandForm): boolean {
  let index = 0
  let elsewhere = !inside('.')
  while (args[index] === '--no-pager' || args[index] === '-C') {
    if (args[index] === '-C') elsewhere ||= !inside(args[index + 1] ?? '~')
    index += args[index] === '-C' ? 2 : 1
  }
  const sub = args[index] ?? ''
  if (args.includes('-C') && sub === 'push') return false
  const rest = args.slice(index + 1)
  const words = rest.filter(arg => !arg.startsWith('-'))
  const options = rest.slice(0, rest.includes('--') ? rest.indexOf('--') : rest.length).filter((arg, at) => arg.startsWith('-') && !/^(?:-m|-am|-asm|-sm|--message)$/u.test(rest[at - 1] ?? ''))
  if (sub === '' || (args.length === 1 && sub === '--version')) return true
  if (sub === 'remote') return rest.length === 0 || (rest.length === 1 && rest[0] === '-v') || (rest.length === 2 && /^(?:show|get-url)$/u.test(rest[0] ?? '') && !(rest[1] ?? '').startsWith('-'))
  if (sub === 'worktree') return rest.length === 1 && rest[0] === 'list'
  if (sub === 'config') return options.every(arg => GIT_FORMS['config']?.test(arg) === true) && words.length <= 2
  const own = GIT_FORMS[sub]
  if (/^(?:branch|tag)$/u.test(sub) && !options.some(arg => own?.test(arg))) return options.every(arg => GIT_LIST_OPTION.test(arg))
  if (own === undefined) return GIT_READ.test(sub) && options.every(arg => GIT_READ_OPTION.test(arg))
  if (elsewhere || !options.every(arg => own.test(arg))) return false
  switch (sub) {
    // One word may name a branch or a folder whose changes the command throws away.
    case 'checkout': return options.some(arg => arg === '-b')
    case 'push': return words.length <= 2 && words.every((word, at) => at === 0 ? /^[\w.-]+$/u.test(word) : /^[\w./-]+(?::(?:refs\/heads\/)?[\w./-]+)?$/u.test(word))
    case 'pull': case 'fetch': return words.every(word => /^[\w./-]+$/u.test(word) && !word.startsWith('/'))
    case 'clone': return /^(?:https:\/\/|git@)[\w.-]+[/:][\w./~-]+$/u.test(words.find(word => /[/:]/u.test(word)) ?? '')
    case 'add': case 'restore': case 'rm': return words.every(word => !/^[~/]/u.test(word) || inside(word))
    default: return true
  }
}

/** Options that keep the address of the command as the only place that data goes to. */
const CURL: Options = {
  letters: 'sSLfIiv', values: 'omwAHXdT',
  long: /^(?:silent|show-error|location|fail|fail-with-body|head|include|compressed|no-progress-meter|progress-bar|http1\.1|http2|(?:retry|max-time|connect-timeout|output|request|header|data|data-raw|json|user-agent|write-out)=[\s\S]*)$/u,
}
const LONG_WITH_VALUE = /^--(?:retry|max-time|connect-timeout|output|request|header|data|data-raw|json|user-agent|write-out|lines|bytes|max-depth|max-count|glob|type|include|exclude|exclude-dir|field-separator|key|context|after-context|before-context|sort)$/u

/** Put the value of a long option into the same word, so that it does not count as a word of its own. */
function joined(args: readonly string[]): readonly string[] {
  const found: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    if (LONG_WITH_VALUE.test(arg) && index + 1 < args.length) {
      found.push(`${arg}=${args[index + 1] ?? ''}`)
      index += 1
    } else {
      found.push(arg)
    }
  }
  return found
}

function curlForm(args: readonly string[]): boolean {
  // `@name` sends a file, and `-sSofile` hides the name of one.
  if (args.some(arg => /%output|^@|=@/u.test(arg) || /^-[A-Za-z]*[odHT][^\s]/u.test(arg))) return false
  const words = wordsOf(joined(args), CURL)
  // Without `file:`, sign-in data, and the patterns of curl.
  return words?.length === 1 && /^(?:https?:\/\/)?[\w.-]+(?::\d+)?(?:[/?#][^[\]{}]*)?$/u.test(words[0] ?? '')
}

/** Options of a program that reads or changes something on another computer: only those that keep the place as the command names it. */
const SERVICE_OPTION = /^(?:-[aqftwnoLlscAbBSiN]|--(?:all|all-namespaces|quiet|follow|tail|since|timestamps|no-trunc|no-stream|format|output|namespace|selector|previous|show-labels|sort-by|json|jq|limit|state|log|log-failed|comments|author|assignee|label|search|paginate|slurp|job|branch|head|base|workflow|name-only|exit-status|patch|verbose|include|title|body|draft|fill|rm|name|publish|workdir|env|tag|file|build-arg|target|platform|no-cache|build|detach|wait|remove-orphans|progress|volumes?|no-color|input|query|filters?|instance-ids?|max-items|no-cli-pager|status|short|help|version|reviewer|milestone|squash|merge|rebase|no-pager)(?:=.*)?)$/u
const SERVICE = /^(?:gh|docker|docker-compose|podman|kubectl|aws|gcloud|az|terraform|tofu|helm|vercel|netlify|wrangler|supabase|firebase|fly|flyctl|heroku|railway)$/u

function serviceForm({ command, args, inside }: CommandForm): boolean {
  const container = /^(?:docker|podman)/u.test(command)
  return args.every((arg, index) => {
    if (!arg.startsWith('-')) {
      if (/^(?:--title|--body|-t|-b|--format|--jq|-q|-m|--query|--json|--search)$/u.test(args[index - 1] ?? '')) return true
      if (/:\/\/|secret|token|credential|passw|\bkeys?\b/iu.test(arg)) return false
      return !/^(?:~|\/|\.\.)/u.test(arg) || inside(arg) || (command === 'gh' && args[0] === 'api')
    }
    if (/=(?:~|\/|.*\.\.)/u.test(arg) || (container && /^--output/u.test(arg))) return false
    return SERVICE_OPTION.test(arg) || (container && (/^-[itd]{1,3}$/u.test(arg) || (args[0] === 'run' && /^-[pewv]$/u.test(arg)))) || (args[0] === 'plan' && arg === '-no-color')
  })
}

const SSH_OPTION = /^(?:BatchMode|ConnectTimeout|ServerAliveInterval|ServerAliveCountMax|StrictHostKeyChecking)=[\w-]+$/u

function sshForm(args: readonly string[]): boolean {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    if (!arg.startsWith('-')) return true
    if (arg === '-o') {
      if (!SSH_OPTION.test(args[index + 1] ?? '')) return false
      index += 1
    } else if (/^-[pi]$/u.test(arg)) {
      index += 1
    } else if (!/^-[qtTvrC]+$/u.test(arg)) {
      return false
    }
  }
  return true
}

const GREP: Options = {
  letters: 'rRnilLvwxcoqshHEFGPIaUS.pzNu', values: 'ABCemgtTdM', numbers: true,
  long: /^(?:(?:include|exclude|exclude-dir|colou?r|context|after-context|before-context|max-count|glob|iglob|type|type-not|sort|sortr|max-depth|max-columns|binary-files)(?:=.*)?|line-number|ignore-case|files-with-matches|files-without-match|count|only-matching|hidden|no-ignore|files|fixed-strings|word-regexp|invert-match|recursive|extended-regexp|perl-regexp|pcre2|multiline|json|heading|no-heading|no-messages|with-filename|no-filename|text|smart-case|case-sensitive|trim|vimgrep|column|follow|no-config|quiet|version)$/u,
}

const PROGRAMS: Readonly<Record<string, Options>> = {
  ls: { letters: 'aAlhrtRSF1dGsinopCmTuUgLHkq', long: /^(?:all|almost-all|human-readable|recursive|colou?r(?:=\w+)?|reverse|size|classify|group-directories-first|time-style=[\w-]+|sort=\w+)$/u },
  cat: { letters: 'nbAestTuv', long: /^(?:number|number-nonblank|show-all|squeeze-blank)$/u },
  head: { letters: 'qv', values: 'nc', numbers: true, long: /^(?:lines|bytes)=-?\w+$/u },
  tail: { letters: 'qvfFr', values: 'nc', numbers: true, long: /^(?:follow|(?:lines|bytes)=[+-]?\w+)$/u },
  wc: { letters: 'lwcmL', long: /^(?:lines|words|bytes|chars)$/u },
  grep: GREP, egrep: GREP, fgrep: GREP, rg: GREP,
  fd: { letters: 'HIuaLsigFp0l', values: 'edtEc', long: /^(?:hidden|no-ignore|absolute-path|glob|full-path|(?:type|extension|exclude|max-depth|color)=.*)$/u },
  sort: { letters: 'nrukbfdhVsgMciz', values: 'kto', long: /^(?:reverse|numeric-sort|unique|human-numeric-sort|version-sort|ignore-case|(?:key|field-separator)=.*)$/u, words: (_words, args) => !args.some(arg => /^-\w+o/u.test(arg)) },
  uniq: { letters: 'cdiu', values: 'fsw', long: /^(?:count|repeated|unique|ignore-case)$/u, words: words => words.length <= 1 },
  cut: { letters: 's', values: 'dfbc', long: /^(?:complement|only-delimited|(?:delimiter|fields|characters|bytes|output-delimiter)=.*)$/u },
  tr: { letters: 'cdsC' },
  diff: { letters: 'urNqywbBiaEds', values: 'UC', numbers: true, long: /^(?:brief|recursive|side-by-side|colou?r|ignore-\w+(?:-\w+)*|unified(?:=\d+)?|new-file|strip-trailing-cr)$/u },
  cmp: { letters: 'sl' }, comm: { letters: 'i', numbers: true }, paste: { letters: 's', values: 'd' }, column: { letters: 'tx', values: 'sc' }, nl: { values: 'bwsn' }, tac: NO_OPTIONS, rev: NO_OPTIONS,
  fold: { letters: 's', values: 'w' }, file: { letters: 'bLiIh', long: /^(?:brief|mime|mime-type)$/u }, stat: { letters: 'xLsr', values: 'fct', long: /^(?:format|printf)=.*$/u },
  du: { letters: 'shackmxLHA', values: 'd', long: /^(?:max-depth=\d+|human-readable|summarize|total|exclude=.*|apparent-size)$/u }, df: { letters: 'hkmTiPla' },
  tree: { letters: 'adfshDiCFpvtrA', values: 'LIP', long: /^(?:gitignore|dirsfirst|noreport|prune|du)$/u },
  jq: { letters: 'rcMsSeCaj', long: /^(?:raw-output|compact-output|slurp|exit-status|sort-keys|tab|raw-input)$/u, words: words => !/\benv\b|\$ENV|\$__|input/u.test(words[0] ?? '') },
  shasum: { letters: 'bcU', values: 'a' }, sha256sum: { letters: 'bc' }, sha1sum: { letters: 'bc' }, sha512sum: { letters: 'bc' }, md5sum: { letters: 'bc' }, md5: { letters: 'qr' }, cksum: NO_OPTIONS,
  strings: { letters: 'a', values: 'n' }, hexdump: { letters: 'Cv', values: 'ns' }, xxd: { letters: 'pib', values: 'lscg', words: words => words.length <= 1 }, od: { letters: 'cbx', values: 'AtNj' },
  basename: { letters: 'a', values: 's' }, dirname: NO_OPTIONS, realpath: { letters: 'emsq' }, readlink: { letters: 'femnq' }, which: { letters: 'a' }, whereis: NO_OPTIONS, where: NO_OPTIONS, type: { letters: 'atpP' },
  uname: { letters: 'asnrmpvo' }, whoami: ALONE, id: { letters: 'ugnG' }, groups: ALONE, pwd: { letters: 'LP' }, uptime: ALONE, sw_vers: { long: /^product(?:Name|Version)$/iu, letters: 'productVersionNamebuild' }, nproc: ALONE, free: { letters: 'hmgb' },
  // `arch` starts the program behind it, and zsh calculates the words of `exit`.
  arch: ALONE, cal: NUMBERS, clear: ALONE, sleep: NUMBERS, wait: NUMBERS, exit: NUMBERS, seq: { letters: 'w', values: 's' }, tput: NO_OPTIONS, locale: { letters: 'a' },
  hostname: { letters: 's', words: words => words.length === 0 }, tty: NO_OPTIONS, jobs: NO_OPTIONS, users: NO_OPTIONS, who: NO_OPTIONS, vm_stat: NO_OPTIONS, pgrep: { letters: 'flaxn', values: 'u' }, netstat: { letters: 'anrltpuv' },
  cd: { words: words => words.filter(word => !/^\/d$/iu.test(word)).length <= 1 }, pushd: { words: words => words.length <= 1 }, popd: NO_OPTIONS,
  date: { letters: 'uIR', words: words => words.every(word => word.startsWith('+')) },
  cp: { letters: 'rRafpvniuL' }, mv: { letters: 'fnvi' }, mkdir: { letters: 'pv' }, touch: { letters: 'acm' }, rm: { letters: 'rfRvdi' }, rmdir: { letters: 'pv' }, tee: { letters: 'a' }, chmod: { letters: 'Rv' },
}

/** Folders whose programs carry the names that the rules know. */
const SYSTEM_PROGRAM = /^(?:\/usr(?:\/local)?|\/opt\/homebrew)?\/s?bin\/[\w.+-]+$|^(?:\.\/)?node_modules\/\.bin\/[\w.-]+$/u
/** Words of a task that can publish or remove something. */
const RISKY_WORD = /release|publish|deploy|upload|destroy|delete|drop|wipe|purge|reset|flush|prod(?:uction)?\b/iu
/** Names that a program of the project must not carry to be rated by its place. */
const SHADOWED = /^(?:git|npm|pnpm|yarn|bun|npx|curl|ssh|scp|sh|bash|zsh|python3?|node|make|cargo|go|sudo)$/u

/** Programs whose words are only printed or compared. */
const ANY_WORDS = /^(?:echo|printf|true|false|:|test|\[)$/u

const CMDLET_READ = /^(?:get-(?:childitem|item|content|process|date|location|command|help|host|module|member|alias|service|random|unique|filehash|culture|timezone|uptime|volume|nettcpconnection|verb|event|job|executionpolicy|psdrive|package|installedmodule)|select-(?:object|string)|measure-object|sort-object|group-object|compare-object|format-(?:table|list|wide|hex)|ft|fl|out-(?:string|host|null|default)|test-path|resolve-path|split-path|join-path|write-(?:output|host|verbose|warning|error|information|debug)|convertto-(?:json|csv)|convertfrom-(?:json|csv)|set-location|push-location|pop-location|start-sleep|import-csv)$/u
const CMDLET_CHANGE = /^(?:remove-item|set-content|add-content|out-file|clear-content|new-item|copy-item|move-item|rename-item|expand-archive|compress-archive|export-csv|tee-object)$/u
/** Cmdlets and programs whose words name files. */
const FILE_CMDLET = /^(?:get-(?:childitem|item|content|filehash)|select-string|import-csv|test-path|resolve-path|set-location|push-location)$/u
/** Files whose content a pattern such as `*.ts` may open; `*` also names `.env` on Windows. */
const TEXT_PATTERN = /\.(?:[cm]?[jt]sx?|json|md|txt|py|rs|go|java|cs|cpp|c|h|hpp|css|scss|html|xml|ya?ml|toml|log|csv|sql|sh|ps1|rb|php|swift|kt|vue|svelte)$/iu
/** Programs that print or copy what is in the files they name. */
const OPENS_FILES = /^(?:cat|head|tail|e?grep|fgrep|rg|sort|uniq|cut|diff|cmp|comm|paste|column|nl|tac|rev|fold|jq|strings|hexdump|xxd|od|g?sed|cp|mv|source|\.)$/u
/** Text that finds passwords or every line. */
const BROAD_SEARCH = /^.{0,2}$|\.[*+]\$?$|key|token|secret|passw|credential|auth/iu

/** Whether the files that a program opens are clear: a pattern such as `*` or a search through every file can reach `.env`. */
function opensNamedFiles({ command, args, inside }: CommandForm): boolean {
  const words = args.filter(arg => !arg.startsWith('-'))
  const searches = /^(?:e?grep|fgrep|rg)$/u.test(command)
  const text = searches || /^(?:jq|g?sed)$/u.test(command) ? 1 : 0
  if (words.slice(text).some(word => /[*?[]/u.test(word) && !(TEXT_PATTERN.test(word) && inside(word)))) return false
  if (!searches || !args.some(arg => /^-\w*[rRu.]|^--(?:recursive|hidden|no-ignore)/u.test(arg))) return true
  return args.some(arg => /^--include=\*\.\w+$/u.test(arg) && TEXT_PATTERN.test(arg)) || (!BROAD_SEARCH.test(words[0] ?? '') && !args.some(arg => /^-\w*[vL]/u.test(arg)))
}

const CMD_PROGRAM = /^(?:cd|chdir|dir|findstr|tree|del|erase|rd|rmdir|copy|move|md|mkdir|type|tasklist|ver|cls|xcopy|where)$/u

/** Whether Windows could read a path as another place than it seems to name. */
function isUnclearPath(path: string): boolean {
  const name = path.replace(/^\$env:\w+/iu, '').replaceAll('\\', '/')
  // Another computer, a short name such as `GIT~1`, a name that ends with a dot, a list, and a drive or stream such as `env:`.
  return /^\/\//u.test(name) || /~\d/u.test(name) || /[^./][. ]+(?:\/|$)/u.test(name) || name.includes(',') || name.replace(/^[A-Za-z]:/u, '').includes(':')
}

/** The words of a cmdlet that name files; a text to search for or to write is none. */
function filesOf(cmdlet: string, args: readonly string[]): readonly string[] {
  const files: string[] = []
  let texts = cmdlet === 'select-string' && !args.some(arg => /^-pattern$/iu.test(arg)) ? 0 : /^(?:set|add)-content$/u.test(cmdlet) && !args.some(arg => /^-value$/iu.test(arg)) ? 1 : -1
  for (const [index, arg] of args.entries()) {
    if (/^-[A-Za-z]/u.test(arg)) continue
    const option = args[index - 1] ?? ''
    if (/^-(?:value|pattern|encoding|delimiter|erroraction|ea|filter|include|exclude|itemtype|type|first|last|skip|tail|head|totalcount|depth|context)$/iu.test(option)) continue
    if (texts === 0) texts = -1
    else {
      files.push(arg)
      if (texts > 0 && !/^-/u.test(option)) texts -= 1
    }
  }
  return files
}

function windowsForm(form: CommandForm, cmdlet: string): boolean | undefined {
  const { command, args } = form
  if (/^(?:cmd|pwsh|powershell)$/u.test(command)) return undefined
  const switches = args.filter(arg => /^\/[A-Za-z]/u.test(arg))
  if (switches.length > 0 && !(CMD_PROGRAM.test(command) && switches.every(arg => /^\/[A-Za-z]{1,2}(?::.*)?$/u.test(arg)))) return false
  if (form.redirects.some(isUnclearPath)) return false
  const changes = CMDLET_CHANGE.test(cmdlet)
  const files = changes || FILE_CMDLET.test(cmdlet) ? filesOf(cmdlet, args) : CMD_PROGRAM.test(command) || PROGRAMS[command] !== undefined ? args : []
  if (files.some(isUnclearPath)) return false
  const opens = /^(?:get-content|select-string|import-csv)$/u.test(cmdlet) || /^(?:cat|grep|findstr)$/u.test(command)
  if (opens && (files.some(path => /[*?[]/u.test(path) && !TEXT_PATTERN.test(path)) || form.upstream.some(before => /^(?:get-childitem|get-item|gci|gi|ls|dir)$/u.test(before)))) return false
  // `Clear-Content src\*` empties many files.
  if (changes && cmdlet !== 'remove-item' && files.some(path => /[*?[]/u.test(path))) return false
  if (/^invoke-/u.test(cmdlet) && args.some(arg => /^(?:file:|\/\/|\\\\)/iu.test(arg))) return false
  if (cmdlet === 'where-object' || cmdlet === 'where' && args.length === 3) {
    return args.length === 3 && /^\w+$/u.test(args[0] ?? '') && /^-(?:i|c)?(?:eq|ne|gt|ge|lt|le|like|notlike|match|notmatch|contains|in)$/iu.test(args[1] ?? '')
  }
  if (cmdlet === 'new-item' && args.some((arg, index) => /^-(?:itemtype|type)$/iu.test(args[index - 1] ?? '') && !/^(?:file|directory)$/iu.test(arg))) return false
  if (CMDLET_READ.test(cmdlet) || changes || cmdlet === 'invoke-webrequest' || cmdlet === 'invoke-restmethod') {
    return args.every((arg, index) => !/^-[A-Za-z]/u.test(arg)
      ? true : (isKnownOption(arg) && !(changes && /^-(?:file|directory|parent|leaf|resolve|s)$/iu.test(arg))) || /^-(?:value|object|pattern)$/iu.test(args[index - 1] ?? ''))
  }
  return undefined
}

/**
 * Whether the rules understand every part of a command.
 * @param form - the command with its place.
 * @param cmdlet - full name of the PowerShell command that it stands for, or its own name.
 * @returns false for an unknown program, option, or combination, so that the reviewer decides.
 */
export function understands(form: CommandForm, cmdlet: string): boolean {
  const { command, args, prefix, windows } = form
  // `timeout 5`, `nice -n 5`, and `env CI=1` start only the command behind them.
  if (prefix.some(word => (word.startsWith('-') && !/^-(?:[nks]|oL|\d+)$/u.test(word)) || !/^(?:[\w.+-]+|[A-Za-z_]\w*=.*)$/su.test(word))) return false
  if (prefix.some(word => /^[A-Za-z_]\w*=/u.test(word) && !isHarmlessSetting(...(word.split(/=(.*)/su) as [string, string])))) return false
  // `env -0` alone prints every variable.
  if (command === '') return prefix.every(word => /^[A-Za-z_]\w*=/u.test(word))
  if (/[/\\]/u.test(form.word) && !SYSTEM_PROGRAM.test(form.word)) return PROGRAMS[command] === undefined && !SHADOWED.test(command) && form.inside(form.word) && staysInProject(form) && !args.some(arg => RISKY_WORD.test(arg))
  // Files of a running program can hold its environment.
  if (args.some(arg => /^\/proc\//u.test(arg))) return false
  if (args.length === 1 && /^(?:--version|-version|-v|-V|--help|version)$/u.test(args[0] ?? '') && !/^(?:env|set|export|command)$/u.test(command)) return true
  const cmdletForm = windows ? windowsForm(form, cmdlet) : undefined
  if (cmdletForm !== undefined) return cmdletForm
  // Some shells calculate the words of these, and `a[$(…)]` runs a command then.
  if (/^(?:printf|test|\[)$/u.test(command) && args.some(arg => arg === '-v' || /`|\$[^\w{?]|\[.*\$/u.test(arg))) return false
  if (ANY_WORDS.test(command)) return true
  if (OPENS_FILES.test(command) && !opensNamedFiles(form)) return false
  // Outside the project, only commands that read by their own rules are known.
  if (PROGRAMS[command] === undefined && !/^(?:git|find|sed|gsed|curl|ssh|scp|command|printenv|ps|lsof|sh|bash|zsh|pwsh|powershell|cmd|set|export|crontab|launchctl|systemctl)$/u.test(command) && !form.inside('.')) return false
  if (PROJECT_TOOL.test(command)) return staysInProject(form) && !args.some(arg => EVAL_FLAG.test(arg) && !/^-[cepx]$/u.test(arg))
  switch (command) {
    case 'git': return gitForm(form)
    case 'npm': case 'pnpm': case 'yarn': case 'bun': case 'npx': case 'pnpx': case 'bunx': return packageForm(form)
    case 'sed': case 'gsed': return sedForm(args)
    case 'find': return findForm(args)
    case 'curl': return curlForm(args)
    case 'ssh': case 'scp': return sshForm(args)
    case 'export': case 'cross-env': {
      const rest = args.findIndex(arg => !arg.includes('='))
      const settings = rest < 0 ? args : args.slice(0, rest)
      return args.length > 0 && (rest < 0 || command === 'cross-env') && settings.every(arg => isHarmlessSetting(...(arg.split(/=(.*)/su) as [string, string])))
    }
    case 'set': return args.every(arg => /^[-+](?:[euxo]+)$|^pipefail$/u.test(arg)) && args.length > 0
    case 'command': return args.length === 2 && /^-[vV]$/u.test(args[0] ?? '')
    case 'printenv': return args.length === 1 && /^(?:PATH|HOME|SHELL|LANG|USER|PWD|NODE_ENV|CI)$/u.test(args[0] ?? '')
    case 'ps': return args.every(arg => /^(?:aux(?:ww?)?|ax|-ef?|-A|-ax|-aux|-f|-u|-p|-o|\d+|(?:\w+=?,)*(?:pid|ppid|command|comm|args|user|cpu|mem|etime|rss|stat)=?)$/u.test(arg))
    case 'lsof': return args.every(arg => /^(?:-[nPt]*|-[nPt]*i(?::\d+|tcp(?::\d+)?)?|-sTCP:LISTEN|-iTCP(?::\d+)?|-p|\d+|:\d+)$/iu.test(arg))
    case 'sh': case 'bash': case 'zsh': case 'pwsh': case 'powershell': case 'cmd':
      return (args.length >= 2 && /^(?:-l?c|-command|\/c)$/iu.test(args[0] ?? '') && (args.length === 2 || !/^(?:ba|z)?sh$/u.test(command))) || (/^[\w./-]+\.(?:sh|ps1)$/u.test(args[0] ?? '') && staysInProject(form))
    case '.': case 'source': return args.length === 1 && staysInProject(form)
    case 'python': case 'python3': case 'node': case 'ruby': case 'deno':
      if (args[0] === '-m') return /^(?:pytest|unittest|mypy|ruff|black|flake8|isort|pylint|coverage|json\.tool|venv|compileall|pip)$/u.test(args[1] ?? '') && staysInProject({ ...form, args: args.slice(2) })
      return /^[\w./][\w./-]*\.\w+$/u.test(args[0] ?? '') && staysInProject(form) && !args.slice(1).some(arg => RISKY_WORD.test(arg))
    case 'make': return args.every(arg => /^(?:-j\d*|-[Bkns]|\w[\w./:-]*)$/u.test(arg)) && staysInProject(form)
    case 'cargo': return args.every(arg => /^(?:\w[\w-]*|-[prvqj]|-j\d+|--(?:release|workspace|all|all-targets|all-features|no-default-features|features|package|lib|bins?|tests?|examples?|quiet|verbose|locked|offline|check|dev|build|target)(?:=[\w,-]+)?|--|\d+)$/u.test(arg))
    case 'go': return args.every(arg => /^(?:\w[\w-]*|\.{1,2}\/[\w./-]*|\w[\w./-]*|\.|-(?:v|race|short|count=\d+|run|run=.*|timeout=\w+|cover|bench=.*))$/u.test(arg)) && !/^(?:run|tool|generate|env)$/u.test(args[0] ?? '') && staysInProject(form)
    case 'pip': case 'pip3': case 'uv': case 'brew': case 'poetry': case 'gem': case 'apt': case 'apt-get':
      if (args[0] === 'run') return /^(?:uv|poetry)$/u.test(command) && understands({ ...form, command: args[1] ?? '', word: args[1] ?? '', args: args.slice(2) }, args[1] ?? '')
      return /^(?:install|uninstall|list|show|sync|add|remove|lock|freeze|check|info|search|outdated|update|upgrade|venv|pip|tree|deps)$/u.test(args[0] ?? '') && args.every(arg => /^(?:\w[\w-]*|\w[\w.-]*(?:\[[\w,-]+\])?(?:[=<>~!]=?[\w.*]+)?|-[rqUyD]|--(?:upgrade|quiet|yes|dev|user|group|frozen|no-cache-dir|editable)|requirements[\w./-]*\.txt)$/u.test(arg))
    case 'crontab': return args.length === 1 && args[0] === '-l'
    case 'launchctl': return args.length > 0 && args[0] === 'list'
    case 'systemctl': return /^(?:status|is-active|is-enabled|list-units)$/u.test(args[0] ?? '') && args.slice(1).every(arg => /^[\w@.]|^--no-pager$/u.test(arg))
  }
  if (SERVICE.test(command)) return serviceForm(form)
  const options = PROGRAMS[command]
  if (options === undefined) return windows && CMD_PROGRAM.test(command)
  const words = wordsOf(joined(args), options)
  return words !== undefined && options.words?.(words, args) !== false
}
