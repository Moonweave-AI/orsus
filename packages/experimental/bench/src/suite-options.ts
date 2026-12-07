/**
 * Per-suite options of the benchmark suites that read an external dataset: the pinned dataset revision or checksum,
 * the subset size, the cost bound of one task, and what the owner supplies for suites that need a prebuilt image, a
 * GPU, or a hosted service. {@link SuiteOptions} is the `suiteOptions.<suite id>` section of the plugin
 * configuration; {@link BenchSuiteFactory} is what a suite module exports to receive it.
 * @module @moonweaveai/cantilune-experimental-bench/suite-options
 */

import { isDigestPinnedImageRef } from '@moonweaveai/cantilune-experimental-environment'
import z from '@moonweaveai/schemastery'
import { BenchError } from './errors.ts'
import type { BenchSuite } from './types.ts'

/** Options the owner sets for one dataset-backed suite in `suiteOptions.<suite id>`. */
export interface SuiteOptions {
  /** Most tasks one run loads; absent uses the suite's default subset size. */
  subsetSize: number | undefined
  /** Upper-bound cost of one task in USD; absent uses the suite's default. */
  costPerTaskUsd: number | undefined
  /** Release or commit of the dataset the local copy was made from; part of the suite version. */
  revision: string | undefined
  /** Lowercase hexadecimal SHA-256 of the dataset's normalized file; the loader refuses a file that differs. */
  sha256: string | undefined
  /** Digest-pinned image the suite's tasks start from; required by suites that declare an `image` requirement. */
  image: string | undefined
  /** Seconds one grading command may run in the task environment; absent uses 600. */
  checkTimeoutSeconds: number
  /** Confirms that the environment provider offers a GPU; required by suites that declare a `gpu` requirement. */
  gpu: boolean
  /** Base URL of each hosted service by requirement name; required by suites that declare a `service` requirement. */
  endpoints: Record<string, string>
}

/** Suite options as written in `cordis.yml`; every field is optional. */
export type SuiteOptionsInput = Partial<SuiteOptions>

const optional = <T>(schema: z<T>): z<T | undefined> => z.union([schema, z.const(undefined)])

/** Loader schema of {@link SuiteOptions}. */
export const SuiteOptions: z<SuiteOptionsInput, SuiteOptions> = z.object({
  subsetSize: optional(z.number().step(1).min(1).max(100_000)),
  costPerTaskUsd: optional(z.number().min(0).max(1_000)),
  revision: optional(z.string().min(1).max(200)),
  sha256: optional(z.string().pattern(/^[0-9a-f]{64}$/u)),
  image: optional(z.string().min(1)),
  checkTimeoutSeconds: z.number().step(1).min(1).max(86_400).default(600),
  gpu: z.boolean().default(false),
  endpoints: z.dict(z.string().min(1)).default({}),
})

/** What a suite needs from the owner that its dataset copy cannot carry. */
export type SuiteRequirement =
  | { readonly kind: 'image'; readonly reason: string }
  | { readonly kind: 'gpu'; readonly reason: string }
  | { readonly kind: 'service'; readonly name: string; readonly reason: string }

/** Inputs a {@link BenchSuiteFactory} receives when the plugin loads. */
export interface SuiteFactoryInput {
  /** Validated `suiteOptions` entry of the suite; all defaults when the entry is absent. */
  readonly options: SuiteOptions
  /** Absolute Host directory of the suite's `datasets` entry, or `undefined` when none is configured. */
  readonly dataset: string | undefined
}

/** Default export of a suite module that takes options; the plugin calls `create` once per run of the plugin load. */
export interface BenchSuiteFactory {
  /** Suite id, lowercase kebab-case; `datasets` and `suiteOptions` entries use it. */
  readonly id: string
  /**
   * Build the suite for the owner's configuration.
   * @param input - validated options and the dataset directory.
   * @returns the suite.
   * @throws BenchError `BENCH_REQUIREMENT_MISSING` when a declared requirement is not met, or
   *   `BENCH_DATASET_INVALID` when no dataset directory is configured or the options pin neither revision nor checksum.
   */
  create(input: SuiteFactoryInput): BenchSuite
}

/**
 * Narrow a module's default export to a factory.
 * @param value - default export of a suite module.
 * @returns whether the value has an id and a `create` function.
 */
export function isSuiteFactory(value: object): value is BenchSuiteFactory {
  return 'create' in value && typeof value.create === 'function' && 'id' in value && typeof value.id === 'string'
}

/**
 * Check that the owner's options meet a suite's requirements; nothing runs when one is absent.
 * @param suite - suite id for the message.
 * @param requirements - what the suite declares.
 * @param options - validated owner options.
 * @throws BenchError `BENCH_REQUIREMENT_MISSING` naming the suite, the requirement, and the `suiteOptions` key that
 *   supplies it; also when `image` is not digest-pinned or an endpoint is not an http(s) URL without credentials.
 */
export function checkRequirements(suite: string, requirements: readonly SuiteRequirement[], options: SuiteOptions): void {
  const missing = (what: string, key: string): BenchError =>
    new BenchError(`Suite ${suite} needs ${what}: set suiteOptions.${suite}.${key} in the bench config.`, 'BENCH_REQUIREMENT_MISSING')
  if (options.image !== undefined && !isDigestPinnedImageRef(options.image)) {
    throw new BenchError(`suiteOptions.${suite}.image must be pinned by digest.`, 'BENCH_REQUIREMENT_MISSING')
  }
  for (const requirement of requirements) {
    switch (requirement.kind) {
      case 'image':
        if (options.image === undefined) throw missing(`a prebuilt image (${requirement.reason})`, 'image')
        break
      case 'gpu':
        if (!options.gpu) throw missing(`a GPU (${requirement.reason})`, 'gpu')
        break
      case 'service': {
        const endpoint = options.endpoints[requirement.name]
        if (endpoint === undefined) throw missing(`the hosted service "${requirement.name}" (${requirement.reason})`, `endpoints.${requirement.name}`)
        if (!isPlainHttpUrl(endpoint)) {
          throw new BenchError(`suiteOptions.${suite}.endpoints.${requirement.name} must be an http(s) URL without credentials.`, 'BENCH_REQUIREMENT_MISSING')
        }
        break
      }
    }
  }
}

function isPlainHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.username === '' && url.password === ''
  } catch {
    // Not parseable as a URL at all, which is the invalid case this predicate reports.
    return false
  }
}
