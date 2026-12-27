/**
 * Code review over connected code servers and local branches, provided as `ctx.codeReview`.
 * @module @moonweaveai/orsus-experimental-code-review
 */

import { realpathSync } from 'node:fs'
import { basename, sep } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-evidence'
import type {} from '@moonweaveai/orsus-experimental-integrations'
import type {} from '@moonweaveai/orsus-experimental-space-peer-auth'
import { ExecutionEnvelopeService } from '@moonweaveai/orsus-experimental-workspace-domain'
import type { SessionId } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-space'
import type {} from '@moonweaveai/orsus-storage-domain'
import type {} from '@moonweaveai/orsus-subprocess'
import type {} from '@moonweaveai/orsus-tools'
import type { WorkspaceId } from '@moonweaveai/orsus-workspace'
import z from '@moonweaveai/schemastery'
import { brandString } from '@moonweaveai/orsus-brand'
import { ReviewDrafts } from './drafts.ts'
import { sessionStarter } from './ask.ts'
import { CodeReviewController } from './controller.ts'
import { CodeReviewError } from './errors.ts'
import { forgeProvider } from './forge.ts'
import { gitRunner } from './git.ts'
import { localProvider, type LocalPorts } from './local.ts'
import { reviewLocalText } from './locales.ts'
import { createCodeReview } from './service.ts'
import { codeReviewDomain, reviewStore } from './store.ts'
import { registerReviewTools } from './tools.ts'
import type { CodeReviewService, ReviewActor } from './types.ts'

export * from './errors.ts'
export * from './locales.ts'
export type * from './types.ts'
export { CodeReviewController } from './controller.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Pull requests and local branches under review. */
    codeReview: CodeReviewService
  }
}

/** Plugin name. */
export const name = 'code-review'

/** Services the plugin needs; code servers, the controller, and Session starts attach when their services exist. */
export const inject = ['storageDomain', 'subprocess', 'spaceRegistry', 'workspaceRegistry', 'tools']

/** Settings. */
export interface Config {
  /** Seconds a source's list is reused for the same viewer. */
  cacheSeconds: number
  /** Rows of one page of the list. */
  pageSize: number
  /** Most rows read from one source. */
  listLimit: number
  /** Most lines of one file difference; a longer file is reported as too large. */
  maxDiffLines: number
  /** Most files of one review. */
  maxFiles: number
  /** Most recently changed repositories read for the team group on GitHub and GitLab. */
  teamRepositories: number
  /** Branch names tried as the base of local branches when the remote names none. */
  baseBranches: string[]
  /** Most local branches listed for one repository. */
  maxBranches: number
  /** Git executable. */
  gitCommand: string
  /** Deadline of one Git command in milliseconds. */
  gitTimeoutMs: number
  /** Most bytes of one Git output. */
  gitOutputBytes: number
  /** Longest comment or commit message. */
  maxBodyChars: number
  /** Most characters one tool read returns. */
  readChars: number
  /** Longest content shown for approval; longer changes are refused. */
  approvalChars: number
}

const count = (value: number) => z.number().step(1).min(1).default(value)

/** Validated settings with their defaults. */
export const Config: z<Partial<Config>, Config> = z.object({
  cacheSeconds: z.number().min(0).default(30),
  pageSize: count(30),
  listLimit: count(50),
  maxDiffLines: count(4_000),
  maxFiles: count(100),
  teamRepositories: count(10),
  baseBranches: z.array(z.string()).default(['main', 'master']),
  maxBranches: count(50),
  gitCommand: z.string().default('git'),
  gitTimeoutMs: count(30_000),
  gitOutputBytes: count(8_388_608),
  maxBodyChars: count(65_536),
  readChars: count(60_000),
  approvalChars: count(20_000),
})

const real = (path: string): string => {
  try {
    return realpathSync(path)
  } catch (_missing) {
    return path
  }
}

const MAX_SESSION_DEPTH = 16

function resolveSessionReviewActor(
  ctx: Context,
  agent: Parameters<Parameters<typeof registerReviewTools>[2]['actorOf']>[0],
): ReviewActor {
  const session = agent?.session
  const spaceRoot = (ctx as { get(key: string): unknown }).get('spaceRoot') as {
    spaceOfSession?: (id: string) => string | undefined
    starterOfSession?: (id: string) => string | undefined
  } | undefined
  const parentOf = (id: string): string | undefined => {
    const header = (id === String(session?.id) ? session?.header : ctx.get('sessions')?.get(id as never)?.header) as
      | { readonly parentSession?: unknown; readonly parentSessionId?: unknown }
      | undefined
    const parent = header?.parentSession ?? header?.parentSessionId
    return typeof parent === 'string' && parent.trim() !== '' ? parent.trim() : undefined
  }
  const inherited = (read: (id: string) => string | undefined): string | undefined => {
    let current = session === undefined ? undefined : String(session.id)
    const seen = new Set<string>()
    for (let depth = 0; current !== undefined && depth < MAX_SESSION_DEPTH && !seen.has(current); depth += 1) {
      seen.add(current)
      const found = read(current)
      if (found !== undefined && found !== '') return found
      current = parentOf(current)
    }
    return undefined
  }
  const boundSpace = inherited(id => spaceRoot?.spaceOfSession?.(id) ?? ctx.spaceRegistry.getSessionWorkSet(id)?.spaceId)
  const starter = inherited(id => spaceRoot?.starterOfSession?.(id) ?? ctx.spaceRegistry.getSessionWorkSet(id)?.authorizedBy ?? undefined)
  const { actor: base } = (ctx.get('executionEnvelope') ?? new ExecutionEnvelopeService(ctx)).resolve({
    agent,
    ...(boundSpace === undefined ? {} : { requestedSpaceId: boundSpace }),
  })
  let actor = base
  if (base.kind === 'human' && starter !== undefined && starter !== 'owner') {
    const member = ctx.spaceRegistry.listMembers(base.spaceId)
      .find(entry => entry.principalId === starter && entry.status === 'active' && entry.role !== 'guest')
    if (member === undefined) throw new CodeReviewError('CODE_REVIEW_UNKNOWN', reviewLocalText('error.starterNotActive'))
    actor = { kind: 'human', id: member.principalId, spaceId: base.spaceId }
  }
  return session === undefined ? actor : { ...actor, sessionId: String(session.id), directory: session.header.cwd ?? '' }
}

