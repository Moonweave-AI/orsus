/** Shared route names for Space-scoped unary Remote calls. */

import type { Branded } from '@moonweaveai/orsus-brand'

/** Resident profile endpoints that require a verified Space peer. */
export const residentProfileEndpoints = [
  'residentProfile/pluginCatalog',
  'residentProfile/listRoster',
  'residentProfile/createAgent',
  'residentProfile/updateAgent',
  'residentProfile/archiveAgent',
  'residentProfile/restoreAgent',
  'residentProfile/agentActivity',
  'residentProfile/getAssignment',
  'residentProfile/setAssignment',
  'residentProfile/openThread',
  'residentProfile/getProfile',
  'residentProfile/setPaused',
  'residentProfile/listFacts',
  'residentProfile/correctFact',
  'residentProfile/getWorksAlone',
  'residentProfile/setWorksAlone',
  'residentProfile/tryWorksAlone',
] as const

/** Unary search over pages available to the current verified Space member. */
export const spaceMemberSearchEndpoint = 'spaceMemberSearch/search'

/** Unary read of the Space owner member that the Host binds to this Connection without a sign-in. */
export const spaceLocalOwnerEndpoint = 'spaceMemberSearch/localOwner'

/** Exact unary routes that can carry a verified Space proof. */
export const spacePeerUnaryEndpoints = [
  ...residentProfileEndpoints,
  spaceMemberSearchEndpoint,
  'spacePublicLinks/getPublicLink',
  'spacePublicLinks/publishPageLink',
  'spacePublicLinks/setPageLinkComments',
  'spacePublicLinks/revokePageLink',
  'autonomyAllowanceController/list',
  'autonomyAllowanceController/revoke',
  'autonomyAllowanceController/listAnswers',
  'autonomyAllowanceController/withdrawAnswer',
  'knowledgePage/ask',
  'knowledgePage/saveAsPage',
  'knowledgePage/makeTask',
  'knowledgePage/listMemories',
  'knowledgePage/createMemory',
  'knowledgePage/updateMemory',
  'knowledgePage/verifyMemory',
  'knowledgePage/pinMemory',
  'knowledgePage/forgetMemory',
  'knowledgePage/restoreMemory',
  'knowledgePage/resolveContradiction',
  'knowledgePage/consolidateMemories',
  'knowledgePage/traceRecall',
  'knowledgePage/pauseMemory',
  'knowledgePage/resolveGovernance',
  'knowledgePage/reviewProcedure',
  'knowledgePage/flushSession',
  'knowledgePage/forgetSource',
  'knowledgePage/getFactHistory',
  'knowledgePage/queryGraph',
  'knowledgePage/batchMutateMemories',
  'knowledgePage/createEdge',
  'knowledgePage/invalidateEdge',
  'knowledgePage/updateEntityProfile',
  'knowledgePage/mergeEntities',
  'knowledgePage/triggerBackfill',
  'knowledgePage/exportMemories',
  'knowledgePage/listMentalModels',
  'knowledgePage/triggerReflect',
  'form/getEditor',
  'form/saveSettings',
  'form/submit',
  'workspace/query',
  'workspace/get',
  'workspace/act',
  'workspace/undo',
  'workspace/activity',
  'workspace/backlinks',
  'memberPreferences/get',
  'memberPreferences/update',
  'memberPreferences/reset',
  'memberPreferences/saveTheme',
  'memberPreferences/deleteTheme',
] as const

/** Maximum query size measured in UTF-16 code units. */
export const spaceMemberSearchQueryLimit = 500

/** Maximum number of page identities returned by one search. */
export const spaceMemberSearchResultLimit = 8

/** Existing Space page identity returned by authorized member search. */
export type SpaceMemberSearchPageId = Branded<'SpacePageId'>

/** Request addressed to the Space on the bound connection. */
export interface SpaceMemberSearchRequest {
  readonly query: string
}

/** Authorized page identities ranked by the existing Space search. */
export interface SpaceMemberSearchResult {
  readonly pageIds: readonly SpaceMemberSearchPageId[]
}

/** Space owner member the Host binds to an unrestricted local owner Peer. */
export interface SpaceLocalOwner {
  readonly spaceId: Branded<'SpaceId'>
  readonly principalId: Branded<'SpacePrincipalId'>
}

/** Answer of {@link spaceLocalOwnerEndpoint}: the bound member, or null when this Connection has no automatic binding. */
export interface SpaceLocalOwnerResult {
  readonly owner: SpaceLocalOwner | null
}

/** Exact route that exchanges a Space login for a connection proof. */
export const spacePeerBindRoute = '/api/space-peer.bind'

/** Exact route that ends a bound peer. */
export const spacePeerUnbindRoute = '/api/space-peer.unbind'

/** Exact route that switches the loopback local or account owner binding to another authorized Space. */
export const spacePeerSelectSpaceRoute = '/api/space-peer.select-space'

/** Header carrying the scoped proof outside the Remote envelope. */
export const spacePeerProofHeader = 'x-orsus-space-peer-proof'

/** Lowercase hex wire format for the 32-byte connection proof. */
export const spacePeerProofPattern = /^[a-f0-9]{64}$/
