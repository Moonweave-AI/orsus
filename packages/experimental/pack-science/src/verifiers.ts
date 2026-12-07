/**
 * Science pack verifiers and environment cache-reuse verification helpers.
 * Pairs the pack's `science-hash` sequence/structure digest verifier with `@moonweaveai/cantilune-experimental-verify`'s
 * built-in `formal` (Lean 4, Z3, SymPy) verifier.
 * @module @moonweaveai/cantilune-experimental-pack-science/verifiers
 */

import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isContentHash, type ContentHash } from '@moonweaveai/cantilune-experimental-evidence'
import type { FormalArtifact, Verdict, Verifier } from '@moonweaveai/cantilune-experimental-verify'
import { z } from 'zod'
import { hashSequence, hashStructure } from './evidence.ts'

/** Registry id under which the science pack registers its sequence and structure digest verifier. */
export const SCIENCE_HASH_VERIFIER_ID = 'science-hash'

/** Validated artifact schema for {@link scienceHashVerifier}. */
export const scienceHashSchema = z.strictObject({
  /** Whether `content` is a biological sequence or a coordinate/chemical structure. */
  kind: z.enum(['sequence', 'structure']),
  /** Source-native accession or label (for example `P69905` or `1CRN`). */
  accession: z.string().min(1),
  /** Raw sequence or structure text whose canonical SHA-256 must equal `expectedHash`. */
  content: z.string().min(1),
  /** Expected 64-character lowercase hexadecimal SHA-256 digest. */
  expectedHash: z.string().refine(isContentHash, 'expectedHash must be a 64-character lowercase SHA-256 hex digest'),
})

/** Validated input accepted by {@link scienceHashVerifier}. */
export type ScienceHashArtifact = z.infer<typeof scienceHashSchema>

/**
 * Verifier that recomputes the canonical SHA-256 digest of a biological sequence or molecular/coordinate structure
 * and compares it against the recorded `expectedHash`.
 */
export const scienceHashVerifier: Verifier<ScienceHashArtifact> = {
  schema: scienceHashSchema,
  run(artifact): Promise<Verdict> {
    const computed: ContentHash = artifact.kind === 'sequence'
      ? hashSequence(artifact.content).hash
      : hashStructure(artifact.content).hash
    const subject = {
      label: `science-hash/${artifact.kind}/${artifact.accession}`,
      content: `${artifact.kind}:${artifact.accession}:${computed}`,
    }
    if (computed !== artifact.expectedHash) {
      return Promise.resolve({
        status: 'contradicted',
        confidence: 1,
        findings: [{
          code: 'SCIENCE_HASH_MISMATCH',
          message: `${artifact.kind} ${artifact.accession} digest ${computed} does not match expected ${artifact.expectedHash}`,
        }],
        subject,
      })
    }
    return Promise.resolve({ status: 'supported', confidence: 1, findings: [], subject })
  },
}

/**
 * Build a `formal` verifier artifact for a Lean 4 proof checked with `lake env lean --stdin`.
 * @param source - complete Lean 4 module source containing the theorem and proof.
 * @returns formal verifier artifact for `ctx.verifiers.verify('formal', ...)`.
 */
export function leanProofArtifact(source: string): FormalArtifact {
  return { tool: 'lean', source }
}

/**
 * Build a `formal` verifier artifact for an SMT-LIB 2 script checked with `z3 -in`.
 * @param source - SMT-LIB 2 assertions and `(check-sat)` query.
 * @param expect - expected solver answer (`unsat` by default for proof by refutation).
 * @returns formal verifier artifact for `ctx.verifiers.verify('formal', ...)`.
 */
export function z3SmtArtifact(source: string, expect: 'sat' | 'unsat' = 'unsat'): FormalArtifact {
  return { tool: 'z3', source, expect }
}

/**
 * Build a `formal` verifier artifact for a SymPy symbolic equivalence check.
 * @param lhs - left-hand SymPy expression.
 * @param rhs - right-hand SymPy expression.
 * @returns formal verifier artifact for `ctx.verifiers.verify('formal', ...)`.
 */
export function sympyEquivalenceArtifact(lhs: string, rhs: string): FormalArtifact {
  return { tool: 'sympy', lhs, rhs }
}

