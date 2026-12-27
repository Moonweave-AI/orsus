/** Build and verify the macOS Desktop message executables before they can open credentials. */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { signMacOSRuntimeCode, verifyMacOSRuntimeCode } from './verify-macos-signature.mjs'
import type { MacOSSigningEnvironment } from './desktop-release-environment.mjs'

const run = promisify(execFile)
const crate = resolve(import.meta.dirname, '../../../packages/experimental/messages/service-rs')
const binaries = [['message-service', 'serviceSha256'], ['wechat-scan', 'readerSha256']] as const
const digest = /^[a-f0-9]{64}$/u

type Architecture = 'arm64' | 'x64'

/**
 * @param arch - Architecture of the Desktop Electron process and native payload.
 * @returns The Rust target used for the matching release.
 */
export function messageRuntimeRustTarget(arch: Architecture): string {
  return arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'
}

async function executableDigest(path: string): Promise<string> {
  const stat = await lstat(path)
  if (!stat.isFile() || (stat.mode & 0o111) === 0) throw new Error(`desktop messages: invalid executable ${path}`)
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

async function probe(path: string, name: typeof binaries[number][0], arch: Architecture): Promise<void> {
  const expectedArchitecture = arch === 'arm64' ? 'arm64' : 'x86_64'
  const architectures = await run('/usr/bin/lipo', ['-archs', path], { timeout: 15_000 })
  if (architectures.stdout.trim() !== expectedArchitecture) throw new Error(`desktop messages: ${name} must target ${expectedArchitecture}`)
  // macOS may validate the enclosing multi-GB app before the first instruction runs.
  const output = await run(path, ['--bundle-probe', 'wechat-articles'], { timeout: 60_000 })
  if (output.stdout.trim() !== `orsus-${name}/wechat-articles-1` || output.stderr !== '') {
    throw new Error(`desktop messages: ${name} failed its WeChat article support probe`)
  }
}

/**
 * Check the manifest and the final executable bytes, architecture and startup on macOS.
 * @param root - The message payload directory copied into the app's resources.
 * @param arch - Architecture required by this release.
 * @param signing - Release signing identity when required by the selected packaging mode.
 * @returns Resolves only after both signed or unsigned release executables pass the probe.
 */
export async function verifyMessageRuntime(root: string, arch: Architecture, signing?: MacOSSigningEnvironment): Promise<void> {
  if (!(await lstat(root)).isDirectory()) throw new Error('desktop messages: invalid payload directory')
  const manifestPath = join(root, 'manifest.json')
  if (!(await lstat(manifestPath)).isFile()) throw new Error('desktop messages: invalid payload manifest file')
  const manifest: unknown = JSON.parse(await readFile(manifestPath, 'utf8'))
  if (typeof manifest !== 'object' || manifest === null || !('schemaVersion' in manifest) || manifest.schemaVersion !== 1
    || !('platform' in manifest) || manifest.platform !== 'darwin' || !('arch' in manifest) || manifest.arch !== arch) {
    throw new Error('desktop messages: invalid payload manifest')
  }
  const values = manifest as Record<string, unknown>
  for (const [name, key] of binaries) {
    const expected = values[key]
    const path = join(root, name)
    if (typeof expected !== 'string' || !digest.test(expected) || await executableDigest(path) !== expected) {
      throw new Error(`desktop messages: packaged ${name} does not match its manifest`)
    }
    if (signing === undefined) await run('/usr/bin/codesign', ['--verify', '--strict', path], { timeout: 15_000 })
    else verifyMacOSRuntimeCode(path, signing)
    await probe(path, name, arch)
  }
}

/**
 * Publish the locked Rust build in macOS Desktop resources after executable signing and verification.
 * @param runtimeRoot - Build-owned Desktop runtime directory.
 * @param cargoTarget - Build-owned Cargo artifact directory.
 * @param arch - Target macOS architecture.
 * @param appId - Release app ID. Its native signing identifiers stay stable across builds.
 * @param signing - Release identity, omitted for local unsigned packaging.
 * @returns Resolves after the complete verified payload is published.
 */
export async function prepareMessageRuntime(runtimeRoot: string, cargoTarget: string, arch: Architecture,
  appId: string, signing?: MacOSSigningEnvironment): Promise<void> {
  const target = messageRuntimeRustTarget(arch)
  await mkdir(cargoTarget, { recursive: true })
  await run('cargo', ['build', '--locked', '--release', '--target', target, '--target-dir', cargoTarget,
    '--bin', 'message-service', '--bin', 'wechat-scan'], {
    cwd: crate, maxBuffer: 4 * 1024 * 1024,
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:CSC_|APPLE_|ORSUS_DESKTOP_)/u.test(name))),
  })
  const stage = await mkdtemp(join(runtimeRoot, '.messages-'))
  try {
    const hashes: Record<string, string> = {}
    for (const [name, field] of binaries) {
      const output = join(stage, name)
      await copyFile(join(cargoTarget, target, 'release', name), output)
      await chmod(output, 0o755)
      const identifier = `${appId}.messages.${name}`
      if (signing === undefined) await run('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', identifier, output])
      else await signMacOSRuntimeCode(output, identifier, signing, undefined)
      hashes[field] = await executableDigest(output)
    }
    await writeFile(join(stage, 'manifest.json'), `${JSON.stringify({ schemaVersion: 1, platform: 'darwin', arch, ...hashes },
      undefined, 2)}\n`, { flag: 'wx', mode: 0o644 })
    await verifyMessageRuntime(stage, arch, signing)
    await chmod(stage, 0o755)
    await rename(stage, join(runtimeRoot, 'messages'))
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
