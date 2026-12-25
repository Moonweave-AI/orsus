/**
 * Internal platform-profile builders for the local sandbox provider.
 *
 * @module @moonweaveai/orsus-sandbox-local/profiles
 */

import { existsSync, statSync } from 'node:fs'
import { dirname, sep } from 'node:path'
import { grantArgs as landlockGrantArgs } from '@moonweaveai/node-addon-system/landlock-run'
import { grantedFolders, SandboxReadDenyUnenforceableError, writableRoots } from '@moonweaveai/orsus-sandbox'
import type { SandboxPolicy, SandboxReadDeny } from '@moonweaveai/orsus-sandbox'

/**
 * Build the bwrap profile arguments for one file-effect policy.
 * @param policy - file-effect policy to express as bwrap mounts.
 * @returns profile arguments before the trailing separator and command argv.
 */
export function bwrapProfileArgs(policy: SandboxPolicy): string[] {
  const args = ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-pid', '--proc', '/proc', '--die-with-parent']
  if (policy.network === 'deny') args.push('--unshare-net')
  if (policy.mode === 'workspace-write') {
    args.push('--tmpfs', '/tmp')
    args.push('--bind', policy.workspaceRoot, policy.workspaceRoot)
    for (const folder of grantedFolders(policy)) args.push('--bind-try', folder, folder)
  }
  if (policy.readDeny !== undefined) args.push(...bwrapReadDenyArgs(policy, policy.readDeny))
  return args
}

/**
 * Overlay denied paths. A mount cannot match a name pattern, so the directory of
 * a replaced file outside the denied roots is hidden whole.
 * Later mounts win, so these follow the workspace bind:
 * an empty read-only tmpfs hides each denied directory, allow entries are bound
 * back, and `/dev/null` hides each denied file. The per-user runtime directory
 * is hidden because its service-manager sockets can start unconfined processes.
 * Absent paths are skipped because bwrap cannot mount over them.
 */
function bwrapReadDenyArgs(policy: SandboxPolicy, deny: SandboxReadDeny): string[] {
  const args: string[] = []
  const roots = deny.roots.filter(root => existsSync(root))
  for (const root of roots) args.push('--tmpfs', root)
  const writable = writableRoots(policy)
  const hidden = siblingDirectories(policy, deny)
  for (const entry of deny.allow.filter(path => existsSync(path))) {
    const rw = writable.some(root => entry === root || entry.startsWith(root + sep))
    args.push(rw ? '--bind' : '--ro-bind', entry, entry)
  }
  for (const root of roots) args.push('--remount-ro', root)
  for (const directory of hidden) args.push('--tmpfs', directory, '--remount-ro', directory)
  for (const file of deny.files.filter(path => existsSync(path) && !hidden.includes(dirname(path)))) {
    if (statSync(file).isDirectory()) args.push('--tmpfs', file, '--remount-ro', file)
    else args.push('--ro-bind', '/dev/null', file)
  }
  /* v8 ignore next -- getuid is undefined only on Windows, where this bubblewrap profile is never built */
  const userRuntime = process.getuid === undefined ? undefined : `/run/user/${process.getuid()}`
  if (userRuntime !== undefined && existsSync(userRuntime)) args.push('--tmpfs', userRuntime)
  return args
}

/**
 * The directories bubblewrap hides to cover sibling temporaries of replaced
 * files. A file under a denied root needs none.
 * @throws SandboxReadDenyUnenforceableError when hiding one would hide a path the Session uses, or it does not exist yet.
 */
function siblingDirectories(policy: SandboxPolicy, deny: SandboxReadDeny): string[] {
  const within = (path: string, root: string): boolean => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)
  const used = [policy.workspaceRoot, ...deny.allow]
  const directories = (deny.replaced ?? []).filter(file => !deny.roots.some(root => within(file, root)
    && !deny.allow.some(entry => within(file, entry)))).map(file => dirname(file))
  for (const directory of directories) {
    if (!existsSync(directory) || used.some(path => within(path, directory))) {
      throw new SandboxReadDenyUnenforceableError(`bubblewrap, for the temporary siblings of a secret file in ${directory},`)
    }
  }
  return [...new Set(directories)]
}

/** Sysctl names common toolchains read; process-table and process-argument reads are not among them. */
const SYSCTL_READ_PREFIXES = ['hw.', 'machdep.', 'vm.', 'sysctl.', 'security.']
const SYSCTL_READ_NAMES = [
  'kern.argmax', 'kern.boottime', 'kern.hostname', 'kern.iossupportversion', 'kern.maxfilesperproc',
  'kern.ngroups', 'kern.osproductversion', 'kern.osrelease', 'kern.ostype', 'kern.osvariant_status',
  'kern.osversion', 'kern.secure_kernel', 'kern.usrstack64', 'kern.version',
]

