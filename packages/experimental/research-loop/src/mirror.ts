/**
 * Optional Space mirror (`ctx.workspaceDomain`): keeps one project, one "World Model" page and two databases (nodes and
 * edges) of a Space in step with a campaign. It runs through the Space's own actions, so their access rules, approvals
 * and activity log apply. What a person removed stays removed, and text a person added to the page stays.
 * @module @moonweaveai/orsus-experimental-research-loop/mirror
 */

import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { ActResult, EntityId, WorkspaceActor, WorkspaceDomainService, WorkspaceEntity } from '@moonweaveai/orsus-experimental-workspace-domain'
import type { CampaignNodeStatus } from './ids.ts'
import type { CampaignSnapshot, CampaignSpaceMirrorRefs, SpaceMirrorFailure, SpaceMirrorPart, SpaceMirrorPort } from './types.ts'

/** No-op Space mirror used when Space or `ctx.workspaceDomain` is unmounted (for example headless unit runs). */
export const noopSpaceMirror: SpaceMirrorPort = {
  syncCampaign: () => Promise.resolve(undefined),
}

/** Heading of the page section the mirror writes; the rest of the page belongs to its readers. */
const SECTION_HEADING = 'Research state'

/**
 * Render the "Research state" section of a campaign's World Model page.
 * @param snapshot - current campaign snapshot.
 * @returns the Markdown section, starting with its level-two heading.
 */
export function renderWorldModelMarkdown(snapshot: CampaignSnapshot): string {
  const { campaign, nodes, edges } = snapshot
  const titles = new Map(nodes.map(node => [node.id, node.title]))
  const lines: string[] = [
    `## ${SECTION_HEADING}`,
    '',
    `- **Question:** ${campaign.question}`,
    `- **Status:** ${campaign.status}`,
    `- **Current frame:** ${titles.get(campaign.activeFrameNodeId) ?? campaign.activeFrameNodeId}`,
    ...campaign.asOf === undefined ? [] : [`- **Only sources up to:** ${campaign.asOf}`],
    '',
    `### Steps (${nodes.length})`,
    '',
    ...nodes.map(node => `- **${node.title}** — ${node.kind}, ${node.status}${node.score === undefined ? '' : `, score ${node.score}`}`),
    '',
    `### Links (${edges.length})`,
    '',
    ...edges.map(edge => `- ${titles.get(edge.fromNodeId) ?? edge.fromNodeId} — ${edge.kind} — ${titles.get(edge.toNodeId) ?? edge.toNodeId}`),
  ]
  return lines.join('\n').trimEnd()
}

/** Database row as the mirror writes it; a person may change every other field of the row. */
interface MirrorRow {
  readonly id: string
  readonly title: string
  readonly status?: string
  readonly date?: string
  readonly values: Readonly<Record<string, string | number>>
}

const ROW_STATUS: Readonly<Record<CampaignNodeStatus, string>> = {
  planned: 'todo', running: 'progress', blocked: 'blocked', suspended: 'blocked', stale: 'review',
  completed: 'done', falsified: 'done', retracted: 'done', excluded: 'done',
}

const NAME_COLUMN = { id: 'name', name: 'Name', type: 'text', show: true, locked: true } as const
const text = (id: string, name: string) => ({ id, name, type: 'text', show: true }) as const

const NODE_COLUMNS = [
  NAME_COLUMN, { id: 'status', name: 'Status', type: 'select', show: true }, text('kind', 'Kind'), text('state', 'Research state'),
  { id: 'score', name: 'Score', type: 'number', show: true }, text('summary', 'Summary'), { id: 'date', name: 'Started', type: 'date', show: true },
] as const
const EDGE_COLUMNS = [NAME_COLUMN, text('kind', 'Kind'), text('reason', 'Reason')] as const

const nodeRows = ({ nodes }: CampaignSnapshot): MirrorRow[] => nodes.map(node => ({
  id: node.id,
  title: node.title,
  status: ROW_STATUS[node.status],
  date: new Date(node.createdAt).toISOString().slice(0, 10),
  values: { kind: node.kind, state: node.status, summary: node.summary, ...node.score === undefined ? {} : { score: node.score } },
}))

const edgeRows = ({ nodes, edges }: CampaignSnapshot): MirrorRow[] => {
  const titles = new Map(nodes.map(node => [node.id, node.title]))
  return edges.map(edge => ({
    id: edge.id,
    title: `${titles.get(edge.fromNodeId) ?? edge.fromNodeId} → ${titles.get(edge.toNodeId) ?? edge.toNodeId}`,
    values: { kind: edge.kind, ...edge.reason === undefined ? {} : { reason: edge.reason } },
  }))
}

