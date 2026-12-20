import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { EnvironmentError } from '@moonweaveai/orsus-experimental-environment'
import {
  canonicalJson,
  parseOfflineBundleManifest,
  validateOfflineBundleForHost,
  verifyOfflineBundleSignature,
  type OfflineRuntimeTarget,
} from '../src/index.ts'

function sha256Of(label: string): string {
  return createHash('sha256').update(label, 'utf8').digest('hex')
}

function makeSignedBundle(
  runtimeTarget: OfflineRuntimeTarget,
  privateKeyPem: string,
  options: { readonly includeGuest?: boolean } = {},
): Record<string, unknown> {
  const ociPlatform = runtimeTarget === 'win32-x64-wsl2-podman' || runtimeTarget === 'linux-x64-podman-rootless'
    ? 'linux/amd64'
    : 'linux/arm64'
  const needsGuest = runtimeTarget === 'macos-arm64-apple-container'
    || runtimeTarget === 'win32-x64-wsl2-podman'
    || runtimeTarget === 'win32-arm64-wsl2-podman'
  const coreDigest = sha256Of(`orsus/env-core:${runtimeTarget}`)
  const payload: Record<string, unknown> = {
    version: 1,
    runtimeTarget,
    bundleVersion: '0.2.0-beta.3',
    runtimeBinary: {
      path: runtimeTarget.startsWith('macos')
        ? 'bin/container'
        : runtimeTarget.startsWith('win32')
          ? 'bin/podman.exe'
          : 'bin/podman',
      sha256: sha256Of(`runtime:${runtimeTarget}`),
    },
    ...(options.includeGuest ?? needsGuest
      ? {
        guestArtifacts: {
          kernel: { path: 'guest/vmlinux', sha256: sha256Of(`kernel:${runtimeTarget}`) },
          rootfs: { path: 'guest/rootfs.tar.zst', sha256: sha256Of(`rootfs:${runtimeTarget}`) },
        },
      }
      : {}),
    images: [
      {
        name: 'env-core',
        ref: `orsus/env-core@sha256:${coreDigest}`,
        platform: ociPlatform,
        tarball: { path: 'images/env-core.oci.tar.zst', sha256: sha256Of(`tarball:${runtimeTarget}`) },
        sbom: { path: 'sbom/env-core.spdx.json', sha256: sha256Of(`sbom:${runtimeTarget}`) },
      },
    ],
    licenses: [
      { path: 'licenses/NOTICE', sha256: sha256Of(`notice:${runtimeTarget}`), spdxId: 'Apache-2.0' },
      { path: 'licenses/bubblewrap.LICENSE', sha256: sha256Of(`bwrap:${runtimeTarget}`), spdxId: 'LGPL-2.0-or-later' },
    ],
  }
  const signatureBytes = sign(null, Buffer.from(canonicalJson(payload), 'utf8'), privateKeyPem)
  return {
    ...payload,
    signature: {
      algorithm: 'ed25519',
      keyId: 'orsus-release-2026',
      value: signatureBytes.toString('base64'),
    },
  }
}

function expectCode(action: () => unknown, code: string, pattern?: RegExp): void {
  try {
    action()
    throw new Error(`Expected EnvironmentError(${code})`)
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(EnvironmentError)
    expect((error as EnvironmentError).code).toBe(code)
    if (pattern !== undefined) expect((error as Error).message).toMatch(pattern)
  }
}

