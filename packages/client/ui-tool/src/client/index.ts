/** Browser Tool plugin: whole-call composition and keyed atomic Tool views. */
export { apply, inject } from './apply.ts'
export { CUA_TOOL_NS, cuaToolEn, cuaToolZh, MEMORY_TOOL_NS, memoryToolEn, memoryToolZh } from './locales.ts'
export type { CuaToolKey, MemoryToolKey } from './locales.ts'
export { CuaStepFrameCard, type CuaStepFrameCardProps } from './tool/components/CuaStepFrameCard.tsx'
export {
  CuaToolGroupSummary, formatCuaGroupSummary, type CuaToolGroupSummaryProps,
} from './tool/components/CuaToolGroupSummary.tsx'
export { MemoryChip, type MemoryChipProps } from './tool/components/MemoryChip.tsx'
export {
  buildFocusFrameDetail, classifyComputerSurface, COMPUTER_DOCK_BACK_TO_LIVE_EVENT,
  COMPUTER_DOCK_FOCUS_FRAME_EVENT, cuaStepFrameModel, groupComputerToolSteps, resolveFrameAttachmentRef,
  type ComputerStepGroupEntry, type CuaStepFrameModel, type CuaStepIntent,
} from './tool/models/cua-step-frame-model.ts'
export {
  MEMORY_NAVIGATE_EVENT, MEMORY_PANEL_ID, memoryChipModel, memoryChipTarget,
  type MemoryChipModel,
} from './tool/models/memory-chip-model.ts'
export type {
  ComputerDockBackToLiveDetail, ComputerDockFocusFrameDetail, ComputerDockService, CuaStepMark, CuaSurfaceKind,
  MemoryChipNavigationTarget, MemoryNavigationService, StartedToolCallViewProps, ToolCallCommonProps,
  ToolCallOwnerProps, ToolCallPhaseProps, ToolCallViewProps, ToolHostInfoInjected, ToolTreeProps,
  UserQuestionPanels, UserQuestionRecord,
} from './contract/slots.ts'
