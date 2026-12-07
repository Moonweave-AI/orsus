/**
 * The `skill` kind: skills a workspace writes for its agents, stored in the people domain, with the lab's skill
 * actions. A skill that is on, not a draft, and not in the trash is also registered with the skill registry
 * (`ctx.skills`, optional) so an agent can load it by name; its assignment to agents is recorded on the row.
 * @module @moonweaveai/orsus-experimental-workspace-people/skills
 */

import { readFileSync } from 'node:fs'
import type {} from '@moonweaveai/orsus-skill'
import { ResidentId, SKILL_PLUGIN_ID, resolvePluginPermissions, type PluginPermission } from '@moonweaveai/orsus-experimental-resident'
import { AGENT_APPROVAL_SECTION, agentApprovalTrigger } from '@moonweaveai/orsus-experimental-resident-profile-controller'
import {
  EntityId, type EntityPatch, type EntitySummary, type SemanticField, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { scopedKey, scopedTable, scopedTxTable, unscopeKey } from '@moonweaveai/orsus-storage-domain'
import type { SkillRecord } from './schema.ts'
import {
  EXTENSION_DOMAIN_CATEGORIES, classifyExtensionCategory, deriveExtensionTags, humanizePackageName,
  normalizeExtensionCategory, type ExtensionDomainCategory,
} from './plugins.ts'
import {
  PERSON_KIND, SKILL_KIND, bump, entityHref, humanTitle, invalid, pageOf, putPatch, resolveFromEntities, revOf,
  withInFlightPerson, type PeopleDomain, type PeopleEnv,
} from './support.ts'

/** The registry provider label and source of workspace skills. */
const PROVIDER = 'workspace-people'

/** Maximum accepted skill body length in characters (64 KiB, matching `agent-instructions`). */
export const SKILL_BODY_MAX = 65_536

/** Durable KV record cap enforced by `schema.ts`; longer bodies are persisted to disk and served from metadata cache. */
export const KV_SKILL_BODY_MAX = 20_000

/** Runtime metadata tracked per skill beyond the frozen KV schema (category, tags, full body, attestation). */
export interface SkillRuntimeMeta {
  readonly category?: ExtensionDomainCategory | undefined
  readonly tags?: readonly string[] | undefined
  readonly fullBody?: string | undefined
  readonly digest?: string | undefined
  readonly source?: string | undefined
  readonly version?: string | undefined
  readonly filePath?: string | undefined
}

/** Shared handle managing skill registry synchronization and supplementary metadata across `skills` and `extension-normalizer`. */
export interface SkillRegistrarHandle {
  /** Re-sync one stored skill into `ctx.skills`. */
  sync(spaceId: string, id: string): void
  /** Store supplementary metadata (category, tags, full body, digest, source, version, file path) for one skill. */
  setMeta(spaceId: string, id: string, meta: SkillRuntimeMeta): void
  /** Read supplementary metadata stored for one skill. */
  getMeta(spaceId: string, id: string): SkillRuntimeMeta | undefined
  /** Build a full `WorkspaceEntity` for one stored skill row with category, tags, and unclipped body. */
  entityOf(spaceId: string, id: string, row: SkillRecord): WorkspaceEntity
  /** Unregister every runtime skill contribution owned by this handle. */
  dispose(): void
}

const bilingualField: SemanticField<[string, string]> = {
  meta: {
    type: 'tuple<string, string>',
    required: true,
    description: 'Bilingual [zh, en] text pair.',
  },
  parse(raw, fieldName) {
    if (!Array.isArray(raw) || raw.length !== 2 || typeof raw[0] !== 'string' || typeof raw[1] !== 'string') {
      return { ok: false, message: `Field '${fieldName}' must be a [zh, en] string pair.` }
    }
    if (raw[0].length > 200 || raw[1].length > 200) {
      return { ok: false, message: `Field '${fieldName}' entries must be at most 200 characters.` }
    }
    return { ok: true, value: [raw[0], raw[1]] }
  },
}

const skillNameField: SemanticField<string | [string, string]> = {
  meta: {
    type: 'string | tuple<string, string>',
    required: true,
    aliases: ['title'],
    description: 'Skill name string or [zh, en] bilingual tuple.',
  },
  parse(raw, fieldName) {
    if (typeof raw === 'string') {
      const trimmed = raw.trim()
      if (trimmed.length < 1 || trimmed.length > 200) {
        return { ok: false, message: `Field '${fieldName}' must be 1 to 200 characters.` }
      }
      return { ok: true, value: trimmed }
    }
    return bilingualField.parse(raw, fieldName)
  },
}

/** The kebab-case id and registry name of a skill name. */
export const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x'

const bi = (value: string | readonly [string, string]): [string, string] => typeof value === 'string' ? [value, value] : [value[0], value[1]]

function readFullSkillBodyFromDisk(filePath: string | undefined): string | undefined {
  if (filePath === undefined || filePath === '') return undefined
  try {
    const raw = readFileSync(filePath, 'utf8')
    if (!raw.startsWith('---')) return raw.trim()
    const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?([\s\S]*)$/u.exec(raw)
    return match === null ? raw.trim() : (match[1] ?? '').trim()
  } catch (_err: unknown) {
    // Disk file may have been removed or is unreadable; fall back to stored KV body.
    return undefined
  }
}

function resolveFullBody(row: SkillRecord, meta: SkillRuntimeMeta | undefined): string {
  if (meta?.fullBody !== undefined) return meta.fullBody
  const disk = readFullSkillBodyFromDisk(meta?.filePath)
  return disk ?? row.body
}

function entityOf(
  domain: PeopleDomain,
  spaceId: string,
  id: string,
  row: SkillRecord,
  meta?: SkillRuntimeMeta,
): WorkspaceEntity {
  const fullBody = resolveFullBody(row, meta)
  const category = meta?.category ?? classifyExtensionCategory({
    id,
    name: `${row.name[0]} ${row.name[1]}`,
    desc: `${row.desc[0]} ${row.desc[1]}`,
    target: row.from,
    keywords: [row.scope, ...(meta?.tags ?? [])],
  })
  const tags = meta?.tags !== undefined && meta.tags.length > 0
    ? [...meta.tags]
    : deriveExtensionTags({
      id,
      name: row.name[1],
      category,
      scope: row.scope,
      from: row.from,
      keywords: ['skill'],
    })
  return {
    id: EntityId(id),
    rev: revOf(domain, spaceId, SKILL_KIND, id) + 1,
    name: row.name,
    desc: row.desc,
    body: fullBody,
    scope: row.scope,
    category,
    tags,
    on: row.on,
    agents: row.agents,
    updatedAt: row.updatedAt,
    by: row.by,
    ...row.from === undefined ? {} : { from: row.from },
    ...row.draft === undefined ? {} : { draft: row.draft },
    ...row.trashed === undefined ? {} : { trashed: row.trashed },
    ...meta?.digest === undefined ? {} : { digest: meta.digest },
    ...meta?.source === undefined ? {} : { source: meta.source },
    ...meta?.version === undefined ? {} : { version: meta.version },
  }
}

function rowOf(domain: PeopleDomain, actor: WorkspaceActor, id: string): SkillRecord | undefined {
  return scopedTable(domain.table('skill'), actor.spaceId).get(id)
}

function need(domain: PeopleDomain, actor: WorkspaceActor, id: string): SkillRecord {
  const row = rowOf(domain, actor, id)
  if (row === undefined) throw invalid('skill.not-found', { id })
  return row
}

function approverIdFor(env: PeopleEnv, actor: WorkspaceActor): string | undefined {
  if (actor.kind === 'human') return actor.id
  const members = env.ctx.spaceRegistry.listMembers(actor.spaceId).filter(member => member.status === 'active')
  const owner = members.find(member => member.role === 'owner')
  if (owner !== undefined) return owner.principalId
  return members.find(member => member.role === 'admin')?.principalId
}

/**
 * Synchronize one skill assignment or unassignment onto a target Resident's charter (`charter.capabilities.skills`),
 * ensuring `@moonweaveai/orsus-tool-skill` is enabled when assigning.
 * @param env - Host services and storage domain.
 * @param actor - actor authorizing or triggering the assignment.
 * @param agentId - target Resident id.
 * @param skillName - kebab-case skill name in `ctx.skills`.
 * @param assign - true to add the skill, false to remove it.
 * @returns true when the resident charter was amended.
 */
export async function syncSkillToResidentCharter(
  env: PeopleEnv,
  actor: WorkspaceActor,
  agentId: string,
  skillName: string,
  assign: boolean,
): Promise<boolean> {
  const { ctx, domain, inFlightPersons } = env
  if (typeof ctx.residents.amendCharter !== 'function') return false
  const approverId = approverIdFor(env, actor)
  if (approverId === undefined) return false
  let amended = false
  await withInFlightPerson(inFlightPersons, actor.spaceId, agentId, async () => {
    const current = ctx.residents.get(ResidentId(agentId))
    if (current === undefined || current.state === 'archived' || current.charter.personaPage.spaceId !== actor.spaceId) {
      return
    }
    const caps = current.charter.capabilities
    if (caps === undefined) return
    const nextSkills = assign
      ? [...new Set([...caps.skills, skillName])]
      : caps.skills.filter(existing => existing !== skillName)
    const skillsChanged = nextSkills.length !== caps.skills.length
      || nextSkills.some((item, index) => item !== caps.skills[index])
    const currentPerms = resolvePluginPermissions(caps)
    const needsSkillPlugin = assign && currentPerms[SKILL_PLUGIN_ID] === undefined
    if (!skillsChanged && !needsSkillPlugin) return
    const nextPlugins = needsSkillPlugin ? [...new Set([...caps.plugins, SKILL_PLUGIN_ID])] : [...caps.plugins]
    const nextPluginPermissions: Record<string, PluginPermission> = needsSkillPlugin
      ? { ...currentPerms, [SKILL_PLUGIN_ID]: 'read' }
      : { ...currentPerms }
    const human = { kind: 'human' as const, principal: approverId }
    const trigger = agentApprovalTrigger('update', current.id, current.charterRevision)
    const item = await ctx.humanInbox.post({
      kind: 'draft',
      from: human,
      to: [approverId],
      title: current.name,
      body: trigger,
      section: AGENT_APPROVAL_SECTION,
      basis: { trigger },
    })
    await ctx.humanInbox.decide(item.id, 'approved', human)
    const approvedEntries = ctx.humanInbox.audit(item.id).filter(entry => entry.action === 'approved')
    const decided = approvedEntries.length > 0 ? Math.max(...approvedEntries.map(entry => entry.at)) : Date.now()
    await ctx.residents.amendCharter(
      current.id,
      {
        capabilities: {
          ...caps,
          skills: nextSkills,
          plugins: nextPlugins,
          pluginPermissions: nextPluginPermissions,
        },
      },
      current.charterRevision,
      { ...human, at: new Date(decided), requestId: item.id },
    )
    await bump(domain, actor.spaceId, PERSON_KIND, current.id)
    amended = true
  })
  return amended
}

/**
 * Create the shared skill registry synchronizer and metadata cache for `workspace-people`.
 * @param env - Host services and storage domain.
 * @returns registrar handle used by both `skills.ts` and `extension-normalizer.ts`.
 */
export function createSkillRegistrar(env: PeopleEnv): SkillRegistrarHandle {
  const { ctx, domain } = env
  const live = new Map<string, () => void>()
  const metaMap = new Map<string, SkillRuntimeMeta>()
  const getMeta = (spaceId: string, id: string): SkillRuntimeMeta | undefined => metaMap.get(scopedKey(spaceId, id))
  const setMeta = (spaceId: string, id: string, meta: SkillRuntimeMeta): void => {
    const key = scopedKey(spaceId, id)
    metaMap.set(key, { ...metaMap.get(key), ...meta })
  }
  const sync = (spaceId: string, id: string): void => {
    const physicalKey = scopedKey(spaceId, id)
    live.get(physicalKey)?.()
    live.delete(physicalKey)
    const row = scopedTable(domain.table('skill'), spaceId).get(id)
    const skills = ctx.get('skills')
    if (row === undefined || skills === undefined || row.trashed === true || !row.on || row.draft === true) return
    const meta = metaMap.get(physicalKey)
    const fullBody = resolveFullBody(row, meta)
    const skillName = slug(row.name[1])
    const metadata: Record<string, string> = {
      ...(meta?.category === undefined ? {} : { category: meta.category }),
      ...(meta?.source === undefined ? {} : { source: meta.source }),
      ...(meta?.version === undefined ? {} : { version: meta.version }),
      ...(meta?.digest === undefined ? {} : { digest: meta.digest }),
    }
    live.set(physicalKey, skills.register({
      name: skillName,
      description: row.desc[1],
      content: fullBody,
      source: PROVIDER,
      provider: PROVIDER,
      ...(Object.keys(metadata).length === 0 ? {} : { metadata }),
    }))
  }
  return {
    sync,
    setMeta,
    getMeta,
    entityOf: (spaceId, id, row) => entityOf(domain, spaceId, id, row, getMeta(spaceId, id)),
    dispose: () => {
      for (const dispose of live.values()) dispose()
      live.clear()
    },
  }
}

/** The skill fields an update changes, as they stand now, so the inverse can write them back. */
function priorOf(
  row: SkillRecord,
  meta: SkillRuntimeMeta | undefined,
  keys: readonly string[],
): Record<string, string | boolean | [string, string] | readonly string[]> {
  const held: Record<string, string | boolean | [string, string] | readonly string[]> = {
    desc: row.desc,
    body: resolveFullBody(row, meta),
    scope: row.scope,
    from: row.from ?? '',
    on: row.on,
    draft: row.draft ?? false,
    ...(meta?.category === undefined ? {} : { category: meta.category }),
    ...(meta?.tags === undefined ? {} : { tags: [...meta.tags] }),
  }
  return Object.fromEntries(
    keys
      .filter(key => Object.hasOwn(held, key))
      .map(key => [key, held[key] as string | boolean | [string, string] | readonly string[]]),
  )
}

function bilingualText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (Array.isArray(value)) {
    const en = typeof value[1] === 'string' ? value[1].trim() : ''
    if (en !== '') return en
    const zh = typeof value[0] === 'string' ? value[0].trim() : ''
    if (zh !== '') return zh
  }
  return undefined
}

