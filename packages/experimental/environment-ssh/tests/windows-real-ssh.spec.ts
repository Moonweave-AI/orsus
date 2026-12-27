/**
 * Password, key and first-contact sign-in with the OpenSSH client of Windows itself: `ssh.exe` starts the askpass
 * program and takes its answer. The server is a small one inside this test, and every file lives in one temporary
 * folder whose name has spaces and Chinese characters.
 */
import { execFile, spawn } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { promisify } from 'node:util'
import { buildSshArgs, createAskpassSession, probeHost, readHostKey, type SshHostProbeTarget } from '@moonweaveai/orsus-ssh'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { startTinySshServer, type TinySshSignIn } from './tiny-ssh-server.ts'

const windows = process.platform === 'win32'
const openssh = win32.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'OpenSSH')
const ssh = windows ? win32.join(openssh, 'ssh.exe') : 'ssh'
const sshKeygen = windows ? win32.join(openssh, 'ssh-keygen.exe') : 'ssh-keygen'
const TIMEOUT = { timeout: 90_000 }
const PASSWORD = 'made-up "quoted" %PATH% & | ^ 密码'
const run = promisify(execFile)
/** The temporary folder of the runner, whose name is plain ASCII there; `setup` puts another in its place. */
const ORIGINAL_TEMP = tmpdir()

async function setup(signIn: TinySshSignIn) {
  const root = await mkdtemp(join(tmpdir(), 'orsus ssh 测试 '))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  // The askpass preload is written below the temporary folder, so that path gets spaces and Chinese too.
  for (const name of ['TEMP', 'TMP', 'TMPDIR']) vi.stubEnv(name, root)
  onTestFinished(() => { vi.unstubAllEnvs() })
  const server = await startTinySshServer(signIn)
  onTestFinished(() => server.close())
  const knownHosts = join(root, 'known hosts')
  const sshConfigFile = join(root, 'ssh config')
  const quoted = (path: string): string => `"${path.replaceAll('\\', '/')}"`
  await writeFile(sshConfigFile, [
    'Host *',
    `  UserKnownHostsFile ${quoted(knownHosts)}`,
    `  GlobalKnownHostsFile ${quoted(join(root, 'no global hosts'))}`,
    '  IdentityAgent none',
    '  UpdateHostKeys no',
    '',
  ].join('\n'))
  const profile = { host: '127.0.0.1', port: server.port, username: 'ann', sshBinary: ssh, sshConfigFile }
  /** Accept the server's key as a person would after reading its fingerprint. */
  const trust = async () => {
    const asked = await readHostKey(profile, server.fingerprint)
    expect(asked?.fingerprint).toBe(server.fingerprint)
  }
  return { root, server, profile, knownHosts, trust }
}

const probe = (target: SshHostProbeTarget) => probeHost({ timeoutMs: 45_000, ...target })

