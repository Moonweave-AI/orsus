/** Artifact digest and runtime-kind verification for remote helper handshakes. */

import type { z } from 'zod'
import type { helloSchema } from './schemas.ts'

/** Validated handshake coordinates reported by a remote helper. */
export type HelperHello = z.infer<typeof helloSchema>

/** Expected remote helper artifact identity verified during the hello handshake. */
export interface HelperArtifactExpectation {
  /** Lowercase SHA-256 of the installed helper entry. */
  readonly helperHash: string
  /** Expected helper launch kind (`'node-script'` or `'executable'`). */
  readonly kind: 'node-script' | 'executable'
  /** Lowercase SHA-256 of the installed PTC bootstrap when configured. */
  readonly bootstrapHash?: string
}

/**
 * Verify the remote helper's reported artifact digests and launch kind against deployment config.
 * @param hello - validated handshake response from the helper.
 * @param expected - deployment-configured digests and launch kind.
 * @throws when the helper digest, runtime kind, or PTC bootstrap digest disagrees.
 */
export function verifyHelperArtifact(hello: HelperHello, expected: HelperArtifactExpectation): void {
  if (hello.hash !== expected.helperHash) throw new Error('SSH helper digest differs from the configured artifact')
  if (hello.kind !== expected.kind) throw new Error('SSH helper runtime differs from the configured launch kind')
  if (hello.bootstrapHash !== expected.bootstrapHash) throw new Error('SSH PTC bootstrap digest differs from the configured artifact')
}
