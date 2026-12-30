/** Build and verify the macOS Desktop message executables before they can open credentials. */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { buildTimeLimit } from '../../../scripts/build-time-limit.ts'
import { signMacOSRuntimeCode, verifyMacOSRuntimeCode } from './verify-macos-signature.mjs'
import type { MacOSSigningEnvironment } from './desktop-release-environment.mjs'

const run = promisify(execFile)
const crate = resolve(import.meta.dirname, '../../../packages/experimental/messages/service-rs')
const binaries = [['message-service', 'serviceSha256'], ['wechat-scan', 'readerSha256']] as const
const digest = /^[a-f0-9]{64}$/u

type Architecture = 'arm64' | 'x64'

/**
 * @param arch - Architecture of the Desktop Electron process and native payload.
 * @param platform - Target OS platform (`darwin`, `win32`, or `linux`).
 * @returns The Rust target used for the matching release.
 */
export function messageRuntimeRustTarget(arch: Architecture, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
  if (platform === 'linux') return arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu'
  return arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'
}

async function executableDigest(path: string, platform: NodeJS.Platform): Promise<string> {
  const stat = await lstat(path)
  if (!stat.isFile() || (platform !== 'win32' && (stat.mode & 0o111) === 0)) throw new Error(`desktop messages: invalid executable ${path}`)
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

async function probe(path: string, name: typeof binaries[number][0], arch: Architecture, platform: NodeJS.Platform): Promise<void> {
  if (platform === 'darwin') {
    const expectedArchitecture = arch === 'arm64' ? 'arm64' : 'x86_64'
    const architectures = await run('/usr/bin/lipo', ['-archs', path], { timeout: 15_000 })
    if (architectures.stdout.trim() !== expectedArchitecture) throw new Error(`desktop messages: ${name} must target ${expectedArchitecture}`)
  }
  const output = await run(path, ['--bundle-probe', 'wechat-articles'], { timeout: buildTimeLimit(60_000) })
  if (output.stdout.trim() !== `orsus-${name}/wechat-articles-1` || output.stderr !== '') {
    throw new Error(`desktop messages: ${name} failed its WeChat article support probe`)
  }
}

/**
 * Check the manifest and the final executable bytes, architecture and startup.
 * @param root - The message payload directory copied into the app's resources.
 * @param arch - Architecture required by this release.
 * @param signing - Release signing identity when required by the selected packaging mode (macOS).
 * @param platform - Target OS platform (`darwin`, `win32`, or `linux`).
 * @returns Resolves only after both executables pass the probe.
 */
export async function verifyMessageRuntime(
  root: string,
  arch: Architecture,
  signing?: MacOSSigningEnvironment,
  platform: NodeJS.Platform = 'darwin',
): Promise<void> {
  if (!(await lstat(root)).isDirectory()) throw new Error('desktop messages: invalid payload directory')
  const manifestPath = join(root, 'manifest.json')
  if (!(await lstat(manifestPath)).isFile()) throw new Error('desktop messages: invalid payload manifest file')
  const manifest: unknown = JSON.parse(await readFile(manifestPath, 'utf8'))
  if (typeof manifest !== 'object' || manifest === null || !('schemaVersion' in manifest) || manifest.schemaVersion !== 1
    || !('platform' in manifest) || manifest.platform !== platform || !('arch' in manifest) || manifest.arch !== arch) {
    throw new Error('desktop messages: invalid payload manifest')
  }
  const values = manifest as Record<string, unknown>
  const suffix = platform === 'win32' ? '.exe' : ''
  for (const [name, key] of binaries) {
    const expected = values[key]
    const path = join(root, `${name}${suffix}`)
    if (typeof expected !== 'string' || !digest.test(expected) || await executableDigest(path, platform) !== expected) {
      throw new Error(`desktop messages: packaged ${name} does not match its manifest`)
    }
    if (platform === 'darwin') {
      if (signing === undefined) await run('/usr/bin/codesign', ['--verify', '--strict', path], { timeout: 15_000 })
      else verifyMacOSRuntimeCode(path, signing)
    }
    await probe(path, name, arch, platform)
  }
}

/**
 * Publish the locked Rust build in Desktop resources after executable signing and verification.
 * @param runtimeRoot - Build-owned Desktop runtime directory.
 * @param cargoTarget - Build-owned Cargo artifact directory.
 * @param arch - Target architecture.
 * @param appId - Release app ID. Its native signing identifiers stay stable across builds.
 * @param signing - Release identity, omitted for local unsigned packaging.
 * @param platform - Target OS platform (`darwin`, `win32`, or `linux`).
 * @param minimumMacOS - Oldest macOS the app starts on, undefined for other systems. Rust's default for Intel
 *   is so old that Apple's linker expects the Swift libraries inside the app.
 * @returns Resolves after the complete verified payload is published.
 */
export async function prepareMessageRuntime(runtimeRoot: string, cargoTarget: string, arch: Architecture,
  appId: string, signing: MacOSSigningEnvironment | undefined, platform: NodeJS.Platform, minimumMacOS: string | undefined): Promise<void> {
  const target = messageRuntimeRustTarget(arch, platform)
  const suffix = platform === 'win32' ? '.exe' : ''
  await mkdir(cargoTarget, { recursive: true })
  await run('cargo', ['build', '--locked', '--release', '--target', target, '--target-dir', cargoTarget,
    '--bin', 'message-service', '--bin', 'wechat-scan'], {
    cwd: crate, maxBuffer: 4 * 1024 * 1024,
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:CSC_|APPLE_|ORSUS_DESKTOP_)/u.test(name))),
      ...(minimumMacOS === undefined ? {} : { MACOSX_DEPLOYMENT_TARGET: minimumMacOS }),
    },
  })
  const stage = await mkdtemp(join(runtimeRoot, '.messages-'))
  try {
    const hashes: Record<string, string> = {}
    for (const [name, field] of binaries) {
      const fileName = `${name}${suffix}`
      const output = join(stage, fileName)
      await copyFile(join(cargoTarget, target, 'release', fileName), output)
      if (platform !== 'win32') await chmod(output, 0o755)
      if (platform === 'darwin') {
        const identifier = `${appId}.messages.${name}`
        if (signing === undefined) await run('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', identifier, output])
        else await signMacOSRuntimeCode(output, identifier, signing, undefined)
      }
      hashes[field] = await executableDigest(output, platform)
    }
    await writeFile(join(stage, 'manifest.json'), `${JSON.stringify({ schemaVersion: 1, platform, arch, ...hashes },
      undefined, 2)}\n`, { flag: 'wx', mode: 0o644 })
    await verifyMessageRuntime(stage, arch, signing, platform)
    if (platform !== 'win32') await chmod(stage, 0o755)
    await rename(stage, join(runtimeRoot, 'messages'))
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
