/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion -- each pattern lists one group of programs or options on one line; each assertion reads a capture group that the matched pattern always has, or an entry whose presence the line above checks. */
/**
 * Ratings for `git`.
 * @module @moonweaveai/orsus-experimental-autonomy/shell-git
 */

import { develops, everyday, needsPerson, needsReview, reads, type CommandCall, type CommandRating } from './shell-rating.ts'
import { optionValues, positionals, quoteTokens } from './shell-tokens.ts'

const READS: ReadonlySet<string> = new Set([
  'status', 'diff', 'log', 'show', 'rev-parse', 'describe', 'ls-files', 'ls-tree', 'blame', 'annotate', 'shortlog', 'grep', 'cat-file', 'rev-list',
  'merge-base', 'name-rev', 'for-each-ref', 'show-ref', 'check-ignore', 'check-attr', 'diff-tree', 'diff-index', 'diff-files', 'count-objects',
  'version', 'help', 'var', 'whatchanged', 'range-diff', 'cherry', 'fsck', 'verify-commit', 'verify-tag', 'show-branch', '',
])

const LOCAL: ReadonlySet<string> = new Set(['add', 'commit', 'cherry-pick', 'apply', 'am', 'init', 'format-patch', 'archive', 'bundle', 'stage'])

const EVERYDAY: ReadonlySet<string> = new Set([
  'merge', 'rebase', 'reset', 'revert', 'tag', 'branch', 'worktree', 'rm', 'mv', 'notes', 'submodule', 'sparse-checkout', 'bisect', 'gc', 'maintenance',
  'mergetool', 'difftool', 'commit-graph', 'pack-refs', 'repack', 'remote', 'symbolic-ref', 'update-index', 'read-tree', 'write-tree', 'commit-tree', 'lfs',
])

const NETWORK: ReadonlySet<string> = new Set(['fetch', 'pull', 'clone', 'ls-remote'])

/** Settings that change how commits look and run nothing. */
const HARMLESS_SETTING = /^(?:user\.|author\.|committer\.|color\.|advice\.|column\.|init\.defaultbranch|core\.(?:quotepath|autocrlf|eol|safecrlf|longpaths|ignorecase|filemode|abbrev|precomposeunicode)|commit\.gpgsign|tag\.gpgsign|pull\.(?:rebase|ff)|push\.(?:default|autosetupremote)|merge\.(?:conflictstyle|ff)|diff\.(?:algorithm|renames|context|noprefix)|log\.|gc\.auto|fetch\.prune|rebase\.(?:autostash|autosquash)|branch\.[^.]+\.(?:remote|merge|rebase)|protocol\.version|safe\.directory|index\.|status\.)/iu

/** Settings that make Git start a program, send elsewhere, or use other credentials. */
const DANGEROUS_SETTING = /^(?:alias\.|core\.(?:hookspath|pager|editor|sshcommand|fsmonitor|gitproxy|askpass|attributesfile|worktree|bare)|pager\.|credential\.|filter\.|url\.|include|sequence\.editor|gpg\.|diff\.(?:external|[^.]+\.(?:command|textconv))|merge\.[^.]+\.driver|(?:diff|merge)tool\.|remote\.[^.]+\.(?:url|pushurl|receivepack|uploadpack|proxy)|http\.(?:proxy|sslverify|extraheader|cookiefile)|submodule\.[^.]+\.update|uploadpack\.|receive\.|sendemail\.|protocol\.\w+\.allow)/iu

/** Options before the subcommand that take a separate value. */
const GLOBAL_VALUES: ReadonlySet<string> = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env', '--super-prefix'])

/** Options of `commit` and `tag` whose value is a message. */
const MESSAGE_FLAGS = /^(?:-m|--message|-am|-a?s?m|--author|--date|--trailer)$/u

function has(args: readonly string[], ...flags: readonly string[]): boolean {
  return args.some(arg => flags.some(flag => flag.startsWith('--')
    ? arg === flag || arg.startsWith(`${flag}=`)
    : new RegExp(`^-[A-Za-z]*${flag.slice(1)}`, 'u').test(arg) && !arg.startsWith('--')))
}

