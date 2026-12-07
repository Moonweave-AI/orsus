/**
 * Structured Stage 2 plugin market listing types for domain packs, environment images, and `capability_request` wiring.
 * @module @moonweaveai/cantilune-experimental-plugin-market-bundle/types
 */

/** Convenience reference names of the nine built-in Stage 2 domain packs. */
export const STAGE2_PACK_NAMES = [
  'pack-ai-research',
  'pack-algorithms',
  'pack-build',
  'pack-design',
  'pack-finance',
  'pack-hardware',
  'pack-life',
  'pack-science',
  'pack-systems',
] as const

/** One of the nine built-in {@link STAGE2_PACK_NAMES}. */
export type BuiltinStage2PackName = (typeof STAGE2_PACK_NAMES)[number]

/** Domain pack name: any built-in {@link BuiltinStage2PackName} or a valid kebab-case / scoped custom pack name. */
export type Stage2PackName = BuiltinStage2PackName | (string & {})

/** Convenience reference names of the seven built-in Stage 2 environment images. */
export const STAGE2_IMAGE_NAMES = [
  'env-core',
  'env-gui',
  'env-gpu',
  'env-docparse-grobid',
  'env-docparse-docling',
  'env-docparse-mineru',
  'env-docparse-olmocr',
] as const

/** One of the seven built-in {@link STAGE2_IMAGE_NAMES}. */
export type BuiltinStage2ImageName = (typeof STAGE2_IMAGE_NAMES)[number]

/** Environment image name: any built-in {@link BuiltinStage2ImageName} or a valid kebab-case custom image name. */
export type Stage2ImageName = BuiltinStage2ImageName | (string & {})

/** Entry kinds published in the Stage 2 market catalog. */
export type MarketEntryKind = 'pack' | 'image'

/** OCI platforms declared by Stage 2 environment images. */
export type ImagePlatform = 'linux/amd64' | 'linux/arm64'

/** Whether an environment image digest comes from a built manifest in `images.json` or its committed recipe files. */
export type ImageBuildStatus = 'built' | 'recipe-pinned'

/** Action-class and resource permission declaration published with every Stage 2 market entry. */
export interface MarketPermissions {
  /** Routine action classes permitted within charter limits. */
  readonly routine: readonly string[]
  /** Sensitive action classes requiring explicit human approval. */
  readonly sensitive: readonly string[]
  /** Action classes permanently prohibited for this entry. */
  readonly never: readonly string[]
  /** External or loopback network hosts the entry declares. */
  readonly network: readonly string[]
  /** Filesystem scopes accessed inside the agent environment. */
  readonly filesystem: readonly string[]
  /** Capability-catalog permission tags such as `runs-in-environment` and `effect:write`. */
  readonly capabilityTags: readonly string[]
}

/** Evaluation thresholds enforced by a domain pack's evaluation manifest. */
export interface PackEvaluatorThresholds {
  /** Minimum pass rate in `[0, 1]`. */
  readonly minPassRate: number
  /** Maximum spend per evaluation run in USD. */
  readonly maxCostUsd: number
}

/** Latest verified evaluation baseline published alongside a domain pack market entry. */
export interface PackEvaluatorResults {
  /** Evaluation suite identifier from `eval/manifest.json`. */
  readonly suiteId: string
  /** Evaluation suite version from `eval/manifest.json`. */
  readonly suiteVersion: string
  /** Execution mode that produced the baseline verdict. */
  readonly mode: 'keyless-deterministic' | 'model'
  /** Summary verdict (`pass` or `fail`). */
  readonly verdict: 'pass' | 'fail'
  /** Whether every threshold held. */
  readonly passed: boolean
  /** Overall pass rate in `[0, 1]`. */
  readonly passRate: number
  /** Total tasks in the pack's evaluation suite. */
  readonly taskCount: number
  /** Tasks passed in the verified baseline. */
  readonly passedTasks: number
  /** Estimated cost per task in USD from `eval/manifest.json`. */
  readonly costPerTaskUsd: number
  /** Thresholds enforced by the evaluation suite. */
  readonly thresholds: PackEvaluatorThresholds
}

/** Digest-pinned image lineage recorded for a domain pack. */
export interface PackImageReference {
  /** Digest-pinned container reference (`<repo>@sha256:<64 hex>`). */
  readonly ref: string
  /** Base environment image name (for example `env-core`, `env-gui`, or a custom `env-*` image). */
  readonly baseImage: Stage2ImageName
  /** Pinned SHA-256 digest of {@link baseImage}. */
  readonly baseImageDigest: string
}

