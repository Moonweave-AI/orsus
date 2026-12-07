/** Platform-neutral assembly of generated Host Remote contributions. */

import type { Context } from '@moonweaveai/cordis'
import productAnalyticsRemote from '@moonweaveai/cantilune-client-product-analytics/remote'
export type {} from '@moonweaveai/cantilune-client-product-analytics/remote'
import agentPresetsRemote from '@moonweaveai/cantilune-agent-preset-registry/remote'
import userQuestionsRemote from '@moonweaveai/cantilune-user-questions/remote'
import commandsRemote from '@moonweaveai/cantilune-commands/remote'
import accountRemote from '@moonweaveai/cantilune-api-account-controller/remote'
import settingsControllerRemote from '@moonweaveai/cantilune-api-settings-controller/remote'
import officeToPdfRemote from '@moonweaveai/cantilune-office-to-pdf/remote'
import goalsRemote from '@moonweaveai/cantilune-goal/remote'
import scheduleRemote from '@moonweaveai/cantilune-schedule/remote'
import feedRemote from '@moonweaveai/cantilune-feed-collector/remote'
import llmRemote from '@moonweaveai/cantilune-llm/remote'
import dynamicRemote from '@moonweaveai/cantilune-cordis-host-runner/remote'
import pluginManagerRemote from '@moonweaveai/cantilune-plugin-manager/remote'
import pluginRegistryProbeRemote from '@moonweaveai/cantilune-client-ui-plugin-manager/remote'
import pluginMarketRemote from '@moonweaveai/cantilune-plugin-market/remote'
import pluginInventoryRemote from '@moonweaveai/cantilune-host-plugin-inventory/remote'
import messageFeedbackRemote from '@moonweaveai/cantilune-message-feedback/remote'
import permissionPresetsRemote from '@moonweaveai/cantilune-permission-presets/remote'
import sessionFeedbackRemote from '@moonweaveai/cantilune-command-feedback/remote'
import fileUploadsRemote from '@moonweaveai/cantilune-client-file-upload/remote'
import sessionReferencesRemote from '@moonweaveai/cantilune-session-reference/remote'
import subagentsRemote from '@moonweaveai/cantilune-subagent/remote'
import sessionRemote from '@moonweaveai/cantilune-api-session-controller/remote'
import jobRemote from '@moonweaveai/cantilune-api-job-controller/remote'
import workspaceRemote from '@moonweaveai/cantilune-api-workspace-controller/remote'
import spaceRemote from '@moonweaveai/cantilune-api-space-controller/remote'
import terminalRemote from '@moonweaveai/cantilune-api-terminal-controller/remote'
import workspaceFilesRemote from '@moonweaveai/cantilune-api-workspace-files/remote'
import type { ClientRemote } from '@moonweaveai/cantilune-api-gateway/client'

