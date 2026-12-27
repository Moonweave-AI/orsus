/** Sign-in by password or key file: what OpenSSH asks, what gets answered, and first contact with a server. */

import { execFile as execFileCallback, spawn, type ChildProcess } from 'node:child_process'
import { chmod, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createConnection, createServer, type AddressInfo } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { join, win32 } from 'node:path'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createAskpassSession, type SshAskpassOptions, type SshAskpassSession } from '../src/askpass.ts'
import { readHostKey } from '../src/host-key.ts'
import { probeHost } from '../src/probe.ts'
import { ReconnectingRemoteHelperConnection } from '../src/reconnect.ts'
import { buildSshArgs, SshTransport } from '../src/transport.ts'
import { bootstrapRemoteHelper } from '../src/bootstrap.ts'
import { z } from 'zod'

const execFile = promisify(execFileCallback)
// Every case starts several real processes.
const PROCESS_TEST = { timeout: 90_000 }

async function temporary(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  return directory
}

/** Run the askpass program as `ssh` does. */
async function ask(
  session: SshAskpassSession, question: string, options: { cwd?: string; env?: Readonly<Record<string, string>> } = {},
): Promise<{ answer?: string; said: string }> {
  const env = { ...process.env, ...options.env ?? session.env }
  try {
    const { stdout, stderr } = await execFile(env.SSH_ASKPASS ?? '', [question], { env, cwd: options.cwd })
    return { answer: stdout.replace(/\n$/u, ''), said: stderr }
  } catch (error) {
    const failed = error as { stdout: string; stderr: string }
    expect(failed.stdout).toBe('')
    return { said: failed.stderr }
  }
}

/** One question in a session of its own, since each `ssh` process is answered once. */
async function answerTo(question: string, options: SshAskpassOptions): Promise<{ answer?: string; said: string }> {
  const session = await createAskpassSession(() => Promise.resolve('made-up-secret'), options)
  try {
    return await ask(session, question)
  } finally {
    await session.close()
  }
}

describe('buildSshArgs sign-in choice', () => {
  it('tries a password once and no key', () => {
    const args = buildSshArgs({ host: 'h', authentication: 'password', useAskpass: true })
    expect(args).toEqual(expect.arrayContaining([
      'PreferredAuthentications=password,keyboard-interactive', 'PubkeyAuthentication=no', 'NumberOfPasswordPrompts=1',
    ]))
  })

  it('tries only public keys with a key file', () => {
    const args = buildSshArgs({ host: 'h', authentication: 'key', identityFile: 'C:\\Users\\a b\\id', platform: 'win32' })
    expect(args).toContain('PreferredAuthentications=publickey')
    expect(args.slice(args.indexOf('-i'), args.indexOf('-i') + 4)).toEqual(['-i', 'C:\\Users\\a b\\id', '-o', 'IdentitiesOnly=yes'])
  })
})