/** Required cache subdirectories shared across science environments under `/cache`. */
export const SCIENCE_CACHE_SUBDIRS = [
  'pixi',
  'uv',
  'elan',
  'lake',
  'mathlib',
  'nextflow',
  'r-libs',
] as const

/** Environment variable bindings expected when an environment reuses the shared science `/cache`. */
export interface ScienceCacheEnv {
  readonly PIXI_CACHE_DIR: string
  readonly UV_CACHE_DIR: string
  readonly ELAN_HOME: string
  readonly LAKE_CACHE_DIR: string
  readonly MATHLIB_CACHE_DIR: string
  readonly NEXTFLOW_HOME: string
  readonly NXF_ASSETS: string
  readonly R_LIBS_USER: string
}

/**
 * Compute the canonical shared-cache environment variable map rooted at `cacheRoot`.
 * @param cacheRoot - shared cache mount point (for example `/cache`).
 * @returns environment variable mapping for pixi, uv, elan/Lake/Mathlib, Nextflow, and R.
 */
export function scienceCacheEnv(cacheRoot: string): ScienceCacheEnv {
  const root = cacheRoot.replace(/\/+$/, '') || '/'
  const child = (name: string): string => (root === '/' ? `/${name}` : `${root}/${name}`)
  return {
    PIXI_CACHE_DIR: child('pixi'),
    UV_CACHE_DIR: child('uv'),
    ELAN_HOME: child('elan'),
    LAKE_CACHE_DIR: child('lake'),
    MATHLIB_CACHE_DIR: child('mathlib'),
    NEXTFLOW_HOME: child('nextflow'),
    NXF_ASSETS: `${child('nextflow')}/assets`,
    R_LIBS_USER: child('r-libs'),
  }
}

/** Report returned by {@link inspectSharedCacheReuse}. */
export interface SharedCacheReuseReport {
  /** Shared cache root inspected. */
  readonly cacheRoot: string
  /** Whether every required subdirectory exists and every required artifact is reusable from cache without redownloading. */
  readonly reusable: boolean
  /** Required cache subdirectories missing under `cacheRoot`. */
  readonly missingDirs: readonly string[]
  /** Required artifact paths found in the shared cache. */
  readonly cachedHits: readonly string[]
  /** Required artifact paths absent from the shared cache. */
  readonly cacheMisses: readonly string[]
}

/**
 * Inspect whether a second science environment can resolve its required toolchain artifacts directly from a shared
 * `/cache` volume populated by an earlier environment, without re-downloading.
 * @param options - shared cache root and relative artifact paths expected to be present (for example `pixi/pkgs/...`).
 * @returns structured reuse report listing hits, misses, and missing cache directories.
 */
export async function inspectSharedCacheReuse(options: {
  readonly cacheRoot: string
  readonly requiredArtifacts: readonly string[]
}): Promise<SharedCacheReuseReport> {
  const missingDirs: string[] = []
  for (const subdir of SCIENCE_CACHE_SUBDIRS) {
    try {
      const info = await stat(join(options.cacheRoot, subdir))
      if (!info.isDirectory()) missingDirs.push(subdir)
    } catch (_missingDir: unknown) {
      // Missing or unreadable cache subdirectory is reported in missingDirs rather than throwing.
      missingDirs.push(subdir)
    }
  }
  const cachedHits: string[] = []
  const cacheMisses: string[] = []
  for (const artifact of options.requiredArtifacts) {
    const clean = artifact.replace(/^\/+/, '')
    if (clean.split('/').includes('..')) {
      cacheMisses.push(artifact)
      continue
    }
    try {
      const target = join(options.cacheRoot, clean)
      const info = await stat(target)
      if (info.isFile()) {
        cachedHits.push(clean)
      } else if (info.isDirectory()) {
        const entries = await readdir(target)
        if (entries.length > 0) cachedHits.push(clean)
        else cacheMisses.push(clean)
      } else {
        cacheMisses.push(clean)
      }
    } catch (_missingArtifact: unknown) {
      // Absence in the shared cache counts as a cache miss for the second environment.
      cacheMisses.push(clean)
    }
  }
  return {
    cacheRoot: options.cacheRoot,
    reusable: missingDirs.length === 0 && cacheMisses.length === 0,
    missingDirs,
    cachedHits,
    cacheMisses,
  }
}
