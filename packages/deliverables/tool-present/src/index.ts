/** Scoped tool that declares filesystem deliveries in their owning Session. */
import type {} from '@moonweaveai/cantilune-working-directory'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { FsError } from '@moonweaveai/cantilune-fs'
import { defineTool, type ToolExecution } from '@moonweaveai/cantilune-tools'
import type {} from '@moonweaveai/cantilune-agent'
import type {} from '@moonweaveai/cantilune-session-projection'
import type { Session } from '@moonweaveai/cantilune-session'
import type { PresentedClaim, PresentedFile } from './types.ts'

/** Stable Loader identity. */
export const name = 'tool-present'

/** Per-call delivery limit. */
export interface Config {
  /** Maximum number of files in one call. */
  maxFiles: number
  /** Maximum number of ledger claims shown with one call. */
  maxClaims: number
}

/** Validated delivery limit. */
export const Config: z<Config> = z.object({
  maxFiles: z.number().default(8),
  maxClaims: z.number().default(20),
})

/** Services used by the scoped delivery tool. */
export const inject = ['tools', 'fs', 'sessionProjections', 'workingDirectory']

function locatorSuffix(source: { page?: number; section?: string; figure?: string }): string {
  const parts = [
    ...source.page === undefined ? [] : [`page ${source.page}`],
    ...source.section === undefined ? [] : [`section ${source.section}`],
    ...source.figure === undefined ? [] : [`figure ${source.figure}`],
  ]
  return parts.length === 0 ? '' : ` (${parts.join(', ')})`
}

/**
 * Register present with durable file references in its tool result.
 * @param ctx - agent-scoped services.
 * @param config - maximum files per call.
 */
export function apply(ctx: Context, config: Config): void {
  if (!Number.isSafeInteger(config.maxFiles) || config.maxFiles < 1) {
    throw new Error('present requires a positive integer maxFiles')
  }
  if (!Number.isSafeInteger(config.maxClaims) || config.maxClaims < 1) {
    throw new Error('present requires a positive integer maxClaims')
  }
  const pending = new WeakMap<ToolExecution, { session: Session; turn: number; files: PresentedFile[] }>()
  const presentTool = defineTool({
    name: 'present',
    description: 'Declare existing files as final deliverables for the user. '
      + 'Use it when the user needs a separate file, especially Office documents, spreadsheets, and slide decks; '
      + 'prefer your final response when that suffices. The user opens the current files; their contents are not copied.',
    parameters: {
      files: {
        type: 'array', required: true,
        // 4 is the recommended per-call count; `maxFiles` is the enforced ceiling above it.
        description: 'Usually the 1-2 most important deliverables; at most 4 per call.',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            path: { type: 'string', required: true, description: 'Path of an existing regular file. Relative paths use the Session working directory.' },
            description: { type: 'string', description: 'Brief description for the user.' },
          },
        },
      },
      claims: {
        type: 'array',
        description: `Ids of evidence-ledger claims the files report, at most ${config.maxClaims}. Their text, status, and sources with locators are shown with the delivery.`,
        items: { type: 'string' },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          turn: { type: 'integer', required: true },
          claims: {
            type: 'array',
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                text: { type: 'string', required: true },
                status: { type: 'string', required: true },
                sources: {
                  type: 'array', required: true,
                  items: {
                    type: 'object', additionalProperties: false,
                    properties: {
                      kind: { type: 'string', required: true },
                      locator: { type: 'string', required: true },
                      relation: { type: 'string', required: true },
                      page: { type: 'integer' },
                      section: { type: 'string' },
                      figure: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
          files: {
            type: 'array', required: true,
            items: {
              type: 'object', additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                description: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: [
          ...value.files.map(file => `Presented ${file.path}`),
          ...(value.claims ?? []).flatMap(claim => [
            `Claim ${claim.id} [${claim.status}]: ${claim.text}`,
            ...claim.sources.map(source => `  ${source.relation} ${source.kind} ${source.locator}${locatorSuffix(source)}`),
          ]),
        ].join('\n'),
      }],
    },
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error('present requires an agent Session')
      const boundary = ctx.sessionProjections.stateOf(exec.agent.session, 'turnBoundary')
      if (boundary === undefined || boundary.openTurnStartSeq === null) throw new Error('present requires an open turn')
      const claimIds = args.claims ?? []
      if (claimIds.length > config.maxClaims) throw new Error(`present accepts at most ${config.maxClaims} claims`)
      const reports = claimIds.length === 0 ? undefined : ctx.get('claimReports')
      if (claimIds.length > 0 && reports === undefined) throw new Error('present cannot show claims because the evidence ledger is not mounted')
      if (args.files.length === 0 || args.files.length > config.maxFiles) throw new Error(`present accepts 1 to ${config.maxFiles} files`)
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      const options = { cwd, signal: exec.signal }
      const files: PresentedFile[] = []
      for (const file of args.files) {
        if (file.path.trim().length === 0) throw new Error('present requires a non-empty file path')
        const entry = await ctx.fs.lstat(file.path, { cwd }, exec.signal)
        if (entry !== undefined && entry.type !== 'file') throw new Error(`Cannot present ${file.path}: not a regular file`)
        const target = await ctx.fs.resolve(file.path, options)
        const info = await ctx.fs.stat(target, exec.signal)
        if (info === undefined) throw new FsError(`Cannot present ${file.path}: file not found. Check the path, create the file if needed, and retry.`, 'FS_NOT_FOUND')
        if (info.type !== 'file') throw new Error(`Cannot present ${file.path}: not a regular file`)
        files.push({ ...file, path: ctx.fs.processPath(target) })
      }
      exec.signal.throwIfAborted()
      pending.set(exec, { session: exec.agent.session, turn: boundary.lastTurn, files })
      const claims: PresentedClaim[] = reports === undefined ? [] : [...reports.describe(claimIds)]
      return { turn: boundary.lastTurn, files, ...claims.length === 0 ? {} : { claims } }
    },
  })
  ctx.tools.register(presentTool)
  ctx.tools.attestEffect(presentTool, { plugin: '@moonweaveai/cantilune-tool-present', effect: 'read', intrinsic: true })
  ctx.on('tools/result', (exec, result) => {
    const delivery = pending.get(exec)
    pending.delete(exec)
    if (delivery === undefined || result.isError) return
    const { session, turn, files } = delivery
    session.append('deliverables/presented', {
      turn, callId: exec.callId, files,
    })
  })
}