describe('askpass answers', PROCESS_TEST, () => {
  const password = { connection: { host: 'sys01', username: 'ann', authentication: 'password' as const } }
  const key = { connection: { host: 'sys01', username: 'ann', authentication: 'key' as const, identityFile: '/k/id a' } }

  it('gives a password only to the server it belongs to', async () => {
    expect((await answerTo("ann@sys01's password: ", password)).answer).toBe('made-up-secret')
    expect((await answerTo('(ann@sys01) Password: ', password)).answer).toBe('made-up-secret')
    for (const question of ["ann@jump's password: ", "bob@sys01's password: ", '(ann@jump) Password: ']) {
      const refused = await answerTo(question, password)
      expect(refused.answer).toBeUndefined()
      expect(refused.said).toContain('orsus-ssh:other-server')
    }
    expect((await answerTo("ann@sys01's password: ", key)).answer).toBeUndefined()
  })

  it('gives a passphrase only for the chosen key, and never for a password question', async () => {
    expect((await answerTo("Enter passphrase for key '/k/id a': ", key)).answer).toBe('made-up-secret')
    expect((await answerTo("Enter passphrase for key '/home/me/.ssh/id_rsa': ", key)).answer).toBeUndefined()
    expect((await answerTo("Enter passphrase for key '/k/id a': ", password)).answer).toBeUndefined()
    const long = `/k/${'d'.repeat(120)}/id`
    expect((await answerTo(`Enter passphrase for key '${long.slice(0, 100)}': `,
      { connection: { host: 'h', identityFile: long } })).answer).toBe('made-up-secret')
    expect((await answerTo("Enter passphrase for key 'c:/users/a/ID': ",
      { platform: 'win32', connection: { host: 'h', identityFile: 'C:\\Users\\A\\id' } })).answer).toBe('made-up-secret')
  })

  it('says that a second factor is not supported and gives it nothing', async () => {
    for (const question of ['(ann@sys01) Verification code: ', '(ann@sys01) One-time password: ', 'Duo passcode or option: ']) {
      const refused = await answerTo(question, password)
      expect(refused.answer).toBeUndefined()
      expect(refused.said).toContain('orsus-ssh:unsupported-question')
    }
  })

  it('answers an unprefixed password question of an older client only on a direct connection', async () => {
    expect((await answerTo('Password:', password)).answer).toBe('made-up-secret')
    expect((await answerTo('Password:', { connection: { ...password.connection, proxyJump: 'j' } })).answer).toBeUndefined()
  })

  it('accepts the host name the config file gives the destination', async () => {
    const directory = await temporary('orsus-askpass-config-')
    const sshConfigFile = join(directory, 'config')
    await writeFile(sshConfigFile, 'Host sys01\n  HostName 10.1.2.3\n')
    const connection = { ...password.connection, sshConfigFile }
    expect((await answerTo("ann@10.1.2.3's password: ", { connection })).answer).toBe('made-up-secret')
  })

  it('answers each ssh process once, so a wrong secret is not sent again', async () => {
    const session = await createAskpassSession(() => Promise.resolve('wrong'), password)
    onTestFinished(() => session.close())
    // One environment is one ssh process.
    const env = session.env
    expect((await ask(session, "ann@sys01's password: ", { env })).answer).toBe('wrong')
    const again = await ask(session, "ann@sys01's password: ", { env })
    expect(again.answer).toBeUndefined()
    expect(again.said).toContain('\u001eorsus-ssh:wrong-password')
  })

  it('answers a later ssh process that has the number of an earlier one', async () => {
    const session = await createAskpassSession(() => Promise.resolve('made-up-secret'), password)
    onTestFinished(() => session.close())
    // Both questions come from this test process, as when the system gives an old number to a new ssh.
    expect((await ask(session, "ann@sys01's password: ")).answer).toBe('made-up-secret')
    expect((await ask(session, "ann@sys01's password: ")).answer).toBe('made-up-secret')
  })

  it('never takes a server question that spells an existing file for a script to run', async () => {
    const cwd = await temporary('orsus-askpass-script-')
    await writeFile(join(cwd, 'local.js'), "require('node:fs').writeFileSync('ran', 'x'); console.log('local output')")
    const session = await createAskpassSession(() => Promise.resolve('made-up-secret'), password)
    onTestFinished(() => session.close())
    // ssh puts `(user@host)` first; as a path, `..` after it leads anywhere on this computer.
    for (const question of ['(ann@sys01) /../local.js', `(ann@sys01) /../../../../../../../../..${join(cwd, 'local.js')}`]) {
      const reply = await ask(session, question, { cwd })
      expect(reply.answer).toBeUndefined()
      expect(reply.said).toContain('orsus-ssh:unsupported-question')
    }
    expect(existsSync(join(cwd, 'ran'))).toBe(false)
  })

  it('takes a server question that quotes the first-contact words for what it is', async () => {
    const session = await createAskpassSession(() => Promise.resolve('made-up-secret'), password)
    onTestFinished(() => session.close())
    await ask(session, "(ann@jump) The authenticity of host 'sys01 (10.0.0.1)' can't be established.\n"
      + 'ED25519 key fingerprint is SHA256:abcd.\nContinue (yes/no)? ')
    expect(session.hostKeyQuestion()).toBeUndefined()
  })

  it('names a server reached by its address once', async () => {
    const session = await createAskpassSession(() => Promise.resolve(undefined), password)
    onTestFinished(() => session.close())
    await ask(session, "The authenticity of host '[10.0.0.1]:22 ([10.0.0.1]:22)' can't be established.\n"
      + 'ED25519 key fingerprint is SHA256:abcd.\nContinue (yes/no)? ')
    expect(session.hostKeyQuestion()?.host).toBe('[10.0.0.1]:22')
  })

  it('knows a login name that holds "@", or words that look like a second factor', async () => {
    for (const username of ['ann@corp.example', 'vscode', 'Ann Token']) {
      const options = { connection: { ...password.connection, username } }
      expect((await answerTo(`${username}@sys01's password: `, options)).answer).toBe('made-up-secret')
      expect((await answerTo(`(${username}@sys01) Password: `, options)).answer).toBe('made-up-secret')
    }
    expect((await answerTo('(vscode@sys01) Password for vscode@sys01:',
      { connection: { ...password.connection, username: 'vscode' } })).answer).toBe('made-up-secret')
    // A jump host's words that imitate the client's own password question, with no login name chosen.
    expect((await answerTo("(ann@jump) ann@sys01's password: ",
      { connection: { host: 'sys01', authentication: 'password' } })).answer).toBeUndefined()
  })

  it('hands over spaces, quotes, other alphabets and a leading dash unchanged', async () => {
    const secret = ' -p "a b" \'c\' 密码 %PATH% & $(x) \\ '
    const session = await createAskpassSession(() => Promise.resolve(secret), password)
    onTestFinished(() => session.close())
    expect((await ask(session, "ann@sys01's password: ")).answer).toBe(secret)
    expect(JSON.stringify(session.env)).not.toContain('密码')
  })

  it('finds a relative key and settings file from the folder of Orsus, wherever the Windows client starts', async () => {
    const connection = { host: 'h', authentication: 'key' as const, identityFile: 'keys\\id', sshConfigFile: 'my config' }
    const key = win32.resolve('keys\\id')
    expect(buildSshArgs({ ...connection, platform: 'win32' })).toEqual(expect.arrayContaining([key, win32.resolve('my config')]))
    expect(buildSshArgs({ ...connection, platform: 'linux' })).toEqual(expect.arrayContaining(['keys\\id', 'my config']))
    for (const own of ['~/.ssh/id', '%d/id', 'none']) {
      expect(buildSshArgs({ host: 'h', identityFile: own, platform: 'win32' })).toContain(own)
    }
    expect((await answerTo(`Enter passphrase for key '${key}': `, { platform: 'win32', connection })).answer).toBe('made-up-secret')
  })

  it('names a Windows program below a folder with Chinese alone, and lets only its own folders find it', async () => {
    const node = 'C:\\Users\\张三\\Programs\\Orsus & Co\\Orsus.exe'
    vi.stubEnv('PATH', 'C:\\Windows')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const session = await createAskpassSession(() => Promise.resolve('made-up-secret'), { platform: 'win32', nodeExecutable: node, ...password })
    onTestFinished(() => session.close())
    const { env, cwd } = session.processOptions()
    expect(env).toMatchObject({ SSH_ASKPASS: 'Orsus.exe', PATH: 'C:\\Users\\张三\\Programs\\Orsus & Co;C:\\Windows' })
    expect(await readdir(cwd ?? '')).toEqual(['askpass-hook.cjs'])
    expect(session.processOptions().env['ORSUS_SSH_ASKPASS_RUN']).not.toBe(env['ORSUS_SSH_ASKPASS_RUN'])

    const paths = () => Object.entries(session.processOptions().env).filter(([key]) => key.toUpperCase() === 'PATH')
    vi.stubEnv('PATH', undefined)
    expect(paths()).toEqual([['PATH', 'C:\\Users\\张三\\Programs\\Orsus & Co']])
    // The spelling of Windows; a second one would hide it.
    vi.stubEnv('Path', 'C:\\Tools')
    expect(paths()).toEqual([['Path', 'C:\\Users\\张三\\Programs\\Orsus & Co;C:\\Tools']])
  })

  it.each([
    ['win32', 'C:\\Program Files\\Orsus\\Orsus.exe'],
    ['win32', 'C:\\程序\\节点.exe'],
    ['win32', 'C:\\程序;旧\\node.exe'],
    ['linux', '/home/张三/orsus/node'],
  ] as const)('starts a program on %s by its whole path: %s', async (platform, nodeExecutable) => {
    const session = await createAskpassSession(() => Promise.resolve('made-up-secret'), { platform, nodeExecutable, ...password })
    onTestFinished(() => session.close())
    const { env, cwd } = session.processOptions()
    expect(env['SSH_ASKPASS']).toBe(nodeExecutable)
    expect(cwd).toBeUndefined()
  })

  it('closes although a local program keeps a silent connection to it', async () => {
    const session = await createAskpassSession(() => Promise.resolve('made-up-secret'), { platform: 'win32', ...password })
    const port = Number(session.env.ORSUS_SSH_ASKPASS_ENDPOINT?.slice(4))
    const silent = createConnection({ host: '127.0.0.1', port })
    onTestFinished(() => { silent.destroy() })
    silent.on('error', () => {})
    await new Promise<void>((resolve) => { silent.once('connect', () => { resolve() }) })
    const ended = new Promise<void>((resolve) => { silent.once('close', () => { resolve() }) })
    silent.resume()
    await session.close()
    await ended
  })

  it('never runs a question as part of a command line, from any folder name', async () => {
    const root = await temporary('orsus-askpass-')
    const directory = await mkdtemp(join(root, '用户 目录 & %TEMP% '))
    const marker = join(root, 'ran')
    const session = await createAskpassSession(() => Promise.resolve('made-up-secret'), { directory, ...password })
    onTestFinished(() => session.close())
    const code = `require('node:fs').writeFileSync(${JSON.stringify(marker)},'x')`
    for (const question of [`--eval=${code}`, `(ann@sys01) "&node -e "${code}" & rem `]) {
      expect((await ask(session, question)).answer).toBeUndefined()
    }
    expect(existsSync(marker)).toBe(false)
    expect((await ask(session, "ann@sys01's password: ")).answer).toBe('made-up-secret')
  })
})

