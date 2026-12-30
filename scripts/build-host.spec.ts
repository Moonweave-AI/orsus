import { expect, it } from 'vitest'
import { startsOnBuildHost } from './build-host.ts'

it.each([
  ['darwin', 'arm64', 'darwin', 'arm64', true],
  ['darwin', 'x64', 'darwin', 'arm64', true],
  ['darwin', 'arm64', 'darwin', 'x64', false],
  ['win32', 'arm64', 'win32', 'x64', false],
  ['win32', 'x64', 'win32', 'arm64', false],
  ['linux', 'x64', 'linux', 'arm64', false],
  ['linux', 'arm64', 'darwin', 'arm64', false],
] as const)('starts %s %s programs on %s %s: %s', (platform, arch, hostPlatform, hostArch, expected) => {
  expect(startsOnBuildHost(platform, arch, { platform: hostPlatform, arch: hostArch })).toBe(expected)
})

it('uses the running Node as the build machine', () => {
  expect(startsOnBuildHost(process.platform, process.arch)).toBe(true)
})
