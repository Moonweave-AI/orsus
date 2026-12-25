/** Platform-neutral assembly of generated Host Remote contributions. */

import type { Context } from '@moonweaveai/cordis'
import productAnalyticsRemote from '@moonweaveai/orsus-client-product-analytics/remote'
export type {} from '@moonweaveai/orsus-client-product-analytics/remote'
import agentPresetsRemote from '@moonweaveai/orsus-agent-preset-registry/remote'
import userQuestionsRemote from '@moonweaveai/orsus-user-questions/remote'
import commandsRemote from '@moonweaveai/orsus-commands/remote'
import accountRemote from '@moonweaveai/orsus-api-account-controller/remote'
import settingsControllerRemote from '@moonweaveai/orsus-api-settings-controller/remote'
import officeToPdfRemote from '@moonweaveai/orsus-office-to-pdf/remote'
import goalsRemote from '@moonweaveai/orsus-goal/remote'
import scheduleRemote from '@moonweaveai/orsus-schedule/remote'
import feedRemote from '@moonweaveai/orsus-feed-collector/remote'
import llmRemote from '@moonweaveai/orsus-llm/remote'
import dynamicRemote from '@moonweaveai/orsus-cordis-host-runner/remote'
import pluginManagerRemote from '@moonweaveai/orsus-plugin-manager/remote'
import pluginRegistryProbeRemote from '@moonweaveai/orsus-client-ui-plugin-manager/remote'
import pluginMarketRemote from '@moonweaveai/orsus-plugin-market/remote'
import pluginInventoryRemote from '@moonweaveai/orsus-host-plugin-inventory/remote'
import messageFeedbackRemote from '@moonweaveai/orsus-message-feedback/remote'
import permissionPresetsRemote from '@moonweaveai/orsus-permission-presets/remote'
import sessionFeedbackRemote from '@moonweaveai/orsus-command-feedback/remote'
import fileUploadsRemote from '@moonweaveai/orsus-client-file-upload/remote'
import sessionReferencesRemote from '@moonweaveai/orsus-session-reference/remote'
import subagentsRemote from '@moonweaveai/orsus-subagent/remote'
import sessionRemote from '@moonweaveai/orsus-api-session-controller/remote'
import jobRemote from '@moonweaveai/orsus-api-job-controller/remote'
import workspaceRemote from '@moonweaveai/orsus-api-workspace-controller/remote'
import spaceRemote from '@moonweaveai/orsus-api-space-controller/remote'
import terminalRemote from '@moonweaveai/orsus-api-terminal-controller/remote'
import workspaceFilesRemote from '@moonweaveai/orsus-api-workspace-files/remote'
import type { ClientRemote } from '@moonweaveai/orsus-api-gateway/client'