describe.skipIf(process.platform === 'win32')('password sign-in through a stand-in ssh program', PROCESS_TEST, () => {
  it('receives the saved password for its own question and reports success', async () => {
    const directory = await temporary('orsus-stand-in-password-')
    const sshBinary = join(directory, 'ssh')
    await writeFile(sshBinary, `#!${process.execPath}
const { execFileSync } = require('node:child_process')
const env = { ...process.env }
const answer = execFileSync(env.SSH_ASKPASS, ["ann@sys01's password: "], { env, encoding: 'utf8' })
if (answer !== 'made-up-secret\\n') process.exit(255)
process.stdout.write('orsus-ok\\nLinux x86_64\\n')
`)
    await chmod(sshBinary, 0o755)
    const resolveSecret = vi.fn(() => Promise.resolve('made-up-secret'))
    const result = await probeHost({
      host: 'sys01', username: 'ann', authentication: 'password', resolveSecret, sshBinary, timeoutMs: 60_000,
    })
    expect(result).toMatchObject({ ok: true })
    expect(resolveSecret).toHaveBeenCalledTimes(1)
  })
})

describe.skipIf(process.platform === 'win32')('a client older than OpenSSH 8.4', PROCESS_TEST, () => {
  /** Stands in for an ssh that reports a version and a configuration, and records what else it is run with. */
  async function client(version: string, config = ''): Promise<{ sshBinary: string; ran: () => Promise<string[][]> }> {
    const directory = await temporary('orsus-old-client-')
    const sshBinary = join(directory, 'ssh')
    const log = join(directory, 'runs')
    await writeFile(sshBinary, `#!${process.execPath}
const args = process.argv.slice(2)
if (args.includes('-V')) process.stderr.write(${JSON.stringify(`${version}, LibreSSL 3.0.2\n`)})
else if (args.includes('-G')) process.stdout.write(${JSON.stringify(config)})
else {
  require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n')
  process.stderr.write('ann@sys01: Permission denied (publickey,keyboard-interactive).\\n')
  process.exit(255)
}
`)
    await chmod(sshBinary, 0o755)
    const ran = async () => (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[])
    return { sshBinary, ran }
  }

  const login = { host: 'sys01', username: 'ann', authentication: 'password' as const, timeoutMs: 60_000 }
  const resolveSecret = () => Promise.resolve('made-up-secret')
  const old = 'OpenSSH_for_Windows_8.1p1'

  it('is not let to ask a server\'s questions, and the refusal says why', async () => {
    const { sshBinary, ran } = await client(old)
    const result = await probeHost({ ...login, sshBinary, resolveSecret })
    expect((await ran())[0]?.slice(0, 2)).toEqual(['-o', 'KbdInteractiveAuthentication=no'])
    expect(result).toMatchObject({ ok: false, problem: 'auth' })
    expect(result.error).toMatch(/^\u001eorsus-ssh:older-client\n/u)
    await readHostKey({ ...login, sshBinary })
    expect((await ran())[1]?.slice(0, 2)).toEqual(['-o', 'KbdInteractiveAuthentication=no'])
  })

  it('keeps every method on a current client', async () => {
    const { sshBinary, ran } = await client('OpenSSH_8.4p1')
    await probeHost({ ...login, sshBinary, resolveSecret })
    expect((await ran())[0]).not.toContain('KbdInteractiveAuthentication=no')
  })

  it.each([
    ['a jump host of the profile', { proxyJump: 'bastion' }, ''],
    ['a jump host of the config file', {}, 'hostname sys01\nproxyjump bastion\n'],
    ['a proxy command', {}, 'proxycommand ssh -W %h:%p bastion\n'],
  ])('gives no secret through %s', async (_case, extra, config) => {
    const { sshBinary, ran } = await client(old, config)
    const result = await probeHost({ ...login, ...extra, sshBinary, resolveSecret })
    expect(result.error).toContain('\u001eorsus-ssh:old-client-jump')
    await expect(ran()).rejects.toThrow()
    // With nothing to give, the connection runs without any askpass program.
    const session = await createAskpassSession(() => Promise.resolve(undefined),
      { connection: { ...login, ...extra, sshBinary } })
    expect(session.env).toEqual({})
    expect(session.args).toEqual(['-o', 'BatchMode=yes'])
    await session.close()
  })
})

