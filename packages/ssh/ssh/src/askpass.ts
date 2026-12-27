/**
 * Ephemeral `SSH_ASKPASS` broker that answers OpenSSH's questions without putting a secret into process
 * arguments, environment variables, files, or logs. The askpass program is the running Node executable
 * itself, told by `NODE_OPTIONS` to run a preload that asks the broker. It is one real executable on every
 * platform, so no shell or `.cmd` file ever reads the question, which can carry text written by the server.
 * Node reads that question as its own first argument, so a client that passes a server's words unmarked
 * (before OpenSSH 8.4) is never allowed to ask them.
 * @module @moonweaveai/orsus-ssh/askpass
 */

import { execFile } from 'node:child_process'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import type { SshConnectionOptions } from './transport.ts'

/** Lazy callback resolving a passphrase or password when OpenSSH invokes `SSH_ASKPASS`. */
export type SshSecretResolver = () => Promise<string | undefined>

/** The server and sign-in method a secret belongs to. */
export type SshAskpassConnection = Pick<SshConnectionOptions,
  'host' | 'username' | 'identityFile' | 'authentication' | 'proxyJump' | 'sshBinary' | 'sshConfigFile' | 'platform'>

/** Options configuring one ephemeral {@link SshAskpassSession}. */
export interface SshAskpassOptions {
  /** Target client platform controlling the IPC endpoint; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform
  /** Optional existing private directory; when omitted a temporary directory is created and removed on close. */
  readonly directory?: string
  /** Optional Node executable run as the askpass program; defaults to `process.execPath`. */
  readonly nodeExecutable?: string
  /**
   * Server the secret belongs to. With it, a question about another server or key gets no secret; without
   * it, any password or passphrase question is answered.
   */
  readonly connection?: SshAskpassConnection
  /** SHA-256 fingerprint the person accepted; only a first-contact question that shows it is confirmed. */
  readonly approvedHostKey?: string
}

/** Identity a server presented on first contact. */
export interface SshHostKeyQuestion {
  /** Server name as OpenSSH prints it, with its address when known. */
  readonly host: string
  /** Key type, for example `ED25519`. */
  readonly keyType: string
  /** `SHA256:` fingerprint of the key. */
  readonly fingerprint: string
}

/** How one `ssh` process that uses an {@link SshAskpassSession} is started. */
export interface SshAskpassProcessOptions {
  /** The caller's own environment with the variables of the session. */
  readonly env: NodeJS.ProcessEnv
  /** Private folder to start in; set when `ssh` finds the askpass program by its name. */
  readonly cwd?: string
}

/** Active ephemeral `SSH_ASKPASS` broker and its preload file. */
export interface SshAskpassSession {
  /** Environment variables this session adds for one `ssh` process; contains no secret value. */
  readonly env: Readonly<Record<string, string>>
  /**
   * Complete environment, and the working directory when it matters, for one `ssh` process. Call it once for
   * each process started: every call names a new process to the broker.
   * @returns the options to start that process with.
   */
  processOptions(): SshAskpassProcessOptions
  /** Options put before the ordinary `ssh` arguments, which OpenSSH lets win. */
  readonly args: readonly string[]
  /** Set when the client is older than OpenSSH 8.4, which limits what it may ask. */
  readonly olderClient: boolean
  /** Path to the preload that the askpass program runs. */
  readonly scriptPath: string
  /** @returns the first-contact question OpenSSH asked, if it asked one. */
  hostKeyQuestion(): SshHostKeyQuestion | undefined
  /** Stop the local IPC broker and delete temporary askpass files; idempotent. */
  close(): Promise<void>
}

// The first-contact question spans lines; `yes/no` distinguishes it from any sign-in question. It is anchored
// because a server's own question, which starts with `(user@host)`, can quote these words.
const HOST_KEY_QUESTION = /^The authenticity of host '([^']*)'[\s\S]*?(\S+) key fingerprint is:?\s*(SHA256:[A-Za-z0-9+/=]+)[\s\S]*yes\/no/u
const PASSPHRASE_QUESTION = /^Enter passphrase(?: for (?:key )?'?(.*?)'?)?: ?$/u
// A login name can hold `@` (`name@domain`), so the last one separates it from the host.
const PASSWORD_QUESTION = /^([^\n]+)@([^@\n]+)'s password: ?$/u
const SERVER_QUESTION = /^\(([^()\n]+)@([^@()\s]+)\) ([\s\S]*)$/u
const PASSWORD_TEXT = /passw(?:or)?d|密码|口令/iu
const OTHER_FACTOR_TEXT = /one[- ]?time|otp|verification|token|code|验证码|动态|new |old |retype/iu
// OpenSSH cuts the key path in its passphrase question at 100 bytes.
const KEY_PATH_CUT = 97