export type { ClientRemote } from '@moonweaveai/orsus-api-gateway/client'
export type {
  BundleInfo, BundleRowInfo, ChangeResult, IncompatiblePlugin, InspectOptions, InstallBundleOptions, InstallSpecKind, ManagementError,
  PackageResult,
  PluginChange, PluginEntryId, PluginInfo, PluginInspectProblem, PluginInstallCancellation, PluginInstallFailureKind,
  PluginInstallLogChunk, PluginInstallProgress, PluginInstallRequestId, PluginRegistries, PluginSpecInspection, PluginToolInfo,
  PluginUpdateReview,
  ReadOnlyReason, Registry, RestartReason,
} from '@moonweaveai/orsus-plugin-manager/types'
export type {} from '@moonweaveai/orsus-plugin-manager/remote'
export type {} from '@moonweaveai/orsus-client-ui-plugin-manager/remote'
export type {} from '@moonweaveai/orsus-plugin-market/remote'
export type {
  MarketCompatibility, MarketIndexSummary, MarketInstallation, MarketInstallationStatus, MarketListingEntry, MarketListingVersion,
  MarketQuery, MarketSearchResult, MarketSort,
} from '@moonweaveai/orsus-plugin-market/types'
export type { PluginInventorySnapshot } from '@moonweaveai/orsus-host-plugin-inventory/types'
export type {} from '@moonweaveai/orsus-agent-preset-registry/remote'
export type {} from '@moonweaveai/orsus-user-questions/remote'
export type {} from '@moonweaveai/orsus-commands/remote'
export type {} from '@moonweaveai/orsus-api-settings-controller/remote'
export type {} from '@moonweaveai/orsus-api-account-controller/remote'
export type {} from '@moonweaveai/orsus-goal/remote'
export type {} from '@moonweaveai/orsus-schedule/remote'
export type {} from '@moonweaveai/orsus-feed-collector/remote'
export type {} from '@moonweaveai/orsus-office-to-pdf/remote'
export type {} from '@moonweaveai/orsus-llm/remote'
export type {} from '@moonweaveai/orsus-host-plugin-inventory/remote'
export type {} from '@moonweaveai/orsus-message-feedback/remote'
export type {} from '@moonweaveai/orsus-permission-presets/remote'
export type {} from '@moonweaveai/orsus-command-feedback/remote'
export type {} from '@moonweaveai/orsus-client-file-upload/remote'
export type {} from '@moonweaveai/orsus-session-reference/remote'
export type {} from '@moonweaveai/orsus-subagent/remote'
export type * from '@moonweaveai/orsus-subagent/client'
export type {} from '@moonweaveai/orsus-api-session-controller/remote'
export type * from '@moonweaveai/orsus-api-session-controller/types'
export type {} from '@moonweaveai/orsus-api-job-controller/remote'
export type * from '@moonweaveai/orsus-api-job-controller/types'
export type {} from '@moonweaveai/orsus-api-workspace-controller/remote'
export type * from '@moonweaveai/orsus-api-workspace-controller/types'
export type {} from '@moonweaveai/orsus-api-space-controller/remote'
export type * from '@moonweaveai/orsus-api-space-controller/types'
export type {} from '@moonweaveai/orsus-api-workspace-files/remote'
export type * from '@moonweaveai/orsus-api-workspace-files/types'
export type {} from '@moonweaveai/orsus-api-terminal-controller/remote'
export type * from '@moonweaveai/orsus-api-terminal-controller/types'
// The forwarded-event allowlist's selection seat: without it in the consumer's
// compilation face `TypertRemoteEvent` is `never` and every `$on` call fails.
export type { ApiRemoteForwardedEvent } from '../types.ts'
// The owner packages' client-safe `./types` exports supply the `Events`
// signatures `$on` hands to a listener, so a consumer reads the very
// declaration the Host emits rather than a flattened restatement of it.
export type {} from '@moonweaveai/orsus-commands/types'
export type {} from '@moonweaveai/orsus-cordis-host-runner/types'
export type {} from '@moonweaveai/orsus-credentials/types'
export type {} from '@moonweaveai/orsus-llm/types'
export type {} from '@moonweaveai/orsus-agent-preset-registry/types'
export type {} from '@moonweaveai/orsus-permission-presets/types'
export type {} from '@moonweaveai/orsus-settings/types'
export type {} from '@moonweaveai/orsus-user-approval/types'
export type {} from '@moonweaveai/orsus-user-questions/types'
export type {} from '@moonweaveai/orsus-api-session-controller/types'

/**
 * The carrier's Client-facing types, re-exported so a business package names one
 * assembly package instead of both this facade and the Connection plugin. Type-only:
 * the carrier's runtime values stay behind their own module edge.
 */
export type {
  ConnectionHandle, ConnectionSinks, ContentBlock,
  MessageId,
  RpcId, RpcRequest, RpcResponse, RpcResult, SessionId,
  StreamChunk,
} from '@moonweaveai/orsus-client-connection/client'
export type {} from '@moonweaveai/orsus-api-gateway/client'
export type {} from '@moonweaveai/orsus-cordis-host-runner/remote'