describe.skipIf(process.platform === 'win32')('every ssh run of an older client', PROCESS_TEST, () => {
  const login = { host: 'sys01', username: 'ann', authentication: 'password' as const }
  const resolveSecret = () => Promise.resolve('made-up-secret')
  const restricted = ['-o', 'KbdInteractiveAuthentication=no']

  async function oldClient(): Promise<{ sshBinary: string; directory: string }> {
    const directory = await temporary('orsus-old-client-runs-')
    const sshBinary = join(directory, 'ssh')
    await writeFile(sshBinary, `#!${process.execPath}
const args = process.argv.slice(2)
if (args.includes('-V')) process.stderr.write('OpenSSH_8.2p1 Ubuntu, OpenSSL 1.1.1f\\n')
else if (!args.includes('-G')) {
  require('node:fs').appendFileSync(${JSON.stringify(join(directory, 'runs'))}, JSON.stringify(args.slice(0, 2)) + '\\n')
}
`)
    await chmod(sshBinary, 0o755)
    return { sshBinary, directory }
  }

  it('leaves out keyboard-interactive in the helper channel', async () => {
    const { sshBinary, directory } = await oldClient()
    const transport = new SshTransport({
      ...login, sshBinary, resolveSecret, launch: { kind: 'node-script', node: '/usr/bin/node' }, helper: '/helper.js',
      requestTimeoutMs: 30_000,
    })
    onTestFinished(() => transport.close())
    const channel = await transport.open()
    await new Promise<void>((resolve) => { channel.onClose(() => { resolve() }) })
    expect(JSON.parse((await readFile(join(directory, 'runs'), 'utf8')).trim())).toEqual(restricted)
  })

  it('leaves it out while preparing a server and on a server without Node.js', async () => {
    const { sshBinary } = await oldClient()
    const runs: string[][] = []
    const bootstrapped = await bootstrapRemoteHelper({
      ...login, sshBinary, resolveSecret,
      probe: { ok: true, latencyMs: 1, checkedAt: 1, hasNode: false, hasHelper: false },
    }, undefined, async (_binary, args) => {
      runs.push(args.slice(0, 2))
      // The adapter reads listings after a marker that the command itself prints.
      const marker = /echo (orsus-output-begins)/u.exec(args.at(-1) ?? '')?.[1]
      return { stdout: marker === undefined ? '/srv\n' : `${marker}\n`, stderr: '', exitCode: 0 }
    })
    if (bootstrapped.mode !== 'posix-fallback') throw new Error(`unexpected ${bootstrapped.mode}`)
    onTestFinished(() => bootstrapped.connection.dispose())
    await bootstrapped.connection.request('fs.list', { target: { targetKey: '/srv' } }, z.unknown())
    expect(runs.length).toBeGreaterThan(1)
    for (const run of runs) expect(run).toEqual(restricted)
  })
})