/** What one question gets: a secret to print, or a marked line for the client's error output. */
interface Reply {
  readonly answer?: string
  readonly note?: string
}

// The socket is read by a second Node process, so that this preload can wait for it before anything else
// on the command line runs.
const ASK_SOURCE = [
  "const { writeSync } = require('node:fs')",
  'const { ORSUS_SSH_ASKPASS_ENDPOINT: endpoint, ORSUS_SSH_ASKPASS_TOKEN: token } = process.env',
  "const socket = require('node:net').createConnection(endpoint.startsWith('tcp:')",
  "  ? { host: '127.0.0.1', port: Number(endpoint.slice(4)) } : { path: endpoint }, () => socket.write(token + ' '",
  '  + JSON.stringify({ run: process.env.ORSUS_SSH_ASKPASS_RUN, pid: Number(process.argv[1]),',
  "    question: process.env.ORSUS_SSH_ASKPASS_QUESTION }) + '\\n'))",
  'const chunks = []',
  "socket.on('data', chunk => chunks.push(chunk))",
  "socket.on('error', () => process.exit(1))",
  "socket.on('end', () => {",
  "  const reply = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')",
  // OpenSSH escapes control characters in a server's text, so only these lines can start with this one.
  "  if (reply.note) writeSync(2, '\\x1e' + reply.note + '\\n')",
  "  if (typeof reply.answer !== 'string') process.exit(1)",
  "  writeSync(1, reply.answer + '\\n')",
  '})',
].join('\n')

const HOOK_SOURCE = `'use strict'
const { existsSync } = require('node:fs')
const { ORSUS_SSH_ASKPASS_ENDPOINT: endpoint, ORSUS_SSH_ASKPASS_TOKEN: token } = process.env
if (require('node:worker_threads').isMainThread && endpoint && token) {
  // process.argv[1] is rewritten as a path; the diagnostic report keeps the question as ssh wrote it.
  if (process.report.excludeNetwork !== undefined) process.report.excludeNetwork = true
  const commandLine = process.report.getReport().header.commandLine
  // A Node program that ssh starts for another reason names an existing script, and runs as usual. A server's
  // question starts with the \`(user@host)\` ssh puts before it, and can spell a path that exists.
  if (process.argv.length >= 2 && !String(commandLine[1]).startsWith('(') && existsSync(process.argv[1])) return
  const env = { ...process.env, ORSUS_SSH_ASKPASS_QUESTION: commandLine.length === 2 ? commandLine[1] : '' }
  delete env.NODE_OPTIONS
  const asked = require('node:child_process').spawnSync(process.execPath, ['-e', ${JSON.stringify(ASK_SOURCE)}, String(process.ppid)],
    { env, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, timeout: 30000 })
  process.exit(asked.status === null ? 1 : asked.status)
}
`

/**
 * OpenSSH for Windows reads `SSH_ASKPASS` in the system's ANSI code page but takes it for UTF-8, so a path with
 * any other character than ASCII is not found. Such a program is named alone, and found through `PATH`, which
 * Windows hands on unchanged. Windows looks in the working directory first, hence the private one.
 */
function foundByName(program: string): { readonly name: string; readonly folder: string } | undefined {
  const { dir: folder, base: name } = win32.parse(program)
  const ascii = /^[\x20-\x7e]+$/u
  // `PATH` cannot hold a folder whose name has its separator.
  return ascii.test(folder) || !ascii.test(name) || folder.includes(win32.delimiter) ? undefined : { name, folder }
}