/** Market entry for one Stage 2 domain pack. */
export interface Stage2PackMarketEntry {
  /** Stable capability id (`pack:<packageName>@<version>`). */
  readonly id: string
  /** Short canonical pack name (`pack-<domain>`). */
  readonly name: Stage2PackName
  /** Entry kind, always `'pack'`. */
  readonly kind: 'pack'
  /** Workspace npm package name (`@moonweaveai/cantilune-experimental-pack-<domain>`). */
  readonly packageName: string
  /** Official publisher scope (`@moonweaveai`). */
  readonly publisher: string
  /** Exact package version matching `package.json`. */
  readonly version: string
  /** Concise pack description matching `package.json`. */
  readonly description: string
  /** Pinned `sha256:<64 hex>` content digest (never floating `latest` or all-zero placeholder). */
  readonly digest: string
  /** Digest-pinned pack image reference and base environment image lineage. */
  readonly image: PackImageReference
  /** Repository-relative path to the pack's `cordis.patch.yml` overlay. */
  readonly patchPath: string
  /** Package-relative path to the pack's `cordis.patch.yml` overlay. */
  readonly cordisPatch: string
  /** Package subpath exporting the pack evaluation suite. */
  readonly suiteExport: string
  /** Bundled Agent Skills shipped with the pack. */
  readonly skills: readonly string[]
  /** Declared routine, sensitive, never, network, and filesystem permissions. */
  readonly permissions: MarketPermissions
  /** Latest verified evaluator results sourced from `eval/manifest.json` and baseline runs. */
  readonly evaluatorResults: PackEvaluatorResults
}

/** Market entry for one Stage 2 environment image. */
export interface Stage2ImageMarketEntry {
  /** Stable capability id (`environment-image:<name>@<version>`). */
  readonly id: string
  /** Short image name (`env-core`, `env-gui`, `env-gpu`, or `env-docparse-*`). */
  readonly name: Stage2ImageName
  /** Entry kind, always `'image'`. */
  readonly kind: 'image'
  /** Official publisher scope (`@moonweaveai`). */
  readonly publisher: string
  /** Release version label matching `images.json` / `recipe.json`. */
  readonly version: string
  /** Concise description of the image layer. */
  readonly description: string
  /** Digest-pinned OCI reference (`cantilune/<name>@sha256:<64 hex>`). */
  readonly ref: string
  /** Pinned `sha256:<64 hex>` digest matching `ref` (never floating `latest` or all-zero placeholder). */
  readonly digest: string
  /** Lowercase 64-hex SHA-256 recipe digest. */
  readonly recipeDigest: string
  /** Whether the digest comes from a built manifest in `images.json` or its committed recipe files. */
  readonly buildStatus: ImageBuildStatus
  /** Supported OCI platforms. */
  readonly platforms: readonly ImagePlatform[]
  /** On-demand service names declared by the image (such as `display`, `vnc`, `browser`). */
  readonly lazyServices: readonly string[]
  /** Declared routine, sensitive, never, network, and filesystem permissions. */
  readonly permissions: MarketPermissions
}

/** Union of Stage 2 pack and environment image market entries. */
export type Stage2MarketEntry = Stage2PackMarketEntry | Stage2ImageMarketEntry

/** Complete validated Stage 2 plugin market catalog. */
export interface Stage2MarketCatalog {
  /** Catalog format version. */
  readonly schemaVersion: 1
  /** Default official publisher scope. */
  readonly publisher: string
  /** All nine Stage 2 domain pack entries. */
  readonly packs: readonly Stage2PackMarketEntry[]
  /** All seven Stage 2 environment image entries. */
  readonly images: readonly Stage2ImageMarketEntry[]
}

/** Structural capability-catalog entry view emitted by {@link createStage2MarketCapabilitySource}. */
export interface Stage2CapabilityEntry {
  /** Stable capability id (`pack:<packageName>@<version>` or `environment-image:<name>@<version>`). */
  readonly id: string
  /** Capability kind recognized by `ctx.capabilities`. */
  readonly kind: 'pack' | 'environment-image'
  /** Package name for packs, or short image name for environment images. */
  readonly name: string
  /** Concise description. */
  readonly description: string
  /** Publisher identifier (`moonweaveai` for verified catalog trust lookup). */
  readonly publisher: string
  /** Catalog-verified publisher evidence. */
  readonly publisherEvidence: 'catalog'
  /** Exact version string. */
  readonly version: string
  /** Pinned `sha256:<64 hex>` digest. */
  readonly digest: string
  /** Flat permission tags including capability tags and action-class markers. */
  readonly permissions: readonly string[]
  /** Declared network hosts. */
  readonly network: readonly string[]
  /** Named credentials required (empty for keyless packs/images). */
  readonly credentials: readonly string[]
  /** Evaluation cost remarks for packs, or empty string for images. */
  readonly costNotes: string
  /** Latest evaluator verdict for packs. */
  readonly evaluator?: {
    readonly suite: string
    readonly runId: string
    readonly packVersion: string
    readonly passed: boolean
    readonly passRate: number
    readonly failures: readonly string[]
  }
}

