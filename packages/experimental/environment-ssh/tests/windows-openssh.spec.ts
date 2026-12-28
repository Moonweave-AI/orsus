/**
 * The connection path with the OpenSSH client of Windows itself: a key file, a password through the askpass
 * program, `ssh -G`, the shell session that prepares a server, many streams over the client's pipes, and
 * connecting again after a drop.
 *
 * The key file and the streams use the `sshd.exe` of Windows with a configuration, keys and port of the test's
 * own, when it is there and lets this account sign in; otherwise the small server inside this test. The password
 * and the shell session always use that small server: a real `sshd.exe` would need the account's own password,
 * and the preparation needs a POSIX shell, which Git for Windows brings.
 *
 * `ORSUS_SSH_WINDOWS_SPEC_HERE=1` runs it with the OpenSSH of another system, to check the spec itself.
 */
import { execFile as execFileCallback, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createConnection, createServer, type AddressInfo } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join, win32 } from 'node:path'
import { PassThrough, type Duplex, type Readable, type Writable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { StreamMux } from '@moonweaveai/orsus-remote-helper'
import { SshSession, buildSshArgs, createAskpassSession, resolveSshRoute, sshEnvironment } from '@moonweaveai/orsus-ssh'
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { startTinySshServer, type TinySshProgram } from './tiny-ssh-server.ts'

const windows = process.platform === 'win32'
const enabled = windows || process.env.ORSUS_SSH_WINDOWS_SPEC_HERE === '1'
const openssh = win32.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'OpenSSH')
const tool = (name: string): string => windows ? win32.join(openssh, `${name}.exe`) : name
const ssh = tool('ssh')
const sshd = windows ? tool('sshd') : '/usr/sbin/sshd'
const bash = windows ? win32.join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe') : '/bin/bash'
const PASSWORD = 'made-up "quoted" %PATH% & | ^ 密码'
const TIMEOUT = { timeout: 90_000 }
const run = promisify(execFileCallback)
const slashed = (path: string): string => path.replaceAll('\\', '/')

/** Name the step that failed, with what the client and the server said. */
async function step<T>(name: string, act: () => Promise<T>, said: () => string = () => ''): Promise<T> {
  try {
    return await act()
  } catch (error) {
    throw new Error(`Windows SSH step "${name}" failed: ${error instanceof Error ? error.message : String(error)}\n${said()}`,
      { cause: error })
  }
}

/** A server that returns every stream's bytes, run by the small server inside this process. */
function echoProgram(): TinySshProgram {
  const input = new PassThrough()
  const output = new PassThrough()
  const mux = new StreamMux(input, output, (stream) => { stream.pipe(stream) })
  const exited = once(input, 'end').then(() => {
    mux.close()
    output.end()
    return 0
  })
  return { input, output, exited }
}

