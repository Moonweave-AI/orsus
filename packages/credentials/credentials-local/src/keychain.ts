/**
 * OS keychain backends for the local credential provider: macOS Keychain
 * (`security`), Windows Credential Manager (PowerShell over `advapi32`), and
 * Linux Secret Service (`secret-tool`). A secret reaches the OS tool on stdin
 * (or, for macOS, inside the stdin command script of `security -i`) and never
 * appears in an argument vector, where any local process could list it. Every
 * command goes through an injected {@link KeychainCommandRunner}, so tests and
 * deployments can replace the process boundary.
 * @module @moonweaveai/orsus-credentials-local/keychain
 */

import { spawn } from 'node:child_process'

/** One OS command the keychain backend asks the runner to execute without a shell. */
export interface KeychainCommand {
  /** Executable name or path. */
  readonly file: string
  /** Argument vector; never carries a secret. */
  readonly args: readonly string[]
  /** Text written to the child's stdin before it is closed; the only channel that carries a secret. */
  readonly input?: string
  /** Extra environment values for the child; never carries a secret. */
  readonly env?: Readonly<Record<string, string>>
}

/** Outcome of a command that ran to completion; a non-zero exit is a result, not a rejection. */
export interface KeychainCommandResult {
  /** Process exit code; `-1` when the process ended from a signal. */
  readonly exitCode: number
  /** Captured stdout as utf8. */
  readonly stdout: string
  /** Captured stderr as utf8. */
  readonly stderr: string
}

/**
 * Injectable process boundary. Resolves for any command that started and
 * finished; rejects only when the executable cannot start (for example `ENOENT`).
 */
export type KeychainCommandRunner = (command: KeychainCommand) => Promise<KeychainCommandResult>

/**
 * Longest a keychain command may run. A keychain can wait on a user unlock
 * prompt, so the bound is generous; it exists so a wedged helper cannot hold
 * the credential store's write lock forever.
 */
const KEYCHAIN_COMMAND_TIMEOUT_MS = 60_000

/**
 * Run one keychain command with piped stdio and no shell.
 * @param command - the command to run.
 * @returns the exit code and captured output.
 */
