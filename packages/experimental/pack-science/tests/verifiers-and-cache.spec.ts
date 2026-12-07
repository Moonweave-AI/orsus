import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { brandString } from '@moonweaveai/cantilune-brand'
import { EvidenceActorId, hashContent } from '@moonweaveai/cantilune-experimental-evidence'
import { Config as VerifyConfig, formalVerifier, resolveSettings, type ProcessPort, type VerifierRuntime, type VerifyOptions } from '@moonweaveai/cantilune-experimental-verify'
import {
  inspectSharedCacheReuse,
  leanProofArtifact,
  SCIENCE_CACHE_SUBDIRS,
  scienceCacheEnv,
  scienceHashVerifier,
  sympyEquivalenceArtifact,
  z3SmtArtifact,
} from '../src/index.ts'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

function makeFormalRuntime(runProcess: ProcessPort['run']): VerifierRuntime {
  return {
    settings: resolveSettings(VerifyConfig({})),
    options: {
      claim: 'test-claim',
      createdBy: { kind: 'system', id: EvidenceActorId('test-verifier') },
      session: brandString<VerifyOptions['session']>('test-session'),
      seq: 0,
      cwd: '/workspace',
    },
    signal: new AbortController().signal,
    process: { run: runProcess },
    files: { readText: async () => { throw new Error('unused') } },
    judge: { judge: async () => { throw new Error('unused') } },
    evidence: {} as VerifierRuntime['evidence'],
  }
}

describe('science pack verifiers and /cache reuse', () => {
  it('verifies sequence and structure SHA-256 hashes via science-hash verifier', async () => {
    const expectedSeqHash = hashContent('ACGTACGT')
    const pass = await scienceHashVerifier.run({
      kind: 'sequence',
      accession: 'NM_000001',
      content: 'acgt\n acgt',
      expectedHash: expectedSeqHash,
    }, makeFormalRuntime(async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false })))
    expect(pass.status).toBe('supported')
    expect(pass.findings).toEqual([])

    const fail = await scienceHashVerifier.run({
      kind: 'structure',
      accession: '1CRN',
      content: 'ATOM 1 N MET A 1\n',
      expectedHash: '0'.repeat(64),
    }, makeFormalRuntime(async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false })))
    expect(fail.status).toBe('contradicted')
    expect(fail.findings[0]?.code).toBe('SCIENCE_HASH_MISMATCH')
  })

  it('integrates Lean 4, Z3, and SymPy artifacts with formalVerifier keyless', async () => {
    const leanPass = await formalVerifier.run(
      leanProofArtifact('theorem add_zero_right (n : Nat) : n + 0 = n := rfl'),
      makeFormalRuntime(async ({ argv, stdin }) => {
        expect(argv).toEqual(['lake', 'env', 'lean', '--stdin'])
        expect(stdin).toContain('add_zero_right')
        return { exitCode: 0, stdout: '', stderr: '', timedOut: false, truncated: false }
      }),
    )
    expect(leanPass.status).toBe('supported')

    const leanSorry = await formalVerifier.run(
      leanProofArtifact('theorem bad (n : Nat) : n = 0 := by sorry'),
      makeFormalRuntime(async () => ({
        exitCode: 0,
        stdout: '',
        stderr: "warning: declaration uses 'sorry'",
        timedOut: false,
        truncated: false,
      })),
    )
    expect(leanSorry.status).toBe('unverified')
    expect(leanSorry.findings.map(f => f.code)).toContain('LEAN_SORRY')

    const z3Pass = await formalVerifier.run(
      z3SmtArtifact('(declare-const x Int)\n(assert (and (> x 0) (< x 0)))\n(check-sat)'),
      makeFormalRuntime(async ({ argv }) => {
        expect(argv).toEqual(['z3', '-in'])
        return { exitCode: 0, stdout: 'unsat\n', stderr: '', timedOut: false, truncated: false }
      }),
    )
    expect(z3Pass.status).toBe('supported')

    const sympyPass = await formalVerifier.run(
      sympyEquivalenceArtifact('(x + 1)**2', 'x**2 + 2*x + 1'),
      makeFormalRuntime(async () => ({
        exitCode: 0,
        stdout: '{"equal": true}\n',
        stderr: '',
        timedOut: false,
        truncated: false,
      })),
    )
    expect(sympyPass.status).toBe('supported')
  })

  it('verifies a second environment reuses populated /cache artifacts without re-downloading', async () => {
    const sharedCache = await mkdtemp(join(tmpdir(), 'pack-science-cache-'))
    tempDirs.push(sharedCache)

    const env = scienceCacheEnv(sharedCache)
    expect(env.PIXI_CACHE_DIR).toBe(join(sharedCache, 'pixi'))
    expect(env.ELAN_HOME).toBe(join(sharedCache, 'elan'))
    expect(env.MATHLIB_CACHE_DIR).toBe(join(sharedCache, 'mathlib'))

    // Environment 1 populates the shared /cache subdirectories and cached packages/oleans.
    for (const dir of SCIENCE_CACHE_SUBDIRS) {
      await mkdir(join(sharedCache, dir), { recursive: true })
    }
    await mkdir(join(sharedCache, 'pixi/pkgs/rdkit-2024.9'), { recursive: true })
    await writeFile(join(sharedCache, 'pixi/pkgs/rdkit-2024.9/pkg.json'), '{}')
    await mkdir(join(sharedCache, 'mathlib/oleans'), { recursive: true })
    await writeFile(join(sharedCache, 'mathlib/oleans/Mathlib.olean'), 'cached')
    await writeFile(join(sharedCache, 'elan/settings.toml'), 'default_toolchain = "leanprover/lean4:v4.14.0"\n')

    // Environment 2 inspects the same shared /cache volume and hits every required artifact.
    const report = await inspectSharedCacheReuse({
      cacheRoot: sharedCache,
      requiredArtifacts: ['pixi/pkgs/rdkit-2024.9', 'mathlib/oleans/Mathlib.olean', 'elan/settings.toml'],
    })
    expect(report.reusable).toBe(true)
    expect(report.missingDirs).toEqual([])
    expect(report.cacheMisses).toEqual([])
    expect(report.cachedHits).toHaveLength(3)

    // Missing artifact or path traversal reports a cache miss.
    const missReport = await inspectSharedCacheReuse({
      cacheRoot: sharedCache,
      requiredArtifacts: ['pixi/pkgs/missing-pkg', '../escape'],
    })
    expect(missReport.reusable).toBe(false)
    expect(missReport.cacheMisses).toEqual(['pixi/pkgs/missing-pkg', '../escape'])
  })
})
