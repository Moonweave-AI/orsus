/** Closed semantic arguments for the four Cantilune tool groups. @module dsh-cantilune-tools/parameters */

import { dataParameters } from './data-parameters.ts'
import { graphParameters } from './graph-parameters.ts'

const text = { type: 'string' } as const
const requiredText = { type: 'string', required: true } as const
const strings = { type: 'array', items: text } as const
const revision = { type: 'integer' } as const
const requestId = { type: 'string', required: true, description: 'Stable idempotency key; reuse only with identical arguments.' } as const
const pageRevision = { type: 'string', description: 'Opaque expectedRevision returned by canti_content_read or canti_content_find; revisionId identifies the body separately.' } as const
const pagination = { cursor: text, limit: { type: 'integer', description: 'Maximum items, from 1 to 100.' } } as const
const resource = {
  type: 'object', additionalProperties: false,
  properties: { id: requiredText, type: { type: 'string', enum: ['mount', 'page', 'repository', 'experiment', 'external'], required: true },
    objectId: requiredText, label: requiredText, version: { oneOf: [text, { type: 'null' }] } },
} as const
const project = {
  type: 'object', additionalProperties: false,
  properties: { title: text, description: text, health: { type: 'string', enum: ['on_track', 'needs_attention', 'at_risk', 'unknown'] },
    leadPersonId: { oneOf: [text, { type: 'null' }] }, memberPersonIds: strings,
    agentBindings: { type: 'array', items: { type: 'object', additionalProperties: false,
      properties: { agentId: requiredText, role: requiredText } } } },
} as const
const plan = {
  type: 'object', additionalProperties: false,
  properties: {
    goal: requiredText,
    phases: { type: 'array', required: true, items: { type: 'object', additionalProperties: false,
      properties: { id: requiredText, title: requiredText, dependsOn: strings, acceptance: strings, taskIds: strings } } },
    milestones: { type: 'array', items: { type: 'object', additionalProperties: false,
      properties: { id: requiredText, title: requiredText, phaseId: { oneOf: [text, { type: 'null' }] }, acceptance: strings, taskIds: strings } } },
    acceptanceRules: strings,
    taskBlueprints: { type: 'array', items: { type: 'object', additionalProperties: false,
      properties: { id: requiredText, title: requiredText, objective: requiredText, acceptance: strings } } },
  },
} as const
const planFields = { action: { type: 'string', enum: ['create_draft', 'revise_draft', 'activate'], required: true },
  plan, expectedRevision: { ...revision, required: true }, requestId } as const
const sourceRef = {
  type: 'object', additionalProperties: false,
  properties: { spaceId: requiredText, nodeId: requiredText,
    revision: { ...text, description: 'Exact full revisionId from the native read result; never abbreviate it. Omit to select the permitted revision.' }, blockId: text,
    source: { type: 'object', additionalProperties: false, properties: {
      provider: { type: 'string', enum: ['cantilune', 'filesystem', 'git', 'external'], required: true }, locator: requiredText,
    } } },
} as const
const readRef = { ...sourceRef, properties: { ...sourceRef.properties,
  range: { type: 'object', additionalProperties: false, properties: {
    start: { type: 'integer', required: true, description: 'Nonnegative inclusive character offset in the selected body or text block.' },
    end: { type: 'integer', required: true, description: 'Absolute exclusive character offset, not a length; must be at least start and within the selected body or text block.' },
  } },
} } as const
const block = {
  type: 'object', additionalProperties: false,
  properties: { id: requiredText,
    type: { type: 'string', enum: ['paragraph', 'heading', 'list', 'code', 'todo', 'divider', 'equation', 'reference', 'image', 'video', 'file'], required: true },
    text, level: { type: 'integer', enum: [1, 2, 3] }, ordered: { type: 'boolean' }, checked: { type: 'boolean' },
    language: { oneOf: [text, { type: 'null' }] }, pageId: text, uri: text, title: text,
  },
} as const
const contentProperties = {
  type: 'object', additionalProperties: false,
  properties: { title: text, tags: strings, favorite: { type: 'boolean' },
    dueAt: { oneOf: [text, { type: 'null' }] }, locked: { type: 'boolean' },
    icon: { oneOf: [text, { type: 'null' }] }, cover: { oneOf: [text, { type: 'null' }] } },
} as const
const taskFields = {
  type: 'object', additionalProperties: false,
  properties: { title: text, objective: text, acceptanceCriteria: strings, expectedOutputs: strings,
    dueAt: { oneOf: [text, { type: 'null' }] }, weight: { type: 'number' }, collaboratorIds: strings,
    priority: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
    budget: { oneOf: [{ type: 'object', additionalProperties: false, properties: { currency: requiredText,
      amount: { type: 'number', required: true } } }, { type: 'null' }] },
    outputPageId: { oneOf: [text, { type: 'null' }],
      description: 'Primary existing output destination. It must match declared whole-page outputRefs; multiple destinations require this explicit primary. Every declared destination needs a candidate on that exact page.' } },
} as const
const assignee = { oneOf: [{ type: 'object', additionalProperties: false,
  properties: { principalId: requiredText } }, { type: 'null' }] } as const

