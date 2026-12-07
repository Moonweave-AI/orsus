/** Explicit exceptions and Host packages for the published dependency policy. */

/** Packages treated as Client/Host packages without declaring `dsh.client`. */
const CLIENT_FACE_INCLUDE: readonly string[] = []

/** Packages exempted from automatic Client/Host treatment despite declaring `dsh.client`. */
const CLIENT_FACE_EXCLUDE: readonly string[] = [
  '@moonweaveai/cantilune-api-session-controller',
  '@moonweaveai/cantilune-api-workspace-controller',
]

/** Host-only packages whose peer relays are deliberately flattened. */
const HOST_DEPENDENCY_PACKAGES: readonly string[] = [
  '@moonweaveai/cantilune-llm',
  '@moonweaveai/cantilune-session',
]

/** Required Cordis services whose Host imports are type-only. */
const REQUIRED_SERVICE_PEERS = {
  '@moonweaveai/cantilune-api-terminal-controller': ['@moonweaveai/cantilune-subprocess'],
} as const satisfies Readonly<Record<string, readonly string[]>>

/** Development-only package relationships not represented by source imports. */
const CONFIGURATION_ONLY_DEV_DEPENDENCIES = {
  '@moonweaveai/cantilune-client-locale': ['@moonweaveai/cantilune-api-remotes'],
  '@moonweaveai/cantilune-client-ui-conversation': [
    '@moonweaveai/cantilune-api-remotes',
    '@moonweaveai/cantilune-client-ui-workspace',
  ],
  '@moonweaveai/cantilune-client-ui-model-selection': ['@moonweaveai/cantilune-client-ui-input-trigger'],
  '@moonweaveai/cantilune-client-ui-sidebar': ['@moonweaveai/cantilune-client-ui-workspace'],
  '@moonweaveai/cantilune-client-ui-subagent': ['@moonweaveai/cantilune-client-ui-input-trigger'],
  '@moonweaveai/cantilune-client-ui-theme': ['@moonweaveai/cantilune-api-remotes'],
  '@moonweaveai/cantilune-client-ui-tool': ['@moonweaveai/cantilune-api-remotes'],
} as const satisfies Readonly<Record<string, readonly string[]>>

/** Workspace packages whose complete runtime surface is safe across duplicate installations. */
const DUPLICATE_SAFE_PACKAGES: readonly string[] = [
  '@moonweaveai/cantilune-brand',
  '@moonweaveai/cantilune-lazy-require',
  '@moonweaveai/cantilune-typert-protocol',
  '@moonweaveai/cantilune-util-code-language',
  '@moonweaveai/cantilune-util-crypto',
  '@moonweaveai/cantilune-util-values',
]

/**
 * Runtime exports whose values remain valid when npm installs another package copy.
 * New entries are forbidden by default. Automated agents must not add an
 * exception; every addition requires explicit human review and a dedicated,
 * prominent heading in the pull request description.
 */
const SAFE_HOST_DEPENDENCY_EXPORTS = {
  '@moonweaveai/cantilune-credentials': ['credentialKey'],
  '@moonweaveai/cantilune-deque': ['Deque'],
  '@moonweaveai/cantilune-llm': ['callConfigEquals'],
  '@moonweaveai/cantilune-session-format': ['sessionFormatLogFilename'],
  '@moonweaveai/cantilune-timeout': ['MAX_TIMER_DELAY_MS'],
  '@moonweaveai/schemastery': ['default'],
} as const satisfies HostDependencyExports

/**
 * Runtime exports that require every consumer to resolve the provider's shared peer instance.
 * Consumers of these providers also call their Host services or catch their error classes,
 * so the whole provider edge stays on one installed copy.
 */
const PEER_REQUIRED_HOST_EXPORTS = {
  // `instanceof` checks need automations' own class instance.
  '@moonweaveai/cantilune-experimental-automations': [
    'AutomationError', 'AutomationId',
  ],
  '@moonweaveai/cantilune-experimental-human-inbox': ['InboxItemId'],
  '@moonweaveai/cantilune-experimental-human-inbox/types': [
    'DECISION_KINDS', 'isInboxDeferred',
  ],
  '@moonweaveai/cantilune-experimental-memory': ['FactId'],
  '@moonweaveai/cantilune-experimental-objectives': [
    'CheckInId', 'KeyResultBound', 'KeyResultId', 'LinkedProjectId', 'MAX_CHECK_IN_NOTE_CHARS', 'MAX_MAGNITUDE',
    'MAX_UNIT_CHARS', 'ObjectiveId', 'ObjectivesAuthorityDenied', 'ObjectivesInvalid', 'ObjectivesLimitExceeded',
  ],
  '@moonweaveai/cantilune-experimental-resident': ['ResidentId'],
  '@moonweaveai/cantilune-experimental-resident/types': ['ResidentId'],
  '@moonweaveai/cantilune-experimental-space-peer-auth': ['LOCAL_SPACE', 'isLoopbackOnlyHost'],
  // `instanceof` checks need the translator's own class instance.
  '@moonweaveai/cantilune-experimental-translator': ['TranslationError'],
  '@moonweaveai/cantilune-experimental-workspace-domain': ['EntityId', 'WorkspaceActionInvalid', 'WorkspaceKindUnknown'],
  '@moonweaveai/cantilune-host-webserver': ['isLoopbackHost'],
  '@moonweaveai/cantilune-llm/brand': ['ToolCallId'],
  // The tunnel speaks the relay protocol of the installed mcp-client peer.
  '@moonweaveai/cantilune-mcp-client': ['RelayTunnel'],
  // `instanceof` checks need the helper's own RemoteOperationError instance, and its schemas validate that provider's wire values.
  '@moonweaveai/cantilune-remote-helper': [
    'RemoteOperationError', 'entriesSchema', 'infoSchema', 'targetSchema', 'writeResultSchema',
  ],
  '@moonweaveai/cantilune-scope': ['carrierKeyOf', 'createScope', 'scopeOf', 'scopeTarget'],
  '@moonweaveai/cantilune-session': ['SESSION_FORMAT_VERSION', 'SessionId'],
  '@moonweaveai/cantilune-session-persistence': ['SessionPersistenceNotFoundError'],
  '@moonweaveai/cantilune-session-query': ['SessionQueryError'],
  // `instanceof` checks need Space's own class instance.
  '@moonweaveai/cantilune-space': [
    'NativeCommandError', 'PublicDocumentLinkError', 'SpaceStateError', 'accountOwnerPrincipalId', 'pageMutationRevision',
    'resolvePeerLogin', 'spacePublicDocuments',
  ],
  '@moonweaveai/cantilune-space/references': ['contentReferenceLink'],
  '@moonweaveai/cantilune-storage-domain': ['defineDomain', 'domainTable'],
  // The view runs its relays on the installed remote-helper subprocess runtime, which owns the helper's process table.
  '@moonweaveai/cantilune-subprocess-remote-helper': ['default'],
  '@moonweaveai/cantilune-util-time': ['MAX_CLOCK_DELAY_MS', 'systemClock'],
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
export function hasClientDeclaration(dshField: unknown): boolean {
  return isRecord(dshField) && Object.hasOwn(dshField, 'client')
}