/**
 * The workspaces of a Space whose files an actor may read: a member needs the Space's permission for the linked project,
 * and a tool call reaches only the workspace its Session is in.
 * @param ctx - context with the Space and workspace registries.
 * @returns the port of the local provider.
 */
export function spaceRepositories(ctx: Context): LocalPorts['repositories'] {
  return (actor) => {
    if (ctx.spaceRegistry.getSpace(actor.spaceId) === undefined) return []
    const directory = actor.directory === undefined ? undefined : real(actor.directory)
    return ctx.spaceRegistry.listMounts(actor.spaceId).flatMap((mount) => {
      if (mount.status !== 'active') return []
      const workspace = ctx.workspaceRegistry.get(brandString<WorkspaceId>(mount.directoryWorkspaceId))
      if (workspace === undefined) return []
      const root = real(workspace.path)
      if (directory !== undefined && directory !== root && !directory.startsWith(`${root}${sep}`)) return []
      if (actor.kind === 'agent') {
        if (directory === undefined) return []
      } else {
        try {
          ctx.spaceRegistry.authorizeMount(mount.id, actor.id)
        } catch (_forbidden) {
          return []
        }
      }
      return [{ id: workspace.id, name: mount.label ?? basename(workspace.path), path: workspace.path }]
    })
  }
}

/**
 * Provide `ctx.codeReview` with local branches, the connected code servers, the model tools, and the Remote namespace.
 * @param ctx - Host context.
 * @param config - validated settings.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const domain = await ctx.storageDomain.open(codeReviewDomain)
  ctx.effect(() => () => domain.close(), 'code-review: store')
  const service = createCodeReview({
    cacheMs: config.cacheSeconds * 1000, pageSize: config.pageSize, listLimit: config.listLimit, maxBodyChars: config.maxBodyChars,
  }, Date.now)
  const repositories = spaceRepositories(ctx)
  const local = localProvider({
    repositories,
    members: actor => ctx.spaceRegistry.listMembers(actor.spaceId).filter(member => member.role !== 'guest').flatMap((member) => {
      const principal = ctx.spaceRegistry.getPrincipal(member.principalId)
      return principal === undefined ? [] : [{ id: member.principalId, name: principal.displayName }]
    }),
    git: gitRunner(ctx, { command: config.gitCommand, timeoutMs: config.gitTimeoutMs, maxBytes: config.gitOutputBytes }),
    store: reviewStore(domain),
    claims: session => ctx.get('evidence')?.listClaims({ session: brandString<SessionId>(session) }) ?? [],
    now: Date.now,
  }, {
    baseBranches: config.baseBranches, maxBranches: config.maxBranches, maxDiffLines: config.maxDiffLines, maxFiles: config.maxFiles,
  })
  ctx.effect(() => service.registerProvider(local.provider), 'code-review: local branches')
  ctx.provide('codeReview', service)

  ctx.inject(['integrations'], (scope) => {
    scope.effect(() => service.registerProvider(forgeProvider(scope.integrations, {
      maxDiffLines: config.maxDiffLines, maxFiles: config.maxFiles, teamRepositories: config.teamRepositories,
    })), 'code-review: code servers')
    scope.effect(() => scope.integrations.onEvent(() => {
      service.invalidate()
      return Promise.resolve()
    }), 'code-review: changes')
  })

  registerReviewTools(ctx, service, {
    actorOf: agent => resolveSessionReviewActor(ctx, agent),
    integrations: () => ctx.get('integrations'),
    readChars: config.readChars,
    approvalChars: config.approvalChars,
  })

  ctx.inject(['verifiedSpaceMember'], (scope) => {
    const drafts = new ReviewDrafts(scope, service, config.maxBodyChars)
    const start = sessionStarter(ctx, service, local, repositories, drafts)
    void new CodeReviewController(scope, {
      service,
      reviewDraft: (actor, request, signal) => drafts.read(actor, request, signal),
      // Read at each call: the Session controller may start after this plugin.
      get askAgent() { return ctx.get('sessionController') === undefined || ctx.get('agents') === undefined ? undefined : start },
    })
  })
}