function summarizeSkill(entity: WorkspaceEntity): EntitySummary {
  const title = humanTitle(bilingualText(entity['name']), String(entity.id), 'Skill')
  const subtitle = bilingualText(entity['desc'])
  const scope = typeof entity['scope'] === 'string' ? entity['scope'] : undefined
  const statusTone = entity['trashed'] === true
    ? 'danger'
    : entity['draft'] === true
      ? 'warning'
      : entity['on'] === true
        ? 'success'
        : 'neutral'
  return {
    title,
    ...(subtitle === undefined ? {} : { subtitle }),
    ...(scope === undefined ? {} : { badge: scope }),
    icon: 'skill',
    statusTone,
    href: entityHref(SKILL_KIND, String(entity.id)),
  }
}

function registerSkillActions(env: PeopleEnv, registrar: SkillRegistrarHandle): Array<() => void> {
  const { ctx, domain } = env
  const workspace = ctx.workspaceDomain
  const sk = workspace.schemaKit
  const skillIdField = sk.entityRef(SKILL_KIND, { aliases: ['skillId'] })
  const sharedFields = {
    desc: sk.optional(bilingualField),
    body: sk.optional(sk.string({ max: SKILL_BODY_MAX, aliases: ['content', 'markdown'] })),
    scope: sk.optional(sk.enum(['space', 'personal', 'plugin'] as const)),
    from: sk.optional(sk.string({ max: 200 })),
    category: sk.optional(sk.enum(EXTENSION_DOMAIN_CATEGORIES)),
    tags: sk.optional(sk.array(sk.string({ max: 64 }), { max: 20 })),
    on: sk.optional(sk.boolean({ aliases: ['enabled'] })),
    draft: sk.optional(sk.boolean()),
  }
  const createInput = sk.object({
    name: skillNameField,
    ...sharedFields,
    agents: sk.optional(sk.array(sk.entityRef(PERSON_KIND))),
  })
  const updateInput = sk.patchEnvelope({ id: skillIdField }, sharedFields)
  const assignInput = sk.object({
    id: skillIdField,
    agent: sk.entityRef(PERSON_KIND, { aliases: ['agentId'] }),
    assign: sk.optional(sk.boolean()),
  })
  const refInput = sk.object({ id: skillIdField })
  const target = (id: string, label: string) => ({ kind: SKILL_KIND, id: EntityId(id), label })
  const write = async (
    id: string,
    row: SkillRecord,
    metaPatch?: SkillRuntimeMeta,
    extraPatches: readonly EntityPatch[] = [],
  ) => {
    const fullBody = metaPatch?.fullBody ?? (row.body.length > KV_SKILL_BODY_MAX ? row.body : undefined)
    const storedRow: SkillRecord = row.body.length > KV_SKILL_BODY_MAX
      ? { ...row, body: row.body.slice(0, KV_SKILL_BODY_MAX) }
      : row
    if (metaPatch !== undefined || fullBody !== undefined) {
      registrar.setMeta(row.spaceId, id, {
        ...metaPatch,
        ...(fullBody === undefined ? {} : { fullBody }),
      })
    } else {
      const priorMeta = registrar.getMeta(row.spaceId, id)
      if (priorMeta?.fullBody !== undefined && storedRow.body.length <= KV_SKILL_BODY_MAX) {
        registrar.setMeta(row.spaceId, id, { fullBody: storedRow.body })
      }
    }
    await domain.transaction((tx) => { scopedTxTable(tx.table('skill'), storedRow.spaceId).put(id, storedRow) })
    await bump(domain, storedRow.spaceId, SKILL_KIND, id)
    registrar.sync(storedRow.spaceId, id)
    return {
      value: id,
      patches: [putPatch(SKILL_KIND, registrar.entityOf(storedRow.spaceId, id, storedRow)), ...extraPatches],
    }
  }
  const mutate = (
    id: string,
    row: SkillRecord,
    patch: Partial<SkillRecord>,
    actor: WorkspaceActor,
    metaPatch?: SkillRuntimeMeta,
  ) => write(id, { ...row, ...patch, updatedAt: Date.now(), by: actor.id }, metaPatch)
  return [
    workspace.registerAction('createSkill', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SKILL_KIND,
      summary: 'Create a reusable workspace skill for agents.',
      input: createInput,
      plan(input, actor) {
        const label = bi(input.name)
        const wanted = label[1].trim().toLowerCase()
        if (wanted === '') throw invalid('skill.name-empty')
        const skillsTable = scopedTable(domain.table('skill'), actor.spaceId)
        const taken = [...skillsTable.entries()].some(([, row]) => row.trashed !== true
          && row.name[1].toLowerCase() === wanted)
        if (taken) throw invalid('skill.name-taken', { name: label[1] })
        const minted = { id: slug(label[1]) }
        for (let n = 2; skillsTable.get(minted.id) !== undefined; n++) minted.id = `${slug(label[1])}-${n}`
        const fullBody = input.body ?? ''
        const metaPatch: SkillRuntimeMeta | undefined = (
          input.category !== undefined || input.tags !== undefined || fullBody.length > KV_SKILL_BODY_MAX
        )
          ? {
            ...(input.category === undefined ? {} : { category: input.category }),
            ...(input.tags === undefined ? {} : { tags: [...input.tags] }),
            ...(fullBody.length > KV_SKILL_BODY_MAX ? { fullBody } : {}),
          }
          : undefined
        const initialAgents = [...new Set(input.agents ?? [])]
        return {
          get target() { return target(minted.id, label[1]) },
          text: { key: 'people.skill-created', params: { name: label[1] } },
          apply: async () => {
            const result = await write(minted.id, {
              spaceId: actor.spaceId,
              name: label,
              desc: input.desc ?? ['', ''],
              body: fullBody,
              scope: input.scope ?? 'space',
              on: input.on ?? true,
              agents: initialAgents,
              updatedAt: Date.now(),
              by: actor.id,
              ...input.from === undefined || input.from === '' ? {} : { from: input.from },
              ...input.draft === undefined ? {} : { draft: input.draft },
            }, metaPatch)
            for (const agentId of initialAgents) {
              await syncSkillToResidentCharter(env, actor, agentId, slug(label[1]), true)
            }
            return result
          },
          inverse: () => ({ action: 'deleteSkill', input: { id: minted.id } }),
        }
      },
    }),
    workspace.registerAction('updateSkill', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SKILL_KIND,
      summary: 'Update a workspace skill description, body, scope, category, or state.',
      input: updateInput,
      plan({ id, patch }, actor) {
        const before = need(domain, actor, id)
        const beforeMeta = registrar.getMeta(actor.spaceId, id)
        const { from, category, tags, ...rest } = patch
        const next: Partial<SkillRecord> = { ...rest }
        const clearsFrom = from === ''
        if (from !== undefined && !clearsFrom) next.from = from
        const keys = Object.keys(patch).filter(key => patch[key as keyof typeof patch] !== undefined)
        const metaPatch: SkillRuntimeMeta | undefined = (
          category !== undefined || tags !== undefined || patch.body !== undefined
        )
          ? {
            ...(category === undefined ? {} : { category }),
            ...(tags === undefined ? {} : { tags: [...tags] }),
            ...(patch.body === undefined ? {} : { fullBody: patch.body }),
          }
          : undefined
        return {
          target: target(id, before.name[1]),
          text: { key: 'people.skill-updated', params: { name: before.name[1] } },
          apply: () => {
            const row = { ...before, ...next }
            if (clearsFrom) delete row.from
            return write(id, { ...row, updatedAt: Date.now(), by: actor.id }, metaPatch)
          },
          inverse: () => ({ action: 'updateSkill', input: { id, ...priorOf(before, beforeMeta, keys) } }),
        }
      },
    }),
    workspace.registerAction('assignSkill', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SKILL_KIND,
      summary: 'Assign or unassign a skill for a specific active agent and synchronize its resident charter.',
      input: assignInput,
      plan(input, actor) {
        const before = need(domain, actor, input.id)
        const agent = ctx.residents.get(ResidentId(input.agent))
        if (agent === undefined || agent.state === 'archived' || agent.charter.personaPage.spaceId !== actor.spaceId) {
          throw invalid('person.not-found', { id: input.agent })
        }
        const assign = input.assign !== false
        const held = before.agents.includes(input.agent)
        const skillSlug = slug(before.name[1])
        return {
          target: target(input.id, before.name[1]),
          text: { key: assign ? 'people.skill-assigned' : 'people.skill-unassigned', params: { name: before.name[1], agent: agent.name } },
          apply: async () => {
            const latest = need(domain, actor, input.id)
            const nextAgents = assign
              ? [...new Set([...latest.agents, input.agent])]
              : latest.agents.filter(id => id !== input.agent)
            const res = await mutate(input.id, latest, { agents: nextAgents }, actor)
            await syncSkillToResidentCharter(env, actor, input.agent, skillSlug, assign)
            return res
          },
          inverse: () => ({ action: 'assignSkill', input: { id: input.id, agent: input.agent, assign: held } }),
        }
      },
    }),
    workspace.registerAction('deleteSkill', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SKILL_KIND,
      summary: 'Move a workspace skill to trash.',
      input: refInput,
      plan(input, actor) {
        const before = need(domain, actor, input.id)
        return {
          target: target(input.id, before.name[1]),
          text: { key: 'people.skill-deleted', params: { name: before.name[1] } },
          apply: () => mutate(input.id, before, { trashed: true }, actor),
          inverse: () => ({ action: 'restoreSkill', input: { id: input.id } }),
        }
      },
    }),
    workspace.registerAction('restoreSkill', {
      authority: 'routine', actionClass: 'workforce', area: 'people', kind: SKILL_KIND,
      summary: 'Restore a trashed workspace skill.',
      input: refInput,
      plan(input, actor) {
        const before = need(domain, actor, input.id)
        return {
          target: target(input.id, before.name[1]),
          text: { key: 'people.skill-restored', params: { name: before.name[1] } },
          apply: async () => {
            const { trashed: _trashed, ...kept } = before
            return await write(input.id, { ...kept, updatedAt: Date.now(), by: actor.id })
          },
          inverse: () => ({ action: 'deleteSkill', input: { id: input.id } }),
        }
      },
    }),
  ]
}