function rateSetting(args: readonly string[]): CommandRating {
  const [first = '', second] = positionals(args, new Set(['-f', '--file', '--type', '--default', '--blob']))
  const action = /^(?:get|list|set|unset|edit|rename-section|remove-section)$/u.test(first) ? first : undefined
  if (has(args, '-l', '--list', '--get', '--get-all', '--get-regexp', '--get-urlmatch') || action === 'get' || action === 'list'
    || (action === undefined && second === undefined && first !== '' && !has(args, '-e', '--edit', '--unset', '--unset-all', '--add', '--replace-all'))) {
    return reads('git config', { reads: [] })
  }
  const key = action === undefined ? first : second ?? ''
  if (!has(args, '--global', '--system', '--file', '-f', '-e', '--edit') && action !== 'edit' && HARMLESS_SETTING.test(key)) {
    return everyday('git config', 'git-config', 'config-mutation', `Sets the Git option '${key}' for this repository.`, { patternKey: 'bash:git config', reads: [] })
  }
  return needsPerson('git config', 'git-config-write', 'protected-path', 'Modifying Git configuration', { reads: [] })
}

function ratePush(args: readonly string[]): CommandRating {
  const targets = positionals(args, new Set(['-o', '--push-option', '--receive-pack', '--exec', '--repo']))
  const [remote = 'origin', ...refs] = targets
  if (has(args, '--receive-pack', '--exec')) return needsPerson('git push', 'git-push-program', 'remote-exec', 'Starting another program for a push')
  if (has(args, '-f', '--force', '--force-with-lease', '--force-if-includes', '-d', '--delete', '--mirror', '--prune')
    || refs.some(ref => ref.startsWith('+') || ref.startsWith(':'))) {
    return needsPerson('git push', 'git-force-push', 'git-history', 'Overwriting or deleting a branch of a remote repository', { usesInternet: true })
  }
  return needsPerson('git push', 'git-push', 'merge-deploy', 'Pushing commits to a remote repository', {
    usesInternet: true, ...(/^[\w.-]+$/u.test(remote) ? { patternKey: `git-push:${remote}` } : {}), reads: [],
  })
}