describe('offline runtime bundle manifests', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

  it.each([
    ['macos-arm64-apple-container', { platform: 'darwin' as const, arch: 'arm64' }],
    ['win32-x64-wsl2-podman', { platform: 'win32' as const, arch: 'x64' }],
    ['linux-x64-podman-rootless', { platform: 'linux' as const, arch: 'x64' }],
  ] as const)('validates a signed %s bundle without Docker Desktop and verifies Ed25519 signature', (target, host) => {
    const manifest = parseOfflineBundleManifest(makeSignedBundle(target, privateKeyPem))
    validateOfflineBundleForHost(manifest, host)
    verifyOfflineBundleSignature(manifest, publicKeyPem)
    expect(manifest.runtimeTarget).toBe(target)
    expect(manifest.images).toHaveLength(1)
  })

  it('rejects tampered manifests and non-Ed25519 signatures during signature verification', () => {
    const manifest = parseOfflineBundleManifest(makeSignedBundle('linux-x64-podman-rootless', privateKeyPem))
    expectCode(
      () => { verifyOfflineBundleSignature({ ...manifest, bundleVersion: '9.9.9' }, publicKeyPem) },
      'ENVIRONMENT_INPUT_INVALID',
      /signature verification failed/,
    )
    expectCode(
      () => { verifyOfflineBundleSignature({ ...manifest, signature: { ...manifest.signature, algorithm: 'codesign' } }, publicKeyPem) },
      'ENVIRONMENT_INPUT_INVALID',
      /cannot be verified by Ed25519/,
    )
  })

  it('rejects unsigned bundles, missing/placeholder SHA-256, unpinned tags, and missing SBOM/licenses/guest artifacts', () => {
    const unsigned = makeSignedBundle('linux-x64-podman-rootless', privateKeyPem)
    delete unsigned.signature
    expectCode(() => parseOfflineBundleManifest(unsigned), 'ENVIRONMENT_INPUT_INVALID', /unsigned/)

    const badHash = makeSignedBundle('linux-x64-podman-rootless', privateKeyPem)
    ;(badHash.runtimeBinary as { sha256: string }).sha256 = ''
    expectCode(() => parseOfflineBundleManifest(badHash), 'ENVIRONMENT_INPUT_INVALID', /sha256/)

    const placeholderHash = makeSignedBundle('linux-x64-podman-rootless', privateKeyPem)
    ;(placeholderHash.runtimeBinary as { sha256: string }).sha256 = 'a'.repeat(64)
    expectCode(() => parseOfflineBundleManifest(placeholderHash), 'ENVIRONMENT_INPUT_INVALID', /placeholder/)

    const unpinned = makeSignedBundle('linux-x64-podman-rootless', privateKeyPem)
    ;((unpinned.images as Record<string, unknown>[])[0] as { ref: string }).ref = 'orsus/env-core:latest'
    expectCode(() => parseOfflineBundleManifest(unpinned), 'IMAGE_NOT_PINNED', /env-core/)

    const missingSbom = makeSignedBundle('linux-x64-podman-rootless', privateKeyPem)
    delete ((missingSbom.images as Record<string, unknown>[])[0] as { sbom?: unknown }).sbom
    expectCode(() => parseOfflineBundleManifest(missingSbom), 'ENVIRONMENT_INPUT_INVALID', /sbom/)

    const missingLicense = makeSignedBundle('linux-x64-podman-rootless', privateKeyPem)
    missingLicense.licenses = []
    expectCode(() => parseOfflineBundleManifest(missingLicense), 'ENVIRONMENT_INPUT_INVALID', /licenses/)

    const missingGuest = makeSignedBundle('win32-x64-wsl2-podman', privateKeyPem, { includeGuest: false })
    expectCode(() => parseOfflineBundleManifest(missingGuest), 'ENVIRONMENT_INPUT_INVALID', /guestArtifacts/)

    const pathEscape = makeSignedBundle('linux-x64-podman-rootless', privateKeyPem)
    ;(pathEscape.runtimeBinary as { path: string }).path = '../escape/podman'
    expectCode(() => parseOfflineBundleManifest(pathEscape), 'ENVIRONMENT_INPUT_INVALID', /normalized relative path/)
  })

  it('rejects duplicate images, OCI platform mismatches, and host OS/CPU architecture mismatches', () => {
    const duplicate = makeSignedBundle('linux-arm64-podman-rootless', privateKeyPem)
    const images = duplicate.images as Record<string, unknown>[]
    duplicate.images = [...images, images[0]]
    expectCode(() => parseOfflineBundleManifest(duplicate), 'ENVIRONMENT_INPUT_INVALID', /twice/)

    const wrongOci = makeSignedBundle('macos-arm64-apple-container', privateKeyPem)
    ;((wrongOci.images as Record<string, unknown>[])[0] as { platform: string }).platform = 'linux/amd64'
    expectCode(() => parseOfflineBundleManifest(wrongOci), 'ENVIRONMENT_INPUT_INVALID', /expects OCI platform/)

    const macManifest = parseOfflineBundleManifest(makeSignedBundle('macos-arm64-apple-container', privateKeyPem))
    expectCode(
      () => { validateOfflineBundleForHost(macManifest, { platform: 'darwin', arch: 'x64' }) },
      'ENVIRONMENT_INPUT_INVALID',
      /darwin\/arm64.*darwin\/x64/,
    )
    expectCode(
      () => { validateOfflineBundleForHost(macManifest, { platform: 'linux', arch: 'arm64' }) },
      'ENVIRONMENT_INPUT_INVALID',
      /darwin\/arm64.*linux\/arm64/,
    )
  })
})