/** Parameter maps are shared by native execution and generated programmatic tool types. */
export const parameters = {
  ...dataParameters,
  ...graphParameters,
  spaceQuery: { view: { type: 'string', enum: ['current', 'list', 'get'], required: true }, spaceId: text, ...pagination },
  spaceApply: { action: { type: 'string', enum: ['create', 'update', 'archive', 'restore'], required: true }, spaceId: text,
    changes: { type: 'object', additionalProperties: false, properties: { title: text } }, expectedRevision: revision, requestId },
  teamQuery: { spaceId: requiredText, view: { type: 'string', enum: ['list', 'get'], required: true }, memberId: text,
    kind: { type: 'string', enum: ['human', 'ai'] }, status: { type: 'string', enum: ['active', 'paused', 'archived'] }, query: text, ...pagination },
  teamApply: { spaceId: requiredText, action: { type: 'string', enum: ['create'], required: true },
    profile: { type: 'object', additionalProperties: false, required: true, properties: {
      name: requiredText, duty: requiredText, instructions: requiredText,
      modelId: { ...requiredText, description: 'Explicit available provider/model identifier; use the current model unless the user requests another available model.' },
      toolPreset: { ...requiredText, description: 'Existing permission preset no broader than the current conversation permits.' },
      mayOwnTasks: { type: 'boolean', required: true },
    } }, requestId },
  activityUndo: { spaceId: requiredText, activityId: requiredText, requestId },
  projectQuery: { view: { type: 'string', enum: ['list', 'get', 'overview', 'graph'], required: true }, spaceId: requiredText, projectId: text,
    focus: { ...text, description: 'Graph node id returned by graph; restrict to that node and its immediate neighbors. Omit for the project graph.' },
    ifRevision: { ...text, description: 'Previous graphRevision for the same focus. Unchanged graphs return no repeated nodes or edges. Omit while paginating.' },
    maxChars: { type: 'integer', description: 'Graph only: complete JSON result character budget, 1024–50000; default 12000. limit bounds nodes plus edges per page.' },
    filters: { type: 'object', additionalProperties: false, properties: { status: { type: 'string', enum: ['active', 'archived'] }, query: text } }, ...pagination },
  projectApply: { action: { type: 'string', enum: ['create', 'update', 'bind_resource', 'unbind_resource', 'archive', 'restore'], required: true },
    spaceId: requiredText, projectId: text, project, resource, resourceId: text, expectedRevision: revision, requestId },
  projectPlan: { projectId: requiredText, ...planFields },
  contentFind: { spaceId: requiredText, operation: { type: 'string', enum: ['search', 'browse', 'relations'] },
    scope: { type: 'object', additionalProperties: false, properties: {
      type: { type: 'string', enum: ['project', 'folder', 'collection'], required: true }, nodeId: requiredText } }, query: text,
    types: { type: 'array', items: { type: 'string', enum: ['page', 'project', 'task', 'file_ref', 'external_ref', 'collection'] } },
    sort: { type: 'string', enum: ['title', 'updated_desc', 'created_desc'] }, ...pagination },
  contentRead: { refs: { type: 'array', items: readRef, required: true },
    view: { type: 'string', enum: ['metadata', 'outline', 'content', 'relations'], required: true },
    limit: { type: 'integer', description: 'Maximum total content characters, from 1 to 100000.' } },
  contentEdit: { action: { type: 'string', enum: ['create', 'patch', 'set_properties', 'restore_revision'], required: true },
    spaceId: requiredText, nodeId: text, parentNodeId: text, title: text, text,
    blocks: { type: 'array', items: block },
    patches: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
      operation: { type: 'string', enum: ['insert', 'replace', 'delete', 'move'], required: true },
      blockId: { ...requiredText, description: 'Stable addressed block id; inserted or replacement block.id must match it.' },
      beforeBlockId: { ...text, description: 'Insert or move before this block. Omit to append at the document root.' }, block,
    } } }, properties: contentProperties, revisionId: text, expectedRevision: pageRevision, requestId },
  contentOrganize: { action: { type: 'string', enum: ['move', 'copy', 'link', 'unlink', 'trash', 'restore', 'file_move', 'file_copy', 'file_trash'], required: true },
    targetId: { ...requiredText, description: 'Source node; link and unlink change this writable node\'s outgoing references.' },
    destination: { type: 'object', additionalProperties: false,
      properties: { spaceId: text,
        parentNodeId: { ...text, description: 'New parent for move/copy, or readable target for link. Omit only for an explicitly authorized root.' },
        path: text } },
    referenceId: { ...text, description: 'Outgoing reference id returned by link; required by unlink.' },
    reference: { type: 'object', additionalProperties: false, description: 'For link: reference meaning and optional exact target revision and block. Omission pins the permitted target revision as a citation.',
      properties: { kind: { type: 'string', enum: ['cite', 'embed', 'input', 'output', 'source'] }, revision: text, blockId: text } },
    expectedRevision: { ...pageRevision, required: true }, requestId },
  taskQuery: { view: { type: 'string', enum: ['list', 'get', 'graph', 'progress', 'inbox'], required: true },
    spaceId: requiredText, taskId: text, projectId: text,
    filters: { type: 'object', additionalProperties: false, properties: { assigneeId: text,
      status: { type: 'string', enum: ['draft', 'ready', 'running', 'blocked', 'paused', 'awaiting_review', 'completed', 'canceled'] } } }, ...pagination },
  taskApply: { action: { type: 'string', enum: ['create', 'update', 'assign', 'relate'], required: true },
    taskId: text, spaceId: requiredText, task: taskFields, projectIds: strings, primaryProjectId: { oneOf: [text, { type: 'null' }] },
    parentTaskId: text, assignee,
    relations: { type: 'object', additionalProperties: false, properties: {
      dependencyTaskIds: { ...strings, description: 'Legacy prerequisite IDs; each requires acceptance. Cannot accompany dependencies.' },
      dependencies: { type: 'array', description: 'Explicit prerequisites. submitted requires a current candidate submission; accepted requires completion. Cannot accompany dependencyTaskIds.',
        items: { type: 'object', additionalProperties: false, properties: { taskId: requiredText,
          requires: { type: 'string', enum: ['submitted', 'accepted'], required: true } } } },
      inputRefs: { type: 'array', items: sourceRef },
      outputRefs: { type: 'array', items: sourceRef,
        description: 'Whole-page references without revision or blockId declare writable output destinations; each requires current delegated write access and a candidate on that exact page. One destination resolves outputPageId; multiple require an explicit matching primary outputPageId. Revision/block references are evidence only.' } } },
    expectedRevision: revision, requestId },
  taskPlan: { taskId: requiredText, ...planFields },
  taskTransition: { taskId: requiredText, transition: { type: 'string',
    enum: ['ready', 'start', 'block', 'pause', 'resume', 'request_review', 'cancel', 'reopen'], required: true },
  reason: text, expectedRevision: { ...revision, required: true }, requestId },
  reviewDecide: { reviewId: requiredText, decision: { type: 'string', enum: ['approve', 'reject', 'request_changes'], required: true },
    expectedRevision: { ...revision, required: true }, comment: text,
    criterionResults: { type: 'array', description: 'For decisionProtocolVersion 2 reviews, use the supplied exact criterion IDs. Approve requires every criterion exactly once, all passed, each with retained exact evidence; unassessed criteria remain undetermined on request_changes.',
      items: { type: 'object', additionalProperties: false, properties: {
        criterionId: requiredText, status: { type: 'string', enum: ['passed', 'failed', 'undetermined'], required: true },
        evidence: { type: 'array', required: true, items: { type: 'object', additionalProperties: false,
          properties: { pageId: requiredText, revisionId: requiredText } } }, comment: requiredText } } },
    findings: { type: 'array', description: 'Blocking defects only. Approve requires findings: []; put nonblocking suggestions in comment. Reject or request_changes requires at least one concrete blocking finding.', items: { type: 'object', additionalProperties: false, properties: { code: requiredText, message: requiredText, sourceTaskId: { type: 'string', description: 'Only for a full project execution: the original upstream business task whose output must be repaired. Omit for defects confined to this candidate report. Never use it for unrelated tasks or verification-only execution.' } } } }, requestId },
  agentDispatch: { taskId: requiredText, agentProfile: requiredText,
    mode: { type: 'string', enum: ['spawn', 'fork'], description: 'Choose fresh native delegation or a completed-context fork. Omit for fresh delegation. Supply sessionId instead to continue a compatible existing conversation; mode and sessionId are exclusive.' },
    projectBindingId: { ...requiredText, description: 'Existing resource binding id, or an associated logical projectId without an additional filesystem workspace selection. Session directory and current filesystem permissions still apply.' },
    sessionId: { ...text, description: 'Explicit existing conversation owned by this authorizer and the selected member; omit to start a new Session.' },
    inputRefs: { type: 'array', items: sourceRef, required: true },
    limits: { type: 'object', additionalProperties: false,
      properties: { maxTokens: { type: 'integer' } } }, requestId },
  agentObserve: { taskId: text, attemptId: text, view: { type: 'string', enum: ['summary', 'timeline', 'logs', 'results'], required: true }, ...pagination },
  agentControl: { attemptId: requiredText, action: { type: 'string', enum: ['message', 'cancel', 'resume_if_supported', 'retry'], required: true },
    payload: { type: 'object', additionalProperties: false, properties: { message: text, reason: text } },
    expectedRevision: { ...revision, required: true }, requestId },
  artifactSubmit: { taskId: requiredText, attemptId: requiredText,
    files: { type: 'array', description: 'Retain bounded real files from this attempt Session current directory; no mount required. Read-only Sessions cannot import files.',
      items: { type: 'object', additionalProperties: false, properties: { path: requiredText, evidence: text } } },
    items: { type: 'array', required: true, items: { type: 'object', additionalProperties: false,
      properties: { sourceRef: { ...sourceRef, required: true },
        kind: { type: 'string', enum: ['page', 'file', 'experiment', 'changeset'], required: true }, revision: requiredText, evidence: text } } }, requestId },
  reviewRequest: { taskId: requiredText, reviewerAgentId: requiredText,
    evidence: { type: 'string', enum: ['selected', 'working'], description: 'Defaults to selected immutable evidence. Use working only for an explicitly requested review of current working outputs; preserves fixed input evidence.' },
    expectedCandidateId: { ...text, description: 'Required for working: current selected candidate identity from task inspection, compared before selecting working output revisions.' }, requestId },
  projectRun: { action: { type: 'string', enum: ['start', 'observe', 'pause', 'resume', 'cancel'], required: true },
    projectId: requiredText, reviewerAgentId: text, deliveryAgentId: text, projectRunId: text, expectedRevision: revision, requestId },
} as const
