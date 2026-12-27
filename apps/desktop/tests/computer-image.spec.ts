/** The release workflow and the app agree on the image file names and the pin format. */
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import {
  COMPUTER_IMAGE_BUNDLE_DIRECTORY, COMPUTER_IMAGE_PIN_FILE, parseComputerImagePin,
} from '../../../packages/experimental/environment-docker/src/computer-image.ts'
import { archiveName, PIN_FILE, PLATFORMS, stageComputerImage, verifyRelease, writePin } from '../scripts/computer-image.mjs'

const CONFIG = 'c'.repeat(64)
const MANIFEST = `sha256:${'d'.repeat(64)}`

async function release() {
  const root = await mkdtemp(join(tmpdir(), 'orsus-release-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const image = join(root, 'image')
  await mkdir(image)
  await writeFile(join(image, 'manifest.json'), JSON.stringify([{ Config: `blobs/sha256/${CONFIG}` }]))
  await writeFile(join(image, 'index.json'), JSON.stringify({ manifests: [{ digest: MANIFEST }] }))
  for (const platform of PLATFORMS) {
    execFileSync('tar', ['-czf', archiveName('1.2.3', platform), '-C', 'image', 'manifest.json', 'index.json'], { cwd: root })
  }
  await writePin({ version: '1.2.3', tag: 'v1.2.3', repository: 'example/orsus', directory: root })
  return root
}

it('writes a pin the app accepts, from the archives themselves', async () => {
  const root = await release()
  expect(PIN_FILE).toBe(COMPUTER_IMAGE_PIN_FILE)
  const pin = parseComputerImagePin(await readFile(join(root, PIN_FILE), 'utf8'))
  expect(pin.images['linux/amd64']).toMatchObject({
    archive: 'orsus-1.2.3-computer-linux-amd64.tar.gz',
    url: 'https://github.com/example/orsus/releases/download/v1.2.3/orsus-1.2.3-computer-linux-amd64.tar.gz',
    ids: [`sha256:${CONFIG}`, MANIFEST],
  })
  expect(pin.images['linux/arm64']?.archive).toBe('orsus-1.2.3-computer-linux-arm64.tar.gz')
  await verifyRelease({ version: '1.2.3', directory: root })
  await writeFile(join(root, archiveName('1.2.3', 'linux/arm64')), 'changed')
  await expect(verifyRelease({ version: '1.2.3', directory: root })).rejects.toThrow('does not match')
})

it.each(['x64', 'arm64'])('stages the pin into the %s app, with a supplied copy only when given one', async (arch) => {
  const root = await release()
  const runtime = await mkdtemp(join(root, 'runtime-'))
  const env = { ORSUS_COMPUTER_IMAGE_PIN: join(root, PIN_FILE), ORSUS_COMPUTER_IMAGE_ARCHIVES: root }
  await stageComputerImage(runtime, arch, env)
  const platform = arch === 'x64' ? 'linux/amd64' : 'linux/arm64'
  expect(await readFile(join(runtime, COMPUTER_IMAGE_BUNDLE_DIRECTORY, archiveName('1.2.3', platform))))
    .toEqual(await readFile(join(root, archiveName('1.2.3', platform))))
  expect(await readFile(join(runtime, PIN_FILE), 'utf8')).toBe(await readFile(join(root, PIN_FILE), 'utf8'))
})

it('fails packaging a release without a pin and says nothing for a local build', async () => {
  await expect(stageComputerImage('/unused', 'x64', { ORSUS_REQUIRE_COMPUTER_IMAGE: '1' })).rejects.toThrow('no pin')
  await expect(stageComputerImage('/unused', 'x64', {})).resolves.toBeUndefined()
})

it('is what the release workflow runs', async () => {
  const workflow = await readFile(new URL('../../../.github/workflows/release-desktop.yml', import.meta.url), 'utf8')
  for (const platform of PLATFORMS) {
    expect(workflow).toContain(archiveName('${VERSION}', platform))
  }
  for (const line of [
    'computer-image.mjs pin ', 'computer-image.mjs verify ', 'ORSUS_REQUIRE_COMPUTER_IMAGE', 'ORSUS_COMPUTER_IMAGE_PIN',
    'ORSUS_EMBED_MANAGED_ENGINE', PIN_FILE,
  ]) expect(workflow).toContain(line)
})
