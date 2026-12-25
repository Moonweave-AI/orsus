import { describe, expect, it } from 'vitest'
import {
  assertKeychainService,
  createKeychainBackend,
  KeychainError,
  runKeychainCommand,
} from '../src/keychain.ts'
import type { KeychainCommand, KeychainCommandResult, KeychainCommandRunner } from '../src/keychain.ts'

const SECRET = 'sk-line-one\nline-two-ünï'
const ok = (stdout = ''): KeychainCommandResult => ({ exitCode: 0, stdout, stderr: '' })
const exit = (exitCode: number, stderr = ''): KeychainCommandResult => ({ exitCode, stdout: '', stderr })

/** A runner that records every command and answers from a queue. */
function scripted(...answers: Array<KeychainCommandResult | Error>): {
  run: KeychainCommandRunner
  seen: KeychainCommand[]
} {
  const seen: KeychainCommand[] = []
  const queue = [...answers]
  return {
    seen,
    run: (command) => {
      seen.push(command)
      const next = queue.shift() ?? ok()
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
    },
  }
}

/** No command line a backend sends may contain the secret in any form it travels in. */
function expectNoSecretInArgs(seen: readonly KeychainCommand[]): void {
  for (const command of seen) {
    const argv = command.args.join('\u0000')
    expect(argv).not.toContain('sk-line-one')
    expect(argv).not.toContain(Buffer.from(SECRET).toString('hex'))
    expect(argv).not.toContain(Buffer.from(SECRET).toString('base64'))
  }
}

describe('assertKeychainService', () => {
  it('accepts names that need no quoting and refuses the rest', () => {
    expect(assertKeychainService('moonweaveai-orsus.v1_x')).toBe('moonweaveai-orsus.v1_x')
    expect(() => assertKeychainService('has space')).toThrow(TypeError)
    expect(() => assertKeychainService('')).toThrow(TypeError)
  })
})

describe('createKeychainBackend', () => {
  it('selects a backend per platform and none for the rest', () => {
    const { run } = scripted()
    expect(createKeychainBackend('darwin', run, 'svc')?.name).toBe('macos-keychain')
    expect(createKeychainBackend('win32', run, 'svc')?.name).toBe('windows-credential-manager')
    expect(createKeychainBackend('linux', run, 'svc')?.name).toBe('linux-secret-service')
    expect(createKeychainBackend('freebsd', run, 'svc')).toBeUndefined()
  })

  it('refuses a service name that needs quoting', () => {
    expect(() => createKeychainBackend('darwin', scripted().run, 'bad name')).toThrow(TypeError)
  })
})

describe('KeychainError', () => {
  it('names the backend, operation, reason and exit code without any command output', () => {
    const error = new KeychainError('macos-keychain', 'read', 'command-failed', 9)
    expect(error.message).toBe('credentials-local: macos-keychain read failed (command-failed, exit 9)')
    expect(error.code).toBe('keychain-failed')
    expect(new KeychainError('x', 'probe', 'unavailable').message).toBe('credentials-local: x probe failed (unavailable)')
  })
})

