/**
 * The domain pack source: pack directories laid out as `packages/experimental/pack-<name>`.
 * @module @moonweaveai/cantilune-experimental-capability-catalog/sources/packs
 */

import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import z from 'zod'
import { capabilityEntryId } from '../ids.ts'
import type { CapabilityEntry, CapabilityEvaluator, CapabilitySource, RejectedItem } from '../types.ts'

/** What an evaluator lookup needs to find the latest verdict of one pack. */
export interface PackIdentity {
  /** Suite id from `eval/manifest.json`. */
  readonly suite: string
  /** Version of the pack package. */
  readonly version: string
  /** Limits the pack declares. */
  readonly thresholds: { readonly minPassRate: number; readonly maxCostUsd: number }
}

/**
 * Finds the latest bench verdict of a pack.
 * @param pack - suite, version, and thresholds of the pack.
 * @returns the verdict, or `undefined` when bench holds no finished run of that suite and version.
 */
export type PackEvaluatorLookup = (pack: PackIdentity) => CapabilityEvaluator | undefined

/** Source name of the packs. */
export const PACKS_SOURCE = 'packs'

const PLACEHOLDER_DIGEST = `sha256:${'0'.repeat(64)}`

const packageJson = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  description: z.string().default(''),
})

const evalManifest = z.object({
  suite: z.string().min(1),
  image: z.string().min(1),
  thresholds: z.object({ minPassRate: z.number().min(0).max(1), maxCostUsd: z.number().min(0) }),
  costPerTaskUsd: z.number().min(0),
})

async function readJson<T>(path: string, schema: z.ZodType<T>, label: string): Promise<T | string> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    // The reason names the file, never the Host path or the system error text.
    return `${label} cannot be read`
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    // The parser message can quote file content; the reason states only that the file is not JSON.
    return `${label} is not valid JSON`
  }
  const parsed = schema.safeParse(json)
  if (parsed.success) return parsed.data
  const field = parsed.error.issues.slice(0, 1).map(issue => issue.path.map(String).join('.')).join('')
  return `${label} field "${field}" is missing or has the wrong type or range`
}

function pinOf(image: string): string | undefined {
  const digest = /@(sha256:[0-9a-f]{64})$/u.exec(image)?.[1]
  return digest === undefined || digest === PLACEHOLDER_DIGEST ? undefined : digest
}

async function readPack(directory: string, evaluate: PackEvaluatorLookup): Promise<CapabilityEntry | string> {
  const pack = await readJson(join(directory, 'package.json'), packageJson, 'package.json')
  if (typeof pack === 'string') return pack
  const manifest = await readJson(join(directory, 'eval', 'manifest.json'), evalManifest, 'eval/manifest.json')
  if (typeof manifest === 'string') return manifest
  const evaluator = evaluate({ suite: manifest.suite, version: pack.version, thresholds: manifest.thresholds })
  return {
    id: capabilityEntryId('pack', pack.name, pack.version),
    kind: 'pack',
    name: pack.name,
    description: pack.description,
    publisher: pack.name.startsWith('@') ? pack.name.slice(1, pack.name.indexOf('/')) : 'unknown',
    // The scope of the package name is the pack's own claim; the owner chose the directory, not the publisher.
    publisherEvidence: 'none',
    version: pack.version,
    digest: pinOf(manifest.image),
    permissions: ['runs-in-environment'],
    network: [],
    credentials: [],
    costNotes: `Evaluation costs up to ${manifest.costPerTaskUsd} USD per task.`,
    ...evaluator === undefined ? {} : { evaluator },
  }
}

/**
 * Build the pack source.
 * @param directories - absolute pack package directories.
 * @param evaluate - verdict lookup; reads bench when it is mounted.
 * @returns the source; a directory that cannot be read as a pack is one rejected item.
 */
export function packsSource(directories: readonly string[], evaluate: PackEvaluatorLookup): CapabilitySource {
  return {
    name: PACKS_SOURCE,
    async read() {
      const entries: CapabilityEntry[] = []
      const rejected: RejectedItem[] = []
      for (const directory of directories) {
        const result = await readPack(directory, evaluate)
        if (typeof result === 'string') rejected.push({ item: basename(directory), reason: result })
        else entries.push(result)
      }
      return { entries, rejected }
    },
  }
}
