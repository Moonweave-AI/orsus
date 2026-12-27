/**
 * The computer image of one release: the pin the release generates, and the download, check and reuse of the archive it
 * names. Every host system takes this path; only the engine that imports the archive differs.
 * @module @moonweaveai/orsus-experimental-environment-docker/computer-image
 */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import z from 'zod'
import { EnvironmentError } from '@moonweaveai/orsus-experimental-environment'
import type { ContainerRuntimeSetup, DockerPlatform } from './types.ts'

/** File in the Desktop runtime directory that pins the release's computer image. */
export const COMPUTER_IMAGE_PIN_FILE = 'computer-image.json'

/** Repository of Orsus's own desktop image; references to it are served by the release's pin. */
export const COMPUTER_IMAGE_REPOSITORY = 'orsus/env-gui'

/** Directory beside the pin that may hold an already supplied archive. */
export const COMPUTER_IMAGE_BUNDLE_DIRECTORY = 'computer-image'

const sha256 = z.string().regex(/^[0-9a-f]{64}$/u)
const entrySchema = z.strictObject({
  archive: z.string().regex(/^[\w.-]+$/u),
  url: z.url({ protocol: /^https$/u }),
  size: z.number().int().positive(),
  sha256,
  ids: z.array(z.string().regex(/^sha256:[0-9a-f]{64}$/u)).min(1),
})
const pinSchema = z.strictObject({
  version: z.literal(1),
  tag: z.string().min(1),
  images: z.strictObject({ 'linux/amd64': entrySchema.optional(), 'linux/arm64': entrySchema.optional() }),
})

/** What a release records about its computer images. */
export type ComputerImagePin = z.infer<typeof pinSchema>

/** One platform's archive. `ids` are the image ids an engine can report after importing it. */
export type ComputerImageEntry = z.infer<typeof entrySchema>

/**
 * Validate the text of a pin file.
 * @param text - JSON document.
 * @returns the pin.
 * @throws Error when the document does not have the pin format.
 */
export function parseComputerImagePin(text: string): ComputerImagePin {
  return pinSchema.parse(JSON.parse(text))
}

/** Dependencies of {@link ComputerImages}. */
export interface ComputerImagesOptions {
  /** Pin file of this installation; absent or missing means this build ships no computer image. */
  readonly pinFile: string | undefined
  /** Directory of already supplied archives. */
  readonly bundledDirectory?: string | undefined
  /** Where downloaded archives are kept for the next computer. */
  readonly cacheDirectory: string
  /** Tries of one download, each resuming where the last stopped. */
  readonly attempts: number
  /** HTTP client; tests substitute it. */
  readonly fetch?: typeof fetch | undefined
  /** Free bytes of the volume holding a directory; tests substitute it. */
  readonly freeBytes?: ((directory: string) => Promise<number>) | undefined
}

const freeBytesOf = async (directory: string): Promise<number> => {
  const facts = await statfs(directory)
  return facts.bavail * facts.bsize
}

async function sizeOf(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).size
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
}

async function matches(path: string, entry: ComputerImageEntry, signal: AbortSignal): Promise<boolean> {
  if (await sizeOf(path) !== entry.size) return false
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk as Buffer)
  return hash.digest('hex') === entry.sha256
}

function failure(message: string, cause?: unknown): EnvironmentError {
  return new EnvironmentError(message, 'ENVIRONMENT_PROVIDER_UNAVAILABLE', { provider: 'docker', cause })
}

/** The release's computer image of one Host. */
export class ComputerImages {
  private stage: ContainerRuntimeSetup | undefined
  private readonly archives = new Map<DockerPlatform, Promise<string>>()

  constructor(private readonly options: ComputerImagesOptions) {}

  /**
   * Report how far the computer image is.
   * @returns the download or import in progress, or the one that failed.
   */
  status(): ContainerRuntimeSetup | undefined {
    return this.stage
  }

  /**
   * Tell the release's own computer image from any other image.
   * @param ref - requested image reference.
   * @returns whether the release's computer image serves this reference.
   */
  serves(ref: string): boolean {
    return ref.startsWith(`${COMPUTER_IMAGE_REPOSITORY}@`)
  }

  /**
   * Find the archive this release pins for a platform.
   * @param platform - platform of the engine that will run the computer.
   * @returns the pinned archive of that platform.
   * @throws EnvironmentError when this version ships no computer image for it.
   */
  async entry(platform: DockerPlatform): Promise<ComputerImageEntry> {
    const entry = await this.pinned(platform)
    if (entry === undefined) {
      this.stage = { stage: 'no-image', failed: true }
      throw failure('This version of Orsus has no computer image for this PC. Install a newer version.')
    }
    return entry
  }