/**
 * Seatbelt rules for a read denial; they follow the write grants because the
 * last matching rule wins. Ancestors of denied paths cannot be renamed, which
 * would move the paths out from under these rules. Other processes cannot be
 * inspected: `KERN_PROCARGS2` stays readable unless both `process-info*` and
 * `sysctl*` are denied. LaunchServices, Apple events, and launchd job creation
 * are denied because they start processes outside this profile.
 */
function seatbeltReadDenyForms(deny: SandboxReadDeny, writable: readonly string[]): string[] {
  const filter = (kind: 'literal' | 'subpath', paths: readonly string[]): string =>
    paths.map(path => `(${kind} ${sbplString(path)})`).join(' ')
  const forms: string[] = []
  if (deny.roots.length > 0) {
    forms.push(`(deny file-read* ${filter('subpath', deny.roots)})`, `(deny file-write* ${filter('subpath', deny.roots)})`)
    // Path lookup into a re-opened subtree needs metadata of the directories above it.
    const lookups = deny.allow.flatMap(entry => parents(entry))
      .filter(path => deny.roots.some(root => path === root || path.startsWith(root + sep)))
    if (lookups.length > 0) forms.push(`(allow file-read-metadata ${filter('literal', [...new Set(lookups)])})`)
  }
  if (deny.allow.length > 0) {
    forms.push(`(allow file-read* ${filter('subpath', deny.allow)})`)
    const rw = deny.allow.filter(entry => writable.some(root => entry === root || entry.startsWith(root + sep)))
    if (rw.length > 0) forms.push(`(allow file-write* ${filter('subpath', rw)})`)
  }
  if (deny.files.length > 0) {
    forms.push(`(deny file-read* ${filter('subpath', deny.files)})`, `(deny file-write* ${filter('subpath', deny.files)})`)
  }
  const replaced = deny.replaced ?? []
  if (replaced.length > 0) {
    const siblings = replaced.map(path => `(regex ${sbplRegex(`^${escapeRegex(path)}[.]`)})`).join(' ')
    forms.push(`(deny file-read* ${siblings})`, `(deny file-write* ${siblings})`)
  }
  const pinned = [...new Set([...deny.roots, ...deny.files].flatMap(path => [path, ...parents(path)]))]
  if (pinned.length > 0) forms.push(`(deny file-write-unlink ${filter('literal', pinned)})`)
  forms.push(
    '(deny lsopen)',
    '(deny appleevent-send)',
    '(deny job-creation)',
    '(deny process-info*)',
    '(allow process-info* (target same-sandbox))',
    '(deny sysctl*)',
    `(allow sysctl-read ${SYSCTL_READ_PREFIXES.map(name => `(sysctl-name-prefix "${name}")`).join(' ')} `
    + `(sysctl-name ${SYSCTL_READ_NAMES.map(name => `"${name}"`).join(' ')}))`,
  )
  return forms
}

function escapeRegex(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
}

/** Quote one pattern as an SBPL raw regex literal; a `"` would end the literal, so it matches any character. */
function sbplRegex(pattern: string): string {
  return `#"${pattern.replaceAll('"', '.')}"`
}

/** Every proper ancestor of an absolute path. */
function parents(path: string): string[] {
  const result: string[] = []
  let current = path
  while (dirname(current) !== current) {
    current = dirname(current)
    result.push(current)
  }
  return result
}

/**
 * Build the Landlock launcher grants for one file-effect policy.
 * @param policy - file-effect policy to express as Landlock allow-list grants.
 * @returns launcher grant arguments before the trailing separator and command argv.
 */
export function landlockProfileArgs(policy: SandboxPolicy): string[] {
  const readWrite = ['/dev/null']
  if (policy.mode === 'workspace-write') {
    readWrite.push('/tmp', policy.workspaceRoot, ...grantedFolders(policy))
  }
  return landlockGrantArgs({ readOnly: ['/'], readWrite })
}

/** Quote one path as an SBPL string literal. */
function sbplString(path: string): string {
  return `"${path.replaceAll('\\', String.raw`\\`).replaceAll('"', String.raw`\"`)}"`
}

/**
 * Build the sandbox-exec arguments and SBPL profile for one policy. The
 * writable roots come from the shared {@link writableRoots} helper (canonical,
 * deduplicated) so the Seatbelt grant and the in-process fs fence
 * (`@moonweaveai/orsus-fs-sandbox`) can never drift apart.
 * @param policy - file-effect policy to express as an SBPL profile.
 * @returns sandbox-exec arguments before the trailing separator and command argv.
 */
export function seatbeltProfileArgs(policy: SandboxPolicy): string[] {
  const forms = ['(version 1)', '(allow default)', '(deny file-write*)', `(allow file-write* (literal ${sbplString('/dev/null')}))`]
  if (policy.network === 'deny') forms.push('(deny network*)')
  const roots = writableRoots(policy)
  if (roots.length > 0) {
    forms.push(`(allow file-write* ${roots.map(root => `(subpath ${sbplString(root)})`).join(' ')})`)
  }
  if (policy.readDeny !== undefined) forms.push(...seatbeltReadDenyForms(policy.readDeny, roots))
  return ['-p', forms.join(' ')]
}