/** One call of a Space action. */
interface Operation {
  readonly action: string
  readonly input: Readonly<Record<string, unknown>>
}

const fingerprint = (operation: Operation): string =>
  createHash('sha256').update(JSON.stringify([operation.action, operation.input])).digest('hex').slice(0, 16)

const isPending = (id: string): boolean => id.startsWith('pending:')

/** Stored rows of a database entity, by row id. */
function storedRows(entity: WorkspaceEntity): Map<string, Readonly<Record<string, unknown>>> {
  const db = entity['db'] as { readonly rows?: readonly Readonly<Record<string, unknown>>[] } | undefined
  return new Map((db?.rows ?? []).map(row => [String(row['id']), row]))
}

/** Calls that bring a database's mirrored rows to the campaign's state; rows a person added are left alone. */
function rowOperations(docId: string, entity: WorkspaceEntity, wanted: readonly MirrorRow[], idPrefix: string): Operation[] {
  const stored = storedRows(entity)
  const operations: Operation[] = []
  for (const { id, ...fields } of wanted) {
    const row = stored.get(id)
    if (row === undefined) { operations.push({ action: 'createDbRow', input: { docId, rowId: id, ...fields } }); continue }
    const values = (row['values'] ?? {}) as Readonly<Record<string, unknown>>
    const changedValues = Object.fromEntries(Object.entries(fields.values).filter(([key, value]) => !isDeepStrictEqual(values[key], value)))
    const patch = {
      ...row['title'] === fields.title ? {} : { title: fields.title },
      ...fields.status === undefined || row['status'] === fields.status ? {} : { status: fields.status },
      ...Object.keys(changedValues).length === 0 ? {} : { values: changedValues },
    }
    if (Object.keys(patch).length > 0) operations.push({ action: 'updateDbRow', input: { docId, rowId: id, patch } })
  }
  const ids = new Set(wanted.map(row => row.id))
  const rowIds = [...stored.keys()].filter(id => id.startsWith(idPrefix) && !ids.has(id))
  if (rowIds.length > 0) operations.push({ action: 'deleteDbRows', input: { docId, rowIds } })
  return operations
}

/** One run of the mirror over one campaign. */
class MirrorRun {
  readonly failures: SpaceMirrorFailure[] = []

  constructor(
    private readonly workspace: WorkspaceDomainService,
    private readonly actor: WorkspaceActor,
    private readonly campaignId: string,
    private readonly earlier: readonly SpaceMirrorFailure[],
  ) {}

  fail(part: SpaceMirrorPart, status: SpaceMirrorFailure['status'], reason: string, operation?: Operation): void {
    this.failures.push({ part, status, reason, ...operation === undefined ? {} : { operation: fingerprint(operation) } })
  }

  /** Run one action. A call that failed before is not repeated until it would be a different call, so nobody is asked twice. */
  async run(part: SpaceMirrorPart, operation: Operation): Promise<Extract<ActResult, { readonly ok: true }> | undefined> {
    const before = this.earlier.find(failure => failure.part === part && failure.operation === fingerprint(operation))
    if (before !== undefined) { this.failures.push(before); return undefined }
    let result: ActResult
    try {
      result = await this.workspace.act(operation.action, operation.input, this.actor)
    } catch (error) {
      this.fail(part, 'error', error instanceof Error ? error.message : String(error), operation); return
    }
    if (result.ok) return result
    this.fail(part, result.status, result.reason.key, operation)
    return undefined
  }

  read(kind: 'project' | 'doc', id: string): WorkspaceEntity | undefined {
    const entity = this.workspace.get(kind, id as EntityId, this.actor)
    return entity === undefined || entity['trashed'] === true || entity['status'] === 'trashed' ? undefined : entity
  }

  /** The project of the campaign: created once under an id of its own. */
  async project(known: string, title: string, description: string): Promise<string> {
    const id = `research-${this.campaignId}`
    if (this.read('project', isPending(known) ? id : known) !== undefined) return isPending(known) ? id : known
    if (!isPending(known)) { this.fail('project', 'removed', 'project.not-found'); return known }
    // Two campaigns may have the same title; a Space takes each project name once.
    const taken = new Set(this.workspace.query('project', {}, this.actor).items
      .flatMap(({ name }) => typeof name === 'string' ? [name.toLowerCase()] : []))
    let name = title
    for (let number = 2; taken.has(name.toLowerCase()); number += 1) name = `${title} ${number}`
    return await this.run('project', { action: 'createProject', input: { id, name, description } }) === undefined ? known : id
  }

