/** Desktop runtime pins: every third-party edge follows the repository lockfile, and any other resolution fails. */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import yaml from 'js-yaml'
import { afterEach, describe, expect, it } from 'vitest'
import { runtimeOverrides, verifyRuntimeResolutions, writeRuntimeOverrides } from '../scripts/runtime-pins.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const LOCK = `lockfileVersion: '9.0'
importers:
  packages/a:
    dependencies:
      one: {version: 1.0.0(peer@2.0.0)}
      local: {version: 'link:../b'}
    optionalDependencies:
      alias: {version: '@real/name@3.0.0'}
    devDependencies:
      peer: {version: 2.0.0}
      tool: {version: 9.0.0}
  packages/b: {}
  packages/gone: {}
packages:
  one@1.0.0: {resolution: {integrity: sha512-one}}
  two@1.1.0: {resolution: {integrity: sha512-two}}
  peer@2.0.0: {resolution: {integrity: sha512-peer}}
  '@real/name@3.0.0': {resolution: {tarball: https://example.test/name.tgz}}
snapshots:
  one@1.0.0(peer@2.0.0):
    dependencies:
      two: 1.1.0
  two@1.1.0:
    optionalDependencies:
      one: 1.0.0(peer@2.0.0)
  peer@2.0.0: {}
  '@real/name@3.0.0': {}
`

function repository(): string {
  const root = mkdtempSync(join(tmpdir(), 'runtime-pins-'))
  roots.push(root)
  writeFileSync(join(root, 'pnpm-lock.yaml'), LOCK)
  for (const [directory, manifest] of [['a', { name: 'a', peerDependencies: { peer: '^2' } }], ['b', {}]] as const) {
    mkdirSync(join(root, 'packages', directory), { recursive: true })
    writeFileSync(join(root, 'packages', directory, 'package.json'), JSON.stringify(manifest))
  }
  return root
}

describe('desktop runtime pins', () => {
  it('pins each production and peer edge to the locked version, not development tools or local links', () => {
    expect(runtimeOverrides(repository(), ['a'])).toEqual({
      'a>one': '1.0.0',
      'a>peer': '2.0.0',
      'a>alias': 'npm:@real/name@3.0.0',
      'one@1.0.0>two': '1.1.0',
      'two@1.1.0>one': '1.0.0',
    })
  })

  it('fails for a shipped package the lockfile does not list, and for a file that is not a lockfile', () => {
    const root = repository()
    expect(() => runtimeOverrides(root, ['missing'])).toThrow('missing is missing from pnpm-lock.yaml')
    writeFileSync(join(root, 'pnpm-lock.yaml'), 'nothing')
    expect(() => runtimeOverrides(root, ['a'])).toThrow('without a packages section')
  })

  it('keeps explicit overrides above the pins', () => {
    const root = repository()
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages: [.]\noverrides:\n  a>one: 9.9.9\n')
    writeRuntimeOverrides(root, { 'a>one': '1.0.0', 'a>peer': '2.0.0' })
    expect(yaml.load(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')))
      .toEqual({ packages: ['.'], overrides: { 'a>one': '9.9.9', 'a>peer': '2.0.0' } })
  })

  it('accepts locked releases and local archives, and names every package that differs', () => {
    expect(() => { verifyRuntimeResolutions(`packages:
  one@1.0.0: {resolution: {integrity: sha512-one}}
  '@real/name@3.0.0': {resolution: {tarball: https://example.test/name.tgz}}
  'a@file:packages/a.tgz': {resolution: {integrity: sha512-changes-each-build}}
`, LOCK) }).not.toThrow()
    expect(() => { verifyRuntimeResolutions(`packages:
  one@1.0.1: {resolution: {integrity: sha512-one}}
  two@1.1.0: {resolution: {integrity: sha512-other}}
`, LOCK) }).toThrow(/2 packages do not match[^]*one@1\.0\.1 \(version not in pnpm-lock\.yaml\)\ntwo@1\.1\.0 \(integrity differs\)/u)
  })
})