// The payload vocabulary of the selected namespaces, re-exported so a Client
// contribution can name what it sends and receives without importing a Host
// package: this assembly is the one place both planes legitimately meet.
export type {
  ApprovalRequestId,
  CordisHalfState,
  CordisDynamicPackageId,
  CordisDynamicPluginId,
  CordisDynamicPluginRunId,
  CordisDynamicRunMode,
  CordisInspectMethodManifest,
  CordisInspectPlatform,
  CordisInspectProviderManifest,
  CordisInspectProviderView,
  CordisInspectQueryRequest,
  CordisInspectQueryResolution,
  CordisInspectQueryResolved,
  CordisInspectRequestId,
  CordisInspectResolveAck,
  CordisRunDiagnostic,
  CordisRunStatus,
  DynamicCordisClientSource,
  DynamicCordisHostHalfResult,
  DynamicCordisInventoryRow,
  DynamicCordisInvokeResult,
  DynamicCordisPackage,
  DynamicCordisRequestResolved,
  DynamicCordisResolveAck,
  DynamicCordisRetracted,
  DynamicCordisRunRequest,
  DynamicCordisRunResolution,
  DynamicCordisRunAttempt,
  DynamicCordisRunResponse,
  DynamicCordisStopResponse,
  DynamicCordisUndefineReceipt,
  RequestRunOutcome,
} from '@moonweaveai/orsus-cordis-host-runner/types'
// Credential state vocabulary for the credentials namespace (values never ride it).
export type { CredentialInfo } from '@moonweaveai/orsus-credentials/types'
// Redacted namespace vocabulary for the settings namespace (secrets never ride
// it). It travels with its seam, whose `./types` the Client face already reads.
export type {
  SettingsDescribeValue, SettingsNamespaceView, SettingsPathOpView, SettingsSecretView,
} from '@moonweaveai/orsus-settings/types'
// Provider registry and discovery vocabulary for the llm namespace.
export type {
  LlmConfigurableProvider, LlmDiscoveredModel,
  LlmModelDiscoveryRequest, LlmNativeAuth, LlmProbeResult, LlmProviderInfo, LlmRemovalImpact, LlmRouteUser,
} from '@moonweaveai/orsus-llm/types'
// Connector and plugin-configuration views for the mcp and pluginConfig namespaces (no token or secret rides them).
export type {
  McpConnectionView, McpOAuthBeginView, McpOAuthRevokeView, McpOAuthStatusView, McpServerView, McpTestView,
  PluginConfigEntryView, PluginConfigView, SkillFoldersView,
} from '@moonweaveai/orsus-api-settings-controller/types'
// Reference-discovery result vocabulary for the fileReferences and
// sessionReferenceResolver namespaces.
export type { FileReferenceCandidate } from '@moonweaveai/orsus-file-reference/types'
export type { SessionReferenceMentionCandidate } from '@moonweaveai/orsus-session-reference/types'

// The Remote failure vocabulary, re-exported so business packages keep naming
// this assembly alone. Types only: a value export would make spec imports load
// this module's owner /remote artifacts; specs take RemoteError from
// orsus-client-test-runtime instead.
export type {
  RemoteErrorCode, RemoteErrorDetailsMap, RemoteFailure, RemoteResult,
} from '@moonweaveai/orsus-typert-protocol'
export type { RemoteHostFacts } from '@moonweaveai/orsus-api-gateway/client'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Generated Remote namespaces selected by this Client assembly. */
    remote: ClientRemote
  }
}

/** Required service: the typed Client Remote contribution mount. */
export const inject = ['remote']

/**
 * Mount the Host capabilities explicitly selected for this Client assembly.
 * @param ctx - Client Cordis root carrying the typed API service.
 * @returns disposer after every selected Remote namespace is ready.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const disposers: Array<() => Promise<void>> = []
  try {
    for (const contribution of [
      productAnalyticsRemote, agentPresetsRemote, commandsRemote, settingsControllerRemote, accountRemote,
      goalsRemote, llmRemote, dynamicRemote, scheduleRemote, feedRemote,
      pluginInventoryRemote, pluginManagerRemote, pluginMarketRemote, pluginRegistryProbeRemote,
      messageFeedbackRemote, sessionFeedbackRemote,
      fileUploadsRemote, sessionReferencesRemote,
      permissionPresetsRemote, subagentsRemote, sessionRemote, jobRemote, workspaceRemote, spaceRemote, workspaceFilesRemote,
      terminalRemote,
      officeToPdfRemote, userQuestionsRemote,
    ]) {
      disposers.push(await ctx.remote.$mount(contribution))
    }
  } catch (error) {
    for (const dispose of disposers.reverse()) await dispose()
    throw error
  }
  // Unwound in reverse mount order, so a namespace never outlives one mounted
  // after it.
  return async () => {
    for (const dispose of disposers.reverse()) await dispose()
  }
}
