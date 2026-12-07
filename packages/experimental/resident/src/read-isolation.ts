/**
 * Read isolation of resident Sessions: Harness secrets and state are unreadable
 * to a resident and its descendant Sessions.
 * @module @moonweaveai/cantilune-experimental-resident/src/read-isolation
 */

import { join } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-credentials'
import { defaultCantiluneHome, legacyDshHome, resolveDshHome } from '@moonweaveai/cantilune-home-paths'
import type { SandboxReadDenyRequest } from '@moonweaveai/cantilune-sandbox'
import type {} from '@moonweaveai/cantilune-sandbox-policy'
import type { Session } from '@moonweaveai/cantilune-session'
import { residentBindingForSession, type ResidentBindingService } from './binding.ts'

/** Harness-home entries a resident may read: installed runtimes, user skills, user instructions, and Space workspaces. */
const READABLE_HOME_ENTRIES = ['dsh-runtimes', 'skills', 'AGENTS.md', 'workspaces']

/**
 * Name what one resident Session must not read. The whole Harness home is
 * denied, including the default home when `DSH_HOME` moves it, because it holds
 * the credential store, Session logs, and organization state. The credential
 * provider names its files, which stay denied even inside a readable entry or
 * workspace, as do the temporary siblings of files the provider rewrites. The
 * Session's original workspace is readable when it lies strictly inside the
 * home.
 * @param ctx - Host context; `credentials` is read when mounted.
 * @param session - the resident or descendant Session.
 * @returns the uncanonicalized denial.
 */
export function residentReadDeny(ctx: Context, session: Session): SandboxReadDenyRequest {
  const homes = [...new Set([resolveDshHome(), defaultCantiluneHome(), legacyDshHome()])]
  return {
    roots: homes,
    files: [...ctx.get('credentials')?.secretPaths() ?? []],
    replaced: [...ctx.get('credentials')?.replacedSecretPaths() ?? []],
    allow: [
      ...homes.flatMap(home => READABLE_HOME_ENTRIES.map(entry => join(home, entry))),
      ...session.header.cwd === undefined ? [] : [session.header.cwd],
    ],
  }
}

/**
 * Install resident read isolation while a sandbox policy owner is mounted. A
 * Session whose resident ancestry cannot be read is restricted.
 * @param ctx - resident plugin context.
 * @param bindings - durable exact binding reader.
 * @returns a reader that is true while the restriction is installed.
 */
export function installResidentReadIsolation(ctx: Context, bindings: ResidentBindingService): () => boolean {
  let installed = false
  ctx.inject(['sandboxPolicy'], (scope: Context) => {
    scope.sandboxPolicy.restrictReads((session) => {
      const effectiveMode = scope.sandboxPolicy.overrideOf(session) ?? scope.sandboxPolicy.defaultMode
      if (effectiveMode === 'danger-full-access') return undefined
      let unrestricted = false
      try {
        unrestricted = residentBindingForSession(bindings, session, id => scope.get('sessions')?.get(id)) === undefined
      } catch (_unverifiableResidentAncestry) {
        // The Session stays restricted.
      }
      return unrestricted ? undefined : residentReadDeny(scope, session)
    })
    scope.effect(() => {
      installed = true
      return () => { installed = false }
    }, 'resident.readIsolation')
  })
  return () => installed
}
