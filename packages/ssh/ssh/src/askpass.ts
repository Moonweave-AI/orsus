/**
 * Ephemeral `SSH_ASKPASS` helper session for delivering SSH passphrases or passwords
 * without leaking secrets into process arguments, environment variables, disk files, or logs.
 * @module @moonweaveai/orsus-ssh/askpass
 */

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Lazy callback resolving a passphrase or password when OpenSSH invokes `SSH_ASKPASS`. */
export type SshSecretResolver = () => Promise<string | undefined>

/** Options configuring one ephemeral {@link SshAskpassSession}. */
export interface SshAskpassOptions {
  /** Target client platform controlling IPC endpoint and wrapper format; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform
  /** Optional existing private directory; when omitted a temporary directory is created and removed on close. */
  readonly directory?: string
  /** Optional Node executable path invoked by the askpass wrapper; defaults to `process.execPath`. */
  readonly nodeExecutable?: string
}

/** Active ephemeral `SSH_ASKPASS` IPC broker and executable wrapper script. */
export interface SshAskpassSession {
  /** Environment variables merged into the spawned `ssh` process; contains no secret value. */
  readonly env: Readonly<Record<string, string>>
  /** Path to the temporary executable wrapper script referenced by `SSH_ASKPASS`. */
  readonly scriptPath: string
  /** Stop the local IPC broker and delete temporary askpass files; idempotent. */
  close(): Promise<void>
}

const ASKPASS_CLIENT_SOURCE = [
  "import { createConnection } from 'node:net'",
  'const endpoint = process.env.ORSUS_SSH_ASKPASS_ENDPOINT ?? ""',
  'const token = process.env.ORSUS_SSH_ASKPASS_TOKEN ?? ""',
  'if (!endpoint || !token) process.exit(1)',
  'const opts = endpoint.startsWith("tcp:")',
  '  ? { host: "127.0.0.1", port: Number(endpoint.slice(4)) }',
  '  : { path: endpoint }',
  'const socket = createConnection(opts, () => { socket.write(token + "\\n") })',
  'const chunks = []',
  'socket.on("data", chunk => { chunks.push(chunk) })',
  'socket.on("end", () => {',
  '  const out = Buffer.concat(chunks)',
  '  if (out.length === 0) process.exit(1)',
  '  process.stdout.write(out)',
  '})',
  'socket.on("error", () => { process.exit(1) })',
  '',
].join('\n')

function quoteShellPath(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

function tokensMatch(expected: string, actual: string): boolean {
  const left = Buffer.from(expected, 'utf8')
  const right = Buffer.from(actual, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/**
 * Start an ephemeral `SSH_ASKPASS` session backed by a private local IPC socket.
 * The secret is resolved lazily via `resolveSecret` only when OpenSSH requests it
 * and never appears in argv, environment variables, logs, or files on disk.
 * @param resolveSecret - callback returning the current passphrase or password.
 * @param options - optional platform, private directory, and Node executable overrides.
 * @returns the active askpass session with environment variables and an idempotent `close()`.
 */
export async function createAskpassSession(
  resolveSecret: SshSecretResolver,
  options: SshAskpassOptions = {},
): Promise<SshAskpassSession> {
  const platform = options.platform ?? process.platform
  const nodeExecutable = options.nodeExecutable ?? process.execPath
  const ownsDirectory = options.directory === undefined
  const directory = options.directory ?? await mkdtemp(join(tmpdir(), 'orsus-askpass-'))
  if (platform !== 'win32' && ownsDirectory) {
    await chmod(directory, 0o700)
  }

  const token = randomBytes(32).toString('hex')
  const server: Server = createServer((socket) => {
    let buffer = ''
    let handled = false
    const finish = (): void => {
      socket.end()
    }
    socket.on('error', () => { socket.destroy() })
    socket.on('data', (chunk: Buffer) => {
      if (handled) return
      buffer += chunk.toString('utf8')
      if (buffer.length > 512) {
        handled = true
        socket.destroy()
        return
      }
      const newline = buffer.indexOf('\n')
      if (newline === -1) return
      handled = true
      const supplied = buffer.slice(0, newline).trim()
      if (!tokensMatch(token, supplied)) {
        socket.destroy()
        return
      }
      void resolveSecret().then(
        (secret) => {
          if (secret !== undefined && secret.length > 0) {
            socket.end(`${secret}\n`)
          } else {
            finish()
          }
        },
        () => { socket.destroy() },
      )
    })
  })

  let endpoint: string
  const clientPath = join(directory, 'askpass-client.mjs')
  const scriptPath = platform === 'win32'
    ? join(directory, 'askpass.cmd')
    : join(directory, 'askpass.sh')

  let closing: Promise<void> | undefined
  const close = (): Promise<void> => {
    closing ??= (async () => {
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
      if (ownsDirectory) {
        await rm(directory, { recursive: true, force: true })
      } else {
        await Promise.allSettled([
          rm(clientPath, { force: true }),
          rm(scriptPath, { force: true }),
          ...(platform !== 'win32' ? [rm(join(directory, 'askpass.sock'), { force: true })] : []),
        ])
      }
    })()
    return closing
  }

  try {
    if (platform === 'win32') {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => {
          server.off('error', reject)
          resolve()
        })
      })
      const address = server.address() as AddressInfo
      endpoint = `tcp:${address.port}`
    } else {
      const socketPath = join(directory, 'askpass.sock')
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(socketPath, () => {
          server.off('error', reject)
          resolve()
        })
      })
      await chmod(socketPath, 0o600)
      endpoint = socketPath
    }

    await writeFile(clientPath, ASKPASS_CLIENT_SOURCE, { encoding: 'utf8', mode: 0o600 })
    if (platform === 'win32') {
      const cmdContent = `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${nodeExecutable}" "${clientPath}"\r\n`
      await writeFile(scriptPath, cmdContent, { encoding: 'utf8' })
    } else {
      const shContent = `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec ${quoteShellPath(nodeExecutable)} ${quoteShellPath(clientPath)}\n`
      await writeFile(scriptPath, shContent, { encoding: 'utf8', mode: 0o700 })
      await chmod(scriptPath, 0o700)
    }

    return {
      scriptPath,
      env: Object.freeze({
        SSH_ASKPASS: scriptPath,
        SSH_ASKPASS_REQUIRE: 'force',
        DISPLAY: 'orsus:0',
        ORSUS_SSH_ASKPASS_ENDPOINT: endpoint,
        ORSUS_SSH_ASKPASS_TOKEN: token,
      }),
      close,
    }
  } catch (error) {
    await close().catch(() => {})
    throw error
  }
}
