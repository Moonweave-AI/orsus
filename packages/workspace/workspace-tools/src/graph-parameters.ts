/** Bounded Project Graph navigation arguments; identity is supplied by the calling Session. */
const text = { type: 'string' } as const
const requiredText = { ...text, required: true } as const
const edgeKinds = { type: 'array', items: { type: 'string', enum: ['CONTAINS', 'PART_OF', 'DEPENDS_ON', 'DELIVERS_TO', 'ASSIGNED_TO', 'HAS_ROLE', 'EXECUTED_BY', 'USES', 'PRODUCES', 'REVIEWS', 'SUPPORTED_BY', 'BLOCKED_BY', 'SUPERSEDES'] } } as const
const nodeKinds = { type: 'array', items: { type: 'string', enum: ['project', 'plan', 'phase', 'milestone', 'task', 'member', 'project-role', 'run', 'review', 'data-reference', 'checkpoint', 'decision'] } } as const
const scope = { spaceId: requiredText, projectId: requiredText } as const
const page = { history: { type: 'boolean', description: 'Include retained historical nodes and versions; overview defaults to current facts.' },
  limit: { type: 'integer', description: 'Maximum combined records, 1–100.' },
  maxBytes: { type: 'integer', description: 'Complete UTF-8 JSON response budget, including metadata.' },
  cursor: text, ifRevision: text } as const
const direction = { type: 'string', enum: ['in', 'out', 'both'] } as const

/** Explicit graph queries; none permits changing acceptance or creating arbitrary graph edges. */
export const graphParameters = {
  projectGraphOverview: { ...scope, ...page, query: text, nodeKinds, edgeKinds, ownerId: text, phaseId: text, state: text },
  projectGraphExpand: { ...scope, ...page, focus: requiredText, direction,
    depth: { type: 'integer' }, nodeKinds, edgeKinds: edgeKinds },
  projectGraphInspect: { ...scope, ...page, nodeId: requiredText },
  projectGraphPath: { ...scope, ...page, from: requiredText, to: requiredText, direction,
    edgeKinds: edgeKinds, maxDepth: { type: 'integer' } },
  projectGraphChanges: { ...scope, ...page, since: requiredText },
  projectExecutionNext: { ...scope, ...page },
  projectCheckpoint: { ...scope, ...page, requestId: text, title: text, checkpointId: text },
} as const
