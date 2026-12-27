/** Explicit exceptions and Host packages for the published dependency policy. */

/** Packages treated as Client/Host packages without declaring `orsus.client`. */
const CLIENT_FACE_INCLUDE: readonly string[] = []

/** Packages exempted from automatic Client/Host treatment despite declaring `orsus.client`. */
const CLIENT_FACE_EXCLUDE: readonly string[] = [
  '@moonweaveai/orsus-api-session-controller',
  '@moonweaveai/orsus-api-workspace-controller',
]

/** Host-only packages whose peer relays are deliberately flattened. */
const HOST_DEPENDENCY_PACKAGES: readonly string[] = [
  '@moonweaveai/orsus-llm',
  '@moonweaveai/orsus-session',
]

/** Required Cordis services whose Host imports are type-only. */
const REQUIRED_SERVICE_PEERS = {
  '@moonweaveai/orsus-api-terminal-controller': ['@moonweaveai/orsus-subprocess'],
} as const satisfies Readonly<Record<string, readonly string[]>>

/** Development-only package relationships not represented by source imports. */
const CONFIGURATION_ONLY_DEV_DEPENDENCIES = {
  '@moonweaveai/orsus-client-locale': ['@moonweaveai/orsus-api-remotes'],
  '@moonweaveai/orsus-client-ui-conversation': [
    '@moonweaveai/orsus-api-remotes',
    '@moonweaveai/orsus-client-ui-workspace',
  ],
  '@moonweaveai/orsus-client-ui-model-selection': ['@moonweaveai/orsus-client-ui-input-trigger'],
  '@moonweaveai/orsus-client-ui-sidebar': ['@moonweaveai/orsus-client-ui-workspace'],
  '@moonweaveai/orsus-client-ui-subagent': ['@moonweaveai/orsus-client-ui-input-trigger'],
  '@moonweaveai/orsus-client-ui-theme': ['@moonweaveai/orsus-api-remotes'],
  '@moonweaveai/orsus-client-ui-tool': ['@moonweaveai/orsus-api-remotes'],
} as const satisfies Readonly<Record<string, readonly string[]>>

/** Workspace packages whose complete runtime surface is safe across duplicate installations. */
const DUPLICATE_SAFE_PACKAGES: readonly string[] = [
  '@moonweaveai/orsus-brand',
  '@moonweaveai/orsus-lazy-require',
  '@moonweaveai/orsus-typert-protocol',
  '@moonweaveai/orsus-util-code-language',
  '@moonweaveai/orsus-util-crypto',
  '@moonweaveai/orsus-util-values',
]

/**
 * Runtime exports whose values remain valid when npm installs another package copy.
 * New entries are forbidden by default. Automated agents must not add an
 * exception; every addition requires explicit human review and a dedicated,
 * prominent heading in the pull request description.
 */
const SAFE_HOST_DEPENDENCY_EXPORTS = {
  '@moonweaveai/orsus-credentials': ['credentialKey'],
  '@moonweaveai/orsus-deque': ['Deque'],
  '@moonweaveai/orsus-llm': ['callConfigEquals'],
  '@moonweaveai/orsus-session-format': ['sessionFormatLogFilename'],
  '@moonweaveai/orsus-timeout': ['MAX_TIMER_DELAY_MS'],
  '@moonweaveai/schemastery': ['default'],
} as const satisfies HostDependencyExports

/**
 * Runtime exports that require every consumer to resolve the provider's shared peer instance.
 * Consumers of these providers also call their Host services or catch their error classes,
 * so the whole provider edge stays on one installed copy.
 */
