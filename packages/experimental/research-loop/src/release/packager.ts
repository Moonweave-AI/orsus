/**
 * Default concrete {@link ReleasePackagerPort} combining arXiv submission packaging,
 * clean reproduction repository assembly, and validated RO-Crate 1.2 descriptor generation.
 * @module @moonweaveai/cantilune-experimental-research-loop/release/packager
 */

import type { ClaimId, EvidenceService } from '@moonweaveai/cantilune-experimental-evidence'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type { ResearchLoopSettings } from '../config.ts'
import type { CampaignSnapshot, ReleasePackageArtifact, ReleasePackagerPort } from '../types.ts'
import {
  buildArxivPackage,
  sha256Hex,
  type ArxivCleanerPort,
  type ArxivCompilerPort,
  type ArxivFlattenerPort,
  type ArxivPackageResult,
  type BuildArxivPackageInput,
} from './arxiv.ts'
import { buildReproRepository, type BuildReproRepoInput, type ReproPackageResult } from './repro.ts'
import {
  buildReleaseRoCrate,
  type ReleaseRoCrateLicense,
  type ReleaseRoCrateResult,
} from './ro-crate.ts'

/** Dependencies used by {@link DefaultReleasePackager}. */
export interface DefaultReleasePackagerDeps {
  /** Validated research-loop deployment settings. */
  readonly settings: ResearchLoopSettings
  /** Clock stamping RO-Crate publication timestamps. */
  readonly clock: Clock
  /** Lazy lookup for mounted `ctx.evidence`. */
  readonly getEvidence: () => EvidenceService | undefined
  /** Optional external LaTeX flattener port (`latexpand`). */
  readonly arxivFlattener?: ArxivFlattenerPort | undefined
  /** Optional external LaTeX comment cleaner port (`arxiv_latex_cleaner` / `ALC-NG`). */
  readonly arxivCleaner?: ArxivCleanerPort | undefined
  /** Optional arXiv TeX Live compiler port. */
  readonly arxivCompiler?: ArxivCompilerPort | undefined
}

/** Extended build request accepted by {@link DefaultReleasePackager.buildReleaseBundle}. */
export interface ReleaseBundleRequest {
  /** Campaign snapshot being packaged. */
  readonly snapshot: CampaignSnapshot
  /** Non-retracted verified claim ids included in the release bundle. */
  readonly includedClaimIds: readonly ClaimId[]
  /** Retracted claim ids excluded from the release bundle. */
  readonly excludedRetractedClaimIds: readonly ClaimId[]
  /** Release bundle title. */
  readonly title: string
  /** Optional target venue or destination label. */
  readonly target?: string | undefined
  /** Explicit point-in-time disclosure when `frame.asOf` is set. */
  readonly cutoffDisclosure?: string | undefined
  /** Optional arXiv source package specification. */
  readonly arxiv?: BuildArxivPackageInput | undefined
  /** Optional clean reproduction repository specification. */
  readonly repro?: BuildReproRepoInput | undefined
  /** Optional RO-Crate license metadata. */
  readonly license?: ReleaseRoCrateLicense | undefined
  /** Cooperative abort signal. */
  readonly signal?: AbortSignal | undefined
}

/** Complete typed release bundle returned by {@link DefaultReleasePackager.buildReleaseBundle}. */
export interface ReleaseBundleOutput extends ReleasePackageArtifact {
  /** Canonical SHA-256 digest over the release manifest and all built artifact digests. */
  readonly packageDigest: string
  /** Assembled clean arXiv submission package when `arxiv` was requested. */
  readonly arxiv?: ArxivPackageResult | undefined
  /** Assembled clean reproduction repository when `repro` was requested. */
  readonly repro?: ReproPackageResult | undefined
  /** Validated RO-Crate 1.2 metadata descriptor produced for the release. */
  readonly roCrate: ReleaseRoCrateResult
}

/**
 * Concrete default implementation of {@link ReleasePackagerPort} assembling:
 * - clean, compiled, hygiene-scanned arXiv packages (`buildArxivPackage`),
 * - verified clean reproduction repositories (`buildReproRepository`), and
 * - validated RO-Crate 1.2 descriptors (`buildReleaseRoCrate`) carrying campaign lineage,
 *   `frame.asOf` cutoff disclosure, and artifact SHA-256 digests.
 */
export class DefaultReleasePackager implements ReleasePackagerPort {
  private readonly deps: DefaultReleasePackagerDeps

  /**
   * @param deps - settings, clock, evidence lookup, and optional arXiv flattener/cleaner/compiler ports.
   */
  constructor(deps: DefaultReleasePackagerDeps) {
    this.deps = deps
  }

