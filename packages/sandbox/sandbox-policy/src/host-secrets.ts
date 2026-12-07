/**
 * The Host paths that hold Harness secrets and state, for Sessions without a
 * stricter read restriction.
 * @module @moonweaveai/cantilune-sandbox-policy/src/host-secrets
 */

import { join, resolve } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-credentials'
import { defaultCantiluneHome, legacyDshHome, resolveDshHome } from '@moonweaveai/cantilune-home-paths'
import type { SandboxReadDenyRequest } from '@moonweaveai/cantilune-sandbox'
import type { Session } from '@moonweaveai/cantilune-session'

/**
 * Harness-home entries any Session may read: installed runtimes, user skills,
 * user instructions, the attachment store with its normalized copies whose
 * paths model requests name, and user workspaces.
 */
const READABLE_HOME_ENTRIES = ['dsh-runtimes', 'skills', 'AGENTS.md', 'attachments', join('cache', 'attachments'), 'workspaces']

/**
 * Name the Harness secrets and state one ordinary Session is protected from:
 * the Harness homes (`DSH_HOME` and the default home) and the files the
 * credential provider names or rewrites. The `.env` in the Host's working
 * directory is left readable, because it is usually the project's own file; one
 * inside a home stays covered by that home. The Session's original workspace
 * stays readable when it lies strictly inside a home.
 * @param ctx - Host context; `credentials` is read when mounted.
 * @param session - the calling Session.
 * @returns the uncanonicalized denial.
 */
export function hostSecretReadDeny(ctx: Context, session: Session): SandboxReadDenyRequest {
  const homes = [...new Set([resolveDshHome(), defaultCantiluneHome(), legacyDshHome()])]
  const credentials = ctx.get('credentials')
  const workingDirectoryEnv = resolve('.env')
  return {
    roots: homes,
    files: (credentials?.secretPaths() ?? []).filter(path => path !== workingDirectoryEnv),
    replaced: [...credentials?.replacedSecretPaths() ?? []],
    allow: [
      ...homes.flatMap(home => READABLE_HOME_ENTRIES.map(entry => join(home, entry))),
      ...session.header.cwd === undefined ? [] : [session.header.cwd],
    ],
  }
}
