/* oxlint-disable @stylistic/max-len -- each pattern lists one group of names on one line. */
/**
 * The parts that every command rule shares: how a rule states its result, and which names count as a release or as build output.
 * @module @moonweaveai/orsus-experimental-autonomy/shell-rating
 */

import type { RiskImpactScope, RiskTier } from './risk-policy.ts'

/** What a rule says about one command. */
export interface CommandRating {
  /** Command with its verb, for reasons and audit records. */
  readonly name?: string
  readonly tier: RiskTier
  readonly impactScope: RiskImpactScope
  readonly rule: string
  readonly reason: string
  readonly usesInternet?: boolean
  /** At tier 2 or 3: whether the command runs when the reviewer gives no clear answer. */
  readonly everyday?: boolean
  /** Name of the similar commands that a lasting answer covers; the exact command by default. */
  readonly patternKey?: string
  /** Files the command changes, as written. */
  readonly writes?: readonly string[]
  /** Files the command removes, as written. */
  readonly deletes?: readonly string[]
  /** Whether it removes folders, or files without a question. */
  readonly forced?: boolean
  /** Files the command opens; every argument that looks like a path by default. */
  readonly reads?: readonly string[]
  /** Whether the same text can do something else next time, so that no lasting answer covers it. */
  readonly oneTime?: boolean
  /** Commands that it runs, rated by themselves. */
  readonly runs?: readonly string[]
  /** System whose shell reads `runs`, when it is not the one of this command. */
  readonly runsOn?: 'posix' | 'windows'
}

/** One command as a rule sees it. */
export interface CommandCall {
  readonly raw: string
  readonly command: string
  /** Program as written, with its folder and ending. */
  readonly word: string
  readonly args: readonly string[]
  /** Files redirected into the command with `<`. */
  readonly inputs: readonly string[]
  /** Whether another command writes into this one. */
  readonly piped: boolean
  /** Names that the command before the pipe prints, as paths; undefined when they are not known. */
  readonly items: readonly string[] | undefined
  /** Whether a path lies inside the working directory or a directory for temporary files. */
  readonly inside: (path: string) => boolean
  /** Rate another command line in the same place. */
  readonly rate: (command: string) => { readonly tier: RiskTier; readonly reason: string }
}

type Extra = Partial<Omit<CommandRating, 'tier' | 'impactScope' | 'rule' | 'reason'>>

/**
 * A command that changes nothing.
 * @param name - command.
 * @param extra - further facts.
 * @returns a tier 0 rating.
 */
export function reads(name: string, extra: Extra = {}): CommandRating {
  return { name, tier: 0, impactScope: 'read-only', rule: 'tier0:read-only-shell', reason: `Read-only command ('${name}').`, ...extra }
}

/**
 * A command that reads from a service.
 * @param name - command.
 * @param patternKey - name of the similar reads.
 * @returns a tier 1 rating.
 */
export function readsRemote(name: string, patternKey: string): CommandRating {
  return {
    name, tier: 1, impactScope: 'web-read', rule: 'tier1:remote-read', reason: `Reads from a service ('${name}').`, usesInternet: true, patternKey,
  }
}

/**
 * A build, test, or format command of the project.
 * @param name - command.
 * @param extra - further facts.
 * @returns a tier 1 rating.
 */
export function develops(name: string, extra: Extra = {}): CommandRating {
  return { name, tier: 1, impactScope: 'dev-command', rule: 'tier1:dev-command', reason: `Routine project command ('${name}').`, ...extra }
}

/**
 * A command whose effect is the files it writes.
 * @param name - command.
 * @param writes - files it writes.
 * @param extra - further facts.
 * @returns a tier 1 rating; the files are rated by themselves.
 */
export function changes(name: string, writes: readonly string[], extra: Extra = {}): CommandRating {
  return {
    name, tier: 1, impactScope: 'workspace', rule: `tier1:workspace-op:${name}`, reason: `Changes files ('${name}').`, writes, ...extra,
  }
}

/**
 * A command that the reviewer sees and that runs when it gives no clear answer.
 * @param name - command.
 * @param rule - part of the rule after `tier2:`.
 * @param impactScope - what it affects.
 * @param reason - why it is not at a lower tier.
 * @param extra - further facts.
 * @returns a tier 2 rating.
 */
export function everyday(name: string, rule: string, impactScope: RiskImpactScope, reason: string, extra: Extra = {}): CommandRating {
  return { name, tier: 2, impactScope, rule: `tier2:${rule}`, reason, everyday: true, ...extra }
}

/**
 * A command that runs only when the reviewer allows it.
 * @param name - command.
 * @param rule - part of the rule after `tier2:`.
 * @param impactScope - what it affects.
 * @param reason - what to look at.
 * @param extra - further facts.
 * @returns a tier 2 rating.
 */
export function needsReview(name: string, rule: string, impactScope: RiskImpactScope, reason: string, extra: Extra = {}): CommandRating {
  return { name, tier: 2, impactScope, rule: `tier2:${rule}`, reason, ...extra }
}

/**
 * A command that only a person allows.
 * @param name - command.
 * @param rule - part of the rule after `tier3:`.
 * @param impactScope - what it affects.
 * @param reason - what happens.
 * @param extra - further facts.
 * @returns a tier 3 rating.
 */
