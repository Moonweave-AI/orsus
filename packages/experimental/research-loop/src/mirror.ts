/**
 * Optional Space project mirror adapter (`ctx.workspaceDomain`) projecting a campaign's world-model page
 * and nodes/edges databases into a Space, with a clean no-op fallback when Space is unmounted.
 * @module @moonweaveai/cantilune-experimental-research-loop/mirror
 */

import type { WorkspaceActor, WorkspaceDomainService } from '@moonweaveai/cantilune-experimental-workspace-domain'
import type { CampaignSnapshot, CampaignSpaceMirrorRefs, SpaceMirrorPort } from './types.ts'

/** No-op Space mirror used when Space or `ctx.workspaceDomain` is unmounted (for example headless unit runs). */
export const noopSpaceMirror: SpaceMirrorPort = {
  syncCampaign: () => Promise.resolve(undefined),
}

/**
 * Render a deterministic Markdown world-model summary for a Space page mirroring the campaign graph.
 * @param snapshot - current campaign snapshot.
 * @returns Markdown page body.
 */
export function renderWorldModelMarkdown(snapshot: CampaignSnapshot): string {
  const { campaign, nodes, edges } = snapshot
  const lines: string[] = [
    `# ${campaign.title}`,
    '',
    `- **Campaign ID:** \`${campaign.id}\``,
    `- **Status:** \`${campaign.status}\``,
    `- **Active Frame:** \`${campaign.activeFrameNodeId}\``,
    `- **Question:** ${campaign.question}`,
  ]
  if (campaign.asOf !== undefined) {
    lines.push(`- **Point-in-Time Cutoff (\`asOf\`):** \`${campaign.asOf}\``)
  }
  lines.push('', `## Nodes (${nodes.length})`, '')
  for (const node of nodes) {
    const score = node.score === undefined ? '' : ` (score: ${node.score})`
    lines.push(`- [\`${node.status}\`] **${node.kind}** \`${node.id}\` — ${node.title}${score}`)
  }
  lines.push('', `## Edges (${edges.length})`, '')
  for (const edge of edges) {
    lines.push(`- \`${edge.fromNodeId}\` --${edge.kind}--> \`${edge.toNodeId}\``)
  }
  return lines.join('\n')
}

function extractCreatedId(result: unknown): string | undefined {
  if (typeof result !== 'object' || result === null) return undefined
  const record = result as { readonly status?: unknown; readonly value?: unknown }
  if (record.status !== 'applied') return undefined
  const value = record.value
  if (typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string') {
    return value.id
  }
  return undefined
}

/**
 * Build a {@link SpaceMirrorPort} over an optional mounted `ctx.workspaceDomain` service.
 * Creates or updates a Space project, world-model page, and nodes/edges database docs when `workspaceDomain`
 * and the required `project`/`doc` actions are registered; returns `undefined` cleanly when unmounted.
 * @param getWorkspaceDomain - lazy lookup for `ctx.get('workspaceDomain')`.
 * @param actorOf - derives the `WorkspaceActor` for a campaign snapshot.
 * @returns a Space mirror port safe to call in headless or full-Space hosts.
 */
export function createWorkspaceDomainMirror(
  getWorkspaceDomain: () => WorkspaceDomainService | undefined,
  actorOf: (snapshot: CampaignSnapshot) => WorkspaceActor | undefined,
): SpaceMirrorPort {
  return {
    async syncCampaign(snapshot: CampaignSnapshot): Promise<CampaignSpaceMirrorRefs | undefined> {
      const spaceId = snapshot.campaign.spaceMirror?.spaceId
      if (spaceId === undefined) return undefined
      const workspace = getWorkspaceDomain()
      if (workspace === undefined) return undefined
      const actor = actorOf(snapshot)
      if (actor === undefined) return undefined
      const actions = new Set(workspace.listActions())
      if (!actions.has('project.create') || !actions.has('doc.create')) {
        return snapshot.campaign.spaceMirror
      }

      const existing = snapshot.campaign.spaceMirror
      let projectId = existing?.projectId
      if (projectId === undefined || projectId.startsWith('pending:')) {
        const res = await workspace.act('project.create', {
          name: snapshot.campaign.title,
          description: snapshot.campaign.question,
        }, actor)
        projectId = extractCreatedId(res) ?? `project:${snapshot.campaign.id}`
      }

      let worldModelDocId = existing?.worldModelDocId
      const worldModelBody = renderWorldModelMarkdown(snapshot)
      if (worldModelDocId === undefined || worldModelDocId.startsWith('pending:')) {
        const res = await workspace.act('doc.create', {
          title: `${snapshot.campaign.title} — World Model`,
          kind: 'page',
          content: worldModelBody,
        }, actor)
        worldModelDocId = extractCreatedId(res) ?? `world-model:${snapshot.campaign.id}`
      } else if (actions.has('doc.update')) {
        await workspace.act('doc.update', {
          id: worldModelDocId,
          content: worldModelBody,
        }, actor)
      }

      let nodesDbDocId = existing?.nodesDbDocId
      if (nodesDbDocId === undefined || nodesDbDocId.startsWith('pending:')) {
        const res = await workspace.act('doc.create', {
          title: `${snapshot.campaign.title} — Nodes`,
          kind: 'db',
        }, actor)
        nodesDbDocId = extractCreatedId(res) ?? `nodes-db:${snapshot.campaign.id}`
      }

      let edgesDbDocId = existing?.edgesDbDocId
      if (edgesDbDocId === undefined || edgesDbDocId.startsWith('pending:')) {
        const res = await workspace.act('doc.create', {
          title: `${snapshot.campaign.title} — Edges`,
          kind: 'db',
        }, actor)
        edgesDbDocId = extractCreatedId(res) ?? `edges-db:${snapshot.campaign.id}`
      }

      return {
        spaceId,
        projectId,
        worldModelDocId,
        nodesDbDocId,
        edgesDbDocId,
      }
    },
  }
}
