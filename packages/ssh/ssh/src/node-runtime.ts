/**
 * The Node.js the remote helper runs on: which versions can run it, which official build Orsus brings
 * to a server that has none, and how that build is downloaded, checked and sent over SSH.
 * @module @moonweaveai/orsus-ssh/node-runtime
 */

import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import { SharedWork } from './shared-work.ts'
import { quotePosixShellArg } from './transport.ts'

/** Versions that accept `--disable-sigusr1`, the flag the helper is started with, worded for a person. */
export const HELPER_NODE_REQUIREMENT = '22.14 or later (23.7 or later on the 23 line)'

/**
 * Compare two `vX.Y.Z` or `X.Y.Z` version texts.
 * @param left - first version.
 * @param right - second version.
 * @returns a positive number when `left` is newer, negative when older, zero when equal.
 */
export function compareVersions(left: string, right: string): number {
  const parts = (version: string): number[] => version.replace(/^v/u, '').split('.').map(part => Number.parseInt(part, 10) || 0)
  const [a, b] = [parts(left), parts(right)]
  for (let index = 0; index < 3; index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

/**
 * Decide whether a Node.js version can run the remote helper.
 * @param version - output of `node --version`.
 * @returns whether the helper starts on it.
 */
export function helperRunsOn(version: string): boolean {
  const major = Number.parseInt(version.replace(/^v/u, ''), 10)
  if (major === 22) return compareVersions(version, '22.14.0') >= 0
  if (major === 23) return compareVersions(version, '23.7.0') >= 0
  return major > 23
}

/** {@link helperRunsOn} as a pattern of the POSIX shell, for `case` on the output of `node --version`. */
export const HELPER_NODE_SHELL_PATTERN = [
  'v22.1[4-9].*', 'v22.[2-9][0-9].*', 'v23.[7-9].*', 'v23.[1-9][0-9].*',
  'v2[4-9].*', 'v[3-9][0-9].*', 'v[1-9][0-9][0-9].*',
].join('|')

/** Server system and processor an official Node.js build exists for. */
export type RemoteRuntimeSystem = 'linux-x64' | 'linux-arm64' | 'darwin-x64' | 'darwin-arm64'

/** One pinned Node.js release: version and the SHA-256 of each system's `.tar.gz` archive. */
export interface RemoteRuntimePin {
  /** Release version without the leading `v`. */
  readonly version: string
  /** Archive digests; a system without one gets no runtime. */
  readonly archives: Partial<Record<RemoteRuntimeSystem, string>>
}

/** The release Orsus brings to a server, with the digests of `SHASUMS256.txt` at nodejs.org. */
export const REMOTE_NODE_PIN: RemoteRuntimePin = {
  version: '24.24.0',
  archives: {
    'darwin-arm64': 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14',
    'darwin-x64': '584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272',
    'linux-arm64': 'b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8',
    'linux-x64': 'dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937',
  },
}

/** Oldest C library and macOS the official builds of the pinned line run on. */
const MIN_GLIBC = '2.28'
const MIN_MACOS = '13.5'
/** Free space the unpacked program needs on the server, with room to spare. */
const REQUIRED_FREE_KB = 250_000
const DOWNLOAD_ATTEMPTS = 3

/** A step of preparing a server, reported while a connection is opened. */
export interface SshSetupProgress {
  /** What is happening: signing in, examining the server, getting or sending Node.js, or starting the helper. */
  readonly stage: 'connect' | 'examine' | 'download' | 'send' | 'start'
  /** Share of the download or transfer done, 0 to 100. */
  readonly percent?: number | undefined
}

/** Why a server is connected for files only. */
export type SshRuntimeLimitReason =
  | 'no-node' | 'unsupported-system' | 'musl' | 'old-glibc' | 'old-macos' | 'no-space' | 'noexec'
  | 'home-unwritable' | 'no-tools' | 'cannot-run'

/** A server that cannot run the helper. */
export interface SshRuntimeLimit {
  /** Cause, for localized guidance. */
  readonly reason: SshRuntimeLimitReason
  /** What the server reported, when it says more than the cause. */
  readonly detail?: string | undefined
}

const LIMIT_TEXTS: Record<SshRuntimeLimitReason, string> = {
  'no-node': 'no suitable Node.js was found on it',
  'unsupported-system': 'there is no official Node.js build for its system or processor',
  'musl': 'it uses the musl C library (for example Alpine), which the official Node.js build does not run on',
  'old-glibc': `its C library is older than glibc ${MIN_GLIBC}, which the official Node.js build needs`,
  'old-macos': `its macOS is older than ${MIN_MACOS}, which the official Node.js build needs`,
  'no-space': 'its home folder has too little free space for Node.js',
  'noexec': 'programs may not be run from its home folder (noexec)',
  'home-unwritable': 'its home folder cannot be written',
  'no-tools': 'it lacks the gzip or tar command needed to unpack Node.js',
  'cannot-run': 'the Node.js that Orsus sent does not run on it',
}

/**
 * Word a limit for an Agent or a log.
 * @param host - SSH host name.
 * @param limit - why the server serves files only.
 * @returns what happened and what to do.
 */
export function describeRuntimeLimit(host: string, limit: SshRuntimeLimit): string {
  return `SSH host "${host}" serves files only, because ${LIMIT_TEXTS[limit.reason]}${limit.detail === undefined ? '' : ` (${limit.detail})`}. `
    + `Commands and terminals need Node.js ${HELPER_NODE_REQUIREMENT} on that host: install it there and connect again, or choose another device.`
}

/** What the probe learned about a server's system. */
export interface RemoteSystemFacts {
  /** `uname -sm`. */
  readonly remoteOs?: string | undefined
  /** `glibc X.Y` or `musl` on Linux. */
  readonly libc?: string | undefined
  /** macOS product version. */
  readonly macosVersion?: string | undefined
}

/**
 * Name the official build a server needs.
 * @param facts - probed server facts.
 * @returns the system, or why no official build can run there.
 */
export function runtimeSystemOf(facts: RemoteSystemFacts): RemoteRuntimeSystem | SshRuntimeLimit {
  const [kernel = '', machine = ''] = (facts.remoteOs ?? '').split(' ')
  const os = kernel === 'Linux' ? 'linux' : kernel === 'Darwin' ? 'darwin' : undefined
  const arch = machine === 'x86_64' || machine === 'amd64' ? 'x64' : machine === 'aarch64' || machine === 'arm64' ? 'arm64' : undefined
  if (os === undefined || arch === undefined) return { reason: 'unsupported-system', detail: facts.remoteOs }
  if (facts.libc === 'musl') return { reason: 'musl' }
  const glibc = /^glibc (\d+\.\d+)/u.exec(facts.libc ?? '')?.[1]
  if (glibc !== undefined && compareVersions(glibc, MIN_GLIBC) < 0) return { reason: 'old-glibc', detail: facts.libc }
  if (facts.macosVersion !== undefined && compareVersions(facts.macosVersion, MIN_MACOS) < 0) {
    return { reason: 'old-macos', detail: `macOS ${facts.macosVersion}` }
  }
  return `${os}-${arch}`
}

/** Where the Host keeps and gets the pinned builds. */
export interface RemoteRuntimeSource {
  /** Host folder for downloaded archives. */
  readonly cacheDirectory: string
  /** Release to bring; defaults to {@link REMOTE_NODE_PIN}. */
  readonly pin?: RemoteRuntimePin | undefined
  /** HTTP client; defaults to the process `fetch`, which follows the proxy settings of Orsus. */
  readonly fetch?: typeof fetch | undefined
}

/** One remote command of {@link installRemoteRuntime}. */
export type RemoteRun = (
  remoteCommand: string,
  stdin?: Uint8Array,
  onStdinProgress?: (sent: number, total: number) => void,
  signal?: AbortSignal,
) => Promise<string>

/**
 * Run a one-line POSIX script under `/bin/sh`, whatever the account's login shell is.
 * @param script - script without newlines or `!`, which csh would refuse.
 * @returns the remote command.
 */
export function shellCommand(script: string): string {
  return `/bin/sh -c ${quotePosixShellArg(script)}`
}

async function digestOf(path: string, signal: AbortSignal | undefined): Promise<string | undefined> {
  try {
    await stat(path)
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, signal === undefined ? {} : { signal })) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

function percentReporter(report: (percent: number) => void): (done: number, total: number) => void {
  let last = -1
  return (done, total) => {
    const percent = total > 0 ? Math.min(100, Math.floor(done * 100 / total)) : 0
    if (percent === last) return
    last = percent
    report(percent)
  }
}

/** Fetch the archive into the Host cache, resuming a broken download, and check its digest. */
async function cachedArchive(
  source: RemoteRuntimeSource,
  name: string,
  url: string,
  sha256: string,
  signal: AbortSignal | undefined,
  onPercent: (percent: number) => void,
): Promise<string> {
  const target = join(source.cacheDirectory, name)
  if (await digestOf(target, signal) === sha256) return target
  await mkdir(source.cacheDirectory, { recursive: true, mode: 0o700 })
  const partial = `${target}.${randomUUID()}.part`
  const report = percentReporter(onPercent)
  let have = 0
  let failure: unknown
  try {
    for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
      signal?.throwIfAborted()
      // A connection can break after the last byte, and a server refuses a range that starts at the end.
      if (have > 0 && await digestOf(partial, signal) === sha256) {
        await rename(partial, target)
        return target
      }
      try {
        const response = await (source.fetch ?? fetch)(url, {
          redirect: 'follow',
          ...(signal === undefined ? {} : { signal }),
          ...(have === 0 ? {} : { headers: { range: `bytes=${String(have)}-` } }),
        })
        if (!response.ok || response.body === null) throw new Error(`HTTP ${String(response.status)}`)
        if (response.status !== 206) have = 0
        const length = Number(response.headers.get('content-length') ?? 0)
        const total = length === 0 ? 0 : have + length
        const file = await open(partial, have === 0 ? 'w' : 'a', 0o600)
        try {
          for await (const chunk of response.body) {
            await file.write(chunk)
            have += chunk.byteLength
            report(have, total)
          }
        } finally {
          await file.close()
        }
        if (await digestOf(partial, signal) !== sha256) {
          have = 0
          throw new Error('the SHA-256 of the download does not match the pinned value')
        }
        await rename(partial, target)
        return target
      } catch (error: unknown) {
        signal?.throwIfAborted()
        failure = error
      }
    }
  } finally {
    await rm(partial, { force: true })
  }
  const said = failure instanceof Error
    ? [failure.message, failure.cause instanceof Error ? failure.cause.message : ''].filter(Boolean).join(': ')
    : String(failure)
  throw new Error(`Node.js for the SSH host could not be downloaded from ${url}: ${said}. Check the network or proxy of this computer and connect again.`, { cause: failure })
}

/**
 * Keep only the named members of a tar stream, with their original headers.
 * @param tar - uncompressed tar bytes.
 * @param names - member paths to keep.
 * @returns a tar holding those members.
 * @throws Error when a named member is missing.
 */
export function selectTarMembers(tar: Buffer, names: readonly string[]): Buffer {
  const wanted = new Set(names)
  const kept: Buffer[] = []
  const text = (header: Buffer, from: number, to: number): string => {
    const field = header.subarray(from, to)
    const end = field.indexOf(0)
    return field.subarray(0, end === -1 ? field.length : end).toString('utf8')
  }
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512)
    if (header[0] === 0) break
    const size = Number.parseInt(text(header, 124, 136).trim() || '0', 8)
    const prefix = text(header, 345, 500)
    const name = prefix === '' ? text(header, 0, 100) : `${prefix}/${text(header, 0, 100)}`
    const next = offset + 512 + Math.ceil(size / 512) * 512
    if (wanted.delete(name)) kept.push(tar.subarray(offset, next))
    offset = next
  }
  if (wanted.size > 0) throw new Error(`The Node.js archive lacks ${[...wanted].join(', ')}`)
  return Buffer.concat([...kept, Buffer.alloc(1024)])
}

