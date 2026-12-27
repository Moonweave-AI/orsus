/**
 * First contact with a server: read the key it presents, and record it once the person accepts its
 * fingerprint. OpenSSH does both itself, so the key is stored in the known_hosts file it already reads.
 * A changed key is refused by OpenSSH here as on every other connection.
 * @module @moonweaveai/orsus-ssh/host-key
 */

import { createAskpassSession, type SshHostKeyQuestion } from './askpass.ts'
import { execSshCommand, type SshCommandExecutor } from './probe.ts'
import { buildSshArgs, sshBinaryForPlatform, type SshConnectionOptions } from './transport.ts'

const DEFAULT_HOST_KEY_TIMEOUT_MS = 15_000

// OpenSSH keeps the first value of an option, so these go before the ordinary ones. No sign-in is tried.
const FIRST_CONTACT_ONLY = [
  '-o', 'StrictHostKeyChecking=ask',
  '-o', 'PubkeyAuthentication=no',
  '-o', 'PasswordAuthentication=no',
  '-o', 'KbdInteractiveAuthentication=no',
  '-o', 'GSSAPIAuthentication=no',
]

/**
 * Connect only as far as the server's key.
 * @param connection - destination; a deployment-owned `knownHostsFile` is never added to.
 * @param approved - fingerprint the person accepted, which is stored when the server presents it.
 * @param signal - cancels the attempt.
 * @param executor - optional SSH command runner override.
 * @returns the key OpenSSH asked about, or `undefined` when it asked nothing: the key is already known, was
 * refused as changed, or the server was not reached.
 */
export async function readHostKey(
  connection: SshConnectionOptions,
  approved?: string,
  signal?: AbortSignal,
  executor: SshCommandExecutor = execSshCommand,
): Promise<SshHostKeyQuestion | undefined> {
  if (connection.knownHostsFile !== undefined) return undefined
  const platform = connection.platform ?? process.platform
  const askpass = await createAskpassSession(() => Promise.resolve(undefined), {
    platform,
    connection,
    ...(approved === undefined ? {} : { approvedHostKey: approved }),
  })
  try {
    const args = buildSshArgs({ ...connection, platform, useAskpass: true, remoteCommand: 'exit 0' })
    await executor(sshBinaryForPlatform(platform, connection.sshBinary), [...askpass.args, ...FIRST_CONTACT_ONLY, ...args], {
      timeoutMs: DEFAULT_HOST_KEY_TIMEOUT_MS, signal, ...askpass.processOptions(),
    })
    return askpass.hostKeyQuestion()
  } finally {
    await askpass.close().catch(() => {
      // The answer stands although the temporary askpass files could not be deleted.
    })
  }
}
