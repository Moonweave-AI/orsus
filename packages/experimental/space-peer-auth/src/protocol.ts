/** Shared route names for Space-scoped unary Remote calls. */

import type { Branded } from '@moonweaveai/dsh-brand'
import { automationPageEndpoints } from './automation-endpoints.ts'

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
  'home/undoCapture',
  'home/updateTask',
  'home/findDuplicate',
  'home/setSections',
  'home/markVisit',
  'inbox/list',
  'inbox/search',
  'inbox/decide',
  'inbox/setLater',
  'inbox/snooze',
  'inbox/reopen',
  'inbox/reply',
  'inbox/answer',
  'inbox/act',
  'inbox/setRead',
  'inbox/markAllRead',
  'planner/getView',
  'planner/getTask',
  'planner/listBlocks',
  'planner/createBlock',
  'planner/updateBlock',
  'planner/deleteBlock',
  'planner/place',
  'orgChart/getChart',
  'orgChart/updateCircle',
  'orgChart/archiveCircle',
  'orgChart/restoreCircle',
  'orgChart/createRole',
  'orgChart/updateRole',
  'orgChart/listAssignmentCandidates',
  'orgChart/assign',
  'orgChart/endAssignment',
  'orgChart/handoffAssignment',
  'orgChart/createCircle',
  'orgChart/setCoordinator',
  'orgGovernance/getBoard',
  'orgGovernance/dispatch',
  'orgGovernance/setFrozen',
  ...automationPageEndpoints,
  'goalsPage/getTree',
  'goalsPage/updateObjective',
  'goalsPage/removeObjective',
  'goalsPage/setArchived',
  'goalsPage/createObjective',
  'goalsPage/addKeyResult',
  'goalsPage/removeKeyResult',
  'goalsPage/moveKeyResult',
  'goalsPage/checkIn',
  'goalsPage/postCheckIn',
  'goalsPage/publishCheckIn',
  'goalsPage/removeCheckIn',
  'autonomyAllowanceController/list',
  'autonomyAllowanceController/revoke',
  'knowledgePage/ask',
  'knowledgePage/saveAsPage',
  'knowledgePage/makeTask',
  'chatPage/listChannels',
  'chatPage/createChannel',
  'chatPage/openDirect',
  'chatPage/createGroup',
  'chatPage/setPreference',
  'chatPage/stopAgents',
  'chatPage/stopHandoff',
  'chatPage/searchMessages',
  'chatPage/workContext',
  'chatPage/getTimeline',
  'chatPage/markRead',
  'chatPage/getRunReply',
  'chatPage/getAttachment',
  'chatPage/listReferences',
  'chatPage/post',
  'chatPage/editMessage',
  'chatPage/deleteMessage',
  'chatPage/restoreMessage',
  'chatPage/reactMessage',
  'chatPage/pinMessage',
  'chatPage/convertToTask',
  'chatPage/reassign',
  'chatPage/freeze',
  'chatPage/escalate',
  'form/getEditor',
  'form/saveSettings',
  'form/submit',
  'workspace/query',
  'workspace/get',
  'workspace/act',
  'workspace/undo',
  'workspace/activity',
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
