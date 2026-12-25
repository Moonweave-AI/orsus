/** Session chrome: presentational components, the inject-face container, and copy. */
export { CheckpointList, checkpointTitle, openCheckpoints, type CheckpointListProps } from './CheckpointList.tsx'
export { SummaryChanges, type SummaryChangesProps } from './SummaryChanges.tsx'
export { createSessionStart, type RevertFailure, type RevertResult, type SessionRestoreRemote, type SessionStart, type StoppableSession } from './revert-all.ts'
export {
  GrantsPopover, type GrantsPopoverProps, type PluginAccessLevel, type UnifiedPermissionMode,
} from './GrantsPopover.tsx'
export {
  CapabilityRequests, REQUEST_CAPABILITIES, capabilityLabel, type GrantChoice, type GrantScope, type RequestCapability,
} from './CapabilityRequests.tsx'
export { SessionChrome, workSessionOf, type SessionChromeProps } from './SessionChrome.tsx'
export { createSessionContainer, type SessionContainer, type SessionHooks, type SessionPluginItem } from './container.ts'
export { NS, en, zh, type CommsSessionKey } from './locales.ts'
export type { SessionTranslate } from './translate.ts'
