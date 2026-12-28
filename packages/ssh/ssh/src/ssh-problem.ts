/**
 * Names the cause of a failed OpenSSH run from the client's error output.
 * @module @moonweaveai/orsus-ssh/ssh-problem
 */

/** Why an SSH connection failed, as far as the OpenSSH client says. */
export type SshProblem =
  | 'unknown-host-key' | 'changed-host-key' | 'auth' | 'key-file' | 'unknown-host' | 'refused' | 'timeout' | 'no-route'
  | 'no-client' | 'old-node' | 'vpn-down' | 'fake-dns' | 'slow' | 'other'

const SSH_PROBLEMS: readonly (readonly [SshProblem, RegExp])[] = [
  // Node older than 22.14 rejects the flag the helper is started with.
  ['old-node', /bad option: --disable-sigusr1|--disable-sigusr1 is not allowed/iu],
  // The changed-key warning also ends with "Host key verification failed", so it is tested first.
  ['changed-host-key', /REMOTE HOST IDENTIFICATION HAS CHANGED/iu],
  ['unknown-host-key', /Host key verification failed|host key is known/iu],
  ['no-client', /spawn (?:[^\r\n]*[\\/])?ssh(?:\.exe)? ENOENT/iu],
  ['unknown-host', /Could not resolve hostname|Name or service not known/iu],
  ['key-file', /UNPROTECTED PRIVATE KEY|Load key .*(invalid format|No such file)|Identity file .* not accessible/iu],
  ['auth', /Permission denied|Too many authentication failures|incorrect passphrase/iu],
  ['refused', /Connection refused/iu],
  ['timeout', /timed out/iu],
  ['no-route', /No route to host|Network is unreachable|Connection (reset|closed) by/iu],
]

/**
 * Name the cause of a failed OpenSSH run from its error output.
 * @param detail - standard error or spawn error text.
 * @returns the first matching cause, `'other'` when none matches.
 */
export function classifySshFailure(detail: string): SshProblem {
  return SSH_PROBLEMS.find(([, pattern]) => pattern.test(detail))?.[0] ?? 'other'
}
