/** Stage normalized Desktop installers and archives for GitHub Release upload. */
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

const version = process.env.VERSION
const targetDir = process.env.TARGET_DIR
const osLabel = process.env.OS_LABEL
const arch = process.env.ARCH
const platform = process.env.PLATFORM

if (!version || !targetDir || !osLabel || !arch || !platform) {
  throw new Error('stage-release-artifacts: VERSION, TARGET_DIR, OS_LABEL, ARCH, and PLATFORM are required')
}

const targetRoot = join('apps', 'desktop', '.desktop-build', 'targets', targetDir)
const staging = resolve('release-staging')
rmSync(staging, { recursive: true, force: true })
mkdirSync(staging, { recursive: true })

const searchDirs = ['artifacts', 'unnotarized-artifacts', 'unsigned-artifacts']
  .map(dir => join(targetRoot, dir))
  .filter(dir => existsSync(dir))

const specs = platform === 'darwin'
  ? [
      { ext: 'dmg', match: name => name.endsWith('.dmg') },
      { ext: 'zip', match: name => name.endsWith('.zip') },
    ]
  : platform === 'win32'
    ? [
        { ext: 'exe', match: name => name.endsWith('.exe') && !name.endsWith('__uninstaller.exe') },
        { ext: 'zip', match: name => name.endsWith('.zip') },
      ]
    : [
        { ext: 'AppImage', match: name => name.endsWith('.AppImage') },
        { ext: 'deb', match: name => name.endsWith('.deb') },
        { ext: 'tar.gz', match: name => name.endsWith('.tar.gz') },
      ]

for (const spec of specs) {
  let found
  for (const dir of searchDirs) {
    const candidate = readdirSync(dir).find(name => name.startsWith(`orsus-${version}-`) && spec.match(name))
    if (candidate !== undefined) {
      found = join(dir, candidate)
      break
    }
  }
  if (found === undefined) {
    throw new Error(`stage-release-artifacts: missing built .${spec.ext} artifact in ${searchDirs.join(', ')}`)
  }
  const destination = join(staging, `orsus-${version}-${osLabel}-${arch}.${spec.ext}`)
  copyFileSync(found, destination)
  console.log(`Staged ${basename(found)} -> ${basename(destination)}`)
}
