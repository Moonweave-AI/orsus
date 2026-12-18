/**
 * Unit tests for MM-7 local model packs (`Off` / `Eco` / `Balanced`), pinned SHA-256
 * on-disk verification, selective pack removal, graceful offline errors, and non-blocking
 * background reindex lifecycle with progress, supersession, and cancellation.
 */

import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  type BackgroundReindexContext,
  type FetchLike,
  type LocalModelAssetSpec,
  ModelGatewayError,
  OrsusLocalModelManager,
  hardwareTierToQualityTier,
  qualityTierToHardwareTier,
} from '../src/index.ts'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

async function makeTempDir(prefix = 'orsus-mm7-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function makePackAssets(): {
  readonly ecoPayload: Buffer
  readonly balEmbedPayload: Buffer
  readonly balRerankPayload: Buffer
  readonly assets: readonly LocalModelAssetSpec[]
} {
  const ecoPayload = Buffer.from('eco-q4-gguf-payload-data-0123456789')
  const balEmbedPayload = Buffer.from('balanced-q8-embed-payload-data-9876543210')
  const balRerankPayload = Buffer.from('balanced-reranker-payload-data-abcdef')
  const assets: readonly LocalModelAssetSpec[] = [
    {
      id: 'qwen3_embedding_06b_q4_k_m',
      tier: 'tier1_eco',
      role: 'embedding',
      name: 'eco-embed.gguf',
      repoId: 'Qwen/Qwen3-Embedding-0.6B-GGUF',
      revision: 'rev-eco',
      urlPath: 'Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/rev-eco/eco-embed.gguf',
      sha256: sha256(ecoPayload),
      bytes: ecoPayload.byteLength,
      estimatedRamMb: 550,
      dimensions: 1024,
      pooling: 'last',
      queryInstruction: 'Instruct: Retrieve memory\nQuery: ',
      optional: false,
    },
    {
      id: 'qwen3_embedding_06b_q8_0',
      tier: 'tier1_balanced',
      role: 'embedding',
      name: 'balanced-embed.gguf',
      repoId: 'Qwen/Qwen3-Embedding-0.6B-GGUF',
      revision: 'rev-bal',
      urlPath: 'Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/rev-bal/balanced-embed.gguf',
      sha256: sha256(balEmbedPayload),
      bytes: balEmbedPayload.byteLength,
      estimatedRamMb: 850,
      dimensions: 1024,
      pooling: 'last',
      queryInstruction: 'Instruct: Retrieve memory\nQuery: ',
      optional: false,
    },
    {
      id: 'bge_reranker_v2_m3_q4_0',
      tier: 'tier1_balanced',
      role: 'reranker',
      name: 'balanced-rerank.gguf',
      repoId: 'gpustack/bge-reranker-v2-m3-GGUF',
      revision: 'rev-rerank',
      urlPath: 'gpustack/bge-reranker-v2-m3-GGUF/resolve/rev-rerank/balanced-rerank.gguf',
      sha256: sha256(balRerankPayload),
      bytes: balRerankPayload.byteLength,
      estimatedRamMb: 480,
      pooling: 'rank',
      optional: true,
    },
  ]
  return { ecoPayload, balEmbedPayload, balRerankPayload, assets }
}

function makeFakeFetch(payloads: Readonly<Record<string, Buffer>>): FetchLike {
  return async (input, init) => {
    const matchEntry = Object.entries(payloads).find(([suffix]) => input.endsWith(suffix))
    if (!matchEntry) {
      return new Response('not found', { status: 404 })
    }
    const payload = matchEntry[1]
    if ((init?.method ?? 'GET').toUpperCase() === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: { 'content-length': String(payload.byteLength) },
      })
    }
    return new Response(new Uint8Array(payload), {
      status: 200,
      headers: { 'content-length': String(payload.byteLength) },
    })
  }
}