function tokensMatch(expected: string, actual: string): boolean {
  const left = Buffer.from(expected, 'utf8')
  const right = Buffer.from(actual, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/**
 * A configured path as the caller's own folder gives it, since a Windows client can start in another folder.
 * Paths that OpenSSH itself expands, and its word `none`, stay as they are.
 * @param path - configured path.
 * @param isWindows - whether the client is the one of Windows.
 * @returns the path handed to OpenSSH.
 */
export function localPath(path: string, isWindows: boolean): string {
  return !isWindows || win32.isAbsolute(path) || /^(?:[~%$]|none$)/iu.test(path) ? path : win32.resolve(path)
}

function sameKeyPath(asked: string, configured: string, windows: boolean): boolean {
  const normal = (path: string): string => {
    const expanded = path.replace(/^~(?=[\\/]|$)/u, homedir()).replaceAll('\\', '/')
    return windows ? expanded.toLowerCase() : expanded
  }
  const left = normal(asked)
  const right = normal(localPath(configured, windows))
  return left === right || (Buffer.byteLength(asked) >= KEY_PATH_CUT && right.startsWith(left.replace(/\uFFFD+$/u, '')))
}

/** Host name the client's own configuration gives the destination, which is what a password question shows. */
function configuredHostNames(connection: SshAskpassConnection): Promise<readonly string[]> {
  const windows = (connection.platform ?? process.platform) === 'win32'
  const binary = connection.sshBinary ?? (windows ? 'ssh.exe' : 'ssh')
  const config = connection.sshConfigFile === undefined ? [] : ['-F', connection.sshConfigFile]
  return new Promise((resolve) => {
    execFile(binary, [...config, '-G', connection.host], { windowsHide: true, timeout: 5000 }, (error, stdout) => {
      resolve(error === null
        ? stdout.split(/\r?\n/u).flatMap(line => /^(?:hostname|hostkeyalias) (.+)$/u.exec(line)?.[1]?.toLowerCase() ?? [])
        : [])
    })
  })
}

async function belongsTo(connection: SshAskpassConnection | undefined, user: string, host: string): Promise<boolean> {
  if (connection === undefined) return true
  if (connection.username !== undefined && user !== connection.username) return false
  const asked = host.toLowerCase()
  if (asked === connection.host.toLowerCase()) return true
  return (await configuredHostNames(connection)).includes(asked)
}

/** Standard output and error of one local OpenSSH client run, or nothing when it cannot be run. */
function clientSays(connection: SshAskpassConnection, args: readonly string[]): Promise<string> {
  const windows = (connection.platform ?? process.platform) === 'win32'
  const binary = connection.sshBinary ?? (windows ? 'ssh.exe' : 'ssh')
  return new Promise((resolve) => {
    execFile(binary, [...args], { windowsHide: true, timeout: 5000 }, (error, stdout, stderr) => {
      resolve(error === null ? `${stdout}\n${stderr}` : '')
    })
  })
}

/** Whether the client is an OpenSSH older than 8.4, which hands a server's question on without `(user@host)`. */
async function isOlderClient(connection: SshAskpassConnection): Promise<boolean> {
  const version = /OpenSSH_(?:for_Windows_)?(\d+)\.(\d+)/u.exec(await clientSays(connection, ['-V']))
  if (version === null) return false
  const [, major, minor] = version
  return Number(major) < 8 || (Number(major) === 8 && Number(minor) < 4)
}

/** Whether another program or server carries the connection, by the profile or the client's configuration. */
async function goesThroughAnother(connection: SshAskpassConnection): Promise<boolean> {
  if (connection.proxyJump !== undefined) return true
  const config = connection.sshConfigFile === undefined ? [] : ['-F', connection.sshConfigFile]
  // A `Match user` block can name the other server, so the login name is given too.
  const login = connection.username === undefined ? [] : ['-l', connection.username]
  return /^proxy(?:jump|command) /mu.test(await clientSays(connection, [...config, ...login, '-G', connection.host]))
}

/** A server's own words, safe to print on one line. */
function printable(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 200)
}

/**
 * Start an ephemeral `SSH_ASKPASS` session backed by a private local IPC endpoint. The secret is resolved
 * only when OpenSSH asks for it, and each `ssh` process gets it at most once, so a wrong one is not sent
 * again. A question that is not about the password or passphrase of `options.connection` gets no secret and
 * leaves an `orsus-ssh:` line, preceded by U+001E, on the client's error output.
 *
 * A client older than OpenSSH 8.4 gets no keyboard-interactive sign-in. Through a jump host or proxy command
 * it gets no askpass program at all, since that second client takes no such option; this throws when there
 * is a secret to give.
 * @param resolveSecret - callback returning the current passphrase or password.
 * @param options - optional platform, directory, executable, server, and accepted host key.
 * @returns the active askpass session with environment variables and an idempotent `close()`.
 */
export async function createAskpassSession(
  resolveSecret: SshSecretResolver,
  options: SshAskpassOptions = {},
): Promise<SshAskpassSession> {
  const platform = options.platform ?? process.platform
  const windows = platform === 'win32'
  const connection = options.connection
  const olderClient = connection !== undefined && await isOlderClient(connection)
  if (olderClient && await goesThroughAnother(connection)) {
    if ((await resolveSecret() ?? '') !== '') {
      throw new Error('\x1eorsus-ssh:old-client-jump\nThis computer\'s OpenSSH is older than 8.4 and cannot keep a '
        + 'jump host\'s questions apart from its own, so no password or passphrase is given. Update OpenSSH, or add '
        + 'the key to the ssh agent.')
    }
    return {
      scriptPath: '', env: {}, args: ['-o', 'BatchMode=yes'], olderClient,
      processOptions: () => ({ env: { ...process.env } }),
      hostKeyQuestion: () => undefined, close: () => Promise.resolve(),
    }
  }
  const ownsDirectory = options.directory === undefined
  const directory = options.directory ?? await mkdtemp(join(tmpdir(), 'orsus-askpass-'))
  if (!windows && ownsDirectory) await chmod(directory, 0o700)

  const served = new Set<string>()
  let hostKey: SshHostKeyQuestion | undefined

  // `ssh` is the process asking: its number, and the environment it was started with, since numbers are reused.
  const secretOnce = async (kind: 'password' | 'passphrase', ssh: string): Promise<Reply> => {
    const key = `${ssh}:${kind}`
    if (served.has(key)) return { note: `orsus-ssh:wrong-${kind}` }
    served.add(key)
    const secret = await resolveSecret()
    return secret === undefined || secret === '' ? { note: `orsus-ssh:${kind}-needed` } : { answer: secret }
  }

  const replyTo = async (question: string, ssh: string): Promise<Reply> => {
    const first = HOST_KEY_QUESTION.exec(question)
    if (first !== null) {
      const [, host = '', keyType = '', fingerprint = ''] = first
      // OpenSSH writes `name (address)` also when the two are the same.
      hostKey = { host: host.replace(/^(.+) \(\1\)$/u, '$1'), keyType, fingerprint }
      const key = `${ssh}:${fingerprint}`
      if (options.approvedHostKey !== fingerprint || served.has(key)) return { answer: 'no' }
      served.add(key)
      // OpenSSH stores the key only when the typed fingerprint is the one it received.
      return { answer: fingerprint }
    }
    const takesPassword = connection?.authentication !== 'key'
    const passphrase = PASSPHRASE_QUESTION.exec(question)
    if (passphrase !== null) {
      const asked = passphrase[1]
      const ours = connection === undefined || (connection.authentication !== 'password'
        && (connection.identityFile === undefined || asked === undefined
          || sameKeyPath(asked, connection.identityFile, windows)))
      return ours ? secretOnce('passphrase', ssh) : { note: `orsus-ssh:other-key ${printable(asked ?? '')}` }
    }
    // Only the client itself writes a question that does not start with `(`.
    const password = question.startsWith('(') ? null : PASSWORD_QUESTION.exec(question)
    if (password !== null) {
      const [, user = '', host = ''] = password
      if (!takesPassword || !await belongsTo(connection, user, host)) {
        return { note: `orsus-ssh:other-server ${printable(`${user}@${host}`)}` }
      }
      return secretOnce('password', ssh)
    }
    const server = SERVER_QUESTION.exec(question)
    // A client older than OpenSSH 8.4 names no server, so only a bare password question of a direct connection is safe.
    const [, user, host, text = question] = server ?? []
    // A login or server name in the words is not a request for another factor.
    const words = text.replace(/\S+@\S+/gu, ' ')
    const asksPassword = server === null
      ? /^password: ?$/iu.test(question) && connection?.proxyJump === undefined
      : PASSWORD_TEXT.test(words) && !OTHER_FACTOR_TEXT.test(words)
    if (user !== undefined && host !== undefined && !await belongsTo(connection, user, host)) {
      return { note: `orsus-ssh:other-server ${printable(`${user}@${host}`)}` }
    }
    return asksPassword && takesPassword
      ? secretOnce('password', ssh)
      : { note: `orsus-ssh:unsupported-question ${printable(text)}` }
  }

  const token = randomBytes(32).toString('hex')
  const sockets = new Set<Socket>()
  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => { sockets.delete(socket) })
    const chunks: Buffer[] = []
    let size = 0
    let handled = false
    socket.on('error', () => { socket.destroy() })
    socket.on('data', (chunk: Buffer) => {
      if (handled) return
      chunks.push(chunk)
      size += chunk.length
      if (size > 16_384) {
        handled = true
        socket.destroy()
        return
      }
      if (!chunk.includes(0x0a)) return
      handled = true
      const request = Buffer.concat(chunks).toString('utf8').trimEnd()
      const space = request.indexOf(' ')
      if (!tokensMatch(token, request.slice(0, space))) {
        socket.destroy()
        return
      }
      void Promise.resolve().then(() => {
        const { run, pid, question } = JSON.parse(request.slice(space + 1)) as
          { run: string; pid: number; question: string }
        return replyTo(question, `${run}:${String(pid)}`)
      }).then(
        (reply) => { socket.end(JSON.stringify(reply)) },
        () => { socket.destroy() },
      )
    })
  })

  const hookPath = join(directory, 'askpass-hook.cjs')
  const socketPath = join(directory, 'askpass.sock')
  let closing: Promise<void> | undefined
  const close = (): Promise<void> => {
    closing ??= (async () => {
      await new Promise<void>((resolve) => {
        server.close(() => { resolve() })
        // The server waits for every connection, and any local program can open one and say nothing.
        for (const socket of sockets) socket.destroy()
      })
      // Windows keeps the working directory of a client that is just ending.
      if (ownsDirectory) await rm(directory, { recursive: true, force: true, maxRetries: 5 })
      else await Promise.allSettled([rm(hookPath, { force: true }), rm(socketPath, { force: true })])
    })()
    return closing
  }

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      const listening = (): void => {
        server.off('error', reject)
        resolve()
      }
      if (windows) server.listen(0, '127.0.0.1', listening)
      else server.listen(socketPath, listening)
    })
    if (!windows) await chmod(socketPath, 0o600)
    await writeFile(hookPath, HOOK_SOURCE, { encoding: 'utf8', mode: 0o600 })
    // NODE_OPTIONS reads a quoted value with backslash escapes; the environment carries any characters.
    const quoted = `"${hookPath.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
    const inherited = process.env.NODE_OPTIONS
    const program = options.nodeExecutable ?? process.execPath
    const byName = windows ? foundByName(program) : undefined

    const variables = {
      SSH_ASKPASS: byName?.name ?? program,
      SSH_ASKPASS_REQUIRE: 'force',
      DISPLAY: 'orsus:0',
      ELECTRON_RUN_AS_NODE: '1',
      NODE_OPTIONS: `--require ${quoted}${inherited === undefined ? '' : ` ${inherited}`}`,
      ORSUS_SSH_ASKPASS_ENDPOINT: windows ? `tcp:${(server.address() as AddressInfo).port}` : socketPath,
      ORSUS_SSH_ASKPASS_TOKEN: token,
    }

    const session: SshAskpassSession = {
      scriptPath: hookPath,
      get env() {
        return Object.freeze({ ...variables, ORSUS_SSH_ASKPASS_RUN: randomUUID() })
      },
      processOptions: () => {
        const env: NodeJS.ProcessEnv = { ...process.env, ...session.env }
        if (byName === undefined) return { env }
        // Windows spells it `Path`; two spellings in one environment would leave one of them out.
        const path = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH'
        env[path] = [byName.folder, ...env[path] === undefined ? [] : [env[path]]].join(win32.delimiter)
        return { env, cwd: directory }
      },
      // Every keyboard-interactive question is the server's, which an older client would hand on unmarked.
      args: olderClient ? ['-o', 'KbdInteractiveAuthentication=no'] : [],
      olderClient,
      hostKeyQuestion: () => hostKey,
      close,
    }
    return session
  } catch (error) {
    await close().catch(() => {})
    throw error
  }
}
