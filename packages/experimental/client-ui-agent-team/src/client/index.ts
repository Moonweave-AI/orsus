/** Browser entry registering the Agent Teams conversation workbench, Composer Swarm Mode, and unified Org + Swarm Observatory. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { registerAgentTeamUi } from './mount.ts'

export { consumeSwarmWaveFocus, inject, requestSwarmWaveFocus, SWARM_PANEL_ID, type SwarmWaveFocusRequest } from './mount.ts'
export { SwarmComposerChip, type SwarmComposerChipInjected, type SwarmComposerChipProps } from './SwarmComposerChip.tsx'
export {
  DEFAULT_OBSERVATORY_UI_STATE,
  SwarmPage,
  type SwarmObservatoryUiState,
  type SwarmPageInjected,
  type SwarmPageProps,
} from './SwarmPage.tsx'
export { SwarmWorkbench, type SwarmWorkbenchProps } from './SwarmWorkbench.tsx'
export { TeamPanel, type TeamPanelInjected, type TeamPanelProps } from './TeamPanel.tsx'
export {
  buildSwarmPromptDirective,
  createOrgSnapshotStore,
  createSwarmModeRegistry,
  DEFAULT_OBSERVATORY_SCOPE,
  DEFAULT_SWARM_SESSION_MODE,
  EMPTY_ORG_SNAPSHOT,
  LAUNCH_ORG_SWARM_EVENT,
  resolveBoundLeadResidentId,
  sameOrgSnapshot,
  type LaunchOrgSwarmDetail,
  type OrgDutyRecord,
  type OrgPersonRecord,
  type OrgRoleRecord,
  type OrgSnapshot,
  type OrgTeamRecord,
  type OrgWaitingItem,
  type OrgWorkSessionRecord,
  type SwarmModeRegistry,
  type SwarmObservatoryScope,
  type SwarmSessionMode,
} from './org-swarm-store.ts'
export {
  ALL_SWARM_VIEW_IDS,
  buildPreviewSwarmModel,
  deriveSwarmViewModel,
  deriveUnifiedSwarmModel,
  SWARM_VIEW_GROUPS,
  type DeriveUnifiedSwarmOptions,
  type LiveMemberStatus,
  type ScopeOverlapEntry,
  type SwarmAgentNode,
  type SwarmHumanOwner,
  type SwarmOrgCounts,
  type SwarmOrgTeam,
  type SwarmToolGrant,
  type SwarmViewGroup,
  type SwarmViewGroupId,
  type SwarmViewId,
  type SwarmViewModel,
} from './swarm-data.ts'
export type { TeamKey } from './locales.ts'

/**
 * Register the Team locale dictionaries, Composer Swarm chip, Session Header docked split-pane,
 * and unified Org + Swarm Observatory page on the Client Context.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: ClientContext): void {
  registerAgentTeamUi(ctx)
}