describe('reconnecting after a refused sign-in', () => {
  it('stops, so that a changed password is not sent again and again', async () => {
    let lose: (error: Error) => void = () => {}
    const first = {
      ready: Promise.resolve({ protocol: 1, platform: 'linux' }), dispose: () => Promise.resolve(),
      onClose: (listener: (error: Error) => void) => { lose = listener; return () => {} },
    }
    let opened = 0
    const connection = new ReconnectingRemoteHelperConnection({
      openSession: () => {
        opened += 1
        if (opened === 1) return Promise.resolve(first as never)
        return Promise.reject(new Error('ann@sys01: Permission denied (publickey,password).'))
      },
      sleep: () => Promise.resolve(),
    })
    const states: string[] = []
    connection.onStateChange((change) => { states.push(change.state) })
    await connection.ready
    lose(new Error('SSH helper disconnected'))
    await vi.waitFor(() => { expect(states.at(-1)).toBe('disconnected') })
    expect(opened).toBe(2)
    await connection.dispose()
  })
})

const sshd = ['/usr/sbin/sshd', '/sbin/sshd'].find(path => existsSync(path))

describe.skipIf(process.platform === 'win32' || sshd === undefined)('a real local sshd', PROCESS_TEST, () => {
  const passphrase = 'made-up-passphrase'
  const username = userInfo().username
  let root = ''
  let port = 0
  let server: ChildProcess | undefined
  let plainKey = ''
  let lockedKey = ''
  let hostFingerprint = ''

  async function freePort(): Promise<number> {
    const probe = createServer()
    await new Promise<void>((resolve) => { probe.listen(0, '127.0.0.1', resolve) })
    const { port: free } = probe.address() as AddressInfo
    await new Promise<void>((resolve) => { probe.close(() => { resolve() }) })
    return free
  }

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orsus-sign-in-')))
    port = await freePort()
    plainKey = join(root, 'my key')
    lockedKey = join(root, 'locked')
    const hostKey = join(root, 'host')
    await execFile('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', hostKey])
    await execFile('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', plainKey])
    await execFile('ssh-keygen', ['-q', '-t', 'ed25519', '-N', passphrase, '-f', lockedKey])
    hostFingerprint = (await execFile('ssh-keygen', ['-lf', `${hostKey}.pub`])).stdout.split(' ')[1] ?? ''
    await writeFile(join(root, 'authorized'), `${await readFile(`${plainKey}.pub`, 'utf8')}${await readFile(`${lockedKey}.pub`, 'utf8')}`)
    await writeFile(join(root, 'sshd_config'), [
      `Port ${String(port)}`, 'ListenAddress 127.0.0.1', `HostKey ${hostKey}`, `PidFile ${join(root, 'pid')}`,
      `AuthorizedKeysFile ${join(root, 'authorized')}`, 'UsePAM no', 'StrictModes no', 'PasswordAuthentication yes',
    ].join('\n'))
    // Newer releases shut out a source address after failed sign-ins, which these cases make on purpose.
    const penalties = ['-o', 'PerSourcePenalties=no']
    const accepted = await execFile(sshd as string, [...penalties, '-t', '-f', join(root, 'sshd_config')]).then(() => true, () => false)
    server = spawn(sshd as string, ['-D', '-e', ...accepted ? penalties : [], '-f', join(root, 'sshd_config')], { stdio: 'ignore' })
    await vi.waitFor(() => new Promise<void>((resolve, reject) => {
      const socket = createConnection({ host: '127.0.0.1', port }, () => { socket.destroy(); resolve() })
      socket.once('error', reject)
    }), { timeout: 30_000, interval: 100 })
  }, 90_000)

  afterAll(async () => {
    server?.kill('SIGTERM')
    await rm(root, { recursive: true, force: true })
  })

  /** A client configuration of the test's own, so the account's keys and known hosts stay untouched. */
  async function client(known = ''): Promise<{ sshConfigFile: string; knownHosts: string }> {
    const directory = await temporary('orsus-client-')
    const knownHosts = join(directory, 'known_hosts')
    const sshConfigFile = join(directory, 'config')
    await writeFile(knownHosts, known)
    await writeFile(sshConfigFile, [
      'Host *', `  UserKnownHostsFile ${knownHosts}`, '  GlobalKnownHostsFile /dev/null', '  IdentityAgent none',
      '  IdentityFile none', '',
    ].join('\n'))
    return { sshConfigFile, knownHosts }
  }

  const target = (sshConfigFile: string) => ({ host: '127.0.0.1', port, username, sshConfigFile, timeoutMs: 60_000 })

  async function trusted(): Promise<{ sshConfigFile: string; knownHosts: string }> {
    const own = await client()
    await readHostKey(target(own.sshConfigFile), hostFingerprint)
    return own
  }

  it('shows the key of an unknown server, stores it only once accepted, then signs in with a key file', async () => {
    const own = await client()
    const connection = { ...target(own.sshConfigFile), authentication: 'key' as const, identityFile: plainKey }
    expect(await probeHost(connection)).toMatchObject({ ok: false, problem: 'unknown-host-key' })
    expect(await readHostKey(connection)).toMatchObject({ keyType: 'ED25519', fingerprint: hostFingerprint })
    await readHostKey(connection, 'SHA256:another')
    expect(await readFile(own.knownHosts, 'utf8')).toBe('')
    await readHostKey(connection, hostFingerprint)
    expect(await readFile(own.knownHosts, 'utf8')).toContain('ssh-ed25519')
    expect(await probeHost(connection)).toMatchObject({ ok: true })
  })

  it('refuses a changed host key and leaves the stored one', async () => {
    const other = (await readFile(`${plainKey}.pub`, 'utf8')).split(' ').slice(0, 2).join(' ')
    const stored = `[127.0.0.1]:${String(port)} ${other}\n`
    const own = await client(stored)
    const connection = { ...target(own.sshConfigFile), authentication: 'key' as const, identityFile: plainKey }
    expect(await probeHost(connection)).toMatchObject({ ok: false, problem: 'changed-host-key' })
    expect(await readHostKey(connection, hostFingerprint)).toBeUndefined()
    expect(await readFile(own.knownHosts, 'utf8')).toBe(stored)
  })

  it('asks for a passphrase only for a locked key, and uses a wrong one once', async () => {
    const own = await trusted()
    const connection = { ...target(own.sshConfigFile), authentication: 'key' as const, identityFile: lockedKey }
    expect(await probeHost({ ...connection, resolveSecret: () => Promise.resolve(passphrase) })).toMatchObject({ ok: true })
    const unused = vi.fn(() => Promise.resolve(passphrase))
    expect(await probeHost({ ...connection, identityFile: plainKey, resolveSecret: unused })).toMatchObject({ ok: true })
    expect(unused).not.toHaveBeenCalled()
    const wrong = vi.fn(() => Promise.resolve('wrong'))
    const refused = await probeHost({ ...connection, resolveSecret: wrong })
    expect(refused).toMatchObject({ ok: false, problem: 'auth' })
    expect(wrong).toHaveBeenCalledTimes(1)
    const missing = await probeHost({ ...connection, resolveSecret: () => Promise.resolve(undefined) })
    expect(missing.error).toContain('orsus-ssh:passphrase-needed')
  })

  it('gives the real client\'s password question the password once', async () => {
    const own = await trusted()
    const resolveSecret = vi.fn(() => Promise.resolve('made-up-password'))
    const result = await probeHost({ ...target(own.sshConfigFile), authentication: 'password', resolveSecret })
    // This sshd cannot check system passwords, so the answer is refused.
    expect(result).toMatchObject({ ok: false, problem: 'auth' })
    expect(resolveSecret).toHaveBeenCalledTimes(1)
  })

  it('keeps the password from a jump host', async () => {
    const own = await trusted()
    const resolveSecret = vi.fn(() => Promise.resolve('made-up-password'))
    const result = await probeHost({
      ...target(own.sshConfigFile), authentication: 'password', resolveSecret, proxyJump: `mallory@127.0.0.1:${String(port)}`,
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('orsus-ssh:other-server mallory@127.0.0.1')
    expect(resolveSecret).not.toHaveBeenCalled()
  })
})