/** Arguments that name files whose changes a `checkout` or `restore` throws away. */
function discarded(sub: string, args: readonly string[]): readonly string[] {
  const separator = args.indexOf('--')
  if (separator >= 0) return args.slice(separator + 1)
  const names = positionals(args, new Set(['-b', '-B', '--orphan', '-s', '--source', '--conflict', '-c', '-C']))
  if (sub === 'restore') return names
  // Without `--`, only a name that looks like a file or folder is one.
  return names.filter(name => name === '.' || name === ':/' || name === '*' || /^\.{1,2}\//u.test(name) || /\.\w{1,5}$/u.test(name))
}

function rateDiscard(sub: string, args: readonly string[]): CommandRating | undefined {
  if (has(args, '-f', '--force', '--discard-changes')) {
    return needsPerson(`git ${sub}`, 'git-discard-all', 'git-history', 'Discarding uncommitted changes')
  }
  if (sub === 'switch' || (sub === 'restore' && has(args, '-S', '--staged') && !has(args, '-W', '--worktree'))) return undefined
  const paths = discarded(sub, args)
  if (paths.length === 0) return undefined
  if (paths.some(path => /^(?:\.\/?|:\/.*|\*|\.\/\*)$/u.test(path)) || paths.length > 3) {
    return needsPerson(`git ${sub}`, 'git-discard-all', 'git-history', 'Discarding uncommitted changes')
  }
  return needsReview(`git ${sub}`, 'git-discard', 'git-history', `Discards uncommitted changes in ${paths.join(', ')}.`)
}

/** Commands that Git starts by itself for this call. */
function startedPrograms(sub: string, args: readonly string[]): readonly string[] {
  if (sub === 'rebase') return optionValues(args, ['-x', '--exec'])
  if (sub === 'bisect' && args[0] === 'run') return [quoteTokens(args.slice(1))]
  if (sub === 'submodule' && args.includes('foreach')) return [positionals(args.slice(args.indexOf('foreach') + 1)).join(' ')]
  if (sub === 'difftool' || sub === 'mergetool') return optionValues(args, ['-x', '--extcmd'])
  if (sub === 'grep') return optionValues(args, ['--open-files-in-pager']).concat(args.filter(arg => /^-O./u.test(arg)).map(arg => arg.slice(2)))
  return []
}

function rateSubcommand(sub: string, args: readonly string[]): CommandRating {
  const name = `git ${sub}`.trim()
  // `HEAD:.env` prints a file as it was in a commit.
  const files = args.filter((arg, index) => !arg.startsWith('-') && !MESSAGE_FLAGS.test(args[index - 1] ?? '')).map(arg => arg.replace(/^[^:/]*:(?=.)/u, ''))
  const runs = startedPrograms(sub, args)
  const written = optionValues(args, ['--output', ...(sub === 'archive' || sub === 'format-patch' ? ['-o', '--output-directory'] : [])])
  if (sub === 'push') return ratePush(args)
  if (sub === 'config') return rateSetting(args)
  if (sub === 'credential' || sub.startsWith('credential-')) return needsPerson(name, 'secrets-command', 'credentials', 'Reading or changing stored sign-in data')
  if (sub === 'send-email' || sub === 'request-pull') return needsPerson(name, 'external-send', 'external-send', 'Sending commits by e-mail', { usesInternet: true })
  if (sub === 'reset' && has(args, '--hard', '--merge', '--keep')) {
    return needsPerson('git reset --hard', 'git-reset-hard', 'git-history', 'Discarding uncommitted work with `git reset`')
  }
  if (sub === 'clean') {
    return has(args, '-n', '--dry-run')
      ? reads(name)
      : needsPerson('git clean -f', 'git-clean-force', 'destructive-shell', 'Removing files that Git does not track')
  }
  if (sub === 'branch' && (has(args, '-D') || (has(args, '-d', '--delete') && has(args, '-f', '--force')))) {
    return needsPerson('git branch -D', 'git-branch-force-delete', 'git-history', 'Deleting a branch that is not merged')
  }
  if (sub === 'filter-branch' || sub === 'filter-repo' || sub === 'replace') {
    return needsPerson(name, 'git-history-rewrite', 'git-history', 'Rewriting the Git history')
  }
  if ((sub === 'reflog' && /^(?:expire|delete)$/u.test(args[0] ?? '')) || (sub === 'gc' && has(args, '--prune')) || sub === 'prune' || sub === 'update-ref'
    || (sub === 'stash' && /^(?:drop|clear)$/u.test(args[0] ?? '')) || (sub === 'worktree' && args[0] === 'remove' && has(args, '-f', '--force'))) {
    return needsPerson(name, 'git-discard-all', 'git-history', 'Removing work that Git still keeps')
  }
  if (sub === 'checkout' || sub === 'restore' || sub === 'switch') return rateDiscard(sub, args) ?? { ...develops(name, { reads: files }), rule: 'tier1:git-local' }
  if (READS.has(sub) || sub === 'reflog' || (sub === 'stash' && /^(?:list|show)$/u.test(args[0] ?? ''))) {
    if (has(args, '--ext-diff', '--textconv') && sub !== 'cat-file') return needsReview(name, 'git-ext-diff', 'unknown-command', 'Runs the diff program of the repository.')
    return reads(name, { reads: files, writes: written, runs })
  }
  if ((sub === 'branch' && !has(args, '-d', '-m', '-M', '-c', '-C', '-f', '-u', '--delete', '--move', '--copy', '--force', '--set-upstream-to', '--unset-upstream', '--edit-description')
    && (positionals(args, new Set(['--contains', '--no-contains', '--merged', '--no-merged', '--sort', '--format', '--points-at'])).length === 0 || has(args, '-l', '--list', '--contains')))
    || (sub === 'tag' && (args.length === 0 || has(args, '-l', '--list', '-n', '--contains', '--points-at', '--sort')) && !has(args, '-d', '-f', '--delete', '--force'))
    || (sub === 'remote' && /^(?:|-v|--verbose|show|get-url)$/u.test(args[0] ?? ''))
    || (sub === 'worktree' && args[0] === 'list') || (sub === 'submodule' && /^(?:|status|summary)$/u.test(args[0] ?? ''))
    || (sub === 'notes' && /^(?:|list|show)$/u.test(args[0] ?? '')) || (sub === 'lfs' && /^(?:ls-files|status|env|version)$/u.test(args[0] ?? ''))) {
    return reads(name, { reads: [] })
  }
  if (sub === 'remote' && /^(?:add|set-url)$/u.test(args[0] ?? '')) {
    return needsReview(name, 'git-remote', 'config-mutation', 'Changes where this repository sends commits.', { reads: [] })
  }
  if (sub === 'lfs' && args[0] === 'push') return ratePush(args.slice(1))
  if (LOCAL.has(sub) || sub === 'stash') {
    return { ...develops(name, { reads: sub === 'commit' ? [] : files, writes: written, runs }), rule: 'tier1:git-local' }
  }
  if (NETWORK.has(sub)) {
    if (has(args, '--upload-pack', '-u', '--exec', '-c', '--config', '--template') || args.some(arg => /^\w+::/u.test(arg))) {
      return needsPerson(name, 'git-network-program', 'remote-exec', 'Starting another program or setting for a Git transfer', { usesInternet: true })
    }
    const [, folder] = sub === 'clone' ? positionals(args, new Set(['-b', '--branch', '-o', '--origin', '--depth', '-j', '--jobs', '--filter', '--reference'])) : []
    return everyday(name, `git-network:${sub}`, 'network-write', `Gets commits from a remote repository ('${name}').`, {
      usesInternet: true, patternKey: `bash:${name}`, writes: folder === undefined ? [] : [folder], reads: [],
    })
  }
  if (EVERYDAY.has(sub)) {
    return everyday(name, `git:${sub}`, 'git-history', `Changes the local Git history ('${name}').`, { patternKey: `bash:${name}`, reads: files, runs })
  }
  return needsReview(name, `git:${sub}`, 'git-history', `Git operation ('${name}') requires review.`, { reads: files })
}

/**
 * Rate one `git` command.
 * @param call - the command.
 * @returns its rating, with the options before the subcommand taken into account.
 */
export function rateGit(call: CommandCall): CommandRating {
  let index = 0
  const elsewhere: string[] = []
  const settings: string[] = []
  let program = false
  while (call.args[index]?.startsWith('-') === true) {
    const [flag, joined] = call.args[index]!.split(/=(.*)/su) as [string, string | undefined]
    const takesNext = GLOBAL_VALUES.has(flag) && joined === undefined
    const value = takesNext ? call.args[index + 1] ?? '' : joined ?? ''
    if (/^(?:-C|--git-dir|--work-tree)$/u.test(flag)) elsewhere.push(value)
    if (flag === '-c') settings.push(value)
    if (flag === '--config-env' || (flag === '--exec-path' && joined !== undefined)) program = true
    index += takesNext ? 2 : 1
  }
  const sub = call.args[index]?.toLowerCase() ?? ''
  const rated = rateSubcommand(sub, call.args.slice(index + 1))
  if (program || settings.some(setting => DANGEROUS_SETTING.test(setting))) {
    return needsPerson(rated.name!, 'git-config-write', 'remote-exec', 'Running Git with a setting that starts another program')
  }
  const outside = elsewhere.find(path => !call.inside(path))
  if (outside !== undefined && rated.tier > 0) {
    // What the reviewer may allow here changes the user's work in another project there.
    return rated.tier < 3
      ? needsPerson(rated.name!, 'git-outside-workspace', 'external-file', `Changing another repository ('${outside}')`)
      : needsPerson(rated.name!, 'git-outside-destructive', rated.impactScope, `Discarding or sending work of another repository ('${outside}')`)
  }
  if (settings.some(setting => !HARMLESS_SETTING.test(setting)) && rated.tier < 2) {
    return needsReview(rated.name!, 'git-setting', 'config-mutation', 'Runs Git with a changed setting.', { reads: rated.reads ?? [] })
  }
  return elsewhere.length === 0 || rated.tier >= 2 ? rated : { ...rated, reads: [...rated.reads ?? [], ...elsewhere.filter(path => path !== '')] }
}
