/** Pack or unpack prebuilt workspace artifacts and packed tarballs for Desktop release fan-out. */
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import * as tar from 'tar'

const [mode, archive = 'orsus-core-build.tar.gz'] = process.argv.slice(2)

function collectCorePaths() {
  const entries = new Set([
    '.orsus-build',
    'dist/packed-orsus',
    'dist/packed-vendor',
    'dist/packed-landlock',
    'apps/web/dist',
    'native/system/packages/entry/lib',
  ])
  for (const group of readdirSync('packages', { withFileTypes: true })) {
    if (!group.isDirectory()) continue
    for (const pkg of readdirSync(join('packages', group.name), { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue
      for (const subdir of ['lib', 'dist']) {
        const rel = `packages/${group.name}/${pkg.name}/${subdir}`
        if (existsSync(rel)) entries.add(rel)
      }
    }
  }
  for (const parent of ['vendor', 'apps']) {
    if (!existsSync(parent)) continue
    for (const pkg of readdirSync(parent, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue
      for (const subdir of ['lib', 'dist']) {
        const rel = `${parent}/${pkg.name}/${subdir}`
        if (existsSync(rel)) entries.add(rel)
      }
    }
  }
  return [...entries].filter(entry => existsSync(entry)).sort()
}

if (mode === 'pack') {
  const paths = collectCorePaths()
  if (paths.length === 0) throw new Error('core-build-archive: no prebuilt workspace outputs found')
  await tar.c({ gzip: true, file: archive, portable: true }, paths)
  console.log(`Packed ${paths.length} prebuilt paths into ${archive}`)
} else if (mode === 'unpack') {
  if (!existsSync(archive)) throw new Error(`core-build-archive: missing archive ${archive}`)
  await tar.x({ file: archive, cwd: '.' })
  rmSync(archive, { force: true })
  console.log(`Unpacked ${archive}`)
} else {
  throw new Error('Usage: node apps/desktop/scripts/core-build-archive.mjs <pack|unpack> [archive]')
}