export const runKeychainCommand: KeychainCommandRunner = command =>
  new Promise((resolve, reject) => {
    const child = spawn(command.file, [...command.args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...command.env },
      windowsHide: true,
      timeout: KEYCHAIN_COMMAND_TIMEOUT_MS,
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
    // A child that exits before reading its stdin closes the pipe under the
    // writer; the exit code already says what happened.
    child.stdin.on('error', () => undefined)
    child.on('error', reject)
    child.on('close', (code) => {
      resolve({ exitCode: code ?? -1, stdout, stderr })
    })
    child.stdin.end(command.input ?? '')
  })

/** Why a keychain operation failed. */
export type KeychainFailureReason = 'command-failed' | 'unavailable' | 'corrupt-entry' | 'too-large'

/**
 * A keychain operation failed. The message and fields name the backend, the
 * operation and the exit code only: OS tool output can echo the account or
 * the secret, so it is never copied into a diagnostic.
 */
export class KeychainError extends Error {
  /** Stable discriminant; switch on it instead of parsing `message`. */
  readonly code = 'keychain-failed'

  /**
   * @param backend - backend name, such as `macos-keychain`.
   * @param operation - the operation that failed.
   * @param reason - why it failed.
   * @param exitCode - the command's exit code when it ran.
   * @param options - error options; `cause` keeps the runner's start failure.
   */
  constructor(
    readonly backend: string,
    readonly operation: 'probe' | 'read' | 'write' | 'delete',
    readonly reason: KeychainFailureReason,
    readonly exitCode?: number,
    options?: ErrorOptions,
  ) {
    super(
      `credentials-local: ${backend} ${operation} failed (${reason}`
      + `${exitCode === undefined ? '' : `, exit ${String(exitCode)}`})`,
      options,
    )
    this.name = 'KeychainError'
  }
}

/** Secret storage in one OS keychain, addressed by the account within the configured service. */
export interface KeychainBackend {
  /** Stable backend name: `macos-keychain`, `windows-credential-manager`, or `linux-secret-service`. */
  readonly name: string
  /**
   * Check that the OS store answers on this host: the tool exists and the
   * store is reachable (a Linux session without a Secret Service fails here).
   * @returns whether reads and writes can be attempted.
   */
  probe(): Promise<boolean>
  /**
   * Read one secret.
   * @param account - the account name; never secret.
   * @returns the secret, or `undefined` when the account has none.
   * @throws KeychainError when the store fails.
   */
  read(account: string): Promise<string | undefined>
  /**
   * Store or replace one secret.
   * @param account - the account name; never secret.
   * @param secret - the non-empty secret.
   * @throws KeychainError when the store refuses or fails.
   */
  write(account: string, secret: string): Promise<void>
  /**
   * Remove one secret; removing an absent account is a no-op.
   * @param account - the account name; never secret.
   * @throws KeychainError when the store fails.
   */
  delete(account: string): Promise<void>
}

/** Service names that need no quoting in any backend's command syntax. */
const SERVICE_PATTERN = /^[A-Za-z0-9._-]+$/

/**
 * Validate a keychain service name.
 * @param service - candidate service name.
 * @returns the same name.
 * @throws TypeError when the name carries characters a backend would have to quote.
 */
export function assertKeychainService(service: string): string {
  if (!SERVICE_PATTERN.test(service)) {
    throw new TypeError(`credentials-local: keychain service "${service}" must match ${String(SERVICE_PATTERN)}`)
  }
  return service
}

/** macOS exit code of `security` for "item not found". */
const MACOS_NOT_FOUND = 44

/**
 * Ask for `exitCode` or fail the operation. Shared by every backend so the
 * failure vocabulary stays identical.
 */
async function execute(
  run: KeychainCommandRunner,
  backend: string,
  operation: 'probe' | 'read' | 'write' | 'delete',
  command: KeychainCommand,
): Promise<KeychainCommandResult> {
  try {
    return await run(command)
  } catch (error) {
    // The start failure carries the OS reason (ENOENT, EACCES) in `cause`, which
    // the diagnostic leaves out on purpose: only the typed reason is reported.
    throw new KeychainError(backend, operation, 'unavailable', undefined, { cause: error })
  }
}

/** macOS Keychain through `security`; write commands travel on stdin of `security -i`. */
function macosBackend(run: KeychainCommandRunner, service: string): KeychainBackend {
  const name = 'macos-keychain'
  return {
    name,
    async probe() {
      try {
        return (await run({ file: 'security', args: ['list-keychains'] })).exitCode === 0
      } catch {
        // A missing `security` executable is the "not available" answer itself.
        return false
      }
    },
    async read(account) {
      const result = await execute(run, name, 'read', {
        file: 'security',
        args: ['find-generic-password', '-s', service, '-a', account, '-w'],
      })
      if (result.exitCode === MACOS_NOT_FOUND) return undefined
      if (result.exitCode !== 0) throw new KeychainError(name, 'read', 'command-failed', result.exitCode)
      // The secret is stored as lowercase hex so `-w` output is never the
      // tool's own hex rendering of unprintable data.
      const hex = result.stdout.trim()
      if (!/^(?:[0-9a-f]{2})*$/.test(hex)) throw new KeychainError(name, 'read', 'corrupt-entry', 0)
      return Buffer.from(hex, 'hex').toString('utf8')
    },
    async write(account, secret) {
      const hex = Buffer.from(secret, 'utf8').toString('hex')
      const result = await execute(run, name, 'write', {
        file: 'security',
        args: ['-i'],
        input: `add-generic-password -U -s ${service} -a "${account}" -w ${hex}\n`,
      })
      // Interactive mode reports a failed command on stderr and may still exit 0.
      if (result.exitCode !== 0 || result.stderr.trim() !== '') {
        throw new KeychainError(name, 'write', 'command-failed', result.exitCode)
      }
    },
    async delete(account) {
      const result = await execute(run, name, 'delete', {
        file: 'security',
        args: ['delete-generic-password', '-s', service, '-a', account],
      })
      if (result.exitCode !== 0 && result.exitCode !== MACOS_NOT_FOUND) {
        throw new KeychainError(name, 'delete', 'command-failed', result.exitCode)
      }
    },
  }
}

/** Linux Secret Service through `secret-tool`; the secret is the stdin of `store`. */
function linuxBackend(run: KeychainCommandRunner, service: string): KeychainBackend {
  const name = 'linux-secret-service'
  const attributes = (account: string): string[] => ['service', service, 'account', account]
  /** `lookup` and `clear` answer a missing item with exit 1 and no message; any message is a store failure. */
  const isMissing = (result: KeychainCommandResult): boolean => result.exitCode === 1 && result.stderr.trim() === ''
  return {
    name,
    async probe() {
      try {
        const result = await run({ file: 'secret-tool', args: ['lookup', ...attributes('__probe__')] })
        return result.exitCode === 0 || isMissing(result)
      } catch {
        // A missing `secret-tool` executable is the "not available" answer itself.
        return false
      }
    },
    async read(account) {
      const result = await execute(run, name, 'read', { file: 'secret-tool', args: ['lookup', ...attributes(account)] })
      if (result.exitCode === 0) return result.stdout.length === 0 ? undefined : result.stdout
      if (isMissing(result)) return undefined
      throw new KeychainError(name, 'read', 'command-failed', result.exitCode)
    },
    async write(account, secret) {
      const result = await execute(run, name, 'write', {
        file: 'secret-tool',
        args: ['store', `--label=${service} ${account}`, ...attributes(account)],
        input: secret,
      })
      if (result.exitCode !== 0) throw new KeychainError(name, 'write', 'command-failed', result.exitCode)
    },
    async delete(account) {
      const result = await execute(run, name, 'delete', { file: 'secret-tool', args: ['clear', ...attributes(account)] })
      if (result.exitCode !== 0 && !isMissing(result)) {
        throw new KeychainError(name, 'delete', 'command-failed', result.exitCode)
      }
    },
  }
}

/** Largest secret Windows Credential Manager stores in one generic credential (`CRED_MAX_CREDENTIAL_BLOB_SIZE`). */
const WINDOWS_MAX_BLOB_BYTES = 2560

/** Exit code the Windows script uses for "credential not found" (Win32 `ERROR_NOT_FOUND`, mapped like macOS). */
const WINDOWS_NOT_FOUND = 44

/**
 * PowerShell program for every Windows operation. Operation and target name
 * arrive in the environment; a secret arrives on stdin as base64 and leaves
 * on stdout as base64, so console code pages never touch the secret's bytes.
 */
const WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class OrsusCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public UInt32 Flags; public UInt32 Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public UInt32 CredentialBlobSize; public IntPtr CredentialBlob; public UInt32 Persist;
    public UInt32 AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredWrite(ref CREDENTIAL credential, UInt32 flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredRead(string target, UInt32 type, UInt32 flags, out IntPtr credential);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredDelete(string target, UInt32 type, UInt32 flags);
  [DllImport("advapi32.dll")]
  static extern void CredFree(IntPtr buffer);
  public static int Write(string target, byte[] data) {
    IntPtr blob = Marshal.AllocHGlobal(data.Length);
    try {
      Marshal.Copy(data, 0, blob, data.Length);
      CREDENTIAL credential = new CREDENTIAL();
      credential.Type = 1; credential.TargetName = target; credential.UserName = "orsus";
      credential.CredentialBlobSize = (UInt32)data.Length; credential.CredentialBlob = blob; credential.Persist = 2;
      return CredWrite(ref credential, 0) ? 0 : Marshal.GetLastWin32Error();
    } finally { Marshal.FreeHGlobal(blob); }
  }
  public static int Read(string target, out byte[] data) {
    data = null; IntPtr pointer;
    if (!CredRead(target, 1, 0, out pointer)) return Marshal.GetLastWin32Error();
    try {
      CREDENTIAL credential = (CREDENTIAL)Marshal.PtrToStructure(pointer, typeof(CREDENTIAL));
      data = new byte[credential.CredentialBlobSize];
      Marshal.Copy(credential.CredentialBlob, data, 0, data.Length);
      return 0;
    } finally { CredFree(pointer); }
  }
  public static int Delete(string target) { return CredDelete(target, 1, 0) ? 0 : Marshal.GetLastWin32Error(); }
}
'@
$operation = $env:ORSUS_KEYCHAIN_OPERATION
$target = $env:ORSUS_KEYCHAIN_TARGET
$code = 0
if ($operation -eq 'write') {
  $bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
  $code = [OrsusCred]::Write($target, $bytes)
} elseif ($operation -eq 'read') {
  $data = $null
  $code = [OrsusCred]::Read($target, [ref]$data)
  if ($code -eq 0) { [Console]::Out.Write([Convert]::ToBase64String($data)) }
} elseif ($operation -eq 'delete') {
  $code = [OrsusCred]::Delete($target)
}
if ($code -eq 1168) { exit ${WINDOWS_NOT_FOUND} }
if ($code -ne 0) { exit 1 }
exit 0
`

/** Windows Credential Manager through PowerShell; the script is fixed and carries no secret. */
function windowsBackend(run: KeychainCommandRunner, service: string): KeychainBackend {
  const name = 'windows-credential-manager'
  const encoded = Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64')
  const command = (operation: string, account: string, input?: string): KeychainCommand => ({
    file: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    env: { ORSUS_KEYCHAIN_OPERATION: operation, ORSUS_KEYCHAIN_TARGET: `${service}/${account}` },
    ...input === undefined ? {} : { input },
  })
  return {
    name,
    async probe() {
      try {
        return (await run(command('probe', '__probe__'))).exitCode === 0
      } catch {
        // A missing PowerShell executable is the "not available" answer itself.
        return false
      }
    },
    async read(account) {
      const result = await execute(run, name, 'read', command('read', account))
      if (result.exitCode === WINDOWS_NOT_FOUND) return undefined
      if (result.exitCode !== 0) throw new KeychainError(name, 'read', 'command-failed', result.exitCode)
      return Buffer.from(result.stdout.trim(), 'base64').toString('utf8')
    },
    async write(account, secret) {
      const bytes = Buffer.from(secret, 'utf8')
      if (bytes.length > WINDOWS_MAX_BLOB_BYTES) throw new KeychainError(name, 'write', 'too-large')
      const result = await execute(run, name, 'write', command('write', account, bytes.toString('base64')))
      if (result.exitCode !== 0) throw new KeychainError(name, 'write', 'command-failed', result.exitCode)
    },
    async delete(account) {
      const result = await execute(run, name, 'delete', command('delete', account))
      if (result.exitCode !== 0 && result.exitCode !== WINDOWS_NOT_FOUND) {
        throw new KeychainError(name, 'delete', 'command-failed', result.exitCode)
      }
    },
  }
}

/**
 * Pick the keychain backend for a platform.
 * @param platform - Node platform identifier.
 * @param run - the process boundary every command goes through.
 * @param service - keychain service name; validated with {@link assertKeychainService}.
 * @returns the backend, or `undefined` when the platform has no supported keychain.
 */
export function createKeychainBackend(
  platform: NodeJS.Platform,
  run: KeychainCommandRunner,
  service: string,
): KeychainBackend | undefined {
  assertKeychainService(service)
  if (platform === 'darwin') return macosBackend(run, service)
  if (platform === 'win32') return windowsBackend(run, service)
  if (platform === 'linux') return linuxBackend(run, service)
  return undefined
}