describe('macOS Keychain backend', () => {
  it('writes through the stdin script of `security -i` with the secret hex-encoded, never in argv', async () => {
    const { run, seen } = scripted(ok())
    await createKeychainBackend('darwin', run, 'svc')!.write('ref:KEY', SECRET)
    expect(seen).toEqual([{
      file: 'security',
      args: ['-i'],
      input: `add-generic-password -U -s svc -a "ref:KEY" -w ${Buffer.from(SECRET).toString('hex')}\n`,
    }])
    expectNoSecretInArgs(seen)
  })

  it('treats a stderr message from interactive mode as a failed write even at exit 0', async () => {
    const { run } = scripted({ exitCode: 0, stdout: '', stderr: 'security: boom' })
    await expect(createKeychainBackend('darwin', run, 'svc')!.write('a', 'v')).rejects.toMatchObject({ reason: 'command-failed' })
  })

  it('fails a write on a non-zero exit', async () => {
    const { run } = scripted(exit(1))
    await expect(createKeychainBackend('darwin', run, 'svc')!.write('a', 'v')).rejects.toMatchObject({ exitCode: 1 })
  })

  it('reads and decodes a hex entry, and reports absence for exit 44', async () => {
    const { run, seen } = scripted(ok(`${Buffer.from(SECRET).toString('hex')}\n`), exit(44))
    const backend = createKeychainBackend('darwin', run, 'svc')!
    expect(await backend.read('ref:KEY')).toBe(SECRET)
    expect(await backend.read('ref:GONE')).toBeUndefined()
    expect(seen[0]!.args).toEqual(['find-generic-password', '-s', 'svc', '-a', 'ref:KEY', '-w'])
  })

  it('refuses an entry that is not hex and a read that fails otherwise', async () => {
    const { run } = scripted(ok('not-hex!'), exit(1))
    const backend = createKeychainBackend('darwin', run, 'svc')!
    await expect(backend.read('a')).rejects.toMatchObject({ reason: 'corrupt-entry' })
    await expect(backend.read('a')).rejects.toMatchObject({ reason: 'command-failed', exitCode: 1 })
  })

  it('deletes, tolerates an absent item, and fails otherwise', async () => {
    const { run, seen } = scripted(ok(), exit(44), exit(2))
    const backend = createKeychainBackend('darwin', run, 'svc')!
    await backend.delete('a')
    await backend.delete('a')
    await expect(backend.delete('a')).rejects.toMatchObject({ exitCode: 2 })
    expect(seen[0]!.args).toEqual(['delete-generic-password', '-s', 'svc', '-a', 'a'])
  })

  it('probes the keychain list and treats a missing tool as unavailable', async () => {
    expect(await createKeychainBackend('darwin', scripted(ok()).run, 'svc')!.probe()).toBe(true)
    expect(await createKeychainBackend('darwin', scripted(exit(1)).run, 'svc')!.probe()).toBe(false)
    expect(await createKeychainBackend('darwin', scripted(new Error('ENOENT')).run, 'svc')!.probe()).toBe(false)
  })

  it('wraps a start failure as an unavailable keychain with the cause kept', async () => {
    const cause = new Error('ENOENT')
    const { run } = scripted(cause)
    const error = await createKeychainBackend('darwin', run, 'svc')!.read('a').catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(KeychainError)
    expect(error).toMatchObject({ reason: 'unavailable', operation: 'read' })
    expect((error as KeychainError).cause).toBe(cause)
  })
})

describe('Linux Secret Service backend', () => {
  it('stores the secret on stdin and keeps it out of argv', async () => {
    const { run, seen } = scripted(ok())
    await createKeychainBackend('linux', run, 'svc')!.write('ref:KEY', SECRET)
    expect(seen).toEqual([{
      file: 'secret-tool',
      args: ['store', '--label=svc ref:KEY', 'service', 'svc', 'account', 'ref:KEY'],
      input: SECRET,
    }])
    expectNoSecretInArgs(seen)
  })

  it('fails a write on a non-zero exit', async () => {
    await expect(createKeychainBackend('linux', scripted(exit(1, 'no dbus')).run, 'svc')!.write('a', 'v'))
      .rejects.toMatchObject({ exitCode: 1 })
  })

  it('reads a value, treats a silent exit 1 or empty output as absent, and fails on an error message', async () => {
    const { run } = scripted(ok(SECRET), exit(1), ok(''), exit(1, 'Cannot autolaunch D-Bus'))
    const backend = createKeychainBackend('linux', run, 'svc')!
    expect(await backend.read('a')).toBe(SECRET)
    expect(await backend.read('a')).toBeUndefined()
    expect(await backend.read('a')).toBeUndefined()
    await expect(backend.read('a')).rejects.toMatchObject({ reason: 'command-failed' })
  })

  it('clears an item, tolerates a silent miss, and fails on an error message', async () => {
    const { run, seen } = scripted(ok(), exit(1), exit(1, 'locked'))
    const backend = createKeychainBackend('linux', run, 'svc')!
    await backend.delete('a')
    await backend.delete('a')
    await expect(backend.delete('a')).rejects.toMatchObject({ reason: 'command-failed' })
    expect(seen[0]!.args).toEqual(['clear', 'service', 'svc', 'account', 'a'])
  })

  it('probes with a lookup: a silent miss is a reachable store, an error or a missing tool is not', async () => {
    expect(await createKeychainBackend('linux', scripted(ok()).run, 'svc')!.probe()).toBe(true)
    expect(await createKeychainBackend('linux', scripted(exit(1)).run, 'svc')!.probe()).toBe(true)
    expect(await createKeychainBackend('linux', scripted(exit(1, 'no session bus')).run, 'svc')!.probe()).toBe(false)
    expect(await createKeychainBackend('linux', scripted(new Error('ENOENT')).run, 'svc')!.probe()).toBe(false)
  })
})