/** The server script that checks, before anything is downloaded, that the runtime can be put there. */
function preflightScript(version: string): string {
  const fail = (reason: SshRuntimeLimitReason): string => `{ echo "orsus-fail ${reason}"; exit 0; }`
  // The first, empty line ends a line a start-up file left unfinished.
  return [
    'echo',
    'command -v gzip >/dev/null 2>&1 && command -v tar >/dev/null 2>&1 || ' + fail('no-tools'),
    'base="$HOME/.cache/orsus"',
    'mkdir -p "$base" 2>/dev/null || ' + fail('home-unwritable'),
    // Another connection can have put it there since the server was examined.
    `final="$base/node-${version}"`,
    `[ "$("$final/bin/node" --version 2>/dev/null </dev/null)" = "v${version}" ] && { printf "orsus-node-path %s\\n" "$final/bin/node"; exit 0; }`,
    'probe="$base/.exec-$$"',
    // `\\041` is `!`, which a csh login shell would expand even between quotes.
    'printf "#\\041/bin/sh\\nexit 0\\n" > "$probe" 2>/dev/null || ' + fail('home-unwritable'),
    'chmod 700 "$probe"; "$probe" 2>/dev/null; ran=$?; rm -f "$probe"',
    '[ "$ran" -eq 0 ] || ' + fail('noexec'),
    'free=$(df -Pk "$base" 2>/dev/null | awk "NR==2 {print \\$4}")',
    `[ -z "$free" ] || [ "$free" -ge ${String(REQUIRED_FREE_KB)} ] || ${fail('no-space')}`,
    'echo orsus-ready',
  ].join('; ')
}

