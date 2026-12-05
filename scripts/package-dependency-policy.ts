/** Explicit exceptions and Host packages for the published dependency policy. */

/** Packages treated as Client/Host packages without declaring `dsh.client`. */
const CLIENT_FACE_INCLUDE: readonly string[] = []

/** Packages exempted from automatic Client/Host treatment despite declaring `dsh.client`. */
const CLIENT_FACE_EXCLUDE: readonly string[] = [
  '@moonweaveai/dsh-api-session-controller',
  '@moonweaveai/dsh-api-workspace-controller',
]

/** Host-only packages whose peer relays are deliberately flattened. */
const HOST_DEPENDENCY_PACKAGES: readonly string[] = [
  '@moonweaveai/dsh-llm',
  '@moonweaveai/dsh-session',
]

/** Required Cordis services whose Host imports are type-only. */
const REQUIRED_SERVICE_PEERS = {
  '@moonweaveai/dsh-api-terminal-controller': ['@moonweaveai/dsh-subprocess'],
} as const satisfies Readonly<Record<string, readonly string[]>>

/** Development-only package relationships not represented by source imports. */
const CONFIGURATION_ONLY_DEV_DEPENDENCIES = {
  '@moonweaveai/dsh-client-locale': ['@moonweaveai/dsh-api-remotes'],
  '@moonweaveai/dsh-client-ui-conversation': [
    '@moonweaveai/dsh-api-remotes',
    '@moonweaveai/dsh-client-ui-workspace',
  ],
  '@moonweaveai/dsh-client-ui-model-selection': ['@moonweaveai/dsh-client-ui-input-trigger'],
  '@moonweaveai/dsh-client-ui-sidebar': ['@moonweaveai/dsh-client-ui-workspace'],
  '@moonweaveai/dsh-client-ui-subagent': ['@moonweaveai/dsh-client-ui-input-trigger'],
  '@moonweaveai/dsh-client-ui-theme': ['@moonweaveai/dsh-api-remotes'],
  '@moonweaveai/dsh-client-ui-tool': ['@moonweaveai/dsh-api-remotes'],
} as const satisfies Readonly<Record<string, readonly string[]>>

/** Workspace packages whose complete runtime surface is safe across duplicate installations. */
const DUPLICATE_SAFE_PACKAGES: readonly string[] = [
  '@moonweaveai/dsh-brand',
  '@moonweaveai/dsh-lazy-require',
  '@moonweaveai/dsh-typert-protocol',
  '@moonweaveai/dsh-util-code-language',
  '@moonweaveai/dsh-util-crypto',
  '@moonweaveai/dsh-util-values',
]

/**
 * Runtime exports whose values remain valid when npm installs another package copy.
 * New entries are forbidden by default. Automated agents must not add an
 * exception; every addition requires explicit human review and a dedicated,
 * prominent heading in the pull request description.
 */
const SAFE_HOST_DEPENDENCY_EXPORTS = {
  '@moonweaveai/dsh-credentials': ['credentialKey'],
  '@moonweaveai/dsh-deque': ['Deque'],
  '@moonweaveai/dsh-llm': ['callConfigEquals'],
  '@moonweaveai/dsh-session-format': ['sessionFormatLogFilename'],
  '@moonweaveai/dsh-timeout': ['MAX_TIMER_DELAY_MS'],
  '@moonweaveai/schemastery': ['default'],
} as const satisfies HostDependencyExports

/**
 * Runtime exports that require every consumer to resolve the provider's shared peer instance.
 * Consumers of these providers also call their Host services or catch their error classes,
 * so the whole provider edge stays on one installed copy.
 */
const PEER_REQUIRED_HOST_EXPORTS = {
  // `instanceof` checks need automations' own class instance.
  '@moonweaveai/dsh-experimental-automations': [
    'AutomationError', 'AutomationId',
  ],
  '@moonweaveai/dsh-experimental-human-inbox': ['InboxItemId'],
  '@moonweaveai/dsh-experimental-human-inbox/types': [
    'DECISION_KINDS', 'isInboxDeferred',
  ],
  '@moonweaveai/dsh-experimental-memory': ['FactId'],
  '@moonweaveai/dsh-experimental-objectives': [
    'CheckInId', 'KeyResultBound', 'KeyResultId', 'LinkedProjectId', 'MAX_CHECK_IN_NOTE_CHARS', 'MAX_MAGNITUDE',
    'MAX_UNIT_CHARS', 'ObjectiveId', 'ObjectivesAuthorityDenied', 'ObjectivesInvalid', 'ObjectivesLimitExceeded',
  ],
  '@moonweaveai/dsh-experimental-resident': ['ResidentId'],
  '@moonweaveai/dsh-experimental-resident/types': ['ResidentId'],
  '@moonweaveai/dsh-experimental-space-peer-auth': ['LOCAL_SPACE', 'isLoopbackOnlyHost'],
  // `instanceof` checks need the translator's own class instance.
  '@moonweaveai/dsh-experimental-translator': ['TranslationError'],
  '@moonweaveai/dsh-experimental-workspace-domain': ['EntityId', 'WorkspaceActionInvalid', 'WorkspaceKindUnknown'],
  '@moonweaveai/dsh-host-webserver': ['isLoopbackHost'],
  '@moonweaveai/dsh-llm/brand': ['ToolCallId'],
  // The tunnel speaks the relay protocol of the installed mcp-client peer.
  '@moonweaveai/dsh-mcp-client': ['RelayTunnel'],
  // `instanceof` checks need the helper's own RemoteOperationError instance, and its schemas validate that provider's wire values.
  '@moonweaveai/dsh-remote-helper': [
    'RemoteOperationError', 'entriesSchema', 'infoSchema', 'targetSchema', 'writeResultSchema',
  ],
  '@moonweaveai/dsh-scope': ['carrierKeyOf', 'createScope', 'scopeOf', 'scopeTarget'],
  '@moonweaveai/dsh-session': ['SESSION_FORMAT_VERSION', 'SessionId'],
  '@moonweaveai/dsh-session-persistence': ['SessionPersistenceNotFoundError'],
  '@moonweaveai/dsh-session-query': ['SessionQueryError'],
  // `instanceof` checks need Space's own class instance.
  '@moonweaveai/dsh-space': [
    'NativeCommandError', 'PublicDocumentLinkError', 'SpaceStateError', 'accountOwnerPrincipalId', 'pageMutationRevision',
    'resolvePeerLogin', 'spacePublicDocuments',
  ],
  '@moonweaveai/dsh-space/references': ['contentReferenceLink'],
  '@moonweaveai/dsh-storage-domain': ['defineDomain', 'domainTable'],
  // The view runs its relays on the installed remote-helper subprocess runtime, which owns the helper's process table.
  '@moonweaveai/dsh-subprocess-remote-helper': ['default'],
  '@moonweaveai/dsh-util-time': ['MAX_CLOCK_DELAY_MS', 'systemClock'],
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