describe('Windows Credential Manager backend', () => {
  const decodeScript = (command: KeychainCommand): string =>
    Buffer.from(command.args[3]!, 'base64').toString('utf16le')

  it('sends a fixed script with the secret as base64 on stdin and the target in the environment', async () => {
    const { run, seen } = scripted(ok())
    await createKeychainBackend('win32', run, 'svc')!.write('ref:KEY', SECRET)
    const [command] = seen
    expect(command).toMatchObject({
      file: 'powershell.exe',
      input: Buffer.from(SECRET).toString('base64'),
      env: { ORSUS_KEYCHAIN_OPERATION: 'write', ORSUS_KEYCHAIN_TARGET: 'svc/ref:KEY' },
    })
    expect(command!.args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand'])
    expect(decodeScript(command!)).toContain('CredWrite')
    expect(decodeScript(command!)).not.toContain('sk-line-one')
    expect(command!.args.join('')).not.toContain(Buffer.from(SECRET).toString('base64'))
  })

  it('refuses a secret larger than one generic credential before running anything', async () => {
    const { run, seen } = scripted()
    await expect(createKeychainBackend('win32', run, 'svc')!.write('a', 'x'.repeat(2561)))
      .rejects.toMatchObject({ reason: 'too-large' })
    expect(seen).toEqual([])
  })

  it('fails a write on a non-zero exit', async () => {
    await expect(createKeychainBackend('win32', scripted(exit(1)).run, 'svc')!.write('a', 'v'))
      .rejects.toMatchObject({ exitCode: 1 })
  })

  it('reads a base64 secret and maps exit 44 to absence', async () => {
    const { run, seen } = scripted(ok(`${Buffer.from(SECRET).toString('base64')}\r\n`), exit(44), exit(1))
    const backend = createKeychainBackend('win32', run, 'svc')!
    expect(await backend.read('a')).toBe(SECRET)
    expect(await backend.read('a')).toBeUndefined()
    await expect(backend.read('a')).rejects.toMatchObject({ exitCode: 1 })
    expect(seen[0]!.env).toMatchObject({ ORSUS_KEYCHAIN_OPERATION: 'read' })
  })

  it('deletes, tolerates an absent credential, and fails otherwise', async () => {
    const { run } = scripted(ok(), exit(44), exit(1))
    const backend = createKeychainBackend('win32', run, 'svc')!
    await backend.delete('a')
    await backend.delete('a')
    await expect(backend.delete('a')).rejects.toMatchObject({ exitCode: 1 })
  })

  it('probes without touching the store', async () => {
    const { run, seen } = scripted(ok(), exit(1), new Error('ENOENT'))
    const backend = createKeychainBackend('win32', run, 'svc')!
    expect(await backend.probe()).toBe(true)
    expect(await backend.probe()).toBe(false)
    expect(await backend.probe()).toBe(false)
    expect(seen[0]!.env).toMatchObject({ ORSUS_KEYCHAIN_OPERATION: 'probe' })
  })
})

describe('runKeychainCommand', () => {
  it('feeds stdin, passes extra environment, and captures output and a non-zero exit', async () => {
    const script = 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{process.stdout.write(d+process.env.ORSUS_T);process.stderr.write("err");process.exit(3)})'
    const result = await runKeychainCommand({
      file: process.execPath,
      args: ['-e', script],
      input: 'secret-in',
      env: { ORSUS_T: '!' },
    })
    expect(result).toEqual({ exitCode: 3, stdout: 'secret-in!', stderr: 'err' })
  })

  it('closes stdin when there is no input and survives a child that never reads it', async () => {
    const result = await runKeychainCommand({ file: process.execPath, args: ['-e', 'process.exit(0)'] })
    expect(result.exitCode).toBe(0)
  })

  it('absorbs the broken pipe of a child that exits without reading a large input', async () => {
    const result = await runKeychainCommand({
      file: process.execPath,
      args: ['-e', 'process.exit(5)'],
      input: 'x'.repeat(4 * 1024 * 1024),
    })
    expect(result.exitCode).toBe(5)
  })

  it('reports a signal exit as -1', async () => {
    const result = await runKeychainCommand({
      file: process.execPath,
      args: ['-e', 'process.kill(process.pid, "SIGKILL")'],
    })
    expect(result.exitCode).toBe(-1)
  })

  it('rejects when the executable cannot start', async () => {
    await expect(runKeychainCommand({ file: 'orsus-no-such-keychain-tool', args: [] })).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