/** The command in Git's shell, as a POSIX server would run it. */
function shellProgram(command: string): TinySshProgram {
  const child = spawn(bash, ['-c', command], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
  const exited = new Promise<number>((resolve) => { child.once('close', (code) => { resolve(code ?? 1) }) })
  return { input: child.stdin, output: child.stdout, exited }
}

/** One stream's round trip. */
function echoed(stream: Duplex, data: Buffer): Promise<Buffer> {
  const received = buffer(stream)
  stream.end(data)
  return received
}

interface Reachable {
  readonly name: string
  /** Connection fields for a key-file sign-in. */
  readonly target: { host: string; port: number; username: string; identityFile: string; sshConfigFile: string; sshBinary: string; strictHostKeyChecking: 'accept-new' }
  /** The remote command that serves the echo streams. */
  readonly echo: string
  said(): string
  close(): Promise<void>
}

describe.skipIf(!enabled)('OpenSSH connection path on real Windows (skipped: needs ssh.exe of Windows)', () => {
  let root = ''
  let server: Reachable

  const configFile = async (port: number, knownHosts: string): Promise<string> => {
    const path = join(root, `ssh_config-${String(port)}`)
    await writeFile(path, [
      'Host *', `  UserKnownHostsFile "${slashed(knownHosts)}"`, `  GlobalKnownHostsFile "${slashed(join(root, 'none'))}"`,
      '  IdentityAgent none', '  UpdateHostKeys no', '  StrictHostKeyChecking accept-new', '',
    ].join('\n'))
    return path
  }

  /** A program on the server that echoes streams, named by one word so that any login shell starts it. */
  const echoCommand = async (): Promise<string> => {
    const tsx = join(dirname(createRequire(import.meta.url).resolve('tsx/package.json')), 'dist', 'esm', 'index.mjs')
    const mux = fileURLToPath(new URL('../../../ssh/remote-helper/src/stream-mux.ts', import.meta.url))
    const script = join(root, 'echo.mts')
    await writeFile(script, [
      `import { StreamMux } from ${JSON.stringify(pathToFileURL(mux).href)}`,
      'const mux = new StreamMux(process.stdin, process.stdout, (stream) => { stream.pipe(stream) })',
      "process.stdin.once('end', () => { mux.close(); process.exit(0) })",
      '',
    ].join('\n'))
    const node = `"${process.execPath}" --import ${pathToFileURL(tsx).href} "${script}"`
    const launcher = join(root, windows ? 'echo.cmd' : 'echo.sh')
    await writeFile(launcher, windows ? `@${node}\r\n` : `#!/bin/sh\nexec ${node}\n`)
    if (!windows) await chmod(launcher, 0o755)
    return launcher
  }

  /** The `sshd` of this machine, or `undefined` with the reason when it cannot be used. */
  async function realSshd(userKey: string): Promise<Reachable | string> {
    if (!existsSync(sshd)) return `${sshd} does not exist`
    const hostKey = join(root, 'host_key')
    await run(tool('ssh-keygen'), ['-q', '-t', 'ed25519', '-N', '', '-f', hostKey], { windowsHide: true })
    const authorized = join(root, 'authorized_keys')
    await writeFile(authorized, await readFile(`${userKey}.pub`))
    const owner = userInfo().username
    for (const file of [hostKey, authorized]) {
      // `sshd` refuses a key other accounts can read.
      if (windows) await run(win32.join(openssh, '..', 'icacls.exe'), [file, '/inheritance:r', '/grant:r', `${owner}:F`, '*S-1-5-18:F'])
      else await chmod(file, 0o600)
    }
    const probe = createServer()
    await new Promise<void>((resolve) => { probe.listen(0, '127.0.0.1', resolve) })
    const { port } = probe.address() as AddressInfo
    probe.close()
    const config = join(root, 'sshd_config')
    await writeFile(config, [
      `Port ${String(port)}`, 'ListenAddress 127.0.0.1', `HostKey ${slashed(hostKey)}`, `PidFile ${slashed(join(root, 'pid'))}`,
      `AuthorizedKeysFile ${slashed(authorized)}`, 'PubkeyAuthentication yes', 'PasswordAuthentication no',
      'StrictModes no', ...(windows ? [] : ['UsePAM no']), '',
    ].join('\n'))
    let log = ''
    const daemon: ChildProcess = spawn(sshd, ['-D', '-e', '-f', config], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    daemon.stderr?.on('data', (chunk: Buffer) => { log += chunk.toString() })
    daemon.once('error', (error) => { log += error.message })
    const close = async (): Promise<void> => {
      if (daemon.exitCode !== null) return
      const gone = once(daemon, 'close')
      daemon.kill()
      await gone
    }
    const target = {
      host: '127.0.0.1', port, username: owner, identityFile: userKey,
      sshConfigFile: await configFile(port, join(root, 'known_hosts_sshd')), sshBinary: ssh, strictHostKeyChecking: 'accept-new' as const,
    }
    for (let attempt = 0; attempt < 50; attempt++) {
      const listening = await new Promise<boolean>((resolve) => {
        const socket = createConnection({ host: '127.0.0.1', port })
        socket.once('connect', () => { socket.destroy(); resolve(true) })
        socket.once('error', () => { resolve(false) })
      })
      if (listening || daemon.exitCode !== null) break
      await new Promise((resolve) => { setTimeout(resolve, 100) })
    }
    try {
      await run(ssh, buildSshArgs({ ...target, connectTimeoutSeconds: 10, remoteCommand: 'exit 0' }), { timeout: 20_000, windowsHide: true })
    } catch (error) {
      await close()
      return `sshd.exe did not let this account sign in: ${error instanceof Error ? error.message : String(error)}\n${log}`
    }
    return { name: 'sshd of this machine', target, echo: await echoCommand(), said: () => log, close }
  }

  async function standIn(userKey: string): Promise<Reachable> {
    const tiny = await startTinySshServer({ methods: ['publickey'], run: echoProgram })
    return {
      name: 'the server inside this test',
      target: {
        host: '127.0.0.1', port: tiny.port, username: 'ann', identityFile: userKey,
        sshConfigFile: await configFile(tiny.port, join(root, 'known_hosts_tiny')), sshBinary: ssh, strictHostKeyChecking: 'accept-new',
      },
      echo: 'echo-streams',
      said: () => '',
      close: () => tiny.close(),
    }
  }

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orsus-winssh-')))
    const userKey = join(root, 'user_key')
    await run(tool('ssh-keygen'), ['-q', '-t', 'ed25519', '-N', '', '-f', userKey], { windowsHide: true })
    const real = await realSshd(userKey)
    if (typeof real === 'string') process.stdout.write(`Windows SSH spec uses the server inside the test, because ${real}\n`)
    server = typeof real === 'string' ? await standIn(userKey) : real
  }, 90_000)

  afterAll(async () => {
    await server?.close()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })

  /** Start the client that serves the echo streams. */
  function connect() {
    const client = spawn(ssh, buildSshArgs({ ...server.target, remoteCommand: server.echo }), {
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: sshEnvironment(),
    })
    let said = ''
    client.stderr.on('data', (chunk: Buffer) => { said += chunk.toString() })
    const closed = new Promise<number | null>((resolve) => { client.once('close', resolve) })
    onTestFinished(() => { client.kill() })
    const mux = new StreamMux(client.stdout satisfies Readable, client.stdin satisfies Writable)
    return { client, mux, closed, said: () => `server: ${server.name}\nssh.exe: ${said}\n${server.said()}` }
  }

  it('signs in with a key file and carries two large streams at once over the pipes', TIMEOUT, async () => {
    const { mux, client, closed, said } = connect()
    const first = Buffer.alloc(1024 * 1024, 1)
    const second = Buffer.from(Array.from({ length: 1024 * 1024 }, (_value, index) => index % 251))
    const [one, two] = await step('two streams at once over ssh.exe (key-file sign-in)',
      () => Promise.all([echoed(mux.open('one'), first), echoed(mux.open('two'), second)]), said)
    expect([one.equals(first), two.equals(second)], said()).toEqual([true, true])
    client.stdin.end()
    await step('the client ends when its input ends', () => closed, said)
  })

  it('notices a dropped connection and connects again', TIMEOUT, async () => {
    const dropped = connect()
    await step('first connection', () => echoed(dropped.mux.open('a'), Buffer.from('a')), dropped.said)
    const open = dropped.mux.open('b')
    const ended = new Promise<void>((resolve) => { open.once('close', () => { resolve() }) })
    open.resume()
    dropped.client.kill()
    await step('the open stream ends after the client is gone', () => ended, dropped.said)
    const again = connect()
    expect(String(await step('connecting again', () => echoed(again.mux.open('c'), Buffer.from('c')), again.said))).toBe('c')
    again.client.kill()
  })

  it('signs in with a password that the askpass program hands to ssh.exe', TIMEOUT, async () => {
    const tiny = await startTinySshServer({ methods: ['password'], password: PASSWORD, run: echoProgram })
    onTestFinished(() => tiny.close())
    const connection = {
      host: '127.0.0.1', port: tiny.port, username: 'ann', sshBinary: ssh, authentication: 'password' as const,
      sshConfigFile: await configFile(tiny.port, join(root, 'known_hosts_password')), strictHostKeyChecking: 'accept-new' as const,
    }
    const askpass = await step('creating the askpass program', () => createAskpassSession(() => Promise.resolve(PASSWORD), { connection }))
    onTestFinished(() => askpass.close())
    const args = [...askpass.args, ...buildSshArgs({ ...connection, useAskpass: true, remoteCommand: 'echo-streams' })]
    const own = askpass.processOptions()
    const client = spawn(ssh, args, { ...own, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: sshEnvironment(own.env) })
    onTestFinished(() => { client.kill() })
    let said = ''
    client.stderr.on('data', (chunk: Buffer) => { said += chunk.toString() })
    const mux = new StreamMux(client.stdout, client.stdin)
    const data = await step('password sign-in through askpass', () => echoed(mux.open('p'), Buffer.from('hello')), () => said)
    expect(String(data), said).toBe('hello')
    expect(tiny.answers).toEqual([PASSWORD])
  })

  it('reads where ssh.exe would connect from `ssh -G`', TIMEOUT, async () => {
    const sshConfigFile = join(root, 'ssh config -G')
    await writeFile(sshConfigFile, [
      'Host box', '  HostName 192.0.2.7', '  Port 2222', '  HostKeyAlias box-key',
      'Host behind', '  HostName 192.0.2.8', '  ProxyJump jump.example', '',
    ].join('\r\n'))
    const direct = await step('ssh -G of a direct host', () => resolveSshRoute({ host: 'box', sshBinary: ssh, sshConfigFile }))
    expect(direct).toEqual({ hostname: '192.0.2.7', port: 2222, proxied: false, hostKeyAlias: true })
    const jumped = await step('ssh -G of a host behind a jump host', () => resolveSshRoute({ host: 'behind', sshBinary: ssh, sshConfigFile }))
    expect(jumped).toMatchObject({ hostname: '192.0.2.8', port: 22, proxied: true })
  })

  it.skipIf(!existsSync(bash))('prepares a server over one shell session and hands it to the program', TIMEOUT, async () => {
    const tiny = await startTinySshServer({ methods: ['password'], password: PASSWORD, run: shellProgram })
    onTestFinished(() => tiny.close())
    const connection = {
      host: '127.0.0.1', port: tiny.port, username: 'ann', authentication: 'password' as const,
      sshConfigFile: await configFile(tiny.port, join(root, 'known_hosts_shell')), strictHostKeyChecking: 'accept-new' as const, sshBinary: ssh,
    }
    const askpass = await createAskpassSession(() => Promise.resolve(PASSWORD), { connection })
    onTestFinished(() => askpass.close())
    const own = askpass.processOptions()
    const session = await step('opening the shell session', () => SshSession.open({
      binary: ssh, args: [...askpass.args, ...buildSshArgs({ ...connection, useAskpass: true })], env: own.env, cwd: own.cwd,
    }))
    onTestFinished(() => { session.close() })
    const answered = await step('two commands in the session', () => Promise.all([session.run('printf one'), session.run('exit 3')]))
    expect(answered.map(output => [output.stdout, output.exitCode])).toEqual([['one', 0], ['', 3]])
    session.before("printf 'prepared' > /dev/null")
    const handed = session.handOff('cat')
    const data = await step('handing the session to the program', async () => {
      const received = once(handed.output, 'data')
      handed.child.stdin.write('to the program')
      return String((await received)[0])
    }, () => handed.diagnostics().toString())
    expect(data).toBe('to the program')
    handed.child.kill()
  })
})
