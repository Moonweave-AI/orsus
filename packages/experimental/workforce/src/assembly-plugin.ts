/**
 * The assembly child plugin of workforce: provides `ctx.roleTemplates` and registers the role assembler.
 * @module @moonweaveai/dsh-experimental-workforce/assembly-plugin
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/dsh-experimental-budget'
import type {} from '@moonweaveai/dsh-space'
import { organizationSpace } from '@moonweaveai/dsh-experimental-space-peer-auth'
import { RoleAssembler } from './assembly.ts'
import { ReassemblyUnavailable } from './assembly-errors.ts'
import { AssemblyRefused } from './errors.ts'
import type {} from './offboarding.ts'
import { openChecked } from './assembly-open.ts'
import { RoleTemplateRegistry } from './assembly-registry.ts'
import { roleTemplateDomainSpec } from './assembly-schema.ts'
import { KNOWLEDGE_ASSISTANT_V1, SEED_ROLE_TEMPLATES } from './assembly-templates.ts'
import type { PersonaPageWriter } from './assembly-types.ts'
import { RequisitionId } from './types.ts'

/** Settings of resident assembly. The assembler is not registered while the block is absent. */
export interface AssemblyConfig {
  /** Space that receives persona pages. */
  spaceId: string
  /** Page under which persona pages are created; absent, they are created at the top of the Space. */
  parentPageId?: string | undefined
  /** A resident's monthly budget cap is its daily cap times this many days. */
  monthlyDays: number
  /** A resident's breaker threshold is its daily cap times this fraction, from 0.01 to 1. */
  breakerDailyFraction: number
  /** Inbox items read per page when looking for an earlier provisioning approval item. */
  inboxScanPageSize: number
  /** Maximum total stored template versions, including seeds and historical versions. */
  maxStoredTemplateVersions: number
  /** Resume assembly automatically when the owner decides a provisioning approval item. */
  resumeOnDecision: boolean
}

/** Assembly config as written in cordis.yml. `spaceId` is required. */
export type AssemblyConfigInput = Partial<AssemblyConfig> & Pick<AssemblyConfig, 'spaceId'>

/** Loader config validator of the assembly block. */
export const AssemblyConfig: z<AssemblyConfigInput, AssemblyConfig> = z.object({
  spaceId: z.string().min(1).required(),
  parentPageId: z.union([z.string().min(1), z.const(undefined)]),
  monthlyDays: z.number().step(1).min(1).default(30),
  breakerDailyFraction: z.number().min(0.01).max(1).default(0.5),
  inboxScanPageSize: z.number().step(1).min(1).max(500).default(100),
  maxStoredTemplateVersions: z.number().step(1).min(8).default(1024),
  resumeOnDecision: z.boolean().default(true),
})

/** Cordis plugin name of the assembly child. */
export const assemblyName = 'workforce-assembly'

/** Services the assembly child needs, beyond the ones workforce itself injects. */
export const assemblyInject = ['workforce', 'storageDomain', 'humanInbox', 'org', 'residents', 'budget', 'spaceRegistry']

/** Same-process dependencies of the assembly child. */
export interface AssemblyPluginOptions {
  /** Human who approves provisioning; the workforce `ownerPrincipal`. */
  readonly ownerPrincipal: string
}

/** Pattern of the `basis.trigger` text of a provisioning approval item; group 1 is the requisition id. */
const APPROVAL_TRIGGER = /^workforce:assembly-approval:([^:]+):\d+(?::retry:\d+)?$/

/**
 * Build the assembly child plugin.
 * @param options - owner principal.
 * @returns a Cordis plugin object for `ctx.plugin`.
 */
export function createAssemblyPlugin(options: AssemblyPluginOptions): {
  readonly name: typeof assemblyName
  readonly inject: typeof assemblyInject
  readonly Config: typeof AssemblyConfig
  apply(ctx: Context, config: AssemblyConfig): Promise<void>
} {
  return {
    name: assemblyName,
    inject: assemblyInject,
    Config: AssemblyConfig,
    apply: (ctx, config) => startAssembly(ctx, config, options),
  }
}

async function startAssembly(ctx: Context, config: AssemblyConfig, options: AssemblyPluginOptions): Promise<void> {
  const domain = await openChecked(ctx, roleTemplateDomainSpec)
  const registry = new RoleTemplateRegistry(domain, config.maxStoredTemplateVersions)
  try {
    await registry.seed(SEED_ROLE_TEMPLATES, [KNOWLEDGE_ASSISTANT_V1])
  } catch (error) {
    await domain.close()
    throw error
  }
  const spaces = ctx.spaceRegistry
  const personas: PersonaPageWriter = {
    create: async (request) => {
      const spaceId = organizationSpace(ctx, config.spaceId)
      const created = await spaces.createPage({
        requestId: request.requestId,
        actorId: options.ownerPrincipal,
        spaceId,
        title: request.title,
        kind: 'content',
        bodyKind: 'prose',
        mediaType: 'text/markdown',
        text: request.text,
        ...config.parentPageId === undefined ? {} : { parentId: config.parentPageId },
      })
      return { spaceId, pageId: created.page.id }
    },
  }
  const assembler = new RoleAssembler({
    limits: {
      get ownerPrincipal() { return options.ownerPrincipal },
      monthlyDays: config.monthlyDays,
      breakerDailyFraction: config.breakerDailyFraction,
      inboxScanPageSize: config.inboxScanPageSize,
    },
    domain,
    templates: registry,
    residents: ctx.residents,
    org: ctx.org,
    budget: ctx.budget,
    inbox: ctx.humanInbox,
    personas,
    credentialGrants: () => ctx.get('workforceCredentialGrants'),
    restore: (record, approval) => {
      const provider = ctx.get('workforceOffboarding')
      if (provider === undefined) return Promise.reject(new ReassemblyUnavailable())
      return provider.reassemble(record, approval)
    },
  })
  const resumes = new Set<Promise<void>>()
  const resume = (itemTrigger: string | undefined): void => {
    const id = itemTrigger === undefined ? undefined : APPROVAL_TRIGGER.exec(itemTrigger)?.[1]
    if (id === undefined) return
    const run = ctx.workforce.assemble(RequisitionId(id)).then(
      () => undefined,
      (error: unknown) => {
        if (error instanceof AssemblyRefused) return
        ctx.logger.warn(`workforce: resuming assembly of requisition '${id}' failed: ${String(error)}`)
      },
    ).finally(() => { resumes.delete(run) })
    resumes.add(run)
  }
  ctx.effect(function* () {
    yield async () => {
      await Promise.all(resumes)
      await domain.close()
    }
    yield ctx.provide('roleTemplates', registry)
    yield ctx.workforce.registerAssembler(assembler)
    if (config.resumeOnDecision) {
      yield ctx.humanInbox.onChange((change) => {
        if (change.type === 'decided') resume(change.item.basis.trigger)
      })
    }
  }, 'workforce.assembly')
}
