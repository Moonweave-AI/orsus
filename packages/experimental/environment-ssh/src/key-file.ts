/**
 * The private key file a person names: how their text becomes a path, and why OpenSSH could not use it.
 * @module @moonweaveai/orsus-experimental-environment-ssh/key-file
 */

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Why a key file cannot be used, as far as the file itself shows. */
export type SshKeyFault = 'missing' | 'unreadable' | 'public' | 'ppk' | 'not-a-key'

/**
 * Turn typed or pasted text into a key path: Windows "Copy as path" adds quotes, and `~` means the home
 * directory with either separator.
 * @param text - what the person entered.
 * @param home - home directory `~` stands for; defaults to the current account's.
 * @returns the path handed to OpenSSH.
 */
export function keyPathOf(text: string, home: string = homedir()): string {
  const bare = text.trim().replace(/^(["'])(.*)\1$/u, '$2').trim()
  return /^~(?=[\\/]|$)/u.test(bare) ? join(home, bare.slice(2)) : bare
}

/**
 * Inspect a key file after OpenSSH failed with it.
 * @param path - key path handed to OpenSSH.
 * @returns the fault the file shows, or `undefined` when it looks like a private key.
 */
export async function keyFaultOf(path: string): Promise<SshKeyFault | undefined> {
  let content: string
  try {
    content = await readFile(path, 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable'
  }
  if (content.startsWith('PuTTY-User-Key-File')) return 'ppk'
  if (/^(?:ssh-|ecdsa-|sk-)\S+ /u.test(content) || content.startsWith('---- BEGIN SSH2 PUBLIC KEY')) return 'public'
  return /^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/mu.test(content) ? undefined : 'not-a-key'
}
