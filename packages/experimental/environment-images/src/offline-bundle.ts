/**
 * Signed offline Agent Computer runtime bundle manifest validation across macOS Apple Silicon
 * (`apple-container`), Windows WSL2 + Podman, and Linux rootless Podman — without requiring
 * a pre-installed Docker Desktop runtime.
 * @module @moonweaveai/orsus-experimental-environment-images/offline-bundle
 */

import { createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'
import { invalid, notPinned, schemaFailure } from './errors.ts'
import {
  assertNonPlaceholderDigest,
  canonicalJson,
  checkSbomPath,
  placeholderDigestReason,
} from './recipe.ts'
import { IMAGE_NAMES, IMAGE_PLATFORMS, type ImageName, type ImagePlatform } from './types.ts'

/** Supported redistributable offline runtime targets (no Docker Desktop dependency). */
export const OFFLINE_RUNTIME_TARGETS = [
  'macos-arm64-apple-container',
  'win32-x64-wsl2-podman',
  'win32-arm64-wsl2-podman',
  'linux-x64-podman-rootless',
  'linux-arm64-podman-rootless',
] as const

/** Identifier of a redistributable offline Agent Computer runtime bundle target. */
export type OfflineRuntimeTarget = (typeof OFFLINE_RUNTIME_TARGETS)[number]

/** Supported signature schemes carried by an offline runtime bundle manifest. */
export const OFFLINE_SIGNATURE_ALGORITHMS = ['ed25519', 'codesign', 'authenticode'] as const

/** Signature scheme identifying how an offline runtime bundle manifest is authenticated. */
export type OfflineSignatureAlgorithm = (typeof OFFLINE_SIGNATURE_ALGORITHMS)[number]

/** Expected Host OS, CPU architecture, guest OCI platform, and VM artifact rule for one target. */
export interface OfflineRuntimeTargetSpec {
  /** Required Node `process.platform` value. */
  readonly hostPlatform: 'darwin' | 'win32' | 'linux'
  /** Required Node `process.arch` value. */
  readonly hostArch: 'arm64' | 'x64'
  /** Required OCI image platform matching the guest kernel/CPU architecture. */
  readonly ociPlatform: ImagePlatform
  /** Whether the bundle must ship guest kernel and rootfs artifacts (VM-backed targets). */
  readonly requiresGuestArtifacts: boolean
}

/** Exact host-to-target mapping enforced during manifest parsing and host compatibility checks. */
export const OFFLINE_RUNTIME_TARGET_SPECS: Readonly<Record<OfflineRuntimeTarget, OfflineRuntimeTargetSpec>> = Object.freeze({
  'macos-arm64-apple-container': {
    hostPlatform: 'darwin',
    hostArch: 'arm64',
    ociPlatform: 'linux/arm64',
    requiresGuestArtifacts: true,
  },
  'win32-x64-wsl2-podman': {
    hostPlatform: 'win32',
    hostArch: 'x64',
    ociPlatform: 'linux/amd64',
    requiresGuestArtifacts: true,
  },
  'win32-arm64-wsl2-podman': {
    hostPlatform: 'win32',
    hostArch: 'arm64',
    ociPlatform: 'linux/arm64',
    requiresGuestArtifacts: true,
  },
  'linux-x64-podman-rootless': {
    hostPlatform: 'linux',
    hostArch: 'x64',
    ociPlatform: 'linux/amd64',
    requiresGuestArtifacts: false,
  },
  'linux-arm64-podman-rootless': {
    hostPlatform: 'linux',
    hostArch: 'arm64',
    ociPlatform: 'linux/arm64',
    requiresGuestArtifacts: false,
  },
})

/** Verified file entry carrying a normalized relative path and lowercase SHA-256 hex digest. */
export interface OfflineBundleFile {
  /** Normalized relative path inside the extracted bundle directory. */
  readonly path: string
  /** Lowercase 64-character hex SHA-256 digest of the file bytes. */
  readonly sha256: string
}

/** Guest kernel and rootfs files bundled for VM-backed targets (`apple-container` and WSL2). */
export interface OfflineGuestArtifacts {
  /** Guest Linux kernel binary and its SHA-256 digest. */
  readonly kernel: OfflineBundleFile
  /** Guest Linux rootfs archive and its SHA-256 digest. */
  readonly rootfs: OfflineBundleFile
}

/** Digest-pinned OCI tarball entry bundled for offline loading into the runtime engine. */
export interface OfflineBundleImage {
  /** Catalog image name (`env-core`, `env-gui`, etc.). */
  readonly name: ImageName
  /** Digest-pinned image reference (`<repository>@sha256:<hex>`). */
  readonly ref: string
  /** OCI platform built into `tarball`. */
  readonly platform: ImagePlatform
  /** OCI image archive path and SHA-256 digest. */
  readonly tarball: OfflineBundleFile
  /** Syft SPDX SBOM file path and SHA-256 digest. */
  readonly sbom: OfflineBundleFile
}

/** Bundled third-party license or NOTICE record (for example `LGPL-2.0-or-later` helpers). */
export interface OfflineBundleLicense extends OfflineBundleFile {
  /** SPDX license expression or identifier recorded for distribution compliance. */
  readonly spdxId: string
}

/** Detached signature metadata authenticating the manifest payload. */
export interface OfflineBundleSignature {
  /** Signature algorithm used to sign the canonical manifest payload. */
  readonly algorithm: OfflineSignatureAlgorithm
  /** Key identifier or certificate thumbprint expected by the verifier. */
  readonly keyId: string
  /** Base64-encoded signature bytes. */
  readonly value: string
}

/** Validated signed offline Agent Computer runtime bundle manifest (`version: 1`). */
export interface OfflineBundleManifest {
  /** Manifest schema version. */
  readonly version: 1
  /** Redistributable runtime target this bundle installs on. */
  readonly runtimeTarget: OfflineRuntimeTarget
  /** Release version string of the bundle. */
  readonly bundleVersion: string
  /** Runtime executable (`container`, `podman.exe`, or `podman`) and its SHA-256 digest. */
  readonly runtimeBinary: OfflineBundleFile
  /** Guest kernel and rootfs artifacts (required for VM-backed macOS/Windows targets). */
  readonly guestArtifacts?: OfflineGuestArtifacts | undefined
  /** Digest-pinned OCI image tarballs with matching platform and Syft SPDX SBOMs. */
  readonly images: readonly OfflineBundleImage[]
  /** Third-party license and NOTICE files shipped alongside the runtime. */
  readonly licenses: readonly OfflineBundleLicense[]
  /** Detached signature authenticating the canonical manifest payload without `signature`. */
  readonly signature: OfflineBundleSignature
}

/** Host OS and CPU facts matched against an offline bundle's target. */
export interface OfflineBundleHostInfo {
  /** Host operating-system platform (`process.platform`). */
  readonly platform: NodeJS.Platform
  /** Host CPU architecture (`process.arch`). */
  readonly arch: string
}

const HEX_64 = /^[0-9a-f]{64}$/
const REF_PATTERN = /^([^\s@]+)@(sha256:[0-9a-f]{64})$/

const bundleFileSchema = z.strictObject({
  path: z.string().min(1),
  sha256: z.string(),
})

const manifestSchema = z.strictObject({
  version: z.literal(1),
  runtimeTarget: z.enum(OFFLINE_RUNTIME_TARGETS),
  bundleVersion: z.string().min(1),
  runtimeBinary: bundleFileSchema,
  guestArtifacts: z.strictObject({
    kernel: bundleFileSchema,
    rootfs: bundleFileSchema,
  }).optional(),
  images: z.array(z.strictObject({
    name: z.enum(IMAGE_NAMES),
    ref: z.string().min(1),
    platform: z.enum(IMAGE_PLATFORMS),
    tarball: bundleFileSchema,
    sbom: bundleFileSchema,
  })).min(1),
  licenses: z.array(z.strictObject({
    path: z.string().min(1),
    sha256: z.string(),
    spdxId: z.string().min(1),
  })).min(1),
  signature: z.strictObject({
    algorithm: z.enum(OFFLINE_SIGNATURE_ALGORITHMS),
    keyId: z.string().min(1),
    value: z.string().min(1),
  }).optional(),
})

function validateBundleFile(file: OfflineBundleFile, label: string): void {
  checkSbomPath(file.path, label)
  if (!HEX_64.test(file.sha256)) {
    throw invalid(`offline bundle: ${label} sha256 must be 64 lowercase hexadecimal characters`)
  }
  const placeholder = placeholderDigestReason(file.sha256)
  if (placeholder !== undefined) {
    throw invalid(`offline bundle: ${label} sha256 is a placeholder (${placeholder})`)
  }
}

/**
 * Parse and validate an offline Agent Computer runtime bundle manifest, rejecting unsigned
 * bundles, unpinned or placeholder image digests, missing SBOMs/licenses, path traversal,
 * missing VM guest artifacts, and OCI platform mismatches.
 * @param raw - parsed JSON document representing the bundle manifest.
 * @returns the validated {@link OfflineBundleManifest}.
 * @throws EnvironmentError `IMAGE_NOT_PINNED` for unpinned or placeholder image references;
 *   `ENVIRONMENT_INPUT_INVALID` for unsigned manifests, bad hashes, unsafe paths, or target mismatches.
 */
export function parseOfflineBundleManifest(raw: unknown): OfflineBundleManifest {
  const result = manifestSchema.safeParse(raw)
  if (!result.success) throw schemaFailure('offline bundle manifest', result.error)
  const data = result.data
  if (data.signature === undefined) {
    throw invalid(`offline bundle: ${data.runtimeTarget} manifest is unsigned; signature metadata is required`)
  }
  const targetSpec = OFFLINE_RUNTIME_TARGET_SPECS[data.runtimeTarget]
  validateBundleFile(data.runtimeBinary, `${data.runtimeTarget} runtimeBinary`)
  if (targetSpec.requiresGuestArtifacts && data.guestArtifacts === undefined) {
    throw invalid(`offline bundle: ${data.runtimeTarget} requires guestArtifacts (kernel and rootfs)`)
  }
  if (data.guestArtifacts !== undefined) {
    validateBundleFile(data.guestArtifacts.kernel, `${data.runtimeTarget} guestArtifacts.kernel`)
    validateBundleFile(data.guestArtifacts.rootfs, `${data.runtimeTarget} guestArtifacts.rootfs`)
  }
  const seenImages = new Set<string>()
  for (const image of data.images) {
    if (seenImages.has(image.name)) {
      throw invalid(`offline bundle: ${data.runtimeTarget} lists image ${image.name} twice`)
    }
    seenImages.add(image.name)
    const refDigest = REF_PATTERN.exec(image.ref)?.[2]
    if (refDigest === undefined) {
      throw notPinned(`offline bundle: ${image.name} reference "${image.ref}" is not <repository>@sha256:<hex>`)
    }
    assertNonPlaceholderDigest(refDigest, `offline bundle: ${image.name} reference`)
    if (image.platform !== targetSpec.ociPlatform) {
      throw invalid(
        `offline bundle: ${data.runtimeTarget} expects OCI platform ${targetSpec.ociPlatform}, found ${image.platform} for ${image.name}`,
      )
    }
    validateBundleFile(image.tarball, `${data.runtimeTarget} image ${image.name} tarball`)
    validateBundleFile(image.sbom, `${data.runtimeTarget} image ${image.name} sbom`)
  }
  for (const license of data.licenses) {
    validateBundleFile(license, `${data.runtimeTarget} license ${license.spdxId}`)
  }
  return {
    version: 1,
    runtimeTarget: data.runtimeTarget,
    bundleVersion: data.bundleVersion,
    runtimeBinary: data.runtimeBinary,
    ...(data.guestArtifacts === undefined ? {} : { guestArtifacts: data.guestArtifacts }),
    images: [...data.images].sort((a, b) => (a.name < b.name ? -1 : 1)),
    licenses: [...data.licenses].sort((a, b) => (a.path < b.path ? -1 : 1)),
    signature: data.signature,
  }
}

/**
 * Verify that an offline bundle manifest matches the Host OS platform and CPU architecture.
 * @param manifest - validated offline bundle manifest.
 * @param host - Host OS platform and CPU architecture.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when OS or CPU architecture does not match the bundle target.
 */
export function validateOfflineBundleForHost(manifest: OfflineBundleManifest, host: OfflineBundleHostInfo): void {
  const expected = OFFLINE_RUNTIME_TARGET_SPECS[manifest.runtimeTarget]
  if (host.platform !== expected.hostPlatform || host.arch !== expected.hostArch) {
    throw invalid(
      `offline bundle ${manifest.runtimeTarget} targets ${expected.hostPlatform}/${expected.hostArch}, not ${host.platform}/${host.arch}`,
    )
  }
}

/**
 * Verify an Ed25519 detached signature over the canonical JSON encoding of `manifest` without its `signature` field.
 * @param manifest - validated offline bundle manifest.
 * @param publicKeyPem - PEM-encoded Ed25519 public key trusted for offline bundle verification.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when the signature algorithm is not `'ed25519'` or verification fails.
 */
export function verifyOfflineBundleSignature(manifest: OfflineBundleManifest, publicKeyPem: string): void {
  if (manifest.signature.algorithm !== 'ed25519') {
    throw invalid(
      `offline bundle signature algorithm "${manifest.signature.algorithm}" cannot be verified by Ed25519 verifier`,
    )
  }
  const { signature, ...payload } = manifest
  const key = createPublicKey(publicKeyPem)
  const valid = verify(null, Buffer.from(canonicalJson(payload), 'utf8'), key, Buffer.from(signature.value, 'base64'))
  if (!valid) {
    throw invalid(`offline bundle ${manifest.runtimeTarget} Ed25519 signature verification failed for key "${signature.keyId}"`)
  }
}