/** Structural capability source compatible with `ctx.capabilities.registerSource(...)`. */
export interface Stage2MarketCapabilitySource {
  /** Unique source registration name. */
  readonly name: string
  /**
   * Read every Stage 2 pack and environment image entry.
   * @param signal - optional abort signal honored before returning.
   * @returns entries and an empty rejected list.
   */
  read(signal: AbortSignal): Promise<{ readonly entries: readonly Stage2CapabilityEntry[]; readonly rejected: readonly [] }>
}

/** Minimal tool execution result returned by `ctx.tools.execute` for `capability_request`. */
export interface CapabilityRequestToolResult {
  /** Whether the tool call failed or was denied by the approval gate. */
  readonly isError: boolean
  /** Structured or rendered text blocks emitted by the tool runtime. */
  readonly content: readonly { readonly type: string; readonly text?: string }[]
}

/** Minimal target agent reference passed to `capability_request`. */
export interface TargetAgentRef {
  /** Target agent identifier. */
  readonly id: string
}

/** Minimal tool execution invocation accepted by {@link CapabilityRequestExecutor}. */
export interface CapabilityRequestInvocation<TAgent extends TargetAgentRef = TargetAgentRef> {
  /** Tool call id used by the approval ledger. */
  readonly callId: string
  /** Always `'capability_request'`. */
  readonly name: 'capability_request'
  /** Tool arguments requesting agent-scoped pack installation. */
  readonly arguments: {
    readonly entry: string
    readonly scope: 'agent'
    readonly reason: string
  }
  /** The single target agent whose preset receives the pack upon human approval. */
  readonly agent: TAgent
  /** Cancellation signal for the install call. */
  readonly signal: AbortSignal
}

/** Function delegating a pack install through the `capability_request` tool runtime. */
export type CapabilityRequestExecutor<TAgent extends TargetAgentRef = TargetAgentRef> = (
  invocation: CapabilityRequestInvocation<TAgent>,
) => Promise<CapabilityRequestToolResult>

/** Request to install one Stage 2 domain pack into a single target agent via `capability_request`. */
export interface Stage2PackInstallRequest<TAgent extends TargetAgentRef = TargetAgentRef> {
  /** Pack id (`pack:@moonweaveai/...`), short pack name (`pack-finance`), or npm package name. */
  readonly pack: string
  /** Human-visible justification shown in the `capability_request` approval prompt. */
  readonly reason: string
  /** Target agent whose preset alone receives the installed pack on approval. */
  readonly agent: TAgent | undefined
  /** Optional caller-expected `sha256:<64 hex>` digest verified before calling `capability_request`. */
  readonly expectedDigest?: string
  /** Optional explicit call id; defaults to a generated UUID. */
  readonly callId?: string
  /** Optional cancellation signal. */
  readonly signal?: AbortSignal
  /** Optional custom market catalog; defaults to the bundled Stage 2 catalog. */
  readonly catalog?: Stage2MarketCatalog
  /** Executor invoking the real `capability_request` tool through `ctx.tools.execute`. */
  readonly executeCapabilityRequest: CapabilityRequestExecutor<TAgent>
}

/** Verified result of an approved single-agent Stage 2 pack installation. */
export interface Stage2PackInstallOutcome {
  /** Always `'installed'`. */
  readonly status: 'installed'
  /** Installed pack market entry. */
  readonly entry: Stage2PackMarketEntry
  /** Target agent id that received the pack overlay. */
  readonly agentId: string
  /** Always `'agent'`, confirming single-agent preset isolation. */
  readonly scope: 'agent'
  /** Pinned `sha256:<64 hex>` digest verified for the install. */
  readonly digest: string
  /** Installed package name confirmed by `capability_request`. */
  readonly packageName: string
  /** Installed package version confirmed by `capability_request`. */
  readonly version: string
}
