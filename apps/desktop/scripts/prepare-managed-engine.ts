/** Stage the private macOS VM of one CPU from pinned upstream archives. */
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { MacOSSigningEnvironment } from './desktop-release-environment.mjs'
import { signMacOSRuntimeCode, verifyMacOSRuntimeCode } from './verify-macos-signature.mjs'

const run = promisify(execFile)
const LIMA = 'https://github.com/lima-vm/lima/releases/download/v2.3.2'
const GUEST = 'https://github.com/abiosoft/colima-core/releases/download/v0.10.4'
/** Upstream files per Mac CPU, with the SHA-256 their GitHub releases publish. */
const targets = {
  arm64: {
    guestArch: 'aarch64',
    downloads: {
      'lima.tar.gz': {
        url: `${LIMA}/lima-2.3.2-Darwin-arm64.tar.gz`,
        digest: '40fcf4757d218735382c25ac69b82eb6cff87e85f55eb476352372080d92cf51',
      },
      'ubuntu.raw.gz': {
        url: `${GUEST}/ubuntu-24.04-minimal-cloudimg-arm64-docker.raw.gz`,
        digest: '1fc0354f4f99734ce3886628cc7af8b0437c1a1d391b126bd09cba0df35ee53f',
      },
    },
  },
  x64: {
    guestArch: 'x86_64',
    downloads: {
      'lima.tar.gz': {
        url: `${LIMA}/lima-2.3.2-Darwin-x86_64.tar.gz`,
        digest: 'ee8fdd7001c04ae27056b212cef451a5453fa9533858a2d74773dc8a179f9f6f',
      },
      'ubuntu.raw.gz': {
        url: `${GUEST}/ubuntu-24.04-minimal-cloudimg-amd64-docker.raw.gz`,
        digest: '4cd967d2c58aa6971621343d372255b14ffbfe28a185cda0e3c34ac8a1eb15e6',
      },
    },
  },
}

async function digest(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function verifiedDownload(cache: string, name: string, { url, digest: expected }: { url: string; digest: string }): Promise<string> {
  const destination = join(cache, name)
  const cached = existsSync(destination)
  const file = cached ? destination : join(cache, randomUUID())
  try {
    if (!cached) {
      await run('/usr/bin/curl', ['-q', '--proto', '=https', '--proto-redir', '=https', '--location', '--fail',
        '--silent', '--show-error', '--retry', '2', '--max-time', '900', '--output', file, url])
    }
    if (await digest(file) !== expected) throw new Error(`Desktop engine: SHA-256 mismatch for ${name}. Replace the damaged cache entry in ${cache}.`)
    if (!cached) await rename(file, destination)
    return destination
  } finally {
    if (!cached) await rm(file, { force: true })
  }
}

/**
 * Publish one complete local engine payload after verifying both archives and signing the launcher.
 * @param runtime - Prepared Desktop runtime.
 * @param cache - Shared immutable downloads directory.
 * @param appId - Bundle identifier used for Developer ID signing.
 * @param signing - Release identity, absent for local packaging.
 * @param arch - Target CPU.
 * @returns Completion after atomic publication to the new runtime directory.
 */
export async function prepareManagedEngine(
  runtime: string, cache: string, appId: string, signing?: MacOSSigningEnvironment, arch: 'arm64' | 'x64' = 'arm64',
): Promise<void> {
  const { guestArch, downloads } = targets[arch]
  // The two CPUs keep separate caches, since the file names are the same.
  const directory = join(cache, arch === 'arm64' ? 'managed-engine' : `managed-engine-${arch}`)
  await mkdir(directory, { recursive: true })
  const archive = await verifiedDownload(directory, 'lima.tar.gz', downloads['lima.tar.gz'])
  const guest = await verifiedDownload(directory, 'ubuntu.raw.gz', downloads['ubuntu.raw.gz'])
  const stage = await mkdtemp(join(runtime, '.engine-'))
  try {
    const binary = join(stage, 'bin/limactl')
    await run('/usr/bin/tar', ['-xzf', archive, '-C', stage,
      './bin/limactl', './share/doc/lima/LICENSE', `./share/lima/lima-guestagent.Linux-${guestArch}.gz`])
    if (signing !== undefined) {
      await signMacOSRuntimeCode(binary, `${appId}.managed-engine.limactl`, signing,
        join(import.meta.dirname, 'managed-engine-entitlements.plist'))
      verifyMacOSRuntimeCode(binary, signing)
    }
    else if (arch === 'x64') {
      // Intel binaries need no signature to run, so upstream's may lack the virtualisation entitlement.
      await run('/usr/bin/codesign', ['--force', '--sign', '-', '--entitlements',
        join(import.meta.dirname, 'managed-engine-entitlements.plist'), binary])
    }
    await run('/usr/bin/codesign', ['--verify', '--strict', binary])
    const entitlement = await run('/usr/bin/codesign', ['--display', '--entitlements', '-', binary])
    if (!entitlement.stdout.includes('com.apple.security.virtualization')) throw new Error('Desktop engine: missing virtualization entitlement.')
    await copyFile(guest, join(stage, 'ubuntu.raw.gz'), constants.COPYFILE_FICLONE)
    await copyFile(join(import.meta.dirname, 'managed-engine.mjs'), join(stage, 'engine.mjs'))
    for (const file of ['colima-core-LICENSE.txt', 'managed-engine-notices.txt']) await copyFile(join(import.meta.dirname, file), join(stage, file))
    const guestAgentSHA256 = await digest(join(stage, `share/lima/lima-guestagent.Linux-${guestArch}.gz`))
    const manifest = { arch: guestArch, guestAgentSHA256, cpus: 4, memoryGiB: 8, limactlSHA256: await digest(binary), archives: downloads }
    await writeFile(join(stage, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    await chmod(stage, 0o755)
    await rename(stage, join(runtime, 'managed-engine'))
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
