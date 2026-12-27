/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion -- each pattern lists one group of programs or options on one line; each assertion reads a capture group that the matched pattern always has, or an entry whose presence the line above checks. */
/**
 * Ratings for commands that work on this computer: reading, text tools, files, interpreters, wrappers, and system settings.
 * @module @moonweaveai/orsus-experimental-autonomy/shell-local
 */

import {
  changes, createsSettings, develops, everyday, isReleaseName, losesData, needsPerson, needsReview, ratesCode, reads, type CommandCall, type CommandRating,
} from './shell-rating.ts'
import { optionValues, positionals, quoteTokens } from './shell-tokens.ts'

/** Commands that only read files or print facts about this computer. */
const READERS: ReadonlySet<string> = new Set([
  'ls', 'll', 'la', 'cat', 'bat', 'head', 'tail', 'wc', 'ag', 'ack', 'stat', 'file', 'du', 'df', 'cut', 'tr', 'diff', 'cmp', 'comm', 'paste', 'join', 'column', 'fold', 'fmt', 'expand', 'tac', 'rev',
  'less', 'more', 'nl', 'od', 'hexdump', 'xxd', 'strings', 'shasum', 'sha1sum', 'sha256sum', 'sha512sum', 'md5sum', 'md5', 'cksum', 'jq', 'exa', 'eza', 'lsd', 'zcat', 'gzcat', 'zgrep', 'otool', 'nm', 'ldd',
  'tokei', 'cloc', 'scc', 'glow', 'mdcat', 'plutil', 'ffprobe', 'identify', 'exiftool', 'mdls', 'mdfind', 'locate', 'cal', 'bc', 'dc', 'expr', 'factor', 'numfmt', 'base32', 'base64', 'iconv', 'tsort', 'look',
])

/** Commands whose words are not files, so a secret's name among them opens nothing. */
const PRINTERS: ReadonlySet<string> = new Set([
  '', 'pwd', 'cd', 'pushd', 'popd', 'echo', 'printf', 'which', 'where', 'whereis', 'basename', 'dirname', 'realpath', 'readlink', 'uname', 'whoami', 'id', 'groups', 'true', 'false', ':', 'test', '[', '[[', '((',
  'sleep', 'wait', 'exit', 'return', 'break', 'continue', 'shift', 'seq', 'ps', 'lsof', 'uptime', 'sw_vers', 'nproc', 'free', 'tty', 'arch', 'getconf', 'locale', 'vm_stat', 'pgrep', 'jobs', 'fg', 'bg', 'disown',
  'fi', 'done', 'esac', '}', ')', ';;', 'for', 'in', 'unset', 'local', 'declare', 'typeset', 'readonly', 'let', 'read', 'command', 'hash', 'umask', 'ulimit', 'shopt', 'setopt', 'unsetopt', 'autoload', 'ping', 'dig', 'nslookup',
  'host', 'traceroute', 'netstat', 'ifconfig', 'clear', 'reset', 'tput', 'stty', 'last', 'w', 'who', 'users', 'yes', 'dir', 'type', 'man', 'help', 'info', 'tldr', 'history', 'nvidia-smi', 'system_profiler', 'fc-list',
])

const FILE_TOOLS: ReadonlySet<string> = new Set(['mkdir', 'touch', 'rmdir', 'tee', 'mkfifo', 'split', 'csplit'])

/** Tools that work on files of the project. */
const EVERYDAY_TOOLS: ReadonlySet<string> = new Set([
  'ffmpeg', 'pandoc', 'convert', 'magick', 'mogrify', 'sips', 'dot', 'mmdc', 'latexmk', 'pdflatex', 'xelatex', 'lualatex', 'bibtex', 'pdftotext', 'pdftoppm', 'qpdf', 'gs', 'soffice', 'libreoffice', 'rsvg-convert', 'cwebp', 'optipng',
  'pngquant', 'svgo', 'tesseract', 'iconutil', 'protoc', 'buf', 'sqlc', 'swagger', 'openapi-generator', 'xcodebuild', 'xcrun', 'swiftc', 'clang-format', 'ld', 'ar', 'ranlib', 'strip', 'pre-commit', 'lefthook', 'husky', 'direnv', 'hugo',
  'jekyll', 'mkdocs', 'sphinx-build', 'alembic', 'flask', 'django-admin', 'uvicorn', 'gunicorn', 'hypercorn', 'celery', 'streamlit', 'gradio', 'jupyter', 'rails', 'rake', 'artisan', 'php', 'turbo', 'nx', 'gulp', 'grunt', 'just',
  'task', 'kaggle', 'dvc', 'nextflow', 'snakemake', 'adb', 'emulator', 'pod', 'simctl', 'hyperfine', 'wrk', 'ab', 'k6', 'code', 'cursor', 'zed', 'gzip', 'gunzip', 'bzip2', 'bunzip2', 'xz', 'unxz', 'zstd', 'patch', 'dos2unix', 'unix2dos',
  'npm-run-all', 'run-s', 'run-p', 'nodemon', 'pm2', 'http-server', 'serve', 'prisma', 'drizzle-kit', 'next', 'nuxt', 'astro', 'expo', 'ng', 'nest',
])

const SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'ash'])
const INTERPRETER = /^(?:python|python\d(?:\.\d+)?|pypy3?|node|nodejs|deno|bun|perl|ruby|php|lua|luajit|r|rscript|julia|osascript|tclsh|groovy|scala|kotlin|ocaml|elixir|ipython)$/u

const SYSTEM_TOOLS: ReadonlySet<string> = new Set([
  'crontab', 'at', 'batch', 'launchctl', 'systemctl', 'service', 'defaults', 'scutil', 'networksetup', 'pmset', 'spctl', 'csrutil', 'nvram', 'tccutil', 'dscl', 'sysadminctl', 'visudo', 'useradd', 'userdel', 'usermod', 'adduser', 'deluser',
  'groupadd', 'groupdel', 'passwd', 'chpasswd', 'chsh', 'update-rc.d', 'systemsetup', 'softwareupdate', 'kextload', 'kextunload', 'modprobe', 'insmod', 'rmmod', 'mount', 'umount', 'iptables', 'nft', 'ufw', 'pfctl', 'setenforce', 'sysctl',
  'hostnamectl', 'timedatectl', 'loginctl', 'chroot', 'nsenter', 'unshare', 'xattr', 'chflags', 'chattr', 'setfacl', 'profiles', 'fdesetup', 'authselect', 'update-alternatives', 'ldconfig', 'installer', 'pkgutil', 'hostname', 'route', 'arp',
])

const SYSTEM_READ = /^(?:-l|list|print\S*|status|list-\S+|show|is-\S+|cat|read|read-type|find|help|domains|-a|-p|--dns|--get|-listallnetworkservices|-get\S*|--list|--status|--assess|-g|version|--version|blame|dumpstate|managername|-lah?|--pkgs|--pkg-info)$/u

const DATABASE: ReadonlySet<string> = new Set(['psql', 'mysql', 'mariadb', 'sqlite3', 'mongosh', 'mongo', 'redis-cli', 'duckdb', 'clickhouse-client', 'sqlcmd', 'cqlsh', 'influx', 'dropdb', 'createdb', 'pg_restore', 'pg_dump', 'mysqldump', 'mongodump', 'mongorestore'])

function isScriptArgument(arg: string): boolean {
  return !arg.startsWith('-')
}

