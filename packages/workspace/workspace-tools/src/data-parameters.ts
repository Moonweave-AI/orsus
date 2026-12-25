/** Bounded, identity-free model arguments for the unified Data Tree. @module orsus-workspace-tools/data-parameters */

const text = { type: 'string' } as const
const requiredText = { ...text, required: true } as const
const target = { type: 'object', additionalProperties: false, properties: {
  sourceKind: requiredText, scopeId: requiredText, objectId: requiredText,
} } as const
const reference = { type: 'object', additionalProperties: false, properties: {
  target: { ...target, required: true },
  selection: { required: true, oneOf: [
    { type: 'object', additionalProperties: false, properties: { mode: { type: 'string', enum: ['current'], required: true } } },
    { type: 'object', additionalProperties: false, properties: {
      mode: { type: 'string', enum: ['pinned'], required: true }, versionId: requiredText,
    } },
  ] },
  anchor: { type: 'object', additionalProperties: false, properties: { kind: requiredText, value: requiredText } },
} } as const
const page = { limit: { type: 'integer', description: 'Maximum items, from 1 to 100; omission selects 50.' }, cursor: text } as const

/** Seven source-neutral operations; authorization and execution identities are supplied only by the Host. */
export const dataParameters = {
  dataTreeQuery: { target: { ...target, required: true }, ...page },
  dataObjectRead: { reference: { ...reference, required: true },
    offset: { type: 'integer', description: 'Nonnegative byte offset; omission starts at zero.' },
    maxBytes: { type: 'integer', description: 'Content byte budget, from 1 to 1048576; omission selects 65536. Complete results also obey the configured result budget.' } },
  dataReferenceResolve: { reference: { ...reference, required: true } },
  dataChangeApply: {
    requestId: { ...requiredText, description: 'Durable idempotency key. Reuse only for identical operations; reconcile unknown outcomes before retrying.' },
    operations: { type: 'array', required: true, description: 'Ordered source operations, from 1 to 100. Completion is per operation, without cross-source atomicity.',
      items: { type: 'object', additionalProperties: false, properties: {
        operationId: requiredText,
        type: { type: 'string', required: true, enum: ['create', 'edit', 'move', 'rename', 'delete', 'restore', 'link', 'unlink', 'import'] },
        target: { ...target, required: true },
        expectedVersion: { ...text, description: 'Exact current version from a read; required for every operation except create and import.' },
        expectedStateRevision: { ...text, description: 'Exact stateRevision from a read for metadata changes; body version alone does not protect renames or moves.' },
        objectKind: { type: 'string', enum: ['file', 'container'] },
        destination: target, name: text, content: text, encoding: { type: 'string', enum: ['utf8', 'base64'] }, restoreVersionId: text,
      } } },
  },
  dataHistoryQuery: { target: { ...target, required: true }, ...page },
  dataSnapshotCreate: { roots: { type: 'array', items: target, required: true, description: 'Explicit capture roots, from 1 to 100.' },
    maxEntries: { type: 'integer', required: true, description: 'Finite capture limit, from 1 to 1000.' },
    maxBytes: { type: 'integer', required: true, description: 'Total capture budget, from 1 to 16777216 bytes.' },
    retainContent: { type: 'boolean', required: true, description: 'True requests exact retained bytes; false records source versions and their real availability.' },
    requireVerified: { type: 'boolean', required: true, description: 'True requires version rechecks. Verified does not promise cross-source atomicity.' } },
  dataChangeObserve: { target: { ...target, required: true },
    after: { type: 'integer', required: true, description: 'Nonnegative observation sequence returned by a previous observation; zero begins the available history.' },
    limit: page.limit },
} as const