/**
 * The server script that unpacks the stream on its input into a temporary folder and moves it into place,
 * so that a broken transfer leaves nothing and two connections do not disturb each other.
 */
function installScript(version: string, root: string): string {
  return [
    'echo',
    'umask 077',
    'base="$HOME/.cache/orsus"',
    'mkdir -p "$base" || exit 1',
    'tmp=$(mktemp -d "$base/.node-XXXXXX") || exit 1',
    'trap "rm -rf \\"\\$tmp\\"" EXIT',
    'trap "exit 1" HUP INT TERM',
    '{ gzip -dc || : > "$tmp/broken"; } | tar -xf - -C "$tmp" || exit 1',
    '[ -e "$tmp/broken" ] && exit 1',
    `src="$tmp/${root}"`,
    'chmod 755 "$src/bin/node" || exit 1',
    'said=$("$src/bin/node" --version 2>&1 </dev/null)',
    `[ "$said" = "v${version}" ] || { echo "orsus-fail cannot-run $said" | head -n 1; exit 0; }`,
    `final="$base/node-${version}"`,
    `if [ "$("$final/bin/node" --version 2>/dev/null </dev/null)" != "v${version}" ]; then `
    + '[ -e "$final" ] && mv "$final" "$tmp/old" 2>/dev/null; '
    // A folder another connection moved there meanwhile would receive this one inside it.
    + 'mv "$src" "$tmp/new-$$" && mv "$tmp/new-$$" "$final"; rm -rf "$final/new-$$"; fi',
    `[ "$("$final/bin/node" --version </dev/null)" = "v${version}" ] || exit 1`,
    'printf "orsus-node-path %s\\n" "$final/bin/node"',
  ].join('; ')
}

