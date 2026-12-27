/* oxlint-disable @stylistic/max-len, typescript/no-non-null-assertion -- each pattern lists one group of programs or options on one line; each assertion reads a capture group that the matched pattern always has, or an entry whose presence the line above checks. */
/**
 * Ratings for commands that reach other computers: transfers, GitHub, clouds, containers, and package registries.
 * @module @moonweaveai/orsus-experimental-autonomy/shell-remote
 */

import { classifyUrl } from './path-guard.ts'
import {
  develops, everyday, isReleaseName, losesData, needsPerson, needsReview, reads, readsRemote, type CommandCall, type CommandRating,
} from './shell-rating.ts'
import { optionValues, positionals, quoteTokens } from './shell-tokens.ts'

const SECRET_REFERENCE = /\$\{?\w*(?:TOKEN|KEY|SECRET|PASS|AUTH|CREDENTIAL)\w*|authorization:|x-api-key:|cookie:/iu
const COMPUTED = /[$`]/u
/** Longest address, in characters, that counts as a page address and not as a carrier of data. */
const MAX_PLAIN_ADDRESS_LENGTH = 200

/** Sending a file to a host that a person has not named for it. */
function uploads(name: string, host: string | undefined): CommandRating {
  return needsPerson(name, 'upload', 'external-send', `Sending files to ${host ?? 'another computer'} ('${name}')`, {
    usesInternet: true, ...host === undefined || COMPUTED.test(host) ? {} : { patternKey: `send:${host.toLowerCase()}` },
  })
}

interface Transfer {
  readonly address: string | undefined
  readonly sendsFile: boolean
  readonly sendsText: boolean
  readonly writes: readonly string[]
  readonly reads: readonly string[]
}

function rateTransfer(name: string, transfer: Transfer): CommandRating {
  const address = transfer.address === undefined || /^\w+:\/\//u.test(transfer.address) ? transfer.address : `http://${transfer.address}`
  const { kind, host } = address === undefined || COMPUTED.test(address.split(/[?#]/u)[0]!) ? { kind: 'invalid' as const, host: undefined } : classifyUrl(address)
  const files = { writes: transfer.writes, reads: transfer.reads }
  if (kind === 'local') return develops(name, { ...files })
  if (host === '169.254.169.254' || host === 'file' || /^metadata\./u.test(host ?? '')) {
    return needsPerson(name, 'metadata-address', 'credentials', `Reading '${host}', which holds sign-in data of this computer,`, { usesInternet: true })
  }
  if (transfer.sendsFile) return { ...uploads(name, host), ...files }
  const patternKey = host === undefined ? undefined : `${transfer.sendsText ? 'send' : 'web'}:${host}`
  const shared = { ...files, usesInternet: true, ...patternKey === undefined ? {} : { patternKey } }
  if (transfer.sendsText || kind !== 'public') {
    return needsReview(name, `network-cli:${name}`, 'network-write', `Network command '${name}'${host === undefined ? '' : ` to ${host}`} requires review.`, shared)
  }
  const plain = address!.length <= MAX_PLAIN_ADDRESS_LENGTH && !COMPUTED.test(address!)
  return (plain ? everyday : needsReview)(name, `network-cli:${name}`, 'network-write', `Reads from ${host} ('${name}').`, shared)
}

const CURL_VALUES: ReadonlySet<string> = new Set([
  '-X', '--request', '-d', '--data', '--data-raw', '--data-binary', '--data-urlencode', '--data-ascii', '--json', '-F', '--form', '--form-string', '-T',
  '--upload-file', '-H', '--header', '-o', '--output', '--output-dir', '-u', '--user', '-A', '--user-agent', '-e', '--referer', '-b', '--cookie', '-c',
  '--cookie-jar', '-K', '--config', '-w', '--write-out', '-m', '--max-time', '--connect-timeout', '--retry', '--retry-delay', '--retry-max-time', '-x',
  '--proxy', '--resolve', '--cacert', '--cert', '--key', '-D', '--dump-header', '-r', '--range', '-C', '--continue-at', '--limit-rate', '--url', '-y', '-Y', '-z',
  '-E', '--interface', '--max-redirs', '--unix-socket', '--connect-to', '--ciphers', '--url-query', '--oauth2-bearer', '--stderr', '--trace', '--trace-ascii',
])

function rateCurl(call: CommandCall): CommandRating {
  // `-sSLo file` joins flags; the last one takes the value.
  const args = call.args.flatMap(arg => /^-[A-Za-z]{2,}$/u.test(arg) && /[dFToXHubcKwmxDrCAe]$/u.test(arg) && !/^-[dFToXHubcKwmxDrCAe]/u.test(arg)
    ? [arg.slice(0, -1), `-${arg.at(-1)!}`] : [arg])
  if (args.length === 1 && /^(?:-V|--version|-h|--help)$/u.test(args[0]!)) return reads('curl')
  const data = optionValues(args, ['-d', '--data', '--data-ascii', '--data-binary', '--data-urlencode', '--json'])
  const forms = optionValues(args, ['-F', '--form'])
  const raw = optionValues(args, ['--data-raw', '--form-string', '--url-query'])
  const uploaded = optionValues(args, ['-T', '--upload-file'])
  const headers = optionValues(args, ['-H', '--header', '-u', '--user', '-b', '--cookie', '--oauth2-bearer'])
  const method = optionValues(args, ['-X', '--request']).at(-1)?.toUpperCase()
  const sent = [
    ...data.filter(value => /^[^=]*@/u.test(value)).map(value => value.slice(value.indexOf('@') + 1)),
    ...forms.filter(value => /=[@<]/u.test(value)).map(value => value.replace(/^[^=]*=[@<]/u, '').replace(/;.*$/u, '')),
    ...uploaded,
  ]
  const config = optionValues(args, ['-K', '--config'])
  const addresses = [...optionValues(args, ['--url']), ...positionals(args, CURL_VALUES)]
  const rated = addresses.map(address => rateTransfer('curl', {
    address,
    // `@-` sends what the command before the pipe prints.
    sendsFile: sent.some(file => file !== '-') || (sent.length > 0 && (call.piped || call.inputs.length > 0)),
    sendsText: data.length + raw.length + config.length > 0 || forms.length > 0 || headers.some(value => SECRET_REFERENCE.test(value) || COMPUTED.test(value))
      || headers.length > optionValues(args, ['-H', '--header']).length || (method !== undefined && method !== 'GET' && method !== 'HEAD'),
    writes: [...optionValues(args, ['-o', '--output', '-D', '--dump-header', '-c', '--cookie-jar', '--trace', '--trace-ascii', '--stderr']), ...optionValues(args, ['--output-dir'])]
      .filter(path => path !== '-'),
    reads: [...sent, ...config, ...optionValues(args, ['--key', '--cert', '-E'])],
  }))
  return worst(rated) ?? needsReview('curl', 'network-cli:curl', 'network-write', 'Network command \'curl\' without a readable address.', { usesInternet: true })
}

/** The rating with the highest tier; among equals the first that needs more attention. */
function worst(ratings: readonly CommandRating[]): CommandRating | undefined {
  const weight = (rating: CommandRating): number => rating.tier * 2 + (rating.everyday === true ? 0 : 1)
  return ratings.toSorted((a, b) => weight(b) - weight(a))[0]
}

function rateWget(call: CommandCall): CommandRating {
  const { args } = call
  if (args.length === 1 && args[0]!.startsWith('-')) return reads('wget')
  const files = optionValues(args, ['--post-file', '--body-file'])
  const method = optionValues(args, ['--method']).at(-1)?.toUpperCase()
  const folder = optionValues(args, ['-P', '--directory-prefix'])
  const valued = new Set(['-O', '--output-document', '-P', '--directory-prefix', '-o', '-a', '--header', '-U', '-t', '-T', '-w', '-l', '-i', '-e', '--method'])
  // `-qO-` prints the page.
  const printed = args.flatMap(arg => /^-[a-zA-Z]+O/u.test(arg) ? [arg.replace(/^-[a-zA-Z]+O/u, '')] : [])
  return worst(positionals(args, valued).map(address => rateTransfer('wget', {
    address,
    sendsFile: files.length > 0,
    sendsText: optionValues(args, ['--post-data', '--body-data', '-e', '-i']).length > 0 || (method !== undefined && method !== 'GET')
      || optionValues(args, ['--header']).some(value => SECRET_REFERENCE.test(value) || COMPUTED.test(value)),
    writes: [...optionValues(args, ['-O', '--output-document', '-o', '-a']), ...printed, ...folder].filter(path => path !== '-' && path !== ''),
    reads: files,
  }))) ?? needsReview('wget', 'network-cli:wget', 'network-write', 'Network command \'wget\' without a readable address.', { usesInternet: true })
}

function rateHttpie(call: CommandCall): CommandRating {
  const words = positionals(call.args, new Set(['-a', '--auth', '-o', '--output', '--session', '--proxy', '--timeout', '-p', '--print', '-s', '--style']))
  const method = /^[A-Z]+$/u.test(words[0] ?? '') ? words.shift()! : undefined
  const [address, ...items] = words
  return rateTransfer(call.command, {
    address,
    sendsFile: items.some(item => /(?:^|[^\\])(?::?=)?@/u.test(item)) || call.inputs.length > 0,
    sendsText: (method !== undefined && !/^(?:GET|HEAD|OPTIONS)$/u.test(method)) || items.some(item => /(?<!=)=(?!=)|:=/u.test(item) || SECRET_REFERENCE.test(item)) || call.piped,
    writes: optionValues(call.args, ['-o', '--output']),
    reads: items.filter(item => item.includes('@')).map(item => item.slice(item.indexOf('@') + 1)),
  })
}

const SSH_VALUES: ReadonlySet<string> = new Set(['-i', '-p', '-l', '-o', '-F', '-J', '-L', '-R', '-D', '-b', '-c', '-E', '-e', '-I', '-m', '-O', '-Q', '-S', '-W', '-w', '-B'])

/** Options with which `ssh` and its relatives start another program on this computer. */
function startsLocalProgram(args: readonly string[]): boolean {
  return args.some(arg => /(?:Proxy|Local)Command\s*[= ]|KnownHostsCommand|PermitLocalCommand/iu.test(arg))
}

function rateSsh(call: CommandCall): CommandRating {
  const [target, ...remote] = positionals(call.args, SSH_VALUES)
  if (target === undefined) return needsReview('ssh', 'network-cli:ssh', 'network-write', 'Opens a connection to another computer.', { usesInternet: true, reads: [] })
  if (startsLocalProgram(call.args)) return needsPerson('ssh', 'ssh-program', 'remote-exec', 'Starting another program for an SSH connection', { usesInternet: true })
  // Options stand before the host, so everything after it is the remote command.
  const command = call.args.slice(call.args.indexOf(target) + 1).join(' ')
  const host = target.replace(/^ssh:\/\//u, '')
  if (call.piped) return needsPerson('ssh', 'upload', 'external-send', `Sending the output of another command to ${host}`, { usesInternet: true, reads: [] })
  const extra = { usesInternet: true, reads: [], ...COMPUTED.test(host) ? {} : { patternKey: `ssh:${host.toLowerCase()}` } }
  const inner = remote.length === 0 ? undefined : call.rate(command)
  return inner !== undefined && inner.tier >= 3
    ? needsPerson('ssh', 'remote-change', 'destructive-shell', `Running a high-impact command on ${host}`, { usesInternet: true, reads: [] })
    : needsReview('ssh', 'network-cli:ssh', 'network-write', `Runs a command on ${host}.`, extra)
}

const REMOTE_PATH = /^(?!\w:[\\/])(?:rsync:\/\/)?(?:[^/@\s]+@)?([^/:\s]+):/u

function rateCopy(call: CommandCall): CommandRating {
  const { command, args } = call
  const valued = new Set([...SSH_VALUES, '--exclude', '--include', '--rsh', '--port', '--exclude-from', '--files-from', '--filter', '-f', '-M', '--bwlimit', '-P', '-C'])
  if (command === 'scp') valued.delete('-C')
  // For rsync these are plain switches.
  if (command === 'rsync') for (const flag of ['-c', '-p', '-l', '-o', '-L', '-R', '-D', '-b', '-I', '-m', '-O', '-S', '-W', '-P', '-C', '-i', '-E', '-F']) valued.delete(flag)
  const names = positionals(args, valued)
  const target = names.at(-1) ?? ''
  if (startsLocalProgram(args) || optionValues(args, ['-S', '--rsync-path']).length > 0 || optionValues(args, ['-e', '--rsh']).some(value => !/^ssh(?:\s|$)/u.test(value))) {
    return needsPerson(command, 'ssh-program', 'remote-exec', `Starting another program for '${command}'`, { usesInternet: true })
  }
  const remoteTarget = REMOTE_PATH.exec(target)?.[1]
  const sources = names.slice(0, -1)
  if (remoteTarget !== undefined) return { ...uploads(command, remoteTarget), reads: sources }
  const remoteSource = sources.map(source => REMOTE_PATH.exec(source)?.[1]).find(host => host !== undefined)
  if (remoteSource !== undefined) {
    return needsReview(command, `network-cli:${command}`, 'network-write', `Copies files from ${remoteSource}.`, {
      usesInternet: true, writes: [target], reads: [], patternKey: `ssh:${remoteSource.toLowerCase()}`,
    })
  }
  if (command !== 'rsync') return needsReview(command, `network-cli:${command}`, 'network-write', `Network command '${command}' requires review.`, { usesInternet: true })
  const removes = args.some(arg => /^--(?:del|delete\S*|remove-source-files)$/u.test(arg))
  return {
    name: 'rsync', tier: 1, impactScope: 'workspace', rule: 'tier1:workspace-op:rsync', reason: 'Copies files.', writes: [target], reads: sources,
    ...(removes ? { deletes: args.includes('--remove-source-files') ? names : [`${target.replace(/\/*$/u, '')}/*`], forced: true } : {}),
  }
}

function rateNetcat(call: CommandCall): CommandRating {
  const { command, args } = call
  const flags = args.filter(arg => /^-[A-Za-z]+$/u.test(arg)).join('')
  if (/[ec]/u.test(flags) || args.some(arg => /^--(?:exec|sh-exec|lua-exec)/u.test(arg))) {
    return needsPerson(command, 'network-shell', 'remote-exec', 'Connecting a program to the network', { usesInternet: true })
  }
  const [host] = positionals(args, new Set(['-w', '-p', '-s', '-i', '-q', '-x', '-X']))
  if (flags.includes('z') || (host !== undefined && classifyUrl(`http://${host}`).kind === 'local')) return develops(command)
  if (call.piped || call.inputs.length > 0) return uploads(command, host)
  return needsReview(command, `network-cli:${command}`, 'network-write', `Network command '${command}' requires review.`, { usesInternet: true })
}

const GH_VALUES: ReadonlySet<string> = new Set([
  '-R', '--repo', '--hostname', '-t', '--title', '-b', '--body', '-F', '--body-file', '-L', '--limit', '-s', '--state', '-l', '--label', '-a', '--assignee', '-A', '--author',
  '-B', '--base', '-H', '--head', '-q', '--jq', '--json', '-T', '--template', '-S', '--search', '-w', '--workflow', '-j', '--job', '-n', '--notes', '-X', '--method', '-f',
  '--raw-field', '--field', '--input', '-r', '--reviewer', '-m', '--milestone', '-p', '--project', '-c', '--comment', '-D', '--dir', '-O', '--output', '-e', '--env', '-o', '--org',
])

function rateGh(call: CommandCall): CommandRating {
  const { args } = call
  const [group = '', verb = ''] = positionals(args, GH_VALUES).map(word => word.toLowerCase())
  const name = `gh ${group}${verb === '' || group === 'api' || group === 'search' ? '' : ` ${verb}`}`.trim()
  const read = { ...readsRemote(name, 'remote-read:gh'), reads: [] }
  if (/^(?:|status|version|help|search|browse|completion)$/u.test(group) || args.includes('--help')) return read
  if (group === 'auth') return verb === 'status' && !args.some(arg => arg === '-t' || arg === '--show-token') ? read : needsPerson(name, 'secrets-command', 'credentials', 'Reading or changing the GitHub sign-in')
  if (group === 'api') {
    const method = optionValues(args, ['-X', '--method']).at(-1)?.toUpperCase()
    const fields = optionValues(args, ['-f', '--raw-field', '-F', '--field', '--input'])
    if (verb === 'graphql') {
      return fields.some(field => /\bmutation\b|=@/u.test(field)) || args.includes('--input')
        ? needsPerson('gh api', 'remote-change', 'external-send', 'Changing data on GitHub', { usesInternet: true })
        : { ...needsReview('gh api', 'gh-cli', 'network-write', 'Sends a query to GitHub.', { usesInternet: true }), reads: [] }
    }
    return method === 'GET' || (method === undefined && fields.length === 0)
      ? read
      : needsPerson('gh api', 'remote-change', 'external-send', 'Changing data on GitHub', { usesInternet: true })
  }
  if ((group === 'pr' && verb === 'merge') || (group === 'release' && !/^(?:list|view|download|)$/u.test(verb)) || (group === 'workflow' && verb === 'run')) {
    return needsPerson(name, 'gh-release-or-merge', 'merge-deploy', `Merging, releasing, or starting a workflow ('${name}')`, { usesInternet: true })
  }
  if (/^(?:list|ls|view|status|diff|checks|watch|get|field-list|item-list|)$/u.test(verb)) return read
  if (/^(?:download|clone|checkout)$/u.test(verb)) {
    const rest = positionals(args, GH_VALUES).slice(2)
    return everyday(name, 'gh-cli', 'network-write', `Gets files from GitHub ('${name}').`, {
      usesInternet: true, patternKey: `bash:${name}`, reads: [], writes: [...optionValues(args, ['-D', '--dir', '-O', '--output']), ...verb === 'clone' ? rest.slice(1, 2) : []],
    })
  }
  if (/^(?:repo|gist|secret|variable|ssh-key|gpg-key|codespace|ruleset|cache|org|deploy-key|environment|attestation)$/u.test(group) || /^(?:delete|transfer|lock)$/u.test(verb)) {
    return needsPerson(name, 'remote-change', 'external-send', `Changing a repository or its settings on GitHub ('${name}')`, { usesInternet: true })
  }
  if (group === 'alias' || group === 'extension' || group === 'config') {
    return needsPerson(name, 'gh-program', 'config-mutation', 'Changing how the GitHub command works')
  }
  return needsReview(name, 'gh-cli', 'network-write', `Writes to GitHub ('${name}').`, {
    usesInternet: true, patternKey: `bash:${name}`, reads: optionValues(args, ['-F', '--body-file', '--notes-file']).filter(path => path !== '-'),
  })
}

/** Command-line tools of clouds and hosts, where a change reaches a running service. */
const SERVICE_TOOLS: ReadonlySet<string> = new Set([
  'aws', 'gcloud', 'gsutil', 'az', 'doctl', 'heroku', 'fly', 'flyctl', 'railway', 'render', 'vercel', 'now', 'netlify', 'wrangler', 'firebase', 'surge', 'serverless', 'sls',
  'sst', 'cdk', 'cdktf', 'pulumi', 'terraform', 'tofu', 'terragrunt', 'supabase', 'eas', 'kubectl', 'oc', 'k', 'helm', 'helmfile', 'argocd', 'flux', 'ansible', 'ansible-playbook',
  'rclone', 's3cmd', 's5cmd', 'mc', 'hcloud', 'oci', 'neonctl', 'neon', 'turso', 'pscale', 'convex', 'amplify', 'eb', 'copilot', 'sam', 'zappa', 'chalice', 'glab', 'stripe', 'shopify',
])

/** Tools whose only purpose is to publish. */
const PUBLISHING_TOOLS: ReadonlySet<string> = new Set([
  'surge', 'now', 'gh-pages', 'semantic-release', 'np', 'release-it', 'goreleaser', 'vsce', 'ovsx', 'twine', 'jsr', 'ansible', 'ansible-playbook', 'fastlane', 'changeset', 'lerna', 'pod', 'altool',
])

const SERVICE_READ = /^(?:get|list|ls|describe|show|view|status|logs?|info|inspect|search|find|version|help|whoami|check|diff|plan|preview|validate|explain|top|history|events|cat|tree|output|graph|cluster|wait|head|stat|du|size|doctor|providers)$/u
const SERVICE_LOCAL = /^(?:dev|build|init|link|serve|types|typegen|generate|gen|codegen|synth|package|pack|lint|fmt|format|test|offline|local|template|dependency|pull|emulators|migration|console)$/u
const SERVICE_CHANGE = /^(?:deploy|undeploy|publish|push|release|promote|rollback|apply|delete|del|destroy|rm|remove|rb|mb|create|update|put|set|unset|scale|patch|replace|rollout|upgrade|uninstall|up|sync|cp|mv|copy|move|import|restore|terminate|stop|start|restart|reboot|attach|detach|drain|cordon|uncordon|taint|untaint|annotate|label|edit|exec|submit|transfer|enable|disable|invoke|send|purge|reset|grant|revoke|rotate|bootstrap|migrate|execute|modify|associate|disassociate|authorize|register|deregister|cancel|suspend|resume|add|new|trigger|run|install|refund|charge)$/u
const SERVICE_SECRET = /^(?:secrets?|secretsmanager|get-secret-value|print-access-token|print-identity-token|get-credentials|get-login-password|get-session-token|assume-role\S*|get-parameters?|credentials?|tokens?|config:get|configure|keyvault|kv|get-access-token)$/u

const SERVICE_VALUES: ReadonlySet<string> = new Set([
  '-n', '--namespace', '--context', '--kubeconfig', '--cluster', '--user', '-l', '--selector', '-o', '--output', '-f', '--filename', '-c', '--container', '--region', '--profile', '--project',
  '--query', '-a', '--app', '--stage', '-s', '--scope', '--token', '-t', '--team', '--endpoint-url', '--tail', '--since', '-e', '--env', '--config', '--cwd', '-p', '--port', '-chdir', '--template',
])

function rateService(call: CommandCall): CommandRating {
  const { command, args } = call
  if (args.length > 0 && args.every(arg => /^(?:-v|-V|--version|-h|--help|version|help)$/u.test(arg))) return reads(command)
  const words = positionals(args, SERVICE_VALUES).map(word => word.toLowerCase())
  const name = `${command} ${words.slice(0, 2).join(' ')}`.trim()
  if (/^(?:kubectl|oc|k)$/u.test(command) && words[0] === 'rollout' && /^(?:status|history)$/u.test(words[1] ?? '')) return { ...readsRemote(name, `remote-read:${command}`), reads: [] }
  if (command === 'helm' && words[0] === 'repo') return everyday(name, 'service-local', 'config-mutation', `Changes the list of chart sources on this computer ('${name}').`, { usesInternet: true })
  if (command === 'aws' && words[0] === 's3' && /^(?:cp|sync|mv)$/u.test(words[1] ?? '')) {
    const [source = '', target = ''] = positionals(args, SERVICE_VALUES).slice(2)
    if (target.startsWith('s3://')) return { ...uploads(name, target.split('/')[2]), reads: [source] }
    if (words[1] !== 'mv') return needsReview(name, 'service-download', 'network-write', 'Copies files from a storage service.', { usesInternet: true, writes: [target], reads: [] })
  }
  if (words.slice(0, 4).some(word => SERVICE_SECRET.test(word)) || words.includes('secrets')) return needsPerson(name, 'secrets-command', 'credentials', `Reading or changing secrets of a service ('${name}')`, { usesInternet: true })
  const verbs = words.slice(0, 4).filter(word => !word.startsWith('emulators')).flatMap(word => word.split(':').map(part => part.split('-')[0]!))
  // `gcloud run` names a product, and Supabase starts and stops only local containers.
  const change = verbs.some((verb, index) => SERVICE_CHANGE.test(verb)
    && !(verb === 'run' && /^(?:gcloud|az)$/u.test(command) && index === 0)
    && !(command === 'supabase' && /^(?:start|stop|reset|new)$/u.test(verb)))
  if (change || args.some(arg => /^--(?:prod|production|auto-approve|push)$/u.test(arg)) || (words.length === 0 && /^(?:vercel|now|surge|firebase)$/u.test(command))) {
    return needsPerson(name, 'remote-change', 'merge-deploy', `Changing a running service or publishing ('${name}')`, { usesInternet: true })
  }
  if (verbs.some(verb => SERVICE_LOCAL.test(verb)) || command === 'supabase' && /^(?:start|stop)$/u.test(words[0] ?? '') || words.some(word => word.startsWith('emulators'))) {
    return everyday(name, 'service-local', 'dev-command', `Works on this computer ('${name}').`, { patternKey: `bash:${name}`, usesInternet: false })
  }
  if (verbs.some(verb => SERVICE_READ.test(verb))) return { ...readsRemote(name, `remote-read:${command}`), reads: [] }
  return needsReview(name, 'service', 'network-write', `Command of a service ('${name}') requires review.`, { usesInternet: true })
}

function ratePublishing(call: CommandCall): CommandRating {
  const { command, args } = call
  const words = positionals(args).map(word => word.toLowerCase())
  const name = `${command} ${words[0] ?? ''}`.trim()
  if (args.some(arg => /^(?:--dry-run|--check|--version|--help|-h|--snapshot|--syntax-check|--list-tasks|--ci=false)$/u.test(arg)) || /^(?:check|ls|list|show|package|status|version|add|init|test|tests|lint|build|changed|diff|install|update|run|bootstrap|exec|healthcheck)$/u.test(words[0] ?? '')) {
    return words[0] === 'run' || words[0] === 'exec'
      ? { ...develops(name), runs: words[0] === 'exec' ? [quoteTokens(positionals(args).slice(1))] : [] }
      : everyday(name, 'publishing-tool', 'dev-command', `Prepares a release without publishing ('${name}').`)
  }
  return needsPerson(name, 'publish', 'merge-deploy', `Publishing with '${command}'`, { usesInternet: true })
}

const CONTAINER_VALUES: ReadonlySet<string> = new Set(['--context', '-c', '-H', '--host', '--config', '-l', '--log-level', '-f', '--file', '-p', '--project-name', '--profile', '--env-file', '--project-directory'])

/** Folders of this computer that a container gets. */
function mounts(args: readonly string[]): readonly string[] {
  return [
    ...optionValues(args, ['-v', '--volume']).map(value => /^((?:[A-Za-z]:)?[^:]*):/u.exec(value)?.[1] ?? ''),
    ...optionValues(args, ['--mount']).flatMap(value => /(?:^|,)(?:source|src)=([^,]+)/u.exec(value)?.[1] ?? []),
  ].filter(path => /[/~$.\\]/u.test(path))
}

function rateContainer(call: CommandCall): CommandRating {
  const { command, args } = call
  const remote = optionValues(args, ['-H', '--host', '--context']).length > 0
  const words = positionals(args, CONTAINER_VALUES).map(word => word.toLowerCase())
  const compose = command === 'docker-compose' || words[0] === 'compose'
  const grouped = compose || /^(?:container|image|volume|network|system|builder|buildx|context)$/u.test(words[0] ?? '')
  const verb = (command === 'docker-compose' ? words[0] : grouped ? words[1] : words[0]) ?? ''
  const name = `docker ${grouped && command !== 'docker-compose' ? `${words[0]!} ` : ''}${verb}`.trim()
  if (words.slice(0, 3).includes('push') || args.includes('--push') || args.some(arg => /type=registry/u.test(arg))) {
    return needsPerson(name, 'docker-push', 'merge-deploy', 'Publishing an image', { usesInternet: true })
  }
  if (/^(?:login|logout|swarm|stack|service|secret|plugin)$/u.test(words[0] ?? '')) return needsPerson(name, 'docker-remote', 'merge-deploy', `Changing a registry sign-in or a cluster ('${name}')`, { usesInternet: true })
  if (/^(?:rm|rmi|prune|kill)$/u.test(verb) || (verb === 'down' && args.some(arg => /^(?:-v|--volumes|--rmi\S*)$/u.test(arg)))) {
    return needsPerson(name, 'docker-destructive', 'destructive-shell', `Removing containers, images, or their data ('${name}')`)
  }
  if (/^(?:ps|images|ls|list|logs|inspect|version|info|top|stats|port|history|events|config|df|show|diff|)$/u.test(verb)) return remote ? readsRemote(name, 'remote-read:docker') : reads(name, { reads: [] })
  if (/^(?:run|create)$/u.test(verb) && args.some(arg => /^--(?:privileged|pid=host|ipc=host|userns=host|cap-add\S*|device\S*|security-opt\S*)$/u.test(arg))) {
    return needsPerson(name, 'docker-host-access', 'privilege-escalation', 'Starting a container with rights on this computer')
  }
  const folders = mounts(args)
  const shared = { usesInternet: /^(?:pull|run|build|up|create)$/u.test(verb), reads: [...folders, ...optionValues(args, ['--env-file'])] }
  if (folders.some(folder => /docker\.sock$|^\/$|^[A-Za-z]:[\\/]?$|^(?:~|\$HOME|\$\{HOME\})\/?$/u.test(folder))) {
    return needsPerson(name, 'docker-host-access', 'privilege-escalation', 'Giving a container the files of this computer')
  }
  if (remote || verb === 'exec' || verb === 'cp' || folders.some(folder => !call.inside(folder))) return needsReview(name, 'docker', 'unknown-command', `Docker command ('${name}') requires review.`, shared)
  // A folder of this computer makes the command more than a similar one without it.
  return everyday(name, 'docker', 'unknown-command', `Docker command ('${name}').`, { ...shared, ...folders.length > 0 || verb === 'run' ? {} : { patternKey: `bash:${name}` } })
}

const RUNNERS: ReadonlySet<string> = new Set([
  'vitest', 'jest', 'mocha', 'ava', 'playwright', 'cypress', 'tsc', 'tsx', 'ts-node', 'esbuild', 'vite', 'webpack', 'rollup', 'tsdown', 'tsup', 'swc', 'vue-tsc', 'svelte-check',
  'eslint', 'oxlint', 'oxfmt', 'biome', 'prettier', 'stylelint', 'dprint', 'knip', 'publint', 'madge', 'depcheck', 'typedoc', 'storybook', 'c8', 'nyc',
  'pytest', 'mypy', 'ruff', 'black', 'flake8', 'isort', 'pyright', 'pylint', 'coverage', 'tox', 'nox', 'gofmt', 'golangci-lint', 'staticcheck', 'rustc', 'rustfmt', 'javac', 'rspec', 'rubocop',
  'phpunit', 'phpstan', 'ctest', 'cmake', 'ninja', 'meson', 'shellcheck', 'shfmt', 'hadolint', 'actionlint', 'yamllint', 'markdownlint', 'gcc', 'g++', 'clang', 'clang++', 'cc', 'swiftlint', 'swiftformat',
])

/** Packages from the registry that projects use to create files and run local servers. */
const KNOWN_PACKAGES = /^(?:create-[\w.-]+|prisma|shadcn|shadcn-ui|tailwindcss|drizzle-kit|astro|next|nuxt|nuxi|expo|turbo|nx|concurrently|serve|http-server|json-server|npm-check-updates|rimraf|degit|cowsay|husky|lint-staged|msw|wait-on|cross-env|dotenv|dotenv-cli|sort-package-json|license-checker|tsx|zx|gulp|grunt|ncu|patch-package|@biomejs\/biome|@playwright\/\S+|@angular\/cli|@nestjs\/cli|@tailwindcss\/cli|@tanstack\/\S+|@redocly\/cli|openapi-typescript|vue|@vue\/cli|ng|nest|cdxgen|black|poetry|cookiecutter)$/u

/** Command name of a package whose program has another name. */
const PROGRAM_OF_PACKAGE: Readonly<Record<string, string>> = {
  '@vscode/vsce': 'vsce', '@changesets/cli': 'changeset', 'firebase-tools': 'firebase', '@railway/cli': 'railway', 'aws-cdk': 'cdk', 'netlify-cli': 'netlify', 'eas-cli': 'eas',
  '@shopify/cli': 'shopify', '@supabase/cli': 'supabase', 'typescript': 'tsc', '@biomejs/biome': 'biome',
}

const PACKAGE_VALUES: ReadonlySet<string> = new Set([
  '--filter', '-F', '--dir', '-C', '--prefix', '-w', '--workspace', '--registry', '--cwd', '--userconfig', '--cache', '--loglevel', '--reporter', '--otp', '--tag', '-p', '--package', '--from', '--with',
  '--python', '--project', '--directory',
])

/** Tools that `npx` finds in the project or gets under the same name. */
const NODE_TOOL = /^(?:vitest|jest|mocha|ava|playwright|cypress|tsc|esbuild|vite|webpack|rollup|tsdown|tsup|vue-tsc|svelte-check|eslint|oxlint|oxfmt|prettier|stylelint|knip|publint|madge|depcheck|typedoc|c8|nyc|pyright|rimraf|@biomejs\/biome)$/u

/** Rate a program that a package runner downloads or finds in the project. */
function rateRunner(runner: string, words: readonly string[], installed: boolean): CommandRating {
  const inner = words[0]!
  const packageName = inner.replace(/^(@?[^@]+)@.*$/u, '$1')
  const program = PROGRAM_OF_PACKAGE[packageName] ?? packageName
  const name = `${runner} ${packageName}`
  const runs = [quoteTokens([program, ...words.slice(1)])]
  const local = /^(?:[.~/]|git\+|https?:|github:|\w[\w-]*\/)/u.test(inner)
  // The registry can hold another package under the name of a tool that is not written for Node.js.
  if (RUNNERS.has(program) && (installed || program !== packageName || NODE_TOOL.test(packageName))) return develops(name)
  if (isNetworkProgram(program) || PROGRAMS_BEHIND_RUNNERS.has(program)) return { ...reads(name), rule: 'tier0:runner', reads: [], runs }
  if (words.slice(1).some(losesData)) return needsReview(name, 'script-loses-data', 'destructive-shell', `Runs a command that by its name removes data ('${words.join(' ')}').`)
  if (installed && !local) return everyday(name, 'project-program', 'unknown-command', `Runs a program of the project ('${name}').`, { patternKey: `bash:${name}`, ...isReleaseName(program) ? { runs } : {} })
  const install = { usesInternet: true, patternKey: `bash:${name}` }
  return KNOWN_PACKAGES.test(packageName) && !words.slice(1).some(word => isReleaseName(word))
    ? everyday(name, 'npx-exec', 'package-install', `Runs a package from the registry ('${name}').`, install)
    : needsReview(name, 'npx-exec', 'package-install', `Runs a package from the registry that this rule does not know ('${name}').`, install)
}

/** Programs that have rules of their own and are often started through a package runner. */
const PROGRAMS_BEHIND_RUNNERS: ReadonlySet<string> = new Set(['node', 'python', 'python3', 'rimraf', 'sh', 'bash', 'rm', 'cross-env', 'concurrently', 'sudo'])

const PACKAGE_ACCOUNT = /^(?:publish|unpublish|deprecate|undeprecate|dist-tag|owner|access|token|login|adduser|add-user|logout|hook|org|team|profile|yank)$/u
const PACKAGE_INSTALL = /^(?:install|i|add|remove|uninstall|rm|un|up|update|upgrade|link|unlink|create|init|dedupe|prune|rebuild|import|fetch|patch|approve-builds|store|self-update|set|lock|sync)$/u
const PACKAGE_READ = /^(?:ls|list|la|ll|why|outdated|audit|view|show|info|search|root|bin|prefix|ping|whoami|help|explain|fund|licenses|query|pack|version|doctor)$/u

function ratePackageManager(call: CommandCall, args: readonly string[] = call.args): CommandRating {
  const { command } = call
  const words = positionals(args, PACKAGE_VALUES)
  const sub = words[0]?.toLowerCase() ?? ''
  const rest = args.slice(args.indexOf(words[0] ?? '') + 1)
  const name = `${command} ${sub}`.trim()
  if (/^(?:npx|pnpx|bunx)$/u.test(command)) {
    const line = optionValues(args, ['-c', '--call'])
    if (line.length > 0) return { ...reads(name), runs: line }
    return words.length === 0 ? reads(command) : rateRunner(command, [words[0]!, ...rest], false)
  }
  if (command === 'yarn' && sub === 'npm') return ratePackageManager(call, rest)
  if (command === 'yarn' && sub === 'workspace') return ratePackageManager(call, rest.slice(rest.indexOf(words[1] ?? '') + 1))
  if (command === 'yarn' && sub === 'workspaces') return ratePackageManager(call, positionals(rest, new Set(['--include', '--from', '-j', '--exclude', '--jobs'])).slice(1))
  if (command === 'yarn' && sub === 'node') return { ...reads(name), reads: [], runs: [quoteTokens(['node', ...rest])] }
  if (PACKAGE_ACCOUNT.test(sub)) {
    return needsPerson(name, 'package-publish', 'merge-deploy', `Publishing a package or changing the registry account ('${name}')`, { usesInternet: true })
  }
  if (/^(?:dlx|exec|x)$/u.test(sub)) {
    const line = optionValues(rest, ['-c', '--call', '--shell-mode'])
    const inner = positionals(rest, PACKAGE_VALUES)
    if (line.length > 0) return { ...reads(name), runs: line }
    if (inner.length === 0) return reads(name)
    return rateRunner(name, [inner[0]!, ...rest.slice(rest.indexOf(inner[0]!) + 1).filter((word, index) => index > 0 || word !== '--')], sub === 'exec' && command !== 'npm')
  }
  if (sub === 'config' || sub === 'c' || sub === 'get') {
    return /^(?:set|delete|edit)$/u.test(words[1] ?? '')
      ? needsReview(name, 'package-config', 'config-mutation', 'Changes the settings of the package manager.')
      : args.some(arg => /_auth|token|password/iu.test(arg)) ? needsPerson(name, 'secrets-command', 'credentials', 'Reading the registry token') : reads(name)
  }
  if (sub === 'run' || sub === 'run-script' || sub === 'rum') {
    const script = positionals(rest, PACKAGE_VALUES)[0] ?? ''
    if (losesData(script)) return needsReview(`${name} ${script}`, 'script-loses-data', 'destructive-shell', `Runs a script that by its name removes data ('${script}').`)
    return isReleaseName(script)
      ? needsPerson(`${name} ${script}`, 'package-script-deploy', 'merge-deploy', `Running the project's release script ('${script}')`)
      : develops(`${name} ${script}`.trim())
  }
  if (sub === '' && args.length > 0 && args.every(arg => /^(?:-v|-V|--version|-h|--help)$/u.test(arg))) return reads(command)
  const registry = optionValues(args, ['--registry', '--index-url', '--extra-index-url', '-i'])
  if (PACKAGE_INSTALL.test(sub) || sub === '') {
    const label = `${command} ${sub === '' ? 'install' : sub}`
    if (registry.some(url => /^https?:/u.test(url) && !/^https:\/\/(?:registry\.(?:npmjs\.org|yarnpkg\.com|npmmirror\.com)|pypi\.org|test\.pypi\.org|pypi\.tuna\.tsinghua\.edu\.cn)(?:\/|$)/u.test(url))
      || rest.some(word => /^(?:git\+|https?:|github:|git@)/u.test(word))) {
      return needsReview(label, 'package-source', 'package-install', 'Installs a package from another place than the usual registry.', { usesInternet: true })
    }
    return everyday(label, 'package-install', 'package-install', `Installs or changes dependencies ('${label}').`, { usesInternet: true, patternKey: `bash:${label}`, reads: [] })
  }
  if (PACKAGE_READ.test(sub)) return develops(name)
  if (RUNNERS.has(sub) || /^(?:test|t|tst|lint|typecheck|check|build|format|fmt|dev|start|stop|restart|ci|watch|preview|serve)$/u.test(sub)) return develops(name)
  // `yarn wrangler deploy` and `pnpm vercel` start a program of the project.
  if (isNetworkProgram(sub) || PROGRAMS_BEHIND_RUNNERS.has(sub)) return { ...reads(name), reads: [], runs: [quoteTokens([sub, ...rest])] }
  if (/^\S+\.(?:[cm]?[jt]sx?)$/u.test(sub)) return everyday(name, 'script-file', 'unknown-command', `Runs a script of the project ('${name}').`, { patternKey: `bash:${name}` })
  return isReleaseName(sub)
    ? needsPerson(name, 'package-script-deploy', 'merge-deploy', `Running the project's release script ('${sub}')`)
    : develops(name)
}

const LANGUAGE_MANAGERS: ReadonlySet<string> = new Set(['pip', 'pip3', 'uv', 'uvx', 'pipx', 'poetry', 'pdm', 'hatch', 'conda', 'mamba', 'pixi', 'gem', 'bundle', 'composer', 'cargo', 'go', 'dotnet', 'mvn', 'mvnw', 'gradle', 'gradlew', 'sbt', 'mix', 'dart', 'flutter', 'swift', 'nuget', 'luarocks', 'opam', 'stack', 'cabal'])
const SYSTEM_MANAGERS: ReadonlySet<string> = new Set(['brew', 'apt', 'apt-get', 'dnf', 'yum', 'pacman', 'apk', 'zypper', 'port', 'snap', 'winget', 'choco', 'scoop', 'nix', 'nix-env', 'mise', 'asdf', 'nvm', 'fnm', 'volta', 'rustup', 'corepack', 'sdk'])

function rateLanguageManager(call: CommandCall): CommandRating {
  const { command, args } = call
  const words = positionals(args, new Set([...PACKAGE_VALUES, '-r', '--requirement', '-m', '-f', '--file', '-t', '--target', '-e', '--group', '--extra', '-n', '--name', '--manifest-path']))
  const sub = words[0]?.toLowerCase() ?? ''
  const name = `${command} ${sub}`.trim()
  const rest = args.slice(args.indexOf(words[0] ?? '') + 1)
  if (sub === '' || args.includes('--version') || /^(?:list|show|freeze|info|search|version|versions|env|tree|metadata|outdated|check|which|doctor|help)$/u.test(sub)) {
    return command === 'cargo' && sub === 'check' ? develops(name) : reads(name, { reads: [] })
  }
  if (command === 'uvx' || (command === 'pipx' && sub === 'run')) {
    return rateRunner(command, command === 'uvx' ? [words[0]!, ...rest] : positionals(rest), false)
  }
  if (sub === 'run' && /^(?:uv|poetry|pdm|hatch|pixi|conda|mamba)$/u.test(command)) return { ...reads(name), reads: [], runs: [quoteTokens(rest.slice(rest.findIndex(word => !word.startsWith('-'))))] }
  if (command === 'bundle' && sub === 'exec') return { ...reads(name), reads: [], runs: [quoteTokens(rest)] }
  if (PACKAGE_ACCOUNT.test(sub) && !(command === 'dotnet' && sub === 'publish') || sub === 'push' || (sub === 'nuget' && words[1] === 'push') || (sub === 'pub' && words[1] === 'publish')
    || words.some(word => /^(?:deploy|publish(?!ToMavenLocal)\w*|uploadArchives|release:perform|hex\.publish|publishSigned)$/u.test(word.split(':').at(-1)!) && /^(?:mvnw?|gradlew?|sbt|mix)$/u.test(command))) {
    return needsPerson(name, 'package-publish', 'merge-deploy', `Publishing a package ('${name}')`, { usesInternet: true })
  }
  if (/^(?:config|source|auth|self|cache)$/u.test(sub)) return needsReview(name, 'package-config', 'config-mutation', `Changes the settings of '${command}'.`)
  if (/^(?:install|add|remove|uninstall|update|upgrade|get|mod|sync|lock|pip|venv|create|init|new|require|restore|outdated|pub|package|fetch|python|tool|inject)$/u.test(sub)) {
    const foreign = args.some(arg => /^(?:git\+|https?:|git@)/u.test(arg) && !/^https:\/\/(?:pypi\.org|test\.pypi\.org|download\.pytorch\.org|pypi\.tuna\.tsinghua\.edu\.cn)/u.test(arg))
    return foreign
      ? needsReview(name, 'package-source', 'package-install', 'Installs a package from another place than the usual registry.', { usesInternet: true })
      : everyday(name, 'package-install', 'package-install', `Installs or changes dependencies ('${name}').`, { usesInternet: true, patternKey: `bash:${name}`, reads: [] })
  }
  if (command === 'go' && sub === 'run' && /@/u.test(words[1] ?? '')) return needsReview(name, 'npx-exec', 'package-install', 'Runs a program from the network.', { usesInternet: true })
  return isReleaseName(sub) && command !== 'dotnet' ? needsPerson(name, 'package-script-deploy', 'merge-deploy', `Running a release task ('${name}')`) : develops(name)
}

function rateSystemManager(call: CommandCall): CommandRating {
  const { command, args } = call
  const words = positionals(args)
  const sub = words[0]?.toLowerCase() ?? ''
  const name = `${command} ${sub}`.trim()
  if (sub === '' && args.some(arg => /^-(?:S|R|U)/u.test(arg)) && command === 'pacman') return needsReview(command, 'system-packages', 'package-install', 'Changes the programs of this computer.', { usesInternet: true })
  if (sub === '' || /^(?:list|ls|show|info|search|version|deps|uses|outdated|doctor|config|leaves|current|which|env|help|policy|desc|cat)$/u.test(sub)) return reads(name, { reads: [] })
  if (/^(?:mise|asdf|nix)$/u.test(command) && /^(?:exec|x)$/u.test(sub)) {
    const separator = args.indexOf('--')
    return separator < 0 ? needsReview(name, 'tool-run', 'unknown-command', `Runs a program with '${command}'.`) : { ...reads(name), reads: [], runs: [quoteTokens(args.slice(separator + 1))] }
  }
  if (/^(?:install|add|upgrade|update|use|fetch|reinstall|link|tap|component|target|toolchain|enable|prepare|default|global|local)$/u.test(sub)) {
    return (args.some(arg => arg === '--cask' || /^https?:/u.test(arg)) || sub === 'tap' ? needsReview : everyday)(name, 'package-install', 'package-install', `Installs programs on this computer ('${name}').`, {
      usesInternet: true, patternKey: `bash:${name}`, reads: [],
    })
  }
  return needsReview(name, 'system-packages', 'package-install', `Changes the programs of this computer ('${name}').`)
}

const CONTAINER_TOOLS: ReadonlySet<string> = new Set(['docker', 'docker-compose', 'podman', 'nerdctl'])
const PACKAGE_MANAGERS: ReadonlySet<string> = new Set(['pnpm', 'npm', 'yarn', 'bun', 'npx', 'pnpx', 'bunx'])

const TRANSFERS: Readonly<Record<string, (call: CommandCall) => CommandRating>> = {
  curl: rateCurl, wget: rateWget, http: rateHttpie, https: rateHttpie, httpie: rateHttpie, xh: rateHttpie, ssh: rateSsh, scp: rateCopy, rsync: rateCopy, sftp: rateCopy,
  nc: rateNetcat, ncat: rateNetcat, netcat: rateNetcat, telnet: rateNetcat, socat: rateNetcat, gh: rateGh,
}

/** Whether a program has a rule in this file for what it sends or changes elsewhere. */
function isNetworkProgram(command: string): boolean {
  return SERVICE_TOOLS.has(command) || PUBLISHING_TOOLS.has(command) || Object.hasOwn(TRANSFERS, command)
}

/**
 * Rate a command that reaches other computers or a registry.
 * @param call - the command.
 * @returns its rating, or undefined for a command without such a rule.
 */
export function rateRemote(call: CommandCall): CommandRating | undefined {
  const { command } = call
  if (Object.hasOwn(TRANSFERS, command)) return TRANSFERS[command]!(call)
  if (PUBLISHING_TOOLS.has(command)) return ratePublishing(call)
  if (SERVICE_TOOLS.has(command)) return rateService(call)
  if (CONTAINER_TOOLS.has(command)) return rateContainer(call)
  if (PACKAGE_MANAGERS.has(command)) return ratePackageManager(call)
  if (LANGUAGE_MANAGERS.has(command)) return rateLanguageManager(call)
  if (SYSTEM_MANAGERS.has(command)) return rateSystemManager(call)
  if (/^(?:mail|mailx|sendmail|mutt|msmtp|swaks)$/u.test(command)) return needsPerson(command, 'external-send', 'external-send', 'Sending e-mail', { usesInternet: true })
  if (command === 'ftp' || command === 'lftp') return needsReview(command, `network-cli:${command}`, 'network-write', `Network command '${command}' requires review.`, { usesInternet: true })
  if (RUNNERS.has(command)) return develops(command)
  return undefined
}