describe.skipIf(!windows)('OpenSSH sign-in on real Windows (skipped: needs ssh.exe of Windows)', () => {
  it('shows the fingerprint of an unknown server and stores the key only once it is accepted', TIMEOUT, async () => {
    const { server, profile, knownHosts } = await setup({ methods: ['password'] })
    const asked = await readHostKey(profile)
    expect(asked).toMatchObject({ keyType: 'ED25519', fingerprint: server.fingerprint })
    await expect(readFile(knownHosts, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await readHostKey(profile, server.fingerprint)
    expect(await readFile(knownHosts, 'utf8')).toContain('ssh-ed25519 ')
  })

  it('signs in with a password that ssh.exe gets from the askpass program, character for character', TIMEOUT, async () => {
    const { server, profile, trust } = await setup({ methods: ['password'], password: PASSWORD })
    await trust()
    const result = await probe({ ...profile, authentication: 'password', resolveSecret: () => Promise.resolve(PASSWORD) })
    expect(result, result.error).toMatchObject({ ok: true, remoteOs: 'Linux x86_64' })
    expect(server.answers).toEqual([PASSWORD])
  })

  it('reports a wrong password as a refused sign-in after sending it once', TIMEOUT, async () => {
    const { server, profile, trust } = await setup({ methods: ['password'], password: PASSWORD })
    await trust()
    const result = await probe({ ...profile, authentication: 'password', resolveSecret: () => Promise.resolve('wrong') })
    expect(result, result.error).toMatchObject({ ok: false, problem: 'auth' })
    expect(server.answers).toEqual(['wrong'])
  })

  it('answers a keyboard-interactive password question', TIMEOUT, async () => {
    const { server, profile, trust } = await setup({ methods: ['keyboard-interactive'], password: PASSWORD })
    await trust()
    const result = await probe({ ...profile, authentication: 'password', resolveSecret: () => Promise.resolve(PASSWORD) })
    expect(result, result.error).toMatchObject({ ok: true })
    expect(server.answers).toEqual([PASSWORD])
  })

  it('hands a question with quotes, percent signs and ampersands to the askpass program unchanged', TIMEOUT, async () => {
    const prompt = 'Tap "%PATH%" & | ^ <key> 100% \'now\''
    const { server, profile, trust } = await setup({ methods: ['keyboard-interactive'], prompt })
    await trust()
    const result = await probe({ ...profile, authentication: 'password', resolveSecret: () => Promise.resolve(PASSWORD) })
    // Not a password question: it gets no answer, and the askpass program says which question it read.
    expect(result.ok).toBe(false)
    expect(result.error).toContain(`orsus-ssh:unsupported-question ${prompt}`)
    expect(server.answers).not.toContain(PASSWORD)
  })

  it.each([
    'Program Files',
    'Program Files 测试',
  ])('starts an askpass program from the folder "%s", for an ssh.exe without a console', TIMEOUT, async (installed) => {
    const { root, server, profile, trust } = await setup({ methods: ['password'], password: PASSWORD })
    await trust()
    // As the installed application: its program lies below a folder with spaces.
    const base = await mkdtemp(join(ORIGINAL_TEMP, 'orsus-installed-'))
    onTestFinished(() => rm(base, { recursive: true, force: true, maxRetries: 5 }))
    const folder = join(base, installed)
    const directory = join(root, 'askpass & %TEMP% 目录')
    await mkdir(folder)
    await mkdir(directory)
    // No other folder has a program of this name, so only the copy can answer.
    const node = join(folder, 'orsus-askpass-test.exe')
    await copyFile(process.execPath, node)
    const connection = { ...profile, authentication: 'password' as const }
    const askpass = await createAskpassSession(() => Promise.resolve(PASSWORD), { connection, directory, nodeExecutable: node })
    onTestFinished(() => askpass.close())
    const args = [...askpass.args, ...buildSshArgs({ ...connection, useAskpass: true, remoteCommand: 'true' })]
    // `detached` leaves the client without any console on Windows.
    const child = spawn(ssh, args, { ...askpass.processOptions(), detached: true, windowsHide: true })
    onTestFinished(() => { child.kill() })
    let said = ''
    child.stderr.on('data', (chunk: Buffer) => { said += chunk.toString() })
    child.stdout.resume()
    child.stdin.end()
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    expect(code, said).toBe(0)
    expect(server.answers).toEqual([PASSWORD])
  })

  it('unlocks a key file with a passphrase, and refuses a key that other accounts can read', TIMEOUT, async () => {
    const passphrase = 'made-up "pass" %TEMP% & 中文'
    const { root, server, profile, trust } = await setup({ methods: ['publickey'] })
    await trust()
    const folder = join(root, 'key dir 钥匙')
    await mkdir(folder)
    const identityFile = join(folder, 'my key 密钥')
    await run(sshKeygen, ['-q', '-t', 'ed25519', '-N', passphrase, '-C', 'made-up', '-f', identityFile], { windowsHide: true })
    const target = { ...profile, identityFile, authentication: 'key' as const, resolveSecret: () => Promise.resolve(passphrase) }
    const result = await probe(target)
    expect(result, result.error).toMatchObject({ ok: true })
    expect(server.signedIn).toEqual(['ann'])

    // Everyone may read it now. Only this temporary file changes.
    if (windows) await run(win32.join(openssh, '..', 'icacls.exe'), [identityFile, '/grant', '*S-1-1-0:R'], { windowsHide: true })
    else await run('chmod', ['644', identityFile])
    const open = await probe(target)
    expect(open, open.error).toMatchObject({ ok: false, problem: 'key-file' })
    expect(server.signedIn).toEqual(['ann'])
  })
})