const marked = (output: string, marker: string): string | undefined =>
  output.split(/\r?\n/u).find(line => line === marker || line.startsWith(`${marker} `))?.slice(marker.length + 1)

const limitOf = (output: string): SshRuntimeLimit | undefined => {
  const said = marked(output, 'orsus-fail')
  if (said === undefined) return undefined
  const [reason = '', ...detail] = said.split(' ')
  return { reason: reason as SshRuntimeLimitReason, ...(detail.length === 0 ? {} : { detail: detail.join(' ') }) }
}

/** Downloads and transfers running now, so that connections made at once share them. */
const downloads = new SharedWork<string, number>()
const transfers = new SharedWork<string, number>()

/**
 * Put the pinned Node.js into `~/.cache/orsus` of the server. The server needs no network access, and
 * nothing outside that folder changes.
 * @param options - server identity and facts, Host cache, remote runner, progress and cancellation.
 * @returns the absolute path of the program on the server, or why the server cannot run it.
 * @throws Error when the download or the transfer fails, which another attempt can repair.
 */
export async function installRemoteRuntime(options: {
  /** Names the account and server, so that connections to it made at once send one copy. */
  readonly server: string
  readonly facts: RemoteSystemFacts
  readonly source: RemoteRuntimeSource
  readonly run: RemoteRun
  readonly signal?: AbortSignal | undefined
  readonly onProgress?: ((progress: SshSetupProgress) => void) | undefined
}): Promise<{ readonly node: string } | { readonly limit: SshRuntimeLimit }> {
  const { facts, source, run, signal, onProgress } = options
  const system = runtimeSystemOf(facts)
  if (typeof system !== 'string') return { limit: system }
  const pin = source.pin ?? REMOTE_NODE_PIN
  const sha256 = pin.archives[system]
  if (sha256 === undefined) return { limit: { reason: 'unsupported-system', detail: facts.remoteOs } }

  const checked = await run(shellCommand(preflightScript(pin.version)))
  const refused = limitOf(checked)
  if (refused !== undefined) return { limit: refused }
  const present = marked(checked, 'orsus-node-path')
  if (present?.startsWith('/') === true) return { node: present }
  if (marked(checked, 'orsus-ready') === undefined) throw new Error(`The SSH host did not answer the check before sending Node.js: ${checked.trim()}`)

  const root = `node-v${pin.version}-${system}`
  onProgress?.({ stage: 'download' })
  const archive = await downloads.join(join(source.cacheDirectory, root), signal,
    (percent) => { onProgress?.({ stage: 'download', percent }) },
    (stop, report) => cachedArchive(source, `${root}.tar.gz`, `https://nodejs.org/dist/v${pin.version}/${root}.tar.gz`, sha256, stop, report))
  // Only the program and its licence are sent, which is less than half of the release.
  onProgress?.({ stage: 'send', percent: 0 })
  const output = await transfers.join(`${options.server} ${root}`, signal,
    (percent) => { onProgress?.({ stage: 'send', percent }) },
    async (stop, report) => {
      const tar = await promisify(gunzip)(await readFile(archive))
      const payload = await promisify(gzip)(selectTarMembers(tar, [`${root}/bin/node`, `${root}/LICENSE`]))
      stop.throwIfAborted()
      return run(shellCommand(installScript(pin.version, root)), payload, percentReporter(report), stop)
    })
  const unusable = limitOf(output)
  if (unusable !== undefined) return { limit: unusable }
  const node = marked(output, 'orsus-node-path')
  if (node === undefined || !node.startsWith('/')) throw new Error(`The SSH host did not report where it put Node.js: ${output.trim()}`)
  return { node }
}