/** Rate a script file by its name and place. */
function rateScript(call: CommandCall, name: string, script: string, key: string): CommandRating {
  if (isReleaseName(script)) return needsPerson(name, 'risky-shell-pattern', 'merge-deploy', `Running the script '${script}', which by its name releases or removes something,`)
  // The first word behind a script is often the name of its task, such as `manage.py flush`.
  const task = call.args.slice(call.args.indexOf(script) + 1).find(arg => !arg.startsWith('-'))
  if (task !== undefined && losesData(task)) return needsReview(name, 'script-loses-data', 'destructive-shell', `Runs a task that by its name removes data ('${task}').`)
  const extra = { patternKey: `bash:${key}${task === undefined ? '' : ` ${task}`}`, writes: [] }
  if (/[$`]/u.test(script)) return needsReview(name, 'script-file', 'unknown-command', 'Runs a script whose place is computed.')
  return call.inside(script)
    ? everyday(name, 'script-file', 'unknown-command', `Runs the script '${script}' of the project.`, extra)
    : needsReview(name, 'script-file', 'unknown-command', `Runs a script from outside the project ('${script}').`, extra)
}

function rateShell(call: CommandCall): CommandRating {
  const { command, args } = call
  const at = args.findIndex(arg => /^-[A-Za-z]*c[A-Za-z]*$/u.test(arg))
  if (at >= 0) {
    const line = args.slice(at + 1).find(isScriptArgument)
    return line === undefined ? reads(command) : { ...reads(`${command} -c`, { reads: [] }), rule: 'tier0:shell-wrapper', runs: [line], runsOn: 'posix' }
  }
  const script = args.includes('-s') ? undefined : positionals(args, new Set(['-o', '+o', '--rcfile', '--init-file']))[0]
  if (args.length === 1 && args[0] === '--version') return reads(command)
  if (script !== undefined && script !== '-' && !/^<\(/u.test(script)) return rateScript(call, command, script, `${command} ${script}`)
  // Standard input: the analysis of the whole line rates what arrives there.
  return needsReview(command, 'shell-input', 'unknown-command', `Runs commands that '${command}' reads from its input.`, { reads: call.inputs, oneTime: true })
}

const CODE_FLAGS: Readonly<Record<string, RegExp>> = {
  python: /^-[A-Za-z]*c$/u, node: /^(?:-e|-p|-pe|--eval|--print)$/u, perl: /^-[A-Za-z]*[eE]$/u, ruby: /^-[A-Za-z]*e$/u, php: /^-r$/u, lua: /^-e$/u, r: /^-e$/u, julia: /^(?:-e|-E|--eval)$/u, deno: /^eval$/u,
}
const PYTHON_TOOLS = /^(?:pytest|unittest|mypy|ruff|black|flake8|isort|py_compile|compileall|doctest|coverage|pylint|tox|nox|build|timeit|json\.tool|tabnanny|ensurepip|venv|virtualenv|http\.server|site|sysconfig|platform|zipfile|tarfile|cProfile|pdb|uvicorn|flask|django|streamlit|jupyter|ipykernel|sphinx|mkdocs|alembic|celery|playwright|spacy|nltk\.downloader)$/iu

function rateInterpreter(call: CommandCall): CommandRating {
  const { command, args } = call
  if (args.length === 1 && /^(?:-V|-v|--version|-h|--help|version)$/u.test(args[0]!)) return { ...reads(command), rule: 'tier0:version-check' }
  const family = command.replace(/^(?:python|pypy|ipython).*$/u, 'python').replace(/^(?:nodejs|bun)$/u, 'node').replace(/^rscript$/u, 'r').replace(/^luajit$/u, 'lua')
  if (command === 'osascript') return rateAppleScript(call)
  const flag = CODE_FLAGS[family]
  const at = flag === undefined ? -1 : args.findIndex(arg => flag.test(arg))
  if (at >= 0) {
    // `perl -i` changes the files after its program.
    const inPlace = args.some(arg => /^-[A-Za-z]*i/u.test(arg)) && (family === 'perl' || family === 'ruby')
    const rated = ratesCode(command, args[at + 1] ?? '')
    return inPlace ? { ...rated, writes: args.slice(at + 2).filter(isScriptArgument) } : rated
  }
  const module = family === 'python' ? args.indexOf('-m') : -1
  if (module >= 0) {
    const name = args[module + 1] ?? ''
    if (/^(?:pip|twine|poetry|uv|black|pipx)$/iu.test(name)) return { ...reads(`${command} -m ${name}`), reads: [], runs: [quoteTokens([name, ...args.slice(module + 2)])] }
    return PYTHON_TOOLS.test(name) ? develops(`${command} -m ${name}`) : everyday(`${command} -m ${name}`, 'python-module', 'unknown-command', `Runs the Python module '${name}'.`, { patternKey: `bash:${command} -m ${name}` })
  }
  const words = positionals(args, new Set(['-r', '--require', '--import', '--loader', '-C', '--conditions', '-W', '-X', '-I', '-M', '--env-file', '-L', '--allow-read', '--config', '-c']))
  if ((command === 'deno' || command === 'bun') && /^(?:run|test|check|lint|fmt|bench|task|compile|x)$/u.test(words[0] ?? '')) words.shift()
  const [script] = words
  if (args.some(arg => /^(?:--test|--check|--syntax-check)$/u.test(arg)) || /^-[A-Za-z]*c$/u.test(args[0] ?? '')) return develops(command)
  if (command === 'deno' && script === undefined) return develops(command)
  if (script === undefined || script === '-') return needsReview(command, 'shell-input', 'unknown-command', `Runs program text that '${command}' reads from its input.`, { reads: call.inputs, oneTime: true })
  if (/^https?:/u.test(script)) return needsPerson(command, 'remote-exec', 'remote-exec', 'Running a program from the network', { usesInternet: true })
  return rateScript(call, command, script, `${command} ${script}`)
}

function rateAppleScript(call: CommandCall): CommandRating {
  const text = optionValues(call.args, ['-e']).join('\n')
  if (/administrator privileges/iu.test(text)) return needsPerson('osascript', 'privilege:osascript', 'privilege-escalation', 'Asking for administrator rights')
  return needsReview('osascript', 'osascript', 'unknown-command', 'Controls other programs of this computer.', {
    runs: [...text.matchAll(/do shell script\s+"((?:[^"\\]|\\.)*)"/gu)].map(match => match[1]!.replace(/\\(.)/gu, '$1')),
  })
}

/** Commands that `find` starts for every file it finds. */
function rateFind(call: CommandCall): CommandRating {
  const { args } = call
  const first = args.findIndex(arg => /^[-(!]/u.test(arg) && !/^-[HLPEXdsx]$/u.test(arg))
  const places = (first < 0 ? args : args.slice(0, first)).filter(isScriptArgument)
  const roots = places.length === 0 ? ['.'] : places
  const runs: string[] = []
  const writes: string[] = []
  const patterns = new Set(optionValues(args, ['-name', '-iname', '-path', '-ipath', '-wholename', '-regex', '-iregex', '-lname']))
  const [only] = patterns
  const found = only !== undefined && patterns.size === 1 && !only.includes('/') ? only : '*'
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (/^-(?:exec|execdir|ok|okdir)$/u.test(arg)) {
      const end = args.findIndex((word, at) => at > index && (word === ';' || word === '+'))
      const line = args.slice(index + 1, end < 0 ? undefined : end)
      for (const root of roots) runs.push(quoteTokens(line.map(word => word.replaceAll('{}', `${root.replace(/\/+$/u, '')}/${found}`))))
      index = end < 0 ? args.length : end
    } else if (/^-(?:fprint0?|fprintf|fls)$/u.test(arg)) {
      writes.push(args[index + 1] ?? '')
    }
  }
  // A name that a search looks for opens nothing, unless a command then opens the found file.
  const opened = runs.length === 0 ? [] : [...patterns]
  if (args.includes('-delete')) {
    return needsPerson('find', 'find-delete', 'destructive-shell', 'Removing every file that `find` finds', {
      everyday: true, deletes: roots.map(root => `${root.replace(/\/+$/u, '')}/${found}`), forced: true, reads: [...roots, ...opened],
    })
  }
  return reads('find', { runs, writes, reads: [...roots, ...opened] })
}

function rateSed(call: CommandCall): CommandRating {
  const { args } = call
  const scripts = [...optionValues(args, ['-e', '--expression'])]
  const inPlace = args.some(arg => /^-[nErsuz]*i/u.test(arg) || /^--in-place/u.test(arg))
  // BSD `sed -i ''` and `sed -i .bak` take the suffix as a word of its own.
  const suffix = args.findIndex(arg => /^-[nErs]*i$/u.test(arg))
  const words = positionals(suffix >= 0 && /^(?:|\.\w+)$/u.test(args[suffix + 1] ?? '-') ? args.toSpliced(suffix + 1, 1) : args, new Set(['-e', '--expression', '-f', '--file', '-l']))
  if (scripts.length === 0 && optionValues(args, ['-f', '--file']).length === 0) scripts.push(words.shift() ?? '')
  const program = scripts.join('\n')
  const written = [...program.matchAll(/(?:^|[\s;{}\d$/!])[wW]\s+([^\s;}]+)/gu)].map(match => match[1]!)
  const flags = [...program.matchAll(/s([^\w\s\\])(?:\\.|(?!\1)[^\\])*\1(?:\\.|(?!\1)[^\\])*\1([a-zA-Z0-9]*)(?:\s+(\S+))?/gu)]
  for (const match of flags) if (/w/iu.test(match[2]!) && match[3] !== undefined) written.push(match[3])
  if (flags.some(match => match[2]!.includes('e')) || /(?:^|[;{}\n]|\d|\$|\/)\s*e(?:\s+\S|\s*$)/u.test(program)) {
    return needsReview('sed', 'sed-exec', 'unknown-command', '`sed` runs commands that its program names.', { writes: written, reads: words })
  }
  return inPlace
    ? { ...changes('sed', [...words, ...written], { reads: [] }), rule: 'tier1:sed-in-place' }
    : reads('sed', { writes: written, reads: [...words, ...optionValues(args, ['-f', '--file'])] })
}

function rateAwk(call: CommandCall): CommandRating {
  const { args, command } = call
  const words = positionals(args, new Set(['-F', '-v', '-f', '-i', '--assign', '--field-separator', '--file', '--include']))
  const files = optionValues(args, ['-f', '--file'])
  const program = files.length > 0 ? '' : words.shift() ?? ''
  // A pattern such as `/a|b/` is no pipe and no file; a path stands in quotes.
  const code = program.replace(/(^|[{(,~!;&|\n]\s*)\/(?:\\.|[^/\\\n])+\//gu, '$1 ')
  const runs = [...code.matchAll(/\|&?\s*"([^"]*)"|"([^"]*)"\s*\|&?\s*getline|\bsystem\s*\(\s*"([^"]*)"\s*\)/gu)].map(match => match[1] ?? match[2] ?? match[3]!)
  const writes = [...code.matchAll(/>>?\s*"([^"]+)"/gu)].map(match => match[1]!)
  const powers = /\bsystem\s*\((?!\s*"[^"]*"\s*\))|\|&?\s*(?:[^"\s|]|getline\b)|\bprintf?\b[^;}\n]*>\s*(?!"|\s)[^;}\n]/u.test(code.replaceAll('||', ' '))
  if (powers || files.length > 0) return needsReview(command, 'awk-system', 'unknown-command', '`awk` runs commands or writes files that its program computes.', { runs, writes, reads: [...words, ...files] })
  const inPlace = optionValues(args, ['-i', '--include']).includes('inplace')
  return reads(command, { runs, writes: inPlace ? [...writes, ...words] : writes, reads: words })
}

/** Search tools whose first word is a pattern and not a file. */
function rateSearch(call: CommandCall): CommandRating {
  const { args, command } = call
  const valued = new Set(['-e', '--regexp', '-f', '--file', '-m', '--max-count', '-A', '-B', '-C', '--include', '--exclude', '--exclude-dir', '-g', '--glob', '--iglob', '-t', '--type', '-T', '--type-not', '-j', '--threads', '-d', '--max-depth', '--color',
    '--sort', '--sortr', '--context', '-E', '--extension', '--changed-within', '--changed-before', '-S', '--size', '-o', '--owner', '--base-directory', '--search-path', '-M', '-r', '--replace', '--pre', '--pre-glob', '--hostname-bin'])
  if (command === 'fd' || command === 'fdfind') {
    valued.delete('-r')
    const at = args.findIndex(arg => /^(?:-x|--exec|-X|--exec-batch)$/u.test(arg))
    const words = positionals(at < 0 ? args : args.slice(0, at), valued)
    const roots = words.slice(1)
    if (at < 0) return reads(command, { reads: [...roots, ...optionValues(args, ['--search-path', '--base-directory'])] })
    const line = args.slice(at + 1).filter(word => word !== ';')
    const named = line.some(word => word.includes('{')) ? line : [...line, '{}']
    return reads(command, { reads: words, runs: (roots.length === 0 ? ['.'] : roots).map(root => quoteTokens(named.map(word => word.replace(/\{[./]*\}/gu, `${root}/*`)))) })
  }
  if (command !== 'rg' && command !== 'ripgrep') {
    // For grep these are plain switches.
    for (const flag of ['-g', '-t', '-T', '-j', '-E', '-S', '-o', '-M', '-r']) valued.delete(flag)
  }
  const words = positionals(args, valued)
  if (optionValues(args, ['-e', '--regexp', '-f', '--file']).length === 0 && !args.includes('--files')) words.shift()
  const programs = optionValues(args, ['--pre', '--hostname-bin'])
  return programs.length > 0
    ? needsReview(command, 'search-program', 'unknown-command', `'${command}' runs a program for every file.`, { reads: words, runs: programs })
    : reads(command, { reads: [...words, ...optionValues(args, ['-f', '--file'])] })
}

function rateTar(call: CommandCall): CommandRating {
  const { args } = call
  // `tar xzf a.tgz` names its flags without a dash.
  const bundle = /^[A-Za-z]+$/u.test(args[0] ?? '') ? args[0]! : args.filter(arg => /^-[A-Za-z]+$/u.test(arg)).join('')
  const file = optionValues(args, ['-f', '--file'])[0] ?? args[args.findIndex(arg => /^-?[A-Za-z]*f$/u.test(arg)) + 1]
  const folder = optionValues(args, ['-C', '--directory'])
  if (args.some(arg => /^--(?:to-command|checkpoint-action|use-compress-program|rsh-command|info-script|new-volume-script)/u.test(arg)) || /^[^c]*I/u.test(bundle)) {
    return needsReview('tar', 'tar-program', 'unknown-command', '`tar` runs another program.', { writes: folder })
  }
  if (/x/u.test(bundle) || args.some(arg => /^--(?:extract|get)$/u.test(arg))) return changes('tar', folder.length === 0 ? ['.'] : folder, { reads: file === undefined ? [] : [file] })
  const sources = positionals(args, new Set(['-f', '--file', '-C', '--directory', '--exclude', '-T'])).filter(word => word !== file && word !== bundle)
  if (/[cru]/u.test(bundle) || args.includes('--create')) return changes('tar', file === undefined || file === '-' ? [] : [file], { reads: sources })
  return reads('tar')
}

function rateCopyFiles(call: CommandCall): CommandRating {
  const { command, args } = call
  const given = optionValues(args, ['-t', '--target-directory'])
  const names = positionals(args, new Set(['-t', '--target-directory', '-S', '--suffix', ...command === 'install' ? ['-m', '--mode', '-o', '-g', '--owner', '--group'] : []]))
  const target = given[0] ?? (names.length > 1 || command === 'ln' ? names.at(-1) : undefined)
  const sources = given.length > 0 ? names : names.slice(0, -1)
  const writes = target === undefined ? [] : [target]
  if (command === 'mv') return changes('mv', writes, { reads: sources, deletes: sources })
  if (command === 'ln') {
    const far = sources.some(source => !call.inside(source))
    return far && call.inside(target ?? '.')
      ? needsReview('ln', 'link-outside', 'external-file', 'Makes a link from the project to a place outside it.', { writes, reads: sources })
      : changes('ln', names.length === 1 ? [] : writes, { reads: names.length === 1 ? names : sources })
  }
  // `cp .env.example .env` may replace a file with real keys, which the reviewer can see and a path rule cannot.
  if (command === 'cp' && sources.length === 1 && target !== undefined && createsSettings(sources[0]!, target) && call.inside(target)) {
    return needsReview('cp', 'env-from-example', 'config-mutation', 'Creates a settings file from its example.', { reads: [] })
  }
  return changes(command, command === 'install' && args.includes('-d') ? names : writes, { reads: sources })
}

/** Commands that start the command after their own options. */
const RUNNERS: Readonly<Record<string, ReadonlySet<string>>> = {
  watch: new Set(['-n', '--interval']), flock: new Set(['-w', '--timeout', '-E']), busybox: new Set(), 'cross-env': new Set(), dotenv: new Set(['-e', '-c', '-v']), entr: new Set(), parallel: new Set(['-j', '--jobs', '-a', '--arg-file']),
  chronic: new Set(), ts: new Set(), retry: new Set(['-t', '-d']), xvfb: new Set(), 'xvfb-run': new Set(['-s', '-n', '-e']), 'dbus-run-session': new Set(), 'wait-on': new Set(), script: new Set(['-c']), strace: new Set(['-e', '-o', '-p']), dtruss: new Set(), catchsegv: new Set(),
}

const XARGS_VALUES: ReadonlySet<string> = new Set(['-n', '-I', '-P', '-L', '-d', '-s', '-a', '-E', '-J', '-R', '-S', '--max-args', '--replace', '--max-procs', '--delimiter', '--arg-file'])

function rateRunner(call: CommandCall): CommandRating | undefined {
  const { command, args } = call
  if (command === 'xargs') {
    const mark = optionValues(args, ['-I', '-J', '--replace'])[0]
    let at = 0
    while (args[at]?.startsWith('-') === true) at += XARGS_VALUES.has(args[at]!) ? 2 : 1
    const line = args.slice(at)
    if (line.length === 0) return reads('xargs', { reads: [] })
    const found = call.items ?? ['$ITEM']
    return reads('xargs', { reads: [], runs: found.map(item => quoteTokens(mark === undefined ? [...line, item] : line.map(word => word.replaceAll(mark, item)))) })
  }
  if (command === 'concurrently' || command === 'npm-run-all') return { ...reads(command, { reads: [] }), runs: positionals(args, new Set(['-n', '--names', '-c', '--prefix-colors', '-p', '--prefix', '-m'])).filter(word => word.includes(' ')) }
  if (command === 'trap' || command === 'alias') {
    const line = command === 'trap' ? args[0] : args.map(arg => arg.replace(/^[^=]*=?/u, '')).join('; ')
    return reads(command, { reads: [], runs: line === undefined || line === '' || line === '-' ? [] : [line] })
  }
  const valued = RUNNERS[command]
  if (valued === undefined) return undefined
  if (command === 'script') return needsReview('script', 'terminal-record', 'unknown-command', 'Records a terminal session.', { runs: optionValues(args, ['-c']) })
  let at = 0
  while (args[at]?.startsWith('-') === true || (/^(?:cross-env|dotenv)$/u.test(command) && /^\w+=/u.test(args[at] ?? ''))) at += valued.has(args[at]!) ? 2 : 1
  const line = args.slice(command === 'flock' ? at + 1 : at)
  return reads(command, { reads: [], runs: line.length === 0 ? [] : [line.length === 1 ? line[0]! : quoteTokens(line)] })
}

function rateSystem(call: CommandCall): CommandRating | undefined {
  const { command, args } = call
  const [first = ''] = args
  if (command === 'security') {
    return /^(?:list-keychains|default-keychain|find-certificate|find-identity|cms|help|)$/u.test(first) && args.length <= 4
      ? reads('security', { reads: [] })
      : needsPerson(`security ${first}`, 'secrets-command', 'credentials', 'Reading or changing the keychain')
  }
  if (/^(?:pass|gopass|op|bw|lpass|vault|secret-tool|keyctl|ssh-add|gpg|gpg2|ssh-copy-id|age|sops|kinit|dscacheutil)$/u.test(command)) {
    return args.length === 0 || args.every(arg => /^(?:--version|version|--help|help|status|-l|--list-keys|-k|--verify|\S+\.(?:asc|sig))$/u.test(arg))
      ? reads(command, { reads: [] })
      : needsPerson(command, 'secrets-command', 'credentials', `Using stored keys with '${command}'`)
  }
  if (command === 'ssh-keygen') {
    const file = optionValues(args, ['-f'])[0]
    return args.some(arg => /^-(?:l|F|y|B)$/u.test(arg)) ? reads(command) : changes(command, [file ?? '~/.ssh/id_ed25519'], { reads: [] })
  }
  if (command === 'env' || command === 'printenv' || (/^(?:set|export)$/u.test(command) && (args.length === 0 || first === '-p'))) {
    return args.length > 0 && args.every(arg => /^(?:PATH|HOME|SHELL|USER|PWD|LANG|LC_\w+|TERM|TMPDIR|NODE_ENV|CI|EDITOR|VIRTUAL_ENV|JAVA_HOME|GOPATH)$/u.test(arg))
      ? reads(command, { reads: [] })
      : needsReview(command, 'environment-dump', 'credentials', 'Prints environment variables, which can hold keys.', { reads: [] })
  }
  if (/^(?:set|export|setenv)$/u.test(command)) return reads(command, { reads: [] })
  if (SYSTEM_TOOLS.has(command)) {
    if (args.length === 0 && /^(?:mount|hostname|sysctl|launchctl|iptables|pmset|arp)$/u.test(command)) return reads(command, { reads: [] })
    if (command === 'xattr' && !args.some(arg => /^-[A-Za-z]*[wdc]/u.test(arg))) return reads(command)
    const shown = command === 'sysctl' ? !args.some(arg => /=|^-w$/u.test(arg)) : args.some(arg => SYSTEM_READ.test(arg)) && !args.some(arg => /^(?:-r|-e|write|delete|import|load|bootstrap|enable|remove|--set|-s|-F|-A|-D|-I)$/u.test(arg))
    return shown ? reads(command, { reads: [] }) : needsPerson(command, 'system-change', 'privilege-escalation', `Changing system settings with '${command}'`)
  }
  if (command === 'date' && (args.some(arg => /^(?:-s|--set)/u.test(arg)) || args.some(arg => /^\d{8,}/u.test(arg)))) return needsPerson('date', 'system-change', 'privilege-escalation', 'Changing the clock of this computer')
  if (/^(?:shutdown|reboot|halt|poweroff|dd|shred|srm|fdisk|gdisk|parted|sgdisk|wipefs|mkfs|mkfs\..+|newfs\S*|mkswap|cryptsetup|blkdiscard|hdparm)$/u.test(command)) {
    return needsPerson(command, `system-destructive:${command}`, 'destructive-shell', `System command '${command}'`)
  }
  if (command === 'diskutil') {
    return /^(?:list|info|activity|listfilesystems|)$/iu.test(first) ? reads('diskutil', { reads: [] }) : needsPerson('diskutil', 'disk-erase', 'destructive-shell', 'Changing a disk')
  }
  return undefined
}

function rateFiles(call: CommandCall): CommandRating | undefined {
  const { command, args } = call
  if (/^(?:rm|unlink|trash|trash-put|rimraf|gio)$/u.test(command)) {
    const deletes = positionals(command === 'gio' ? args.slice(1) : args)
    const forced = command !== 'rm' && command !== 'unlink' || args.some(arg => /^-[A-Za-z]*[rRf]/u.test(arg) || arg === '--recursive' || arg === '--force')
    if (command === 'gio' && args[0] !== 'trash' && args[0] !== 'remove') return undefined
    return { ...changes(command, [], { deletes, forced, reads: [] }), rule: 'tier1:workspace-file-remove', reason: 'Removes a file of the project.' }
  }
  if (command === 'truncate') return changes(command, [], { deletes: positionals(args, new Set(['-s', '--size', '-r', '--reference'])), forced: true, reads: [] })
  if (command === 'chmod' || command === 'chown' || command === 'chgrp') {
    const [mode = '', ...files] = positionals(args.filter(arg => !/^-[rwxXst]+$/u.test(arg)))
    const broad = command === 'chown' || /^0?[0-7]?77[0-7]$|^[2467][0-7]{3}$|[ugoa]*\+[rwx]*s|[oa]+\+[rx]*w/u.test(mode)
    if (broad) return needsPerson(command, `permission-change:${command}`, 'privilege-escalation', `Broad permission or ownership change ('${command}')`, { writes: files })
    return args.some(arg => /^-[A-Za-z]*R|^--recursive$/u.test(arg))
      ? needsPerson(command, 'recursive-permission-change', 'config-mutation', `Changing the permissions of a whole folder ('${command}')`, { everyday: true, writes: files })
      : everyday(command, 'chmod', 'config-mutation', `Changes file permissions ('${command}').`, { patternKey: `bash:${command}`, writes: files })
  }
  if (/^(?:cp|mv|ln|install)$/u.test(command)) return rateCopyFiles(call)
  if (command === 'tar' || command === 'bsdtar' || command === 'gtar') return rateTar(call)
  if (command === 'zip' || command === '7z' || command === 'rar') {
    const [archive, ...sources] = positionals(args).filter(word => !/^[adextl]$/u.test(word))
    return changes(command, archive === undefined ? [] : [archive], { reads: sources, ...args.some(arg => /^(?:-[A-Za-z]*m|-sdel)$/u.test(arg)) ? { deletes: sources, forced: true } : {} })
  }
  if (command === 'unzip') return args.some(arg => /^-[A-Za-z]*[lptZ]/u.test(arg)) ? reads(command) : changes(command, optionValues(args, ['-d']).concat('.').slice(0, 1), { reads: positionals(args, new Set(['-d', '-x'])).slice(0, 1) })
  if (FILE_TOOLS.has(command)) return changes(command, positionals(args, new Set(['-m', '--mode', '-t', '-d', '-r', '--date', '--reference'])), { reads: [] })
  if (command === 'sort') {
    return args.some(arg => arg.startsWith('--compress-program'))
      ? needsReview('sort', 'sort-program', 'unknown-command', '`sort` runs another program.')
      : reads('sort', { writes: optionValues(args, ['-o', '--output']) })
  }
  if (command === 'uniq') {
    const names = positionals(args, new Set(['-f', '-s', '-w']))
    return reads('uniq', { reads: names.slice(0, 1), writes: names.slice(1, 2) })
  }
  if (command === 'tree') return reads('tree', { writes: optionValues(args, ['-o']) })
  if (command === 'yq' || command === 'dasel') {
    const words = positionals(args, new Set(['-I', '--indent', '-o', '--output-format', '-p', '--input-format', '--from-file']))
    const files = words.slice(/^(?:e|ea|eval|eval-all)$/u.test(words[0] ?? '') ? 2 : 1)
    return reads(command, args.some(arg => /^(?:-[A-Za-z]*i[A-Za-z]*|--inplace|-s|--split-exp)$/u.test(arg)) ? { writes: files, reads: [] } : { reads: files })
  }
  if (command === 'jq' || command === 'gojq') {
    const words = positionals(args, new Set(['--indent', '--arg', '--argjson', '-f', '--from-file', '-L']))
    return reads(command, { reads: [...args.some(arg => /^(?:-f|--from-file)$/u.test(arg)) ? words : words.slice(1), ...optionValues(args, ['--slurpfile', '--rawfile'])] })
  }
  if (command === 'base64' || command === 'xxd') {
    const names = positionals(args, new Set(['-i', '-o', '-l', '-s', '-c', '-w', '-b']))
    return reads(command, { writes: [...optionValues(args, ['-o', '--output']), ...command === 'xxd' ? names.slice(1) : []], reads: [...names.slice(0, 1), ...optionValues(args, ['-i', '--input'])] })
  }
  return undefined
}

function rateMake(call: CommandCall): CommandRating {
  const targets = positionals(call.args, new Set(['-C', '--directory', '-f', '--file', '-j', '-o', '-W', '-I'])).filter(word => !word.includes('='))
  const line = call.args.filter(arg => /^(?:SHELL|\.SHELLFLAGS|MAKEFLAGS)=/u.test(arg))
  if (line.length > 0) return needsReview('make', 'make-program', 'unknown-command', '`make` runs with another shell.')
  if (targets.some(losesData)) return needsReview('make', 'script-loses-data', 'destructive-shell', `Runs a target that by its name removes data ('${targets.join(' ')}').`)
  return targets.some(isReleaseName)
    ? needsPerson('make', 'make-deploy', 'merge-deploy', `Running a release target ('${targets.join(' ')}')`)
    : develops('make', { writes: optionValues(call.args, ['-C', '--directory']) })
}

function rateDatabase(call: CommandCall): CommandRating {
  const { command, args } = call
  const text = args.join(' ')
  const remote = optionValues(args, ['-h', '--host', '-H']).some(host => !/^(?:localhost|127\.0\.0\.1|::1|\/.*)$/u.test(host)) || /:\/\/(?!(?:[^@/\s]*@)?(?:localhost|127\.0\.0\.1|\[::1\]))/u.test(text)
  const changing = /\b(?:drop|truncate|delete|flushall|flushdb|update|alter|grant|dropdatabase|deletemany|shutdown)\b/iu.test(text) || /^(?:dropdb|pg_restore|mongorestore)$/u.test(command) || call.piped || call.inputs.length > 0
  const file = command === 'sqlite3' || command === 'duckdb' ? positionals(args)[0] : undefined
  if (/(?:^|\s)\.(?:shell|system)\b|\\!|copy\s.*\bprogram\b/iu.test(text)) return needsReview(command, 'database-program', 'unknown-command', 'The database client runs another program.')
  if (remote || changing) return needsReview(command, 'database', 'unknown-command', `Changes a database or reaches one on another computer ('${command}').`, { ...file === undefined ? {} : { writes: [file] } })
  return everyday(command, 'database', 'unknown-command', `Queries a local database ('${command}').`, { ...file === undefined ? {} : { writes: [file] }, reads: optionValues(args, ['-f', '--file']) })
}

/**
 * Rate a command that works on this computer.
 * @param call - the command.
 * @returns its rating, or undefined for a program that no rule names.
 */
export function rateLocal(call: CommandCall): CommandRating | undefined {
  const { command, args } = call
  if (command === 'eval') return needsPerson('eval', 'shell-eval', 'destructive-shell', 'Running text as a command (`eval`)')
  if (command === 'cd' || command === 'pushd') return reads(command, { reads: args.filter(isScriptArgument) })
  if (command === '.' || command === 'source') return args[0] === undefined ? reads(command) : { ...rateScript(call, command, args[0], `${command} ${args[0]}`), reads: [args[0]] }
  if (SHELLS.has(command)) return rateShell(call)
  if (INTERPRETER.test(command)) return rateInterpreter(call)
  if (command === 'find' || command === 'gfind') return rateFind(call)
  if (command === 'sed' || command === 'gsed') return rateSed(call)
  if (/^(?:awk|gawk|mawk|nawk)$/u.test(command)) return rateAwk(call)
  if (/^(?:rg|ripgrep|fd|fdfind|grep|egrep|fgrep|ggrep)$/u.test(command)) return rateSearch(call)
  if (command === 'make' || command === 'gmake') return rateMake(call)
  if (DATABASE.has(command)) return rateDatabase(call)
  if (command === 'kill') {
    return args.some((arg, index) => index > 0 && /^-1$/u.test(arg)) || args.at(-1) === '-1'
      ? needsPerson('kill', 'system-destructive:kill', 'destructive-shell', 'Stopping every program')
      : everyday('kill', 'stop-process', 'unknown-command', 'Stops a running program.', { reads: [] })
  }
  if (command === 'pkill' || command === 'killall') return needsReview(command, 'stop-process', 'unknown-command', `Stops running programs by name ('${command}').`, { reads: [] })
  if (command === 'open' || command === 'xdg-open') {
    const [target = ''] = positionals(args, new Set(['-a', '-b', '--args']))
    const plain = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?:[:/]|$)/u.test(target) || (!/^\w+:/u.test(target) && call.inside(target) && !/\.(?:app|command|sh|pkg|dmg|terminal|workflow|scpt)\/?$/iu.test(target))
    return (plain && !args.some(arg => /^-(?:a|b)$/u.test(arg)) ? everyday : needsReview)(command, 'open', 'unknown-command', 'Opens a file or an address on this computer.')
  }
  const found = rateRunner(call) ?? rateSystem(call) ?? rateFiles(call)
  if (found !== undefined) return found
  if (command === 'date') return reads('date', { reads: [] })
  if (PRINTERS.has(command)) return reads(command, { reads: command === 'type' || command === 'dir' ? args.filter(isScriptArgument) : [] })
  if (READERS.has(command)) return reads(command)
  if (command === 'pbcopy' || command === 'say' || command === 'afplay') return develops(command)
  if (command === 'xcrun' && /^(?:notarytool|altool|stapler)$/u.test(args[0] ?? '')) return needsPerson(`xcrun ${args[0]!}`, 'publish', 'merge-deploy', 'Sending an app to Apple', { usesInternet: true })
  if (EVERYDAY_TOOLS.has(command)) {
    if (args.some(arg => isScriptArgument(arg) && isReleaseName(arg) && !/[/.]/u.test(arg))) return needsPerson(command, 'risky-shell-pattern', 'merge-deploy', `Running a release task with '${command}'`)
    const far = args.some(arg => /^(?:[~/]|\.\.\/|[A-Za-z]:\/)/u.test(arg) && !call.inside(arg))
    return (far ? needsReview : everyday)(command, 'project-tool', 'unknown-command', `Works on files of the project ('${command}').`, { patternKey: `bash:${command}` })
  }
  // A path is a script or program of its own.
  if (/^(?:\.{1,2}\/|\/|~\/|[\w.-]+\/)/u.test(call.word)) return rateScript(call, command, call.word, call.word)
  return undefined
}
