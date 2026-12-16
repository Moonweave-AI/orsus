/** Pinned streaming model manifest, disk inspection, resumable `.part` downloads, SHA-256 verification, and cleanup. */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, readFileSync } from 'node:fs'
import { access, mkdir, readdir, rename, rm, rmdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { SpeechDownloadFailure, SpeechPreparationState } from '@moonweaveai/orsus-experimental-speech-to-text/types'
import { deadline, timeoutOf, TimeoutReason } from '@moonweaveai/orsus-timeout'
import { z } from 'zod'
import type { ResolvedConfig } from './config.ts'

/** One release-pinned downloadable model artifact with exact byte length and SHA-256 digest. */
export interface ModelArtifact {
  readonly name: string
  readonly url: string
  readonly bytes: number
  readonly sha256: string
}

/** Complete validated manifest describing the local bilingual streaming transducer and Silero VAD assets. */
export interface StreamingModelManifest {
  readonly version: 1
  readonly transducer: {
    readonly id: string
    readonly precision: 'int8'
    readonly encoder: ModelArtifact
    readonly decoder: ModelArtifact
    readonly joiner: ModelArtifact
    readonly tokens: ModelArtifact
  }
  readonly vad: ModelArtifact
}

/** Resolved local filesystem paths for all verified streaming recognition assets. */
export interface LocalModelPaths {
  readonly encoder: string
  readonly decoder: string
  readonly joiner: string
  readonly tokens: string
  readonly vad: string
}

const artifactSchema = z.object({
  name: z.string().min(1),
  url: z.url(),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict()

const manifestSchema = z.object({
  version: z.literal(1),
  transducer: z.object({
    id: z.string().min(1),
    precision: z.literal('int8'),
    encoder: artifactSchema,
    decoder: artifactSchema,
    joiner: artifactSchema,
    tokens: artifactSchema,
  }).strict(),
  vad: artifactSchema,
}).strict()

type FailureKind = Pick<SpeechDownloadFailure, 'reason' | 'code'>

const FAILURE_CODES: readonly [SpeechDownloadFailure['reason'], RegExp][] = [
  ['dns', /^(ENOTFOUND|EAI_AGAIN)$/],
  ['timeout', /^(ETIMEDOUT|ERR_SOCKET_CONNECTION_TIMEOUT|UND_ERR_(CONNECT|HEADERS|BODY)_TIMEOUT)$/],
  ['certificate', /^(CERT_[A-Z_]+|ERR_TLS_CERT_ALTNAME_INVALID|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY)$/],
  ['storage', /^(ENOSPC|EDQUOT|EACCES|EPERM|EROFS)$/],
  ['network', /^(ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH|EPIPE|UND_ERR_SOCKET)$/],
]

/**
 * Classify a download transport or filesystem error into a safe structured failure category.
 * @param failure - error thrown by fetch or filesystem I/O.
 * @returns classified reason and optional system error code without leaking raw URLs or paths.
 */
export function classifyStreamDownloadFailure(failure: unknown): FailureKind {
  const pending: unknown[] = [failure]
  const visited = new Set<Error>()
  let reason: SpeechDownloadFailure['reason'] = 'unknown'
  while (pending.length > 0) {
    const error = pending.shift()
    if (!(error instanceof Error) || visited.has(error)) continue
    visited.add(error)
    if (error instanceof TimeoutReason || error.name === 'TimeoutError') return { reason: 'timeout' }
    if ('code' in error && typeof error.code === 'string') {
      for (const [kind, pattern] of FAILURE_CODES) {
        if (pattern.test(error.code)) return { reason: kind, code: error.code }
      }
    }
    if (error instanceof TypeError && error.message === 'fetch failed') reason = 'network'
    pending.push(error.cause)
    if (error instanceof AggregateError) {
      const causes: readonly unknown[] = error.errors
      pending.push(...causes)
    }
  }
  return { reason }
}

/** Structured preparation download error omitting credentials, query strings, and raw local paths. */
export class SpeechStreamDownloadError extends Error {
  constructor(readonly download: SpeechDownloadFailure, options?: ErrorOptions) {
    const codePart = download.code === undefined ? '' : ` (${download.code})`
    const statusPart = download.status === undefined ? '' : ` (HTTP ${download.status})`
    super(`Unable to prepare ${download.resource} from ${download.source}: ${download.reason}${codePart}${statusPart}`, options)
    this.name = 'SpeechStreamDownloadError'
  }
}

/**
 * Validate a raw parsed JSON value as a {@link StreamingModelManifest}.
 * @param raw - untrusted JSON value loaded from disk or fixtures.
 * @returns validated manifest.
 */
export function parseModelManifest(raw: unknown): StreamingModelManifest {
  return manifestSchema.parse(raw)
}

/**
 * Load and validate the bundled `runtime/manifest.json`.
 * @returns pinned streaming transducer and Silero VAD manifest.
 */
export function loadModelManifest(): StreamingModelManifest {
  const raw: unknown = JSON.parse(readFileSync(new URL('../runtime/manifest.json', import.meta.url), 'utf8'))
  return parseModelManifest(raw)
}

function resolveModelLayout(config: ResolvedConfig, manifest: StreamingModelManifest): {
  readonly transducerDir: string
  readonly vadDir: string
  readonly paths: LocalModelPaths
} {
  const transducerDir = config.modelDirectory ?? join(config.dataRoot, 'zipformer-bilingual-zh-en-int8')
  const vadDir = join(config.dataRoot, 'silero')
  const paths: LocalModelPaths = {
    encoder: join(transducerDir, manifest.transducer.encoder.name),
    decoder: join(transducerDir, manifest.transducer.decoder.name),
    joiner: join(transducerDir, manifest.transducer.joiner.name),
    tokens: join(transducerDir, manifest.transducer.tokens.name),
    vad: config.vadModelPath ?? join(vadDir, manifest.vad.name),
  }
  return { transducerDir, vadDir, paths }
}

async function computeFileSha256(path: string, signal: AbortSignal): Promise<string> {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(path, { signal })) {
    digest.update(chunk as Buffer)
  }
  return digest.digest('hex')
}

async function matchesArtifact(path: string, artifact: ModelArtifact, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted()
  try {
    const info = await stat(path)
    if (!info.isFile()) throw new Error(`Speech asset is not a regular file: ${path}`)
    if (info.size !== artifact.bytes) return false
    return await computeFileSha256(path, signal) === artifact.sha256
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return false
  }
}

async function hashPrefixInto(
  path: string,
  expectedBytes: number,
  digest: ReturnType<typeof createHash>,
  signal: AbortSignal,
): Promise<void> {
  let hashed = 0
  for await (const chunk of createReadStream(path, { start: 0, end: expectedBytes - 1, signal })) {
    const buf = chunk as Buffer
    digest.update(buf)
    hashed += buf.length
  }
  if (hashed !== expectedBytes) {
    throw new Error(`Partial file size changed during resume verification: expected ${expectedBytes}, read ${hashed}`)
  }
}

/**
 * Probe candidate origins concurrently via HEAD and put the first 2xx origin first while keeping fallback order.
 * @param artifactUrl - pinned upstream artifact URL whose pathname is mirrored across origins.
 * @param origins - nonempty list of candidate origins.
 * @param timeoutMs - probe timeout in milliseconds.
 * @param signal - cancellation or preparation deadline signal.
 * @returns deduplicated candidate download URLs in probe-preferred order.
 */
export async function orderDownloadUrls(
  artifactUrl: string,
  origins: readonly string[],
  timeoutMs: number,
  signal: AbortSignal,
): Promise<string[]> {
  signal.throwIfAborted()
  const path = new URL(artifactUrl).pathname
  const urls = [...new Set(origins.map(origin => new URL(path, origin).href))]
  if (urls.length === 1) return urls
  const finished = new AbortController()
  using probeDeadline = deadline(signal, timeoutMs, 'SPEECH_STREAM_SOURCE_PROBE_TIMEOUT')
  const probing = AbortSignal.any([probeDeadline.signal, finished.signal])
  const requests = urls.map(async url => ({ url, response: await fetch(url, { method: 'HEAD', signal: probing }) }))
  let preferred: string | undefined
  try {
    preferred = await Promise.any(requests.map(async (request) => {
      const { url, response } = await request
      if (!response.ok) throw new Error(`Model origin probe returned HTTP ${response.status}`)
      return url
    }))
  } catch (_unavailableOrigins) {
    // All probes failed or timed out; downloads still try configured origins in order.
  } finally {
    finished.abort()
    const settled = await Promise.allSettled(requests)
    await Promise.allSettled(settled.map(async (result) => {
      if (result.status === 'fulfilled') await result.value.response.body?.cancel()
    }))
  }
  signal.throwIfAborted()
  return preferred === undefined ? urls : [preferred, ...urls.filter(url => url !== preferred)]
}

/**
 * Download one pinned artifact into a resumable `.part` file, verify exact byte count and SHA-256, then rename atomically.
 * Cancellation preserves the valid `.part` prefix for subsequent resume; integrity failures remove the corrupted `.part`.
 * @param artifact - pinned asset metadata including target URL, exact byte length, and SHA-256 hex digest.
 * @param root - destination cache directory.
 * @param signal - cancellation or timeout signal.
 * @param report - progress callback receiving Host-owned preparation state snapshots.
 * @returns verified local file path.
 */
export async function downloadArtifact(
  artifact: ModelArtifact,
  root: string,
  signal: AbortSignal,
  report: (state: SpeechPreparationState) => void = () => {},
): Promise<string> {
  signal.throwIfAborted()
  const destination = join(root, artifact.name)
  const partial = `${destination}.part`
  let source = new URL(artifact.url).origin
  try {
    await mkdir(root, { recursive: true })
    if (await matchesArtifact(destination, artifact, signal)) {
      await rm(partial, { force: true })
      return destination
    }

    let resumeOffset = 0
    try {
      const partInfo = await stat(partial)
      if (!partInfo.isFile()) {
        await rm(partial, { recursive: true, force: true })
      } else if (partInfo.size === artifact.bytes) {
        if (await computeFileSha256(partial, signal) === artifact.sha256) {
          signal.throwIfAborted()
          await rename(partial, destination)
          return destination
        }
        await rm(partial, { force: true })
      } else if (partInfo.size > 0 && partInfo.size < artifact.bytes) {
        resumeOffset = partInfo.size
      } else {
        await rm(partial, { force: true })
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }

    const headers: Record<string, string> = resumeOffset > 0 ? { range: `bytes=${resumeOffset}-` } : {}
    const response = await fetch(artifact.url, { headers, signal })
    source = new URL(response.url || artifact.url).origin
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new SpeechStreamDownloadError({ resource: artifact.name, source, reason: 'http', status: response.status })
    }

    const resuming = resumeOffset > 0 && response.status === 206
    if (resuming) {
      const contentRange = response.headers.get('content-range')
      if (contentRange !== null && !contentRange.startsWith(`bytes ${resumeOffset}-`)) {
        await response.body.cancel()
        await rm(partial, { force: true })
        throw new SpeechStreamDownloadError({ resource: artifact.name, source, reason: 'integrity' })
      }
    }

    const digest = createHash('sha256')
    let completedBytes = 0
    if (resuming) {
      await hashPrefixInto(partial, resumeOffset, digest, signal)
      completedBytes = resumeOffset
    }

    const publish = (): void => {
      report({ phase: 'downloading', resource: artifact.name, completedBytes, totalBytes: artifact.bytes })
    }
    publish()

    const verifier = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        completedBytes += chunk.length
        if (completedBytes > artifact.bytes) {
          callback(new SpeechStreamDownloadError({ resource: artifact.name, source, reason: 'integrity' }))
          return
        }
        digest.update(chunk)
        publish()
        callback(null, chunk)
      },
    })

    const writer = createWriteStream(partial, { flags: resuming ? 'a' : 'w', mode: 0o600 })
    try {
      await pipeline(response.body, verifier, writer, { signal })
    } catch (error) {
      if (error instanceof SpeechStreamDownloadError && error.download.reason === 'integrity') {
        await rm(partial, { force: true })
      }
      throw error
    }

    if (completedBytes !== artifact.bytes || digest.digest('hex') !== artifact.sha256) {
      await rm(partial, { force: true })
      throw new SpeechStreamDownloadError({ resource: artifact.name, source, reason: 'integrity' })
    }
    signal.throwIfAborted()
    await rename(partial, destination)
    return destination
  } catch (error) {
    const timedOut = timeoutOf(signal)
    if ((signal.aborted && !timedOut) || error instanceof SpeechStreamDownloadError) throw error
    throw new SpeechStreamDownloadError({
      resource: artifact.name,
      source,
      ...(timedOut ? { reason: 'timeout' } : classifyStreamDownloadFailure(error)),
    }, { cause: error })
  }
}

