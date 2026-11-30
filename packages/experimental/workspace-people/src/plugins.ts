/**
 * The `plugin` kind and the plugin and connector actions. A row is an installable bundle of the plugin manager, or an
 * MCP server of the MCP resource runtime (kind `connector`, id `mcp:<server>`). Bundle rows come from a catalog
 * snapshot that start-up and every plugin action refresh, because the plugin manager lists bundles asynchronously and a
 * kind adapter reads synchronously; a bundle changed outside these actions shows after the next refresh.
 * @module @moonweaveai/dsh-experimental-workspace-people/plugins
 */

import { z } from 'zod'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import type { BundleInfo, ChangeResult } from '@moonweaveai/dsh-plugin-manager'
import type {} from '@moonweaveai/dsh-mcp-resources'
import { resolvePluginPermissions } from '@moonweaveai/dsh-experimental-resident'
import type { InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox/types'
import {
  EntityId, type ActionDefinition, type EntityPatch, type WorkspaceActor, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import { lifecycleFor, personEntity } from './people.ts'
import {
  PERSON_KIND, PLUGIN_KIND, bump, dropPatch, forbidden, invalid, pageOf, putPatch, requireManager, revOf, translate, type PeopleEnv,
} from './support.ts'

const CONNECTOR_PREFIX = 'mcp:'
const pluginInput = z.object({
  id: z.string().min(1),
  /** Install spec for a package the plugin manager no longer lists, such as a removed workspace bundle. */
  spec: z.string().min(1).optional(),
  approvedBuilds: z.array(z.string().min(1)).optional(),
})
const refInput = z.object({ id: z.string().min(1) })
const enableInput = z.object({ id: z.string().min(1), on: z.boolean() })
const expireInput = z.object({ id: z.string().min(1), note: z.string().max(400).optional() })

/** A catalog row before the viewer's agent list and the revision are added. */
type Row = Omit<WorkspaceEntity, 'rev' | 'id'> & { readonly id: EntityId }

/** Display text of a manifest field: the literal, or the English text of a translated field. */
const textOf = (value: string | { readonly en: string } | undefined, fallback: string): string =>
  value === undefined ? fallback : typeof value === 'string' ? value : value.en

/** The note a connector row carries: the expiry note of the lab, else what the failed connection last said. */
function connNoteOf(
  expiry: string | undefined, state: { readonly status: string; readonly lastError?: string } | undefined,
): { connNote?: string } {
  if (expiry !== undefined) return { connNote: expiry }
  return state?.status === 'failed' && state.lastError !== undefined ? { connNote: state.lastError } : {}
}

function bundleRow(bundle: BundleInfo): Row {
  const installed = bundle.installed || bundle.availability === 'installation'
  return {
    id: EntityId(bundle.name),
    kind: 'plugin',
    name: textOf(bundle.meta?.title, bundle.name),
    desc: textOf(bundle.meta?.description, bundle.description ?? ''),
    tier: bundle.official ? 'official' : bundle.availability === 'installation' ? 'core' : 'workspace',
    installed,
    on: installed && bundle.enabled,
    tools: [],
    ...bundle.version === undefined ? {} : { version: bundle.version },
  }
}

/** Catalog snapshot of the plugin kind. */
export interface Catalog {
  /** Reads the plugin manager and replaces the bundle snapshot. */
  refresh(): Promise<void>
  /** Bundles then connectors, as of the last refresh and the live MCP runtime. */
  rows(): readonly Row[]
  /** The plugin manager's record of a bundle row, as of the last refresh. */
  bundleOf(id: string): BundleInfo | undefined
}

/**
 * Read the plugin catalog once and keep it for the kind to serve.
 * @param env - services and revision counters.
 * @returns the catalog, with the bundles listed by the plugin manager when it is loaded.
 */
export async function loadCatalog({ ctx, domain }: PeopleEnv): Promise<Catalog> {
  let bundles: Row[] = []
  const records = new Map<string, BundleInfo>()
  const connectors = (): Row[] => (ctx.get('mcpResources')?.list() ?? []).map((server) => {
    const expired = domain.table('connector').get(server.name)
    const failed = server.state?.status === 'failed'
    return {
      id: EntityId(`${CONNECTOR_PREFIX}${server.name}`),
      kind: 'connector',
      name: server.name,
      desc: '',
      tier: 'workspace',
      installed: true,
      on: true,
      conn: expired !== undefined ? 'signin' : failed ? 'error' : 'ok',
      oauth: server.oauth,
      tools: [],
      ...connNoteOf(expired?.note, server.state),
    }
  })
  const catalog: Catalog = {
    async refresh() {
      const listed = await ctx.get('pluginManager')?.listBundles() ?? []
      bundles = listed.map(bundleRow)
      records.clear()
      for (const bundle of listed) records.set(bundle.name, bundle)
    },
    rows: () => [...bundles, ...connectors()],
    bundleOf: id => records.get(id),
  }
  await catalog.refresh()
  return catalog
}

/** Active agents of the actor's Space that hold a grant for the plugin. */
function holdersOf({ ctx }: PeopleEnv, actor: WorkspaceActor, plugin: string) {
  return ctx.residents.list().filter(agent => agent.charter.personaPage.spaceId === actor.spaceId && agent.state === 'active'
    && agent.charter.capabilities !== undefined && plugin in resolvePluginPermissions(agent.charter.capabilities))
}

function entityOf(env: PeopleEnv, actor: WorkspaceActor, row: Row): WorkspaceEntity {
  const { bundle: _bundle, ...fields } = row
  return { ...fields, rev: revOf(env.domain, PLUGIN_KIND, row.id) + 1, agents: holdersOf(env, actor, row.id).map(agent => agent.id) }
}

function settled(result: ChangeResult, target: string): void {
  if (result.application === 'failed' || result.application === 'cancelled' || result.error !== undefined) {
    throw invalid('plugin.change-failed', { target, detail: result.error?.code ?? result.application })
  }
}

function manager(env: PeopleEnv) {
  const found = env.ctx.get('pluginManager')
  if (found === undefined) throw invalid('plugin.manager-absent')
  return found
}

/** Raise the revision, refresh the snapshot, and report the plugin row as put, or dropped once it is gone. */
async function outcome(
  env: PeopleEnv, actor: WorkspaceActor, catalog: Catalog, id: string,
): Promise<{ value: string; patches: EntityPatch[] }> {
  const rev = await bump(env.domain, PLUGIN_KIND, id)
  await catalog.refresh()
  const row = catalog.rows().find(item => item.id === id)
  const patch = row === undefined ? dropPatch(PLUGIN_KIND, id, rev + 1) : putPatch(PLUGIN_KIND, entityOf(env, actor, row))
  return { value: id, patches: [patch] }
}

/**
 * Switch a bundle off as part of another action's cascade. A connector, a bundle that is already off, and an id the
 * plugin manager no longer lists are left alone.
 * @param env - services and revision counters.
 * @param actor - who acts.
 * @param catalog - the plugin catalog.
 * @param id - plugin id.
 * @returns the patches of the plugin row, empty when nothing changed.
 * @throws WorkspaceActionInvalid when the plugin manager fails to switch it off.
 */
export async function disableBundle(env: PeopleEnv, actor: WorkspaceActor, catalog: Catalog, id: string): Promise<EntityPatch[]> {
  const row = catalog.rows().find(item => item.id === id)
  if (row?.['kind'] !== 'plugin' || row['on'] !== true) return []
  settled(await translate(() => manager(env).setBundleEnabled(id, false)), id)
  return (await outcome(env, actor, catalog, id)).patches
}

/** Strip the plugin's grant from every active agent that holds it. */
async function stripGrants(env: PeopleEnv, actor: WorkspaceActor, plugin: string): Promise<EntityPatch[]> {
  const holders = holdersOf(env, actor, plugin)
  const patches: EntityPatch[] = []
  for (const agent of holders) {
    const held = resolvePluginPermissions(agent.charter.capabilities as NonNullable<typeof agent.charter.capabilities>)
    const { [plugin]: _removed, ...rest } = held
    await translate(() => lifecycleFor(env.ctx, actor).update({
      residentId: agent.id, expectedRevision: agent.charterRevision, pluginPermissions: rest,
    }))
    await bump(env.domain, PERSON_KIND, agent.id)
    patches.push(putPatch(PERSON_KIND, personEntity(env.ctx, env.domain, agent.id, actor.spaceId) as WorkspaceEntity))
  }
  return patches
}

/** Principals of the Space's owners and admins: the members an authorization alert addresses. */
function approversOf({ ctx }: PeopleEnv, actor: WorkspaceActor) {
  return ctx.spaceRegistry.listMembers(actor.spaceId)
    .filter(row => row.status === 'active' && (row.role === 'owner' || row.role === 'admin')).map(row => row.principalId)
}

function registerBundleActions(env: PeopleEnv, catalog: Catalog): Array<() => void> {
  const { ctx } = env
  const workspace = ctx.workspaceDomain
  const bundleOf = (id: string): Row => {
    const row = catalog.rows().find(item => item.id === id)
    if (row === undefined) throw invalid('plugin.not-found', { id })
    if (row['kind'] === 'connector') throw invalid('plugin.is-connector', { id })
    return row
  }
  const target = (row: Row) => ({ kind: PLUGIN_KIND, id: row.id, label: row['name'] as string })
  return [
    workspace.registerAction('installPlugin', {
      authority: 'sensitive', actionClass: 'workforce', input: pluginInput,
      async plan(input, actor) {
        requireManager(ctx, actor)
        const listed = input.spec === undefined ? bundleOf(input.id) : catalog.rows().find(item => item.id === input.id)
        if (listed?.['kind'] === 'connector') throw invalid('plugin.is-connector', { id: input.id })
        if (listed?.['installed'] === true) throw invalid('plugin.installed', { id: input.id })
        const bundle = catalog.bundleOf(input.id)
        const spec = input.spec ?? bundle?.installTarget?.spec ?? bundle?.source ?? input.id
        const label = listed === undefined ? input.id : listed['name'] as string
        const inspection = await manager(env).inspect(spec)
        if (inspection.status === 'refused') throw invalid(`plugin.${inspection.problem}`, { reason: inspection.reason })
        return {
          target: { kind: PLUGIN_KIND, id: EntityId(input.id), label },
          text: { key: 'people.plugin-installed', params: { name: label } },
          ask: { key: 'people.plugin-install-ask', params: { name: label } },
          async apply() {
            const options = input.approvedBuilds === undefined ? undefined : { approvedBuilds: input.approvedBuilds }
            const result = await translate(() => manager(env).installBundle(spec, options))
            if (result.pendingBuilds !== undefined && result.pendingBuilds.length > 0) {
              throw invalid('plugin.builds-pending', { target: input.id, builds: result.pendingBuilds.join(',') })
            }
            settled(result, input.id)
            return await outcome(env, actor, catalog, input.id)
          },
          inverse: () => ({ action: 'removePlugin', input: { id: input.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof pluginInput>>),
    workspace.registerAction('removePlugin', {
      authority: 'sensitive', actionClass: 'workforce', input: refInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const row = bundleOf(input.id)
        if (row['installed'] !== true) throw invalid('plugin.not-installed', { id: input.id })
        const bundle = catalog.bundleOf(row.id) as BundleInfo
        // A bundle the installation ships or the manager protects stays; `setPluginEnabled` switches it off.
        if (!bundle.removable || bundle.readOnlyReason !== undefined) throw invalid('plugin.protected', { id: input.id })
        const holders = holdersOf(env, actor, input.id)
        return {
          target: target(row),
          text: { key: 'people.plugin-removed', params: { name: row['name'] as string } },
          ask: { key: 'people.plugin-remove-ask', params: { name: row['name'] as string } },
          consequence: { key: 'people.plugin-remove-consequence', params: { agents: holders.length } },
          async apply() {
            const stripped = await stripGrants(env, actor, input.id)
            settled(await translate(() => manager(env).removeBundle(input.id)), input.id)
            const result = await outcome(env, actor, catalog, input.id)
            return { ...result, patches: [...result.patches, ...stripped] }
          },
          inverse: () => ({ action: 'installPlugin', input: { id: input.id, spec: bundle.source ?? bundle.installTarget?.spec ?? input.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof refInput>>),
    workspace.registerAction('setPluginEnabled', {
      authority: 'routine', actionClass: 'workforce', input: enableInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const row = bundleOf(input.id)
        if (row['installed'] !== true) throw invalid('plugin.not-installed', { id: input.id })
        const prior = row['on'] === true
        return {
          target: target(row),
          text: { key: 'people.plugin-enabled', params: { name: row['name'] as string, on: input.on } },
          async apply() {
            settled(await translate(() => manager(env).setBundleEnabled(input.id, input.on)), input.id)
            return await outcome(env, actor, catalog, input.id)
          },
          inverse: () => ({ action: 'setPluginEnabled', input: { id: input.id, on: prior } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof enableInput>>),
  ]
}

/** Value of `reauthConnector` when the member must finish signing in at the authorization server. */
const redirect = (authorizationUrl: string): JsonValue => ({ status: 'redirect', authorizationUrl })

function registerConnectorActions(env: PeopleEnv, catalog: Catalog): Array<() => void> {
  const { ctx, domain } = env
  const workspace = ctx.workspaceDomain
  const connectorOf = (id: string): { row: Row; server: string } => {
    const row = catalog.rows().find(item => item.id === id)
    if (row === undefined || row['kind'] !== 'connector') throw invalid('connector.not-connected', { id })
    return { row, server: id.slice(CONNECTOR_PREFIX.length) }
  }
  const put = async (actor: WorkspaceActor, id: string) => {
    await bump(domain, PLUGIN_KIND, id)
    return putPatch(PLUGIN_KIND, entityOf(env, actor, connectorOf(id).row))
  }
  const settleAlert = async (actor: WorkspaceActor, itemId: string): Promise<void> => {
    const item = ctx.humanInbox.get(itemId as InboxItemId)
    if (item?.state !== 'open') return
    await ctx.humanInbox.decide(item.id, 'done', { kind: 'human', principal: actor.id }, 'reauthorized')
  }
  return [
    workspace.registerAction('expireConnectorAuth', {
      authority: 'routine', actionClass: 'workforce', input: expireInput,
      plan(input, actor) {
        requireManager(ctx, actor)
        const { row, server } = connectorOf(input.id)
        if (row['conn'] === 'signin') throw invalid('connector.already-expired', { id: input.id })
        return {
          target: { kind: PLUGIN_KIND, id: row.id, label: row['name'] as string },
          text: { key: 'people.connector-expired', params: { name: row['name'] as string } },
          async apply() {
            const at = Date.now()
            const alert = await ctx.humanInbox.postSystemAlert({
              source: 'workspace-people', incidentId: `connector-${server}-${at}`, to: approversOf(env, actor),
              title: `Reauthorize ${server}`,
              body: input.note ?? 'Authorization expired. Agents that use this connector cannot read data until it is renewed.',
              basis: { trigger: `connector:${server}` },
            })
            await domain.transaction((tx) => {
              tx.table('connector').put(server, { expiredAt: at, itemId: alert.item.id, ...input.note === undefined ? {} : { note: input.note } })
            })
            return { value: alert.item.id, patches: [await put(actor, input.id)] }
          },
          inverse: () => ({ action: 'reauthConnector', input: { id: input.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof expireInput>>),
    workspace.registerAction('reauthConnector', {
      authority: 'routine', actionClass: 'workforce', input: refInput,
      plan(input, actor) {
        // A member signs in; an agent cannot approve its own access.
        if (actor.kind === 'agent') throw forbidden('approve.own', { kind: PLUGIN_KIND, id: EntityId(input.id) })
        requireManager(ctx, actor)
        const { row, server } = connectorOf(input.id)
        if (row['conn'] !== 'signin' && row['conn'] !== 'error') throw invalid('connector.no-reauth', { id: input.id })
        return {
          target: { kind: PLUGIN_KIND, id: row.id, label: row['name'] as string },
          text: { key: 'people.connector-reauthorized', params: { name: row['name'] as string } },
          async apply() {
            const runtime = ctx.mcpResources
            const sign = row['oauth'] === true ? await translate(() => runtime.oauth(server).begin()) : undefined
            if (sign?.status === 'redirect') return { value: redirect(sign.authorizationUrl), patches: [] }
            if (sign === undefined) await translate(() => runtime.reconnect(server))
            const expired = domain.table('connector').get(server)
            await domain.transaction((tx) => { tx.table('connector').delete(server) })
            if (expired !== undefined) await settleAlert(actor, expired.itemId)
            return { value: { status: 'authorized' } as JsonValue, patches: [await put(actor, input.id)] }
          },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof refInput>>),
  ]
}

/**
 * Register the `plugin` kind with `installPlugin`, `removePlugin`, `setPluginEnabled`, `expireConnectorAuth`, and
 * `reauthConnector`.
 * @param env - services and revision counters.
 * @param catalog - the snapshot the kind serves, from {@link loadCatalog}.
 * @returns one disposer that removes the registrations.
 */
export function registerPlugins(env: PeopleEnv, catalog: Catalog): () => void {
  const disposers = [
    env.ctx.workspaceDomain.registerKind(PLUGIN_KIND, {
      list: (filter, actor) => {
        const wanted = filter.where?.['kind']
        return pageOf(catalog.rows().filter(row => wanted === undefined || row['kind'] === wanted).map(row => entityOf(env, actor, row)), filter)
      },
      get: (id, actor) => {
        const row = catalog.rows().find(item => item.id === id)
        return row === undefined ? undefined : entityOf(env, actor, row)
      },
    }),
    ...registerBundleActions(env, catalog),
    ...registerConnectorActions(env, catalog),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