const PEER_REQUIRED_HOST_EXPORTS = {
  // `instanceof` checks need automations' own class instance.
  '@moonweaveai/orsus-experimental-automations': [
    'AutomationError', 'AutomationId',
  ],
  // Read stored environment records and image references by the rules of the installed environment peers.
  '@moonweaveai/orsus-experimental-environment': [
    'normalizeResidentEnvironmentSection', 'preferredEnvironmentRecord', 'waitUnlessAborted',
  ],
  '@moonweaveai/orsus-experimental-environment-ssh': ['sshAliasOfImage'],
  '@moonweaveai/orsus-experimental-human-inbox': ['INBOX_ACTIVITY_VERBS', 'InboxItemId'],
  '@moonweaveai/orsus-experimental-human-inbox/types': [
    'DECISION_KINDS', 'isInboxDeferred',
  ],
  // `instanceof` checks need memory's own MemoryError class and shared peer semantics.
  '@moonweaveai/orsus-experimental-memory': [
    'FactId', 'MemoryEdgeId', 'MemoryError', 'ResidentId', 'compileLayeredMemory', 'conflictingGroups',
    'defaultScopeForResident', 'describeConflict', 'detectMemoryCommunities',
    'estimateTokens', 'resolveCanonicalMemoryScopes',
  ],
  '@moonweaveai/orsus-experimental-objectives': [
    'CheckInId', 'KeyResultBound', 'KeyResultId', 'LinkedProjectId', 'MAX_CHECK_IN_NOTE_CHARS', 'MAX_MAGNITUDE',
    'MAX_UNIT_CHARS', 'ObjectiveId', 'ObjectivesAuthorityDenied', 'ObjectivesInvalid', 'ObjectivesLimitExceeded',
  ],
  '@moonweaveai/orsus-experimental-resident': ['ResidentId', 'admitsEvidenceText', 'collectSessionEvidence'],
  '@moonweaveai/orsus-experimental-resident/types': ['ResidentId'],
  '@moonweaveai/orsus-experimental-space-peer-auth': ['LOCAL_SPACE', 'isLoopbackOnlyHost'],
  // `instanceof` checks need the translator's own class instance.
  '@moonweaveai/orsus-experimental-translator': ['TranslationError'],
  '@moonweaveai/orsus-experimental-workspace-domain': ['EntityId', 'WorkspaceActionInvalid', 'WorkspaceKindUnknown'],
  '@moonweaveai/orsus-host-webserver': ['isLoopbackHost'],
  '@moonweaveai/orsus-llm/brand': ['ToolCallId'],
  // The tunnel speaks the relay protocol of the installed mcp-client peer.
  '@moonweaveai/orsus-mcp-client': ['RelayTunnel'],
  '@moonweaveai/orsus-native-command': ['parentIpcChannel'],
  // `instanceof` checks need the helper's own RemoteOperationError instance, and its schemas validate that provider's wire values.
  '@moonweaveai/orsus-remote-helper': [
    'RemoteOperationError', 'entriesSchema', 'infoSchema', 'targetSchema', 'writeResultSchema',
  ],
  '@moonweaveai/orsus-scope': ['carrierKeyOf', 'createScope', 'scopeOf', 'scopeTarget'],
  '@moonweaveai/orsus-session': ['SESSION_FORMAT_VERSION', 'SessionId'],
  '@moonweaveai/orsus-session-persistence': ['SessionPersistenceNotFoundError'],
  '@moonweaveai/orsus-session-query': ['SessionQueryError'],
  // `instanceof` checks need Space's own class instance.
  '@moonweaveai/orsus-space': [
    'NativeCommandError', 'PublicDocumentLinkError', 'SpaceStateError', 'accountOwnerPrincipalId', 'mayActInSession',
    'mayRestoreSession', 'pageMutationRevision', 'resolvePeerLogin', 'spacePublicDocuments',
  ],
  '@moonweaveai/orsus-space/references': ['contentReferenceLink'],
  '@moonweaveai/orsus-storage-domain': ['defineDomain', 'domainTable'],
  // The view runs its relays on the installed remote-helper subprocess runtime, which owns the helper's process table.
  '@moonweaveai/orsus-subprocess-remote-helper': ['default'],
  '@moonweaveai/orsus-util-time': ['MAX_CLOCK_DELAY_MS', 'systemClock'],
} as const satisfies HostDependencyExports

/** Exact import specifier to reviewed runtime exports. */
type HostDependencyExports = Readonly<Record<string, readonly string[]>>

/** Complete configurable input to package dependency classification. */
export interface PackageDependencyPolicy {
  readonly clientFaceInclude: readonly string[]
  readonly clientFaceExclude: readonly string[]
  readonly hostPackages: readonly string[]
  readonly requiredServicePeers?: Readonly<Record<string, readonly string[]>>
  readonly configurationOnlyDevDependencies: Readonly<Record<string, readonly string[]>>
  readonly duplicateSafePackages?: readonly string[]
  readonly safeHostDependencyExports: HostDependencyExports
  readonly peerRequiredHostExports: HostDependencyExports
}

/** Repository dependency policy consumed by verification and benchmarking. */
export const PACKAGE_DEPENDENCY_POLICY: PackageDependencyPolicy = {
  clientFaceInclude: CLIENT_FACE_INCLUDE,
  clientFaceExclude: CLIENT_FACE_EXCLUDE,
  hostPackages: HOST_DEPENDENCY_PACKAGES,
  requiredServicePeers: REQUIRED_SERVICE_PEERS,
  configurationOnlyDevDependencies: CONFIGURATION_ONLY_DEV_DEPENDENCIES,
  duplicateSafePackages: DUPLICATE_SAFE_PACKAGES,
  safeHostDependencyExports: SAFE_HOST_DEPENDENCY_EXPORTS,
  peerRequiredHostExports: PEER_REQUIRED_HOST_EXPORTS,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a package manifest declares a dynamically loaded Client entry. */
export function hasClientDeclaration(orsusField: unknown): boolean {
  return isRecord(orsusField) && Object.hasOwn(orsusField, 'client')
}