/**
 * Inspect disk caches without creating directories, downloading assets, or loading ONNX runtimes.
 * @param config - validated provider configuration.
 * @param signal - cancellation or deadline signal.
 * @param manifest - optional pinned manifest override (defaults to bundled `runtime/manifest.json`).
 * @returns verified local paths when every required model file is intact; otherwise `undefined`.
 */
export async function inspectModels(
  config: ResolvedConfig,
  signal: AbortSignal,
  manifest: StreamingModelManifest = loadModelManifest(),
): Promise<LocalModelPaths | undefined> {
  signal.throwIfAborted()
  const { paths } = resolveModelLayout(config, manifest)
  const allPaths = [paths.encoder, paths.decoder, paths.joiner, paths.tokens, paths.vad]
  try {
    await Promise.all(allPaths.map(path => access(path)))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
  const managedChecks: Array<readonly [string, ModelArtifact]> = [
    ...(config.modelDirectory === undefined ? [
      [paths.encoder, manifest.transducer.encoder] as const,
      [paths.decoder, manifest.transducer.decoder] as const,
      [paths.joiner, manifest.transducer.joiner] as const,
      [paths.tokens, manifest.transducer.tokens] as const,
    ] : []),
    ...(config.vadModelPath === undefined ? [[paths.vad, manifest.vad] as const] : []),
  ]
  for (const [path, artifact] of managedChecks) {
    if (!await matchesArtifact(path, artifact, signal)) return undefined
  }
  signal.throwIfAborted()
  return paths
}

/**
 * Prepare all missing managed model artifacts with origin probing, resumable `.part` downloads, and SHA-256 verification.
 * @param config - validated provider configuration.
 * @param signal - cancellation or preparation deadline signal.
 * @param report - progress callback receiving Host-owned preparation state updates.
 * @param options - optional manual origin override and manifest override for deterministic tests.
 * @returns verified local model paths.
 */
export async function prepareModels(
  config: ResolvedConfig,
  signal: AbortSignal,
  report: (state: SpeechPreparationState) => void = () => {},
  options: {
    readonly downloadSource?: string
    readonly manifest?: StreamingModelManifest
  } = {},
): Promise<LocalModelPaths> {
  const manifest = options.manifest ?? loadModelManifest()
  const { transducerDir, vadDir } = resolveModelLayout(config, manifest)
  const origins = options.downloadSource !== undefined ? [options.downloadSource] : config.modelOrigins

  const ensureArtifact = async (artifact: ModelArtifact, dir: string, step: 'model' | 'vad'): Promise<void> => {
    if (await matchesArtifact(join(dir, artifact.name), artifact, signal)) return
    const urls = await orderDownloadUrls(artifact.url, origins, config.modelProbeTimeoutMs, signal)
    for (const [index, url] of urls.entries()) {
      try {
        await downloadArtifact({ ...artifact, url }, dir, signal, (state) => { report({ ...state, step }) })
        return
      } catch (error) {
        if (
          signal.aborted
          || !(error instanceof SpeechStreamDownloadError)
          || error.download.reason === 'storage'
          || error.download.reason === 'unknown'
          || index === urls.length - 1
        ) {
          throw error
        }
      }
    }
  }

  if (config.modelDirectory === undefined) {
    report({ phase: 'checking', step: 'model', startedAt: Date.now() })
    await ensureArtifact(manifest.transducer.encoder, transducerDir, 'model')
    await ensureArtifact(manifest.transducer.decoder, transducerDir, 'model')
    await ensureArtifact(manifest.transducer.joiner, transducerDir, 'model')
    await ensureArtifact(manifest.transducer.tokens, transducerDir, 'model')
  }
  if (config.vadModelPath === undefined) {
    report({ phase: 'checking', step: 'vad', startedAt: Date.now() })
    await ensureArtifact(manifest.vad, vadDir, 'vad')
  }
  report({ phase: 'checking', step: 'verify', startedAt: Date.now() })
  const verified = await inspectModels(config, signal, manifest)
  if (verified === undefined) {
    throw new Error('Streaming speech model verification failed: missing or corrupted model files')
  }
  return verified
}

async function removeDirIfEmpty(dir: string): Promise<void> {
  try {
    const entries = await readdir(dir)
    if (entries.length === 0) await rmdir(dir)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ENOTEMPTY') throw error
  }
}

/**
 * Remove all provider-managed model artifacts and `.part` partial files from `config.dataRoot`.
 * Externally supplied `modelDirectory` and `vadModelPath` files are left untouched.
 * @param config - validated provider configuration.
 * @param manifest - optional pinned manifest override (defaults to bundled `runtime/manifest.json`).
 */
export async function removeModels(
  config: ResolvedConfig,
  manifest: StreamingModelManifest = loadModelManifest(),
): Promise<void> {
  const { transducerDir, vadDir, paths } = resolveModelLayout(config, manifest)
  const managedFiles: string[] = [
    ...(config.modelDirectory === undefined ? [paths.encoder, paths.decoder, paths.joiner, paths.tokens] : []),
    ...(config.vadModelPath === undefined ? [paths.vad] : []),
  ]
  for (const file of managedFiles) {
    await rm(file, { force: true })
    await rm(`${file}.part`, { force: true })
  }
  if (config.modelDirectory === undefined) await removeDirIfEmpty(transducerDir)
  if (config.vadModelPath === undefined) await removeDirIfEmpty(vadDir)
}