  /**
   * Build the full typed release bundle (arXiv package, clean reproduction repository, and RO-Crate 1.2 descriptor).
   * @param request - campaign snapshot, claim lists, optional arXiv/repro inputs, and license.
   * @returns release artifact summary, JSON manifest, canonical package SHA-256 digest, and typed sub-bundles.
   */
  async buildReleaseBundle(request: ReleaseBundleRequest): Promise<ReleaseBundleOutput> {
    let arxiv: ArxivPackageResult | undefined
    if (request.arxiv !== undefined) {
      arxiv = await buildArxivPackage(
        {
          ...request.arxiv,
          ...request.signal === undefined ? {} : { signal: request.arxiv.signal ?? request.signal },
        },
        {
          texImage: this.deps.settings.arxivTexImage,
          compilerCommand: this.deps.settings.arxivCompilerCommand,
          timeoutMs: this.deps.settings.packageTimeoutMs,
          flattener: this.deps.arxivFlattener,
          cleaner: this.deps.arxivCleaner,
          compiler: this.deps.arxivCompiler,
        },
      )
    }

    const repro = request.repro === undefined
      ? undefined
      : buildReproRepository(request.repro, this.deps.settings.reproExcludedGlobs)

    const roCrate = buildReleaseRoCrate({
      snapshot: request.snapshot,
      includedClaimIds: request.includedClaimIds,
      excludedRetractedClaimIds: request.excludedRetractedClaimIds,
      title: request.title,
      cutoffDisclosure: request.cutoffDisclosure,
      target: request.target,
      arxiv,
      repro,
      evidence: this.deps.getEvidence(),
      license: request.license,
      datePublished: this.deps.clock.now().getTime(),
    })

    const digestInputs = [
      `campaign:${request.snapshot.campaign.id}`,
      `ro-crate:${roCrate.sha256}`,
      ...(arxiv === undefined ? [] : [`arxiv:${arxiv.packageSha256}`]),
      ...(repro === undefined ? [] : [`repro:${repro.manifest.treeSha256}`]),
    ].join('\n')
    const packageDigest = sha256Hex(digestInputs)

    const activeFrame = request.snapshot.nodes.find(node => node.id === request.snapshot.campaign.activeFrameNodeId)
    const asOf = activeFrame?.asOf ?? request.snapshot.campaign.asOf

    const arxivManifest: Record<string, JsonValue> | undefined = arxiv === undefined
      ? undefined
      : {
        entrypoint: arxiv.entrypoint,
        packageSha256: arxiv.packageSha256,
        texImage: arxiv.compile.texImage,
        compileExitCode: arxiv.compile.exitCode,
        clean: arxiv.hygiene.clean,
        includedFiles: arxiv.digests.map(d => ({ path: d.path, sha256: d.sha256, bytes: d.bytes })),
        inlinedFiles: [...arxiv.inlinedFiles],
        excludedFiles: [...arxiv.excludedFiles],
      }

    const reproManifest: Record<string, JsonValue> | undefined = repro === undefined
      ? undefined
      : {
        treeSha256: repro.manifest.treeSha256,
        lockfileOrContainer: repro.manifest.lockfileOrContainer,
        licensePath: repro.manifest.licensePath,
        reproductionScripts: [...repro.manifest.reproductionScripts],
        ...(repro.manifest.modelCardPath === undefined ? {} : { modelCardPath: repro.manifest.modelCardPath }),
        ...(repro.manifest.datasetCardPath === undefined ? {} : { datasetCardPath: repro.manifest.datasetCardPath }),
        includedFiles: repro.manifest.includedFiles.map(d => ({ path: d.path, sha256: d.sha256, bytes: d.bytes })),
        excludedFiles: repro.manifest.excludedFiles.map(e => ({ path: e.path, reason: e.reason })),
      }

    const manifest: Record<string, JsonValue> = {
      campaignId: request.snapshot.campaign.id,
      title: request.title,
      packageDigest,
      ...(request.target === undefined ? {} : { target: request.target }),
      includedClaimIds: [...request.includedClaimIds],
      excludedRetractedClaimIds: [...request.excludedRetractedClaimIds],
      nodeCount: request.snapshot.nodes.length,
      edgeCount: request.snapshot.edges.length,
      ...(request.cutoffDisclosure === undefined ? {} : { cutoffDisclosure: request.cutoffDisclosure }),
      roCrate: {
        descriptorPath: roCrate.descriptorPath,
        sha256: roCrate.sha256,
        context: roCrate.document['@context'],
        entityCount: roCrate.document['@graph'].length,
      },
      ...(arxivManifest === undefined ? {} : { arxiv: arxivManifest }),
      ...(reproManifest === undefined ? {} : { repro: reproManifest }),
    }

    const parts: string[] = [`${request.includedClaimIds.length} claims`, 'RO-Crate 1.2']
    if (arxiv !== undefined) parts.push(`arXiv (${arxiv.files.length} files, clean)`)
    if (repro !== undefined) parts.push(`repro (${repro.files.length} files)`)
    if (asOf !== undefined) parts.push(`asOf ${asOf}`)

    return {
      summary: `Release package for "${request.snapshot.campaign.title}" (${parts.join(', ')})`,
      manifest,
      packageDigest,
      ...(arxiv === undefined ? {} : { arxiv }),
      ...(repro === undefined ? {} : { repro }),
      roCrate,
    }
  }

  /**
   * {@link ReleasePackagerPort.buildPackage} adapter delegating to {@link buildReleaseBundle}.
   * @param request - campaign snapshot, included claim ids, optional target, and cutoff disclosure.
   * @returns summary and lossless JSON manifest.
   */
  async buildPackage(request: {
    readonly snapshot: CampaignSnapshot
    readonly includedClaimIds: readonly ClaimId[]
    readonly excludedRetractedClaimIds?: readonly ClaimId[] | undefined
    readonly title?: string | undefined
    readonly target?: string | undefined
    readonly cutoffDisclosure?: string | undefined
    readonly arxiv?: BuildArxivPackageInput | undefined
    readonly repro?: BuildReproRepoInput | undefined
    readonly license?: ReleaseRoCrateLicense | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<ReleasePackageArtifact> {
    const bundle = await this.buildReleaseBundle({
      snapshot: request.snapshot,
      includedClaimIds: request.includedClaimIds,
      excludedRetractedClaimIds: request.excludedRetractedClaimIds ?? [],
      title: request.title ?? `Release: ${request.snapshot.campaign.title}`,
      target: request.target,
      cutoffDisclosure: request.cutoffDisclosure,
      arxiv: request.arxiv,
      repro: request.repro,
      license: request.license,
      signal: request.signal,
    })
    return {
      summary: bundle.summary,
      manifest: bundle.manifest,
    }
  }
}
