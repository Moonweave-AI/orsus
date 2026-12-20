/** Browser entry registering the Agent Teams conversation workbench, Composer Swarm Mode, and unified Org + Swarm Observatory. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { registerAgentTeamUi } from './mount.ts'

export { consumeSwarmWaveFocus, inject, requestSwarmWaveFocus, SWARM_PANEL_ID, type SwarmWaveFocusRequest } from './mount.ts'
export { SwarmComposerChip, type SwarmComposerChipInjected, type SwarmComposerChipProps } from './SwarmComposerChip.tsx'
export { SwarmComposerTrack, type SwarmComposerTrackInjected, type SwarmComposerTrackProps } from './SwarmComposerTrack.tsx'
export {
  DEFAULT_OBSERVATORY_UI_STATE,
  SwarmPage,
  type SwarmObservatoryUiState,
  type SwarmPageInjected,
  type SwarmPageProps,
} from './SwarmPage.tsx'
export { SwarmWorkbench, type SwarmWorkbenchProps } from './SwarmWorkbench.tsx'
export { HarnessFleetView, type HarnessFleetViewProps } from './views/HarnessFleetView.tsx'
export {
  createHarnessFleetController,
  createHarnessFleetMonitor,
  EMPTY_HARNESS_FLEET_STATE,
  isWritableFleetActions,
  toReadOnlyFleetActions,
  type HarnessFleetAcceptWinnerResult,
  type HarnessFleetActions,
  type HarnessFleetAuthStatus,
  type HarnessFleetBudgetSummary,
  type HarnessFleetCapabilities,
  type HarnessFleetCapabilityKey,
  type HarnessFleetCollaborationMode,
  type HarnessFleetController,
  type HarnessFleetCustomSpec,
  type HarnessFleetDescriptor,
  type HarnessFleetDiffFile,
  type HarnessFleetDiffSummary,
  type HarnessFleetDispatchInput,
  type HarnessFleetFamily,
  type HarnessFleetFanOutGroup,
  type HarnessFleetFanOutInput,
  type HarnessFleetHealth,
  type HarnessFleetMonitorController,
  type HarnessFleetPriority,
  type HarnessFleetReadActions,
  type HarnessFleetReadRemoteClient,
  type HarnessFleetRemoteClient,
  type HarnessFleetRunRecord,
  type HarnessFleetRunStatus,
  type HarnessFleetState,
  type HarnessFleetTelemetry,
  type HarnessFleetWireSnapshot,
} from './harness-fleet-store.ts'
export { SwarmTimelineBar, type SwarmTimelineBarProps } from './SwarmTimelineBar.tsx'
export {
  computeAdaptiveBucketMs,
  createSwarmTimelineController,
  EMPTY_SWARM_TIMELINE_STATE,
  TIMELINE_PRESET_DURATIONS_MS,
  type SwarmHistoryHandoffRecord,
  type SwarmHistorySpanRecord,
  type SwarmHistoryStateTransitionRecord,
  type SwarmHistoryTaskEventRecord,
  type SwarmHistoryWaveRecord,
  type SwarmTimelineActions,
  type SwarmTimelineBucket,
  type SwarmTimelineController,
  type SwarmTimelinePreset,
  type SwarmTimelineQueryResult,
  type SwarmTimelineState,
} from './swarm-timeline-store.ts'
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
  mergeSwarmHistoryIntoModel,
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
