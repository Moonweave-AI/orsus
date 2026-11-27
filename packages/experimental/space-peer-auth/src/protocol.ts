/** Shared route names for Space-scoped unary Remote calls. */

import type { Branded } from '@moonweaveai/dsh-brand'
import { automationPageEndpoints } from './automation-endpoints.ts'
import { dashboardPageEndpoints } from './dashboard-endpoints.ts'

/** Resident profile endpoints that require a verified Space peer. */
export const residentProfileEndpoints = [
  'residentProfile/pluginCatalog',
  'residentProfile/listRoster',
  'residentProfile/createAgent',
  'residentProfile/updateAgent',
  'residentProfile/archiveAgent',
  'residentProfile/restoreAgent',
  'residentProfile/capabilityInventory',
  'residentProfile/openThread',
  'residentProfile/getProfile',
  'residentProfile/setPaused',
  'residentProfile/applyCharterProposal',
  'residentProfile/listFacts',
  'residentProfile/correctFact',
  'residentProfile/draftCharter',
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
  'spacePublicLinks/revokePageLink',
  'home/setChecklistDismissed',
  'home/getToday',
  'home/capture',
  'inbox/list',
  'inbox/decide',
  'inbox/setLater',
  'inbox/snooze',
  'inbox/reopen',
  'inbox/reply',
  'planner/getView',
  'planner/listBlocks',
  'planner/createBlock',
  'planner/updateBlock',
  'planner/deleteBlock',
  'planner/place',
  'orgChart/getChart',
  'orgChart/updateCircle',
  'orgChart/archiveCircle',
  'orgChart/restoreCircle',
  'orgChart/circleHistory',
  'orgChart/restoreCircleRevision',
  'orgChart/createRole',
  'orgChart/updateRole',
  'orgChart/listAssignmentCandidates',
  'orgChart/assign',
  'orgChart/endAssignment',
  'orgChart/handoffAssignment',
  'orgChart/createCircle',
  ...dashboardPageEndpoints,
  ...automationPageEndpoints,
  'workforcePage/listCircles',
  'workforcePage/reviseRequisition',
  'workforcePage/assembleRequisition',
  'workforcePage/completeProbation',
  'workforcePage/extendProbation',
  'workforcePage/settleLifecycle',
  'workforcePage/startImprovement',
  'workforcePage/listMembers',
  'workforcePage/openOffboardingApproval',
  'workforcePage/getOffboardingApproval',
  'workforcePage/openRequisitionReview',
  'workforcePage/getRequisitionReview',
  'workforcePage/listRolePresets',
  'workforcePage/listRequisitions',
  'workforcePage/createRequisition',
  'workforcePage/decideRequisition',
  'workforcePage/listResidents',
  'workforcePage/listArchived',
  'workforcePage/previewOffboarding',
  'workforcePage/startOffboarding',
  'workforcePage/resumeOffboarding',
  'workforcePage/proposeRehire',
  'workforcePage/decideProposal',
  'goalsPage/getTree',
  'goalsPage/updateObjective',
  'goalsPage/removeObjective',
  'goalsPage/setArchived',
  'goalsPage/createObjective',
  'goalsPage/addKeyResult',
  'goalsPage/removeKeyResult',
  'goalsPage/checkIn',
  'knowledgePage/ask',
  'knowledgePage/saveAsPage',
  'knowledgePage/makeTask',
  'chatPage/listChannels',
  'chatPage/createChannel',
  'chatPage/openDirect',
  'chatPage/workContext',
  'chatPage/getTimeline',
  'chatPage/getRunReply',
  'chatPage/getAttachment',
  'chatPage/listReferences',
  'chatPage/post',
  'chatPage/convertToTask',
  'chatPage/reassign',
  'chatPage/freeze',
  'chatPage/escalate',
  'form/getEditor',
  'form/saveSettings',
  'form/submit',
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

/** Header carrying the scoped proof outside the Remote envelope. */
export const spacePeerProofHeader = 'x-dsh-space-peer-proof'

/** Lowercase hex wire format for the 32-byte connection proof. */
export const spacePeerProofPattern = /^[a-f0-9]{64}$/