  /**
   * A passive lookup: unlike {@link entry} it records no failed step.
   * @param platform - engine platform.
   * @returns the image ids this release's computer image can have on that engine; empty without one.
   */
  async ids(platform: DockerPlatform): Promise<readonly string[]> {
    return (await this.pinned(platform))?.ids ?? []
  }

  private async pinned(platform: DockerPlatform): Promise<ComputerImageEntry | undefined> {
    if (this.options.pinFile === undefined) return undefined
    let text: string
    try {
      text = await readFile(this.options.pinFile, 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
      throw error
    }
    return parseComputerImagePin(text).images[platform]
  }

  /**
   * Fetch the platform's archive (or reuse the one already here) and hand it to `load`.
   * @param platform - engine platform.
   * @param load - imports the checked archive into the engine.
   * @param signal - cancels download and import; the partial file stays for the next try.
   */
  async install(platform: DockerPlatform, load: (archive: string) => Promise<void>, signal: AbortSignal): Promise<void> {
    const entry = await this.entry(platform)
    try {
      let pending = this.archives.get(platform)
      if (pending === undefined) {
        pending = this.archive(entry, signal).finally(() => { this.archives.delete(platform) })
        this.archives.set(platform, pending)
      }
      const archive = await pending
      this.stage = { stage: 'import-image' }
      await load(archive)
      this.stage = undefined
    } catch (error) {
      this.stage = { ...this.stage, stage: this.stage?.stage ?? 'download-image', failed: true }
      throw error
    }
  }

  private async archive(entry: ComputerImageEntry, signal: AbortSignal): Promise<string> {
    const { bundledDirectory, cacheDirectory, attempts } = this.options
    this.stage = { stage: 'download-image' }
    if (bundledDirectory !== undefined) {
      const bundled = join(bundledDirectory, entry.archive)
      if (await matches(bundled, entry, signal)) return bundled
    }
    await mkdir(cacheDirectory, { recursive: true, mode: 0o700 })
    const target = join(cacheDirectory, entry.archive)
    if (await matches(target, entry, signal)) return target
    await rm(target, { force: true })
    const partial = `${target}.part`
    let last: unknown
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        await this.download(entry, partial, signal)
        if (!await matches(partial, entry, signal)) {
          // A complete file with the wrong content cannot be resumed.
          if ((await sizeOf(partial) ?? 0) >= entry.size) await rm(partial, { force: true })
          throw new Error('The downloaded computer image is incomplete or damaged.')
        }
        await rename(partial, target)
        // Archives of earlier versions are only disk use.
        for (const name of await readdir(cacheDirectory)) {
          if (name !== entry.archive && /\.tar(?:\.gz)?(?:\.part)?$/u.test(name)) await rm(join(cacheDirectory, name), { force: true })
        }
        return target
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof EnvironmentError) throw error
        last = error
      }
    }
    const read = last instanceof Error
      ? [last.message, last.cause instanceof Error ? last.cause.message : ''].filter(Boolean).join(': ')
      : String(last)
    this.stage = { stage: 'download-image', problem: 'image-download', detail: `${entry.url}: ${read}` }
    throw failure(`The computer image could not be downloaded. Check the network and try again; the download continues where it stopped. ${read}`, last)
  }

  private async download(entry: ComputerImageEntry, partial: string, signal: AbortSignal): Promise<void> {
    let have = await sizeOf(partial) ?? 0
    if (have > entry.size) { await rm(partial, { force: true }); have = 0 }
    if (have === entry.size) return
    // The rest of the archive, plus its unpacked size on the engine, which lives on the same disk.
    const needed = entry.size - have + entry.size * 3
    const free = await (this.options.freeBytes ?? freeBytesOf)(this.options.cacheDirectory)
    if (free < needed) {
      throw failure(`Not enough free disk space for the computer image: ${Math.ceil(needed / 1e9)} GB are needed.`)
    }
    const response = await (this.options.fetch ?? fetch)(entry.url, {
      signal,
      redirect: 'follow',
      ...(have === 0 ? {} : { headers: { range: `bytes=${have}-` } }),
    })
    if (response.status === 416) { await rm(partial, { force: true }); throw new Error('The server refused to resume the download.') }
    if (!response.ok || response.body === null) throw new Error(`The image download answered HTTP ${response.status}.`)
    const resumed = response.status === 206
    let done = resumed ? have : 0
    const report = (chunk: Buffer): void => {
      done += chunk.length
      this.stage = { stage: 'download-image', percent: Math.min(100, Math.floor(done * 100 / entry.size)) }
    }
    const body = Readable.fromWeb(response.body as WebReadableStream<Uint8Array>)
    await pipeline(body, async function* (source: AsyncIterable<Buffer>) {
      for await (const chunk of source) { report(chunk); yield chunk }
    }, createWriteStream(partial, { flags: resumed ? 'a' : 'w', mode: 0o600 }), { signal })
  }
}