export type { ClientRemote } from '@moonweaveai/cantilune-api-gateway/client'
export type {
  BundleInfo, BundleRowInfo, ChangeResult, IncompatiblePlugin, InspectOptions, InstallBundleOptions, InstallSpecKind, ManagementError,
  PackageResult,
  PluginChange, PluginEntryId, PluginInfo, PluginInspectProblem, PluginInstallCancellation, PluginInstallFailureKind,
  PluginInstallLogChunk, PluginInstallProgress, PluginInstallRequestId, PluginRegistries, PluginSpecInspection, PluginToolInfo,
  PluginUpdateReview,
  ReadOnlyReason, Registry, RestartReason,
} from '@moonweaveai/cantilune-plugin-manager/types'
export type {} from '@moonweaveai/cantilune-plugin-manager/remote'
export type {} from '@moonweaveai/cantilune-client-ui-plugin-manager/remote'
export type {} from '@moonweaveai/cantilune-plugin-market/remote'
export type {
  MarketCompatibility, MarketIndexSummary, MarketInstallation, MarketInstallationStatus, MarketListingEntry, MarketListingVersion,
  MarketQuery, MarketSearchResult, MarketSort,
} from '@moonweaveai/cantilune-plugin-market/types'
export type { PluginInventorySnapshot } from '@moonweaveai/cantilune-host-plugin-inventory/types'
export type {} from '@moonweaveai/cantilune-agent-preset-registry/remote'
export type {} from '@moonweaveai/cantilune-user-questions/remote'
export type {} from '@moonweaveai/cantilune-commands/remote'
export type {} from '@moonweaveai/cantilune-api-settings-controller/remote'
export type {} from '@moonweaveai/cantilune-api-account-controller/remote'
export type {} from '@moonweaveai/cantilune-goal/remote'
export type {} from '@moonweaveai/cantilune-schedule/remote'
export type {} from '@moonweaveai/cantilune-feed-collector/remote'
export type {} from '@moonweaveai/cantilune-office-to-pdf/remote'
export type {} from '@moonweaveai/cantilune-llm/remote'
export type {} from '@moonweaveai/cantilune-host-plugin-inventory/remote'
export type {} from '@moonweaveai/cantilune-message-feedback/remote'
export type {} from '@moonweaveai/cantilune-permission-presets/remote'
export type {} from '@moonweaveai/cantilune-command-feedback/remote'
export type {} from '@moonweaveai/cantilune-client-file-upload/remote'
export type {} from '@moonweaveai/cantilune-session-reference/remote'
export type {} from '@moonweaveai/cantilune-subagent/remote'
export type * from '@moonweaveai/cantilune-subagent/client'
export type {} from '@moonweaveai/cantilune-api-session-controller/remote'
export type * from '@moonweaveai/cantilune-api-session-controller/types'
export type {} from '@moonweaveai/cantilune-api-job-controller/remote'
export type * from '@moonweaveai/cantilune-api-job-controller/types'
export type {} from '@moonweaveai/cantilune-api-workspace-controller/remote'
export type * from '@moonweaveai/cantilune-api-workspace-controller/types'
export type {} from '@moonweaveai/cantilune-api-space-controller/remote'
export type * from '@moonweaveai/cantilune-api-space-controller/types'
export type {} from '@moonweaveai/cantilune-api-workspace-files/remote'
export type * from '@moonweaveai/cantilune-api-workspace-files/types'
export type {} from '@moonweaveai/cantilune-api-terminal-controller/remote'
export type * from '@moonweaveai/cantilune-api-terminal-controller/types'
// The forwarded-event allowlist's selection seat: without it in the consumer's
// compilation face `TypertRemoteEvent` is `never` and every `$on` call fails.
export type { ApiRemoteForwardedEvent } from '../types.ts'
// The owner packages' client-safe `./types` exports supply the `Events`
// signatures `$on` hands to a listener, so a consumer reads the very
// declaration the Host emits rather than a flattened restatement of it.
export type {} from '@moonweaveai/cantilune-commands/types'
export type {} from '@moonweaveai/cantilune-cordis-host-runner/types'
export type {} from '@moonweaveai/cantilune-credentials/types'
export type {} from '@moonweaveai/cantilune-llm/types'
export type {} from '@moonweaveai/cantilune-agent-preset-registry/types'
export type {} from '@moonweaveai/cantilune-permission-presets/types'
export type {} from '@moonweaveai/cantilune-settings/types'
export type {} from '@moonweaveai/cantilune-user-approval/types'
export type {} from '@moonweaveai/cantilune-user-questions/types'
export type {} from '@moonweaveai/cantilune-api-session-controller/types'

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
} from '@moonweaveai/cantilune-client-connection/client'
export type {} from '@moonweaveai/cantilune-api-gateway/client'
export type {} from '@moonweaveai/cantilune-cordis-host-runner/remote'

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
} from '@moonweaveai/cantilune-cordis-host-runner/types'
// Credential state vocabulary for the credentials namespace (values never ride it).
export type { CredentialInfo } from '@moonweaveai/cantilune-credentials/types'
// Redacted namespace vocabulary for the settings namespace (secrets never ride
// it). It travels with its seam, whose `./types` the Client face already reads.
export type {
  SettingsDescribeValue, SettingsNamespaceView, SettingsPathOpView, SettingsSecretView,
} from '@moonweaveai/cantilune-settings/types'
// Provider registry and discovery vocabulary for the llm namespace.
export type {
  LlmConfigurableProvider, LlmDiscoveredModel,
  LlmModelDiscoveryRequest, LlmNativeAuth, LlmProbeResult, LlmProviderInfo, LlmRemovalImpact, LlmRouteUser,
} from '@moonweaveai/cantilune-llm/types'
// Connector and plugin-configuration views for the mcp and pluginConfig namespaces (no token or secret rides them).
export type {
  McpConnectionView, McpOAuthBeginView, McpOAuthRevokeView, McpOAuthStatusView, McpServerView, McpTestView,
  PluginConfigEntryView, PluginConfigView,
} from '@moonweaveai/cantilune-api-settings-controller/types'
// Reference-discovery result vocabulary for the fileReferences and
// sessionReferenceResolver namespaces.
export type { FileReferenceCandidate } from '@moonweaveai/cantilune-file-reference/types'
export type { SessionReferenceMentionCandidate } from '@moonweaveai/cantilune-session-reference/types'

// The Remote failure vocabulary, re-exported so business packages keep naming
// this assembly alone. Types only: a value export would make spec imports load
// this module's owner /remote artifacts; specs take RemoteError from
// dsh-client-test-runtime instead.
export type {
  RemoteErrorCode, RemoteErrorDetailsMap, RemoteFailure, RemoteResult,
} from '@moonweaveai/cantilune-typert-protocol'
export type { RemoteHostFacts } from '@moonweaveai/cantilune-api-gateway/client'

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