/** Snapshot of built-in and plugin-provided skills from `ctx.skills`. */
export interface SkillCatalog {
  /** Re-read `ctx.skills.list()` and replace the snapshot. */
  refresh(): Promise<void>
  /** Built-in/plugin skills (`scope: 'plugin'`), excluding workspace-people's own stored skills. */
  rows(): readonly WorkspaceEntity[]
}

/**
 * Load built-in and plugin skills from `ctx.skills` for synchronous merging into `query('skill')`.
 * @param env - Host services and storage domain.
 * @returns the skill catalog snapshot.
 */
export async function loadSkillCatalog({ ctx }: PeopleEnv): Promise<SkillCatalog> {
  let pluginSkills: WorkspaceEntity[] = []
  const catalog: SkillCatalog = {
    async refresh() {
      const skills = ctx.get('skills')
      const listed = typeof skills?.list === 'function' ? await skills.list() : []
      pluginSkills = listed
        .filter(summary => summary.provider !== PROVIDER)
        .map((summary): WorkspaceEntity => {
          const from = humanizePackageName(summary.provider)
          const rawMetadata = 'metadata' in summary && typeof summary.metadata === 'object' && summary.metadata !== null
            ? summary.metadata as Record<string, unknown>
            : undefined
          const rawCategory = typeof rawMetadata?.['category'] === 'string' ? rawMetadata['category'] : undefined
          const rawTags = typeof rawMetadata?.['tags'] === 'string'
            ? rawMetadata['tags'].split(',').map(tag => tag.trim()).filter(Boolean)
            : []
          const category = normalizeExtensionCategory(rawCategory) ?? classifyExtensionCategory({
            id: summary.name,
            name: summary.name,
            desc: `${summary.description} ${summary.whenToUse ?? ''}`,
            target: summary.provider,
            keywords: rawTags,
          })
          const tags = deriveExtensionTags({
            id: summary.name,
            name: summary.name,
            category,
            scope: 'plugin',
            from: summary.provider,
            keywords: ['skill', ...rawTags],
          })
          return {
            id: EntityId(summary.name),
            rev: 1,
            name: [summary.name, summary.name],
            desc: [summary.description, summary.description],
            body: summary.whenToUse ?? '',
            scope: 'plugin',
            category,
            tags,
            from,
            on: true,
            agents: [],
            updatedAt: 0,
            by: 'system',
          }
        })
    },
    rows: () => pluginSkills,
  }
  await catalog.refresh()
  return catalog
}

