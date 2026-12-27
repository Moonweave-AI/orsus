/**
 * The computer image of a release. The release writes the pin from the archives it built, and Desktop packaging puts
 * that pin (and, when supplied, a copy of the archive) into the runtime. No digest is written by hand.
 * Plain Node without packages, so a release job runs it before installing anything.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

/** Name of the pin file, in the release and in the Desktop runtime. */
export const PIN_FILE = 'computer-image.json'

/** Engine platforms every release ships an image for. */
export const PLATFORMS = ['linux/amd64', 'linux/arm64']

/** Largest file a GitHub release accepts. */
const MAX_ASSET_BYTES = 2 * 1024 ** 3

/**
 * @param {string} version Release version without `v`.
 * @param {string} platform Engine platform.
 * @returns {string} Release asset name of that platform's image.
 */
export function archiveName(version, platform) {
  return `orsus-${version}-computer-${platform.replace('/', '-')}.tar.gz`
}

async function digest(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

/** Ids an engine can report for the archive: the config digest, or the manifest digest with the containerd store. */
function imageIds(archive) {
  const read = (member) => execFileSync('tar', ['-xzOf', basename(archive), member], {
    cwd: dirname(archive), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  })
  const config = /([0-9a-f]{64})(?:\.json)?$/u.exec(JSON.parse(read('manifest.json'))[0]?.Config ?? '')?.[1]
  if (config === undefined) throw new Error(`computer image: ${archive} names no image configuration`)
  const ids = [`sha256:${config}`]
  try {
    const manifest = JSON.parse(read('index.json')).manifests?.[0]?.digest
    if (typeof manifest === 'string' && manifest !== ids[0]) ids.push(manifest)
  } catch (error) {
    // A classic `docker save` archive has no OCI index.
    if (!(error instanceof Error && 'status' in error)) throw error
  }
  return ids
}

/**
 * Write the pin of the archives in a directory.
 * @param {{ version: string, tag: string, repository: string, directory: string }} options Release facts.
 * @returns {Promise<object>} The written pin.
 */
export async function writePin({ version, tag, repository, directory }) {
  const images = {}
  for (const platform of PLATFORMS) {
    const archive = archiveName(version, platform)
    const path = join(directory, archive)
    const { size } = await stat(path)
    if (size === 0 || size >= MAX_ASSET_BYTES) throw new Error(`computer image: ${archive} cannot be a release asset (${size} bytes)`)
    images[platform] = {
      archive,
      url: `https://github.com/${repository}/releases/download/${tag}/${archive}`,
      size,
      sha256: await digest(path),
      ids: imageIds(path),
    }
  }
  const pin = { version: 1, tag, images }
  await writeFile(join(directory, PIN_FILE), `${JSON.stringify(pin, null, 2)}\n`)
  return pin
}

/**
 * Release gate: the pin names both platforms of this version and matches the files beside it.
 * @param {{ version: string, directory: string }} options Release facts.
 */
export async function verifyRelease({ version, directory }) {
  const pin = JSON.parse(await readFile(join(directory, PIN_FILE), 'utf8'))
  for (const platform of PLATFORMS) {
    const entry = pin.images?.[platform]
    if (entry?.archive !== archiveName(version, platform)) throw new Error(`computer image: the pin has no ${platform} image of ${version}`)
    const path = join(directory, entry.archive)
    if ((await stat(path)).size !== entry.size || await digest(path) !== entry.sha256) {
      throw new Error(`computer image: ${entry.archive} does not match the pin`)
    }
  }
}

/**
 * Put the release's pin into a Desktop runtime. `ORSUS_COMPUTER_IMAGE_PIN` names the pin;
 * `ORSUS_COMPUTER_IMAGE_ARCHIVES` may name a directory whose archive of the target travels inside the app.
 * `ORSUS_REQUIRE_COMPUTER_IMAGE=1` fails packaging without a pin.
 * @param {string} runtime Prepared Desktop runtime.
 * @param {string} arch Target CPU, `x64` or `arm64`.
 * @param {NodeJS.ProcessEnv} env Packaging environment.
 */
export async function stageComputerImage(runtime, arch, env = process.env) {
  const platform = arch === 'arm64' ? 'linux/arm64' : 'linux/amd64'
  const source = env.ORSUS_COMPUTER_IMAGE_PIN
  if (!source) {
    if (env.ORSUS_REQUIRE_COMPUTER_IMAGE === '1') throw new Error('computer image: this build has no pin; set ORSUS_COMPUTER_IMAGE_PIN')
    return
  }
  const entry = JSON.parse(await readFile(source, 'utf8')).images?.[platform]
  if (entry === undefined) throw new Error(`computer image: the pin has no ${platform} image`)
  await copyFile(source, join(runtime, PIN_FILE))
  if (!env.ORSUS_COMPUTER_IMAGE_ARCHIVES) return
  const bundled = join(runtime, 'computer-image')
  await mkdir(bundled, { recursive: true })
  await copyFile(join(env.ORSUS_COMPUTER_IMAGE_ARCHIVES, entry.archive), join(bundled, entry.archive))
  if (await digest(join(bundled, entry.archive)) !== entry.sha256) throw new Error(`computer image: ${entry.archive} does not match the pin`)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { version: { type: 'string' }, tag: { type: 'string' }, repository: { type: 'string' }, directory: { type: 'string' } },
  })
  const { version, tag, repository, directory } = values
  if (positionals[0] === 'pin' && version && tag && repository && directory) await writePin({ version, tag, repository, directory })
  else if (positionals[0] === 'verify' && version && directory) await verifyRelease({ version, directory })
  else throw new Error('usage: computer-image.mjs pin --version --tag --repository --directory | verify --version --directory')
}