describe('MM-7 local model packs (Off / Eco / Balanced) & background reindex', () => {
  it('maps quality tier names cleanly and surfaces distinct embedding spaces and pack footprints', async () => {
    expect(hardwareTierToQualityTier('tier0_zero_download')).toBe('off')
    expect(hardwareTierToQualityTier('tier1_eco')).toBe('eco')
    expect(hardwareTierToQualityTier('tier1_balanced')).toBe('balanced')
    expect(hardwareTierToQualityTier('tier1_compact_local')).toBe('balanced')
    expect(qualityTierToHardwareTier('off')).toBe('tier0_zero_download')
    expect(qualityTierToHardwareTier('eco')).toBe('tier1_eco')
    expect(qualityTierToHardwareTier('balanced')).toBe('tier1_balanced')

    const dir = await makeTempDir()
    const { assets } = makePackAssets()
    const mgr = new OrsusLocalModelManager({
      storageDir: dir,
      assets,
      origins: ['https://mirror.example.test'],
      totalMemBytesImpl: () => 16 * 1024 ** 3,
      freeMemBytesImpl: () => 8 * 1024 ** 3,
      freeDiskBytesImpl: () => 50 * 1024 ** 3,
    })

    const packs = await mgr.getModelPackDescriptors()
    expect(packs.map(p => p.qualityTier)).toEqual(['off', 'eco', 'balanced'])

    const [offPack, ecoPack, balancedPack] = packs
    expect(offPack?.embeddingSpaceId).toBeNull()
    expect(offPack?.totalDiskBytes).toBe(0)
    expect(offPack?.offlineReady).toBe(true)
    expect(offPack?.active).toBe(true)

    expect(ecoPack?.embeddingAsset?.id).toBe('qwen3_embedding_06b_q4_k_m')
    expect(ecoPack?.rerankerAsset).toBeNull()
    expect(ecoPack?.embeddingSpaceId).toBeTruthy()
    expect(ecoPack?.installed).toBe(false)

    expect(balancedPack?.embeddingAsset?.id).toBe('qwen3_embedding_06b_q8_0')
    expect(balancedPack?.rerankerAsset?.id).toBe('bge_reranker_v2_m3_q4_0')
    expect(balancedPack?.embeddingSpaceId).toBeTruthy()
    expect(balancedPack?.embeddingSpaceId).not.toBe(ecoPack?.embeddingSpaceId)

    await mgr.dispose()
  })

  it('downloads, verifies pinned SHA-256 on disk, detects corruption, and removes one pack selectively', async () => {
    const dir = await makeTempDir()
    const { ecoPayload, balEmbedPayload, balRerankPayload, assets } = makePackAssets()
    const mgr = new OrsusLocalModelManager({
      storageDir: dir,
      assets,
      origins: ['https://mirror.example.test'],
      fetchImpl: makeFakeFetch({
        'eco-embed.gguf': ecoPayload,
        'balanced-embed.gguf': balEmbedPayload,
        'balanced-rerank.gguf': balRerankPayload,
      }),
    })

    await mgr.installTier('tier1_eco', { provisionRuntimeIfMissing: false })
    await mgr.installTier('tier1_balanced', { provisionRuntimeIfMissing: false, includeOptionalReranker: true })

    const ecoVerify = await mgr.verifyTierAssets('eco')
    expect(ecoVerify.verified).toBe(true)
    expect(ecoVerify.assets[0]?.hashMatches).toBe(true)

    const balVerify = await mgr.verifyTierAssets('balanced')
    expect(balVerify.verified).toBe(true)
    expect(balVerify.assets).toHaveLength(2)
    expect(balVerify.assets.every(a => a.hashMatches)).toBe(true)

    // Corrupt eco file on disk and verify mismatch is caught without network.
    await writeFile(join(dir, 'eco-embed.gguf'), Buffer.from('corrupted-payload-matching-len-0123'))
    const corruptedCheck = await mgr.verifyTierAssets('eco')
    expect(corruptedCheck.verified).toBe(false)
    expect(corruptedCheck.assets[0]?.hashMatches).toBe(false)

    // Remove only eco pack while balanced remains installed and verified.
    await mgr.setActiveTier('tier1_eco')
    const removed = await mgr.removeTierPack('eco')
    expect(removed.some(p => p.endsWith('eco-embed.gguf'))).toBe(true)

    const afterStatus = await mgr.getStatus()
    expect(afterStatus.resolvedHardwareTier).toBe('tier0_zero_download')
    const ecoAfter = afterStatus.packs.find(p => p.qualityTier === 'eco')
    const balancedAfter = afterStatus.packs.find(p => p.qualityTier === 'balanced')
    expect(ecoAfter?.installed).toBe(false)
    expect(balancedAfter?.installed).toBe(true)
    expect(balancedAfter?.verified).toBe(true)

    await mgr.dispose()
  })

  it('degrades gracefully offline while preserving existing packs and Tier 0 lexical usability', async () => {
    const dir = await makeTempDir()
    const { ecoPayload, assets } = makePackAssets()
    let offline = false
    let offlineRequests = 0
    const dynamicFetch: FetchLike = async (input, init) => {
      if (offline) {
        offlineRequests += 1
        throw new TypeError('fetch failed: ENOTFOUND mirror.example.test')
      }
      return makeFakeFetch({ 'eco-embed.gguf': ecoPayload })(input, init)
    }

    const mgr = new OrsusLocalModelManager({
      storageDir: dir,
      assets,
      origins: ['https://mirror.example.test'],
      fetchImpl: dynamicFetch,
    })

    // Install eco while online.
    await mgr.installTier('tier1_eco', { provisionRuntimeIfMissing: false })
    offline = true
    await mgr.installTier('tier1_eco', { provisionRuntimeIfMissing: false })
    expect(offlineRequests).toBe(0)

    // Attempt balanced download while offline.
    let caught: unknown
    try {
      await mgr.installTier('tier1_balanced', { provisionRuntimeIfMissing: false })
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(ModelGatewayError)
    const gatewayErr = caught as ModelGatewayError
    expect(gatewayErr.code).toBe('NETWORK_ERROR')
    expect(gatewayErr.details?.offline).toBe(true)

    // Eco remains intact and Tier 0 remains active and healthy offline.
    const status = await mgr.getStatus()
    expect(status.downloadState).toBe('error')
    expect(status.resolvedHardwareTier).toBe('tier0_zero_download')
    expect(status.packs.find(p => p.qualityTier === 'eco')?.installed).toBe(true)
    const doctor = await mgr.runLocalDoctor()
    expect(doctor.healthy).toBe(true)

    await mgr.dispose()
  })

  it('triggers non-blocking background reindex with progress, supersession, cancellation, and dispose cleanup', async () => {
    const dir = await makeTempDir()
    const { assets } = makePackAssets()

    const startedJobs: BackgroundReindexContext[] = []
    const resolvers: Array<() => void> = []

    const mgr = new OrsusLocalModelManager({
      storageDir: dir,
      assets,
      onEmbeddingSpaceChanged: async (context) => {
        startedJobs.push(context)
        context.reportProgress(1, 4)
        await new Promise<void>((resolveJob, rejectJob) => {
          const onAbort = (): void => {
            rejectJob(new Error('aborted'))
          }
          if (context.signal.aborted) {
            onAbort()
            return
          }
          context.signal.addEventListener('abort', onAbort, { once: true })
          resolvers.push(() => {
            context.signal.removeEventListener('abort', onAbort)
            context.reportProgress(4, 4)
            resolveJob()
          })
        })
      },
    })

    // 1. Switching off -> eco starts reindex without blocking caller.
    const ecoSwitch = await mgr.selectQualityTier('eco')
    expect(ecoSwitch.activeTier).toBe('tier1_eco')
    expect(ecoSwitch.reindex.phase).toBe('running')
    expect(ecoSwitch.reindex.fromSpaceId).toBeNull()
    expect(ecoSwitch.reindex.toSpaceId).toBeTruthy()

    // Allow microtask to start job 1.
    await Promise.resolve()
    expect(startedJobs).toHaveLength(1)
    expect(mgr.getReindexStatus().processedItems).toBe(1)
    expect(mgr.getReindexStatus().totalItems).toBe(4)
    expect(mgr.getReindexStatus().percent).toBe(25)

    // 2. Switching eco -> balanced supersedes and aborts job 1 cleanly.
    const balSwitch = await mgr.selectQualityTier('balanced')
    expect(balSwitch.activeTier).toBe('tier1_balanced')
    expect(balSwitch.reindex.phase).toBe('running')
    expect(startedJobs[0]?.signal.aborted).toBe(true)

    // Stale progress from aborted job 1 is ignored.
    startedJobs[0]?.reportProgress(4, 4)
    await Promise.resolve()
    expect(startedJobs).toHaveLength(2)
    expect(mgr.getReindexStatus().jobId).toBe(balSwitch.reindex.jobId)

    // Resolve job 2 and confirm completion.
    resolvers[1]?.()
    await new Promise(resolveTick => setTimeout(resolveTick, 10))
    expect(mgr.getReindexStatus().phase).toBe('completed')
    expect(mgr.getReindexStatus().percent).toBe(100)

    // 3. Explicit cancellation transitions running reindex to 'cancelled'.
    await mgr.selectQualityTier('off')
    await Promise.resolve()
    expect(mgr.getReindexStatus().phase).toBe('running')
    expect(mgr.cancelBackgroundReindex()).toBe(true)
    expect(mgr.getReindexStatus().phase).toBe('cancelled')
    expect(mgr.cancelBackgroundReindex()).toBe(false)

    // 4. Dispose cancels any active background reindex cleanly.
    await mgr.selectQualityTier('eco')
    await Promise.resolve()
    expect(mgr.getReindexStatus().phase).toBe('running')
    await mgr.dispose()
    expect(mgr.getReindexStatus().phase).toBe('cancelled')
  })
})