/**
 * Register the `skill` kind with `createSkill`, `updateSkill`, `assignSkill`, `deleteSkill`, and `restoreSkill`, and
 * register the stored skills with the skill registry.
 * @param env - services and revision counters.
 * @param catalog - optional built-in/plugin skill catalog from {@link loadSkillCatalog}.
 * @param sharedRegistrar - optional pre-created registrar shared with `extension-normalizer.ts`.
 * @returns one disposer that removes the registrations and the registry entries.
 */
export function registerSkills(
  env: PeopleEnv,
  catalog?: SkillCatalog,
  sharedRegistrar?: SkillRegistrarHandle,
): () => void {
  const { ctx, domain } = env
  const registrar = sharedRegistrar ?? createSkillRegistrar(env)
  for (const [physicalKey, row] of domain.table('skill').entries()) {
    const id = unscopeKey(row.spaceId, physicalKey) ?? physicalKey
    registrar.sync(row.spaceId, id)
  }
  let refreshQueued = false
  let disposed = false
  const stopSkillsWatch = catalog === undefined
    ? () => undefined
    : ctx.on('skills/change', () => {
      if (disposed || refreshQueued) return
      refreshQueued = true
      queueMicrotask(() => {
        refreshQueued = false
        if (disposed) return
        void catalog.refresh().catch(() => undefined)
      })
    })
  const disposers = [
    () => { disposed = true },
    stopSkillsWatch,
    ctx.workspaceDomain.registerKind(SKILL_KIND, {
      descriptor: {
        summary: 'Workspace or plugin skill providing reusable instructions to agents.',
        searchableFields: ['name', 'desc', 'scope', 'category', 'tags'],
        summarize: summarizeSkill,
        resolveRef(query, actor) {
          const stored = [...scopedTable(domain.table('skill'), actor.spaceId).entries()]
            .map(([id, row]) => registrar.entityOf(actor.spaceId, id, row))
          const storedIds = new Set(stored.map(row => row.id))
          const builtin = (catalog?.rows() ?? []).filter(row => !storedIds.has(row.id))
          return resolveFromEntities(SKILL_KIND, [...stored, ...builtin], summarizeSkill, query, {
            extraKeys: (entity) => {
              const rawName = entity['name']
              return Array.isArray(rawName)
                ? rawName.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
                : []
            },
          })
        },
      },
      list(filter, actor) {
        const stored = [...scopedTable(domain.table('skill'), actor.spaceId).entries()]
          .map(([id, row]) => registrar.entityOf(actor.spaceId, id, row))
        const storedIds = new Set(stored.map(row => row.id))
        const builtin = (catalog?.rows() ?? []).filter(row => !storedIds.has(row.id))
        return pageOf([...stored, ...builtin], filter)
      },
      get(id, actor) {
        const row = rowOf(domain, actor, id)
        if (row !== undefined) return registrar.entityOf(actor.spaceId, id, row)
        return catalog?.rows().find(item => item.id === id)
      },
    }),
    ...registerSkillActions(env, registrar),
    registrar.dispose,
  ]
  return () => { for (const dispose of disposers) dispose() }
}