  /** A page or database of the campaign: created once and linked to the project. */
  async doc(
    part: SpaceMirrorPart, known: string, projectId: string, input: Readonly<Record<string, unknown>> & { readonly title: string },
  ): Promise<string> {
    if (!isPending(known)) return known
    const created = await this.run(part, { action: 'createDoc', input: { ...input, requestId: `research:${this.campaignId}:${part}` } })
    if (created === undefined) return known
    const { id } = created.value as { readonly id: string }
    if (!isPending(projectId) && this.read('project', projectId) !== undefined) {
      await this.run(part, { action: 'setDocMeta', input: { id, project: projectId } })
    }
    return id
  }

  /** Run a part's calls in order and stop it at the first one that did not apply. */
  async all(part: SpaceMirrorPart, operations: readonly Operation[]): Promise<void> {
    for (const operation of operations) if (await this.run(part, operation) === undefined) return
  }
}

/**
 * Build a {@link SpaceMirrorPort} over an optional mounted `ctx.workspaceDomain` service.
 * @param getWorkspaceDomain - lazy lookup for `ctx.get('workspaceDomain')`.
 * @param actorOf - derives the `WorkspaceActor` for a campaign snapshot.
 * @returns a mirror that resolves to the Space handles and to what could not be written; it never rejects for a refused call.
 */
export function createWorkspaceDomainMirror(
  getWorkspaceDomain: () => WorkspaceDomainService | undefined,
  actorOf: (snapshot: CampaignSnapshot) => WorkspaceActor | undefined,
): SpaceMirrorPort {
  return {
    async syncCampaign(snapshot: CampaignSnapshot): Promise<CampaignSpaceMirrorRefs | undefined> {
      const { campaign } = snapshot
      const known = campaign.spaceMirror
      const actor = actorOf(snapshot)
      if (known === undefined || actor === undefined) return undefined
      const workspace = getWorkspaceDomain()
      const { failures: earlier = [], ...refs } = known
      if (workspace === undefined || !['project', 'doc'].every(kind => workspace.listKinds().includes(kind))) {
        return { ...refs, failures: [{ part: 'space', status: 'unavailable', reason: 'space.unavailable' }] }
      }

      const run = new MirrorRun(workspace, actor, campaign.id, earlier)
      const projectId = await run.project(known.projectId, campaign.title, campaign.question)
      const section = renderWorldModelMarkdown(snapshot)
      const page = await run.doc('worldModel', known.worldModelDocId, projectId, {
        title: `${campaign.title} — World Model`, kind: 'page', text: section,
      })
      const nodes = nodeRows(snapshot)
      const edges = edgeRows(snapshot)
      const nodesDb = await run.doc('nodes', known.nodesDbDocId, projectId, { title: `${campaign.title} — Steps`, kind: 'db', schema: NODE_COLUMNS, rows: nodes })
      const edgesDb = await run.doc('edges', known.edgesDbDocId, projectId, { title: `${campaign.title} — Links`, kind: 'db', schema: EDGE_COLUMNS, rows: edges })

      if (!isPending(page)) {
        const entity = run.read('doc', page)
        const body = typeof entity?.['body'] === 'string' ? entity['body'] : ''
        if (entity === undefined) run.fail('worldModel', 'removed', 'doc.not-found')
        else if (!new RegExp(`^#{1,6} ${SECTION_HEADING}\\s*$`, 'mu').test(body)) run.fail('worldModel', 'removed', 'doc.section-not-found')
        else if (!body.includes(section)) {
          await run.all('worldModel', [{ action: 'writeDoc', input: { id: page, mode: 'replace-section', sectionHeading: SECTION_HEADING, text: section } }])
        }
      }
      for (const [part, id, rows, prefix] of [['nodes', nodesDb, nodes, 'node-'], ['edges', edgesDb, edges, 'edge-']] as const) {
        if (isPending(id)) continue
        const entity = run.read('doc', id)
        if (entity === undefined) run.fail(part, 'removed', 'doc.not-found')
        else await run.all(part, rowOperations(id, entity, rows, prefix))
      }
      return {
        spaceId: known.spaceId,
        ...known.actor === undefined ? {} : { actor: known.actor },
        projectId, worldModelDocId: page, nodesDbDocId: nodesDb, edgesDbDocId: edgesDb,
        ...run.failures.length === 0 ? {} : { failures: run.failures },
      }
    },
  }
}
