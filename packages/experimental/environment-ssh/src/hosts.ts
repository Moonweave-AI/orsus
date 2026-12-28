/**
 * Which saved and configured SSH hosts are worth offering as a work device.
 * @module @moonweaveai/orsus-experimental-environment-ssh/hosts
 */

/** Hosts of code hosting services: they take SSH for Git only and give no shell. */
const CODE_HOSTS: ReadonlySet<string> = new Set([
  'github.com', 'ssh.github.com', 'gist.github.com', 'gitlab.com', 'altssh.gitlab.com', 'bitbucket.org',
  'altssh.bitbucket.org', 'ssh.dev.azure.com', 'vs-ssh.visualstudio.com', 'codeberg.org', 'gitee.com',
  'e.gitee.com', 'git.sr.ht', 'hf.co', 'huggingface.co', 'gitcode.com', 'codehub.devcloud.huaweicloud.com',
])

/**
 * Whether a destination is a code hosting service without a shell.
 * @param host - server name or address.
 * @returns whether it cannot be a work device.
 */
export function isCodeHost(host: string): boolean {
  return CODE_HOSTS.has(host.toLowerCase())
}

/**
 * Name one destination so that two entries for the same server, port, login and key are recognized.
 * @param target - server, port, login, jump host and key file.
 * @returns the comparison key.
 */
export function destinationOf(target: {
  readonly host: string
  readonly port: number
  readonly username: string
  readonly proxyJump?: string | undefined
  readonly identityFile?: string | undefined
}): string {
  return JSON.stringify([target.host.toLowerCase(), target.port, target.username, target.proxyJump ?? '', target.identityFile ?? ''])
}