export function needsPerson(name: string, rule: string, impactScope: RiskImpactScope, reason: string, extra: Extra = {}): CommandRating {
  return { name, tier: 3, impactScope, rule: `tier3:${rule}`, reason: `${reason}.`, ...extra }
}

const ROUTINE_FIRST_WORD = /^(?:build|test|tests|lint|check|typecheck|types|format|fmt|dev|start|serve|watch|verify|validate|e2e|unit|docs?|generate|gen|clean|bench|coverage|install|setup|ci)$/u
const REHEARSAL_WORD = /^(?:dry|dryrun|check|checks|checker|verify|validate|test|tests|notes|changelog|config|status|list|diff|plan)$/u
const RELEASE_WORD = /^(?:deploy|deployment|publish|release|destroy|nuke|wipe|rollback|promote)$/u

/**
 * Whether the name of a script says that it publishes, deploys, or wipes something.
 * @param name - script name or path, such as `deploy:prod` or `scripts/release.sh`.
 * @returns false for names such as `build:release` and `deploy-check` that only prepare or verify.
 */
export function isReleaseName(name: string): boolean {
  const base = name.replaceAll('\\', '/').replace(/^.*\//u, '').replace(/\.\w{1,4}$/u, '')
  const words = base.replace(/([a-z])([A-Z])/gu, '$1-$2').toLowerCase().split(/[:._\-\s]+/u)
  if (/drop-db|migrate-prod/iu.test(base)) return true
  if (ROUTINE_FIRST_WORD.test(words[0] ?? '') || words.some(word => REHEARSAL_WORD.test(word))) return false
  return words.some(word => RELEASE_WORD.test(word))
}

/**
 * Whether the name of a script or a word of its command says that it empties a database or a folder.
 * @param name - script name or word.
 * @returns true for names such as `db:reset`.
 */
export function losesData(name: string): boolean {
  return /(?:^|[:._-])(?:reset|drop|purge|truncate|flush|erase)(?:$|[:._-])|accept-data-loss/iu.test(name)
}

/**
 * Whether a copy creates the settings file of a project from its example.
 * @param source - copied file.
 * @param target - new file.
 * @returns true for `.env.example` to `.env`; the target may still hold real keys, which the reviewer can see.
 */
export function createsSettings(source: string, target: string): boolean {
  return /\.env\.(?:example|sample|template|dist)$/iu.test(source) && /(?:^|\/)\.env(?:\.\w+)?$/u.test(target)
}

const REGENERABLE_FOLDER = /^(?:node_modules|dist|build|out|target|coverage|htmlcov|storybook-static|__pycache__|deriveddata|tmp|temp|\.(?:next|nuxt|output|cache|turbo|vite|parcel-cache|svelte-kit|angular|astro|tsbuildinfo|pytest_cache|mypy_cache|ruff_cache|tox|nyc_output|gradle|venv|eslintcache|coverage|ds_store|tmp))$/iu
const REGENERABLE_FILE = /\.(?:log|tmp|temp|pyc|pyo|tsbuildinfo|o|obj|class|swp)$/iu

/**
 * Whether a tool makes a file or folder again, so that removing it loses no work.
 * @param path - path relative to the working directory.
 * @returns true for build output, caches, installed packages, and logs.
 */
export function isRegenerable(path: string): boolean {
  const parts = path.split('/').filter(part => part !== '' && part !== '.')
  return parts.some(part => REGENERABLE_FOLDER.test(part)) || REGENERABLE_FILE.test(parts.at(-1) ?? '')
}

/** Text of a program that starts commands, opens connections, removes files, or reads the environment. */
const POWERFUL_CODE = /rmtree|\bunlink|\brmdir|\brm(?:Sync)?\s*\(|\bremove(?:dirs)?\s*\(|\bsystem\s*\(|\bpopen|subprocess|child_process|\bexec\w*\s*[(`]|\bspawn|\beval\s*\(|\bsocket|requests?\b|urllib|httpx|aiohttp|\bfetch\s*\(|https?:|net\.|environ|process\.env|\bENV\b|expanduser|Path\.home|homedir|\bopen\s*\([^)]*,\s*(?:mode\s*=\s*)?['"][^'"]*[wax+]|\bwrite\w*\s*\(|\brename\w*\s*\(|\btruncate|\bchmod|\bchown|\bkill|ctypes|\bimport_module|__import__|FileUtils|File\.(?:delete|write)|Net::|\bqx?\b\s*[{(/]|`/iu

/**
 * Rate program text that an interpreter gets on its command line or from a here-document.
 * @param name - interpreter.
 * @param code - program text.
 * @returns everyday for text that only computes and prints; otherwise the reviewer decides. Paths in the text are read.
 */
export function ratesCode(name: string, code: string): CommandRating {
  const paths = [...code.matchAll(/['"`]((?:[~./]|[A-Za-z]:)[^'"`\n]*)['"`]/gu)].map(match => match[1] ?? '')
  return POWERFUL_CODE.test(code)
    ? needsReview(name, 'inline-code', 'unknown-command', `'${name}' runs program text that reaches files, commands, or the network.`, { reads: paths })
    : everyday(name, 'inline-code', 'unknown-command', `'${name}' runs program text from the command line.`, { reads: paths })
}
