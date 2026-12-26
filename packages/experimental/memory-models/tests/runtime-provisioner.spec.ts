/**
 * Unit and fault-injection tests for Phase 3 data-driven runtime manifest,
 * 3-tier hardware-adaptive recommendations (RAM, disk, unsupported arch),
 * official `llama.cpp` Runtime Provisioner (resume, SHA-256, tar-slip guard,
 * atomic extract, pre-bundled resources), managed dual-server lifecycle
 * (embedder + reranker, idle eviction, restart backoff, teardown), and
 * `ModelGateway` configurable fast reranker + `llamacpp` port integration.
 */

import { type ChildProcess, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  ModelGatewayError,
  type LocalDownloadProgress,
  type LocalModelAssetSpec,
  type LocalRuntimeManifest,
  ModelGateway,
  OrsusLocalModelManager,
  extractVerifiedRuntimeArchive,
  loadRuntimeManifest,
  parseRuntimeManifest,
  resolveLocalModelManagerConfig,
} from '../src/index.ts'

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function makeFakeChildProcess(onKill?: (sig: NodeJS.Signals) => void): {
  readonly proc: ChildProcess
  readonly triggerCrash: (code: number) => void
} {
  const emitter = new EventEmitter()
  const state = { exitCode: null as number | null, killed: false }
  const fake = Object.assign(emitter, {
    pid: 0,
    get exitCode() {
      return state.exitCode
    },
    get killed() {
      return state.killed
    },
    kill(sig?: NodeJS.Signals) {
      const signal: NodeJS.Signals = sig ?? 'SIGTERM'
      onKill?.(signal)
      state.killed = true
      state.exitCode = 0
      emitter.emit('exit', 0, signal)
      return true
    },
  })
  return {
    proc: fake as ChildProcess,
    triggerCrash: (code: number) => {
      state.exitCode = code
      emitter.emit('exit', code, null)
    },
  }
}

describe('Phase 3 runtime manifest & hardware-adaptive 3-tier selection', () => {
  it('loads and validates pinned 6-arch llama.cpp release manifest and GGUF catalog from JSON data file', () => {
    const manifest = loadRuntimeManifest()
    const metadata: unknown = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    if (typeof metadata !== 'object' || metadata === null || !('files' in metadata)) {
      throw new Error('Expected package files metadata')
    }
    expect(metadata.files).toContain('runtime-manifest.json')
    expect(manifest.schemaVersion).toBe(1)
    expect(manifest.llamaCppRelease.repository).toBe('ggml-org/llama.cpp')
    expect(manifest.llamaCppRelease.tag.length).toBeGreaterThan(0)

    const requiredTargets = [
      'darwin-arm64',
      'darwin-x64',
      'linux-x64',
      'linux-arm64',
      'win32-x64',
      'win32-arm64',
    ] as const
    for (const target of requiredTargets) {
      const entry = manifest.llamaCppRelease.targets[target]
      expect(entry.supported).toBe(true)
      if (entry.supported) {
        expect(entry.url.startsWith('https://')).toBe(true)
        expect(entry.bytes).toBeGreaterThan(1_000_000)
        expect(entry.sha256).toMatch(/^[a-f0-9]{64}$/u)
      }
    }

    const eco = manifest.modelAssets.filter(a => a.tier === 'tier1_eco')
    const balanced = manifest.modelAssets.filter(a => a.tier === 'tier1_balanced')
    expect(eco.length).toBeGreaterThanOrEqual(1)
    expect(balanced.some(a => a.role === 'embedding')).toBe(true)
    expect(balanced.some(a => a.role === 'reranker')).toBe(true)

    // Strict schema parser rejects malformed SHA-256, bad schemaVersion, and missing targets.
    expect(() => parseRuntimeManifest({ schemaVersion: 99 })).toThrow(/schemaVersion/u)
    expect(() => parseRuntimeManifest({ ...manifest, modelAssets: [{ id: 'bad', role: 'embedding', sha256: 'not-hex' }] })).toThrow()
  })

  it('recommends Tier 0, Tier 1-Eco, or Tier 1-Balanced across varied RAM, free disk, and unsupported arch inputs', () => {
    const gib = 1024 * 1024 * 1024
    const mib = 1024 * 1024
    const cases: readonly {
      readonly ramGb: number
      readonly freeDiskMb: number
      readonly target: string
      readonly expected: 'tier0_zero_download' | 'tier1_eco' | 'tier1_balanced'
    }[] = [
      { ramGb: 4, freeDiskMb: 50_000, target: 'darwin-arm64', expected: 'tier0_zero_download' },
      { ramGb: 8, freeDiskMb: 200, target: 'darwin-arm64', expected: 'tier0_zero_download' },
      { ramGb: 8, freeDiskMb: 2000, target: 'darwin-arm64', expected: 'tier1_eco' },
      { ramGb: 12, freeDiskMb: 4000, target: 'linux-x64', expected: 'tier1_eco' },
      { ramGb: 16, freeDiskMb: 1000, target: 'win32-x64', expected: 'tier1_eco' },
      { ramGb: 16, freeDiskMb: 4000, target: 'darwin-arm64', expected: 'tier1_balanced' },
      { ramGb: 32, freeDiskMb: 20_000, target: 'linux-arm64', expected: 'tier1_balanced' },
      { ramGb: 64, freeDiskMb: 50_000, target: 'freebsd-x64', expected: 'tier0_zero_download' },
    ]

    for (const c of cases) {
      const mgr = new OrsusLocalModelManager({
        target: c.target,
        totalMemBytesImpl: () => c.ramGb * gib,
        freeMemBytesImpl: () => Math.max(1, c.ramGb / 2) * gib,
        freeDiskBytesImpl: () => c.freeDiskMb * mib,
      })
      const rec = mgr.recommendTier()
      expect(rec.recommendedHardwareTier).toBe(c.expected)
      if (c.target === 'freebsd-x64') {
        expect(rec.platformSupported).toBe(false)
        expect(rec.unsupportedReason).toBeTruthy()
      }
    }

    // Explicit config validation rejects invalid thresholds up front.
    expect(() => resolveLocalModelManagerConfig({ minRamMbForTier1Eco: -1 })).toThrow(/CONFIGURATION_ERROR|must be > 0/u)
  })
})

describe('Phase 3 Runtime Provisioner: pre-bundled lookup, Range resume, SHA-256, tar-slip guard & atomic extract', () => {
  it('resolves pre-bundled resources first and rejects unsupported targets cleanly without faking', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'orsus-prebundled-'))
    try {
      const preDir = join(tmpDir, 'resources', 'llama-cpp')
      const targetDir = join(preDir, 'darwin-arm64')
      mkdirSync(targetDir, { recursive: true })
      const preBin = join(targetDir, 'llama-server')
      writeFileSync(preBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })

      const mgr = new OrsusLocalModelManager({
        storageDir: join(tmpDir, 'storage'),
        target: 'darwin-arm64',
        prebundledResourcesDir: preDir,
      })
      const inspected = await mgr.inspectRuntime()
      expect(inspected.source).toBe('prebundled')
      expect(inspected.binaryPath).toBe(preBin)
      expect(inspected.installed).toBe(true)

      const unsupportedMgr = new OrsusLocalModelManager({
        storageDir: join(tmpDir, 'storage-unsupported'),
        target: 'plan9-mips',
        totalMemBytesImpl: () => 32 * 1024 * 1024 * 1024,
        freeDiskBytesImpl: () => 50 * 1024 * 1024 * 1024,
      })
      await expect(unsupportedMgr.provisionRuntime()).rejects.toMatchObject({
        code: 'UNSUPPORTED_OPERATION',
      })
      const doc = await unsupportedMgr.runLocalDoctor()
      expect(doc.healthy).toBe(true)
      expect(doc.platformSupported).toBe(false)
      expect(doc.remediationAction).toBe('stay_tier0_unsupported_platform')
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('provisions a real tar.gz runtime archive with HTTP Range 206 resume, SHA-256 check, and atomic extract', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'orsus-provision-'))
    try {
      const srcDir = join(tmpDir, 'pkg-src', 'llama-b9999')
      mkdirSync(srcDir, { recursive: true })
      writeFileSync(join(srcDir, 'llama-server'), '#!/bin/sh\necho ok\n', { mode: 0o755 })
      const archivePath = join(tmpDir, 'llama-b9999-test.tar.gz')
      execFileSync('tar', ['-czf', archivePath, '-C', join(tmpDir, 'pkg-src'), 'llama-b9999'])
      const archiveBytes = readFileSync(archivePath)
      const archiveSha = sha256Buffer(archiveBytes)

      const baseManifest = loadRuntimeManifest()
      const customManifest: LocalRuntimeManifest = {
        ...baseManifest,
        llamaCppRelease: {
          ...baseManifest.llamaCppRelease,
          tag: 'b9999-test',
          targets: {
            ...baseManifest.llamaCppRelease.targets,
            'darwin-arm64': {
              supported: true,
              archiveName: 'llama-b9999-test.tar.gz',
              archiveFormat: 'tar.gz',
              url: 'https://downloads.example/llama-b9999-test.tar.gz',
              bytes: archiveBytes.byteLength,
              sha256: archiveSha,
              binaryName: 'llama-server',
            },
          },
        },
      }

      const storageDir = join(tmpDir, 'storage')
      const downloadsDir = join(storageDir, 'runtime', '.downloads')
      mkdirSync(downloadsDir, { recursive: true })
      const resumeOffset = Math.min(64, Math.floor(archiveBytes.byteLength / 2))
      writeFileSync(join(downloadsDir, 'llama-b9999-test.tar.gz.part'), archiveBytes.subarray(0, resumeOffset))

      let observedRange: string | undefined
      const events: LocalDownloadProgress[] = []
      const mgr = new OrsusLocalModelManager({
        storageDir,
        manifest: customManifest,
        target: 'darwin-arm64',
        fetchImpl: async (_url, init) => {
          const headers = init?.headers
          if (headers && !Array.isArray(headers) && !(headers instanceof Headers)) {
            observedRange = headers.Range
          }
          return new Response(archiveBytes.subarray(resumeOffset), { status: 206 })
        },
      })

      const binPath = await mgr.provisionRuntime({
        onProgress: (p) => { events.push(p) },
      })
      expect(observedRange).toBe(`bytes=${resumeOffset}-`)
      expect(existsSync(binPath)).toBe(true)
      expect(events.some(e => e.kind === 'runtime' && e.phase === 'extracting')).toBe(true)
      expect(events.at(-1)?.phase).toBe('ready')

      const inspected = await mgr.inspectRuntime()
      expect(inspected.source).toBe('provisioned')
      expect(inspected.binaryPath).toBe(binPath)

      // Uninstall with removeRuntime: true deletes provisioned runtime cleanly.
      const removed = await mgr.uninstallTier1({ removeRuntime: true })
      expect(removed.some(p => p.endsWith('runtime'))).toBe(true)
      expect(existsSync(binPath)).toBe(false)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('rejects archives containing path-traversal (../) entries before extraction', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'orsus-tarslip-'))
    try {
      const evilArchive = join(tmpDir, 'evil.tar.gz')
      // Build a minimal tar.gz containing a '../escape.txt' entry via python3 tarfile.
      execFileSync('python3', [
        '-c',
        `import io, tarfile
with tarfile.open(${JSON.stringify(evilArchive)}, "w:gz") as tf:
    data = b"evil"
    ti = tarfile.TarInfo("../escape.txt")
    ti.size = len(data)
    tf.addfile(ti, io.BytesIO(data))`,
      ])
      await expect(
        extractVerifiedRuntimeArchive({
          archivePath: evilArchive,
          archiveFormat: 'tar.gz',
          binaryName: 'llama-server',
          targetDir: join(tmpDir, 'out'),
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
      expect(existsSync(join(tmpDir, 'escape.txt'))).toBe(false)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('Phase 3 managed llama-server dual lifecycle, idle eviction, restart backoff & ModelGateway port', () => {
  it('runs managed embedder + fast reranker, evicts on idle, recovers from crash with backoff, and wires ModelGateway', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'orsus-managed-dual-'))
    try {
      const embedPayload = Buffer.from('FAKE_EMBED_GGUF_DATA_1234', 'utf8')
      const rerankPayload = Buffer.from('FAKE_RERANK_GGUF_DATA_5678', 'utf8')
      const embedAsset: LocalModelAssetSpec = {
        id: 'test_embed_balanced',
        tier: 'tier1_balanced',
        role: 'embedding',
        name: 'embed-q8.gguf',
        repoId: 'Qwen/Qwen3-Embedding-0.6B-GGUF',
        revision: 'rev-embed-1',
        urlPath: '/embed.gguf',
        sha256: sha256Buffer(embedPayload),
        bytes: embedPayload.byteLength,
        estimatedRamMb: 720,
        dimensions: 3,
        pooling: 'last',
        queryInstruction: 'Instruct: Test query.\nQuery: ',
        optional: false,
      }
      const rerankAsset: LocalModelAssetSpec = {
        id: 'test_rerank_balanced',
        tier: 'tier1_balanced',
        role: 'reranker',
        name: 'rerank-q4.gguf',
        repoId: 'gpustack/bge-reranker-v2-m3-GGUF',
        revision: 'rev-rerank-1',
        urlPath: '/rerank.gguf',
        sha256: sha256Buffer(rerankPayload),
        bytes: rerankPayload.byteLength,
        estimatedRamMb: 520,
        dimensions: 0,
        pooling: 'rank',
        queryInstruction: null,
        optional: true,
      }

      const ecoAsset: LocalModelAssetSpec = {
        ...embedAsset,
        id: 'test_embed_eco',
        tier: 'tier1_eco',
        name: 'embed-q4.gguf',
        revision: 'rev-eco-1',
      }
      writeFileSync(join(tmpDir, ecoAsset.name), embedPayload)
      writeFileSync(join(tmpDir, embedAsset.name), embedPayload)
      writeFileSync(join(tmpDir, rerankAsset.name), rerankPayload)
      const fakeBin = join(tmpDir, 'llama-server')
      writeFileSync(fakeBin, '#!/bin/sh\n', { mode: 0o755 })

      const spawnCalls: { readonly args: readonly string[]; readonly triggerCrash: (code: number) => void }[] = []
      const kills: NodeJS.Signals[] = []
      const observedEmbedInputs: string[] = []
      const sleepDelays: number[] = []

      const mgr = new OrsusLocalModelManager({
        storageDir: tmpDir,
        assets: [ecoAsset, embedAsset, rerankAsset],
        binaryPath: fakeBin,
        target: 'darwin-arm64',
        idleEvictMs: 80,
        restartBackoffBaseMs: 25,
        restartBackoffMaxMs: 100,
        maxRestartAttempts: 2,
        totalMemBytesImpl: () => 16 * 1024 * 1024 * 1024,
        freeMemBytesImpl: () => 8 * 1024 * 1024 * 1024,
        freeDiskBytesImpl: () => 20 * 1024 * 1024 * 1024,
        sleepImpl: async (ms) => {
          sleepDelays.push(ms)
        },
        spawnImpl: (_cmd, args) => {
          const child = makeFakeChildProcess((sig) => { kills.push(sig) })
          spawnCalls.push({ args, triggerCrash: child.triggerCrash })
          return child.proc
        },
        fetchImpl: async (url, init) => {
          if (url.endsWith('/health')) return new Response('{"status":"ok"}', { status: 200 })
          if (url.endsWith('/v1/embeddings')) {
            const rawBody: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : '{}')
            const inputs: readonly unknown[] =
              typeof rawBody === 'object' && rawBody !== null && 'input' in rawBody && Array.isArray(rawBody.input)
                ? rawBody.input
                : []
            for (const text of inputs) {
              if (typeof text === 'string') observedEmbedInputs.push(text)
            }
            return new Response(
              JSON.stringify({
                data: inputs.map((_t, idx) => ({ index: idx, embedding: [3, 4, 0] })),
              }),
              { status: 200 },
            )
          }
          if (url.endsWith('/v1/rerank')) {
            return new Response(
              JSON.stringify({
                results: [
                  { index: 0, relevance_score: -1.2 },
                  { index: 1, relevance_score: 4.5 },
                  { index: 2, relevance_score: 4.5 },
                ],
              }),
              { status: 200 },
            )
          }
          return new Response(null, { status: 404 })
        },
      })

      const managed = mgr.createLocalRetrievalPort()
      expect(managed.currentEmbeddingSpace?.()).toBeUndefined()
      expect(managed.isEmbeddingReady()).toBe(false)
      expect(managed.isRerankerReady()).toBe(false)
      const embedEndpoint = await mgr.startRuntime({ tier: 'tier1_balanced', port: 19201, rerankPort: 19202 })
      expect(embedEndpoint).toBe('http://127.0.0.1:19201/v1')
      expect(spawnCalls).toHaveLength(2)
      expect(spawnCalls[0]?.args).toContain('--embeddings')
      expect(spawnCalls[1]?.args).toContain('--reranking')

      // Gateway wired to localManager + configurable defaultRerankerModel.
      const gw = new ModelGateway({
        profile: 'orsus_desktop_embedded_default',
        localManager: mgr,
        defaultRerankerModel: 'BAAI/bge-reranker-v2-m3',
        enableCaching: false,
      })
      expect(gw.profile.roles.reranker_text?.modelId).toBe('BAAI/bge-reranker-v2-m3')

      const port = gw.createRetrievalPort('tenant-phase3')
      expect(port.isEmbeddingReady()).toBe(true)
      expect(port.isRerankerReady()).toBe(true)

      const balancedSpace = port.currentEmbeddingSpace?.()
      if (balancedSpace === undefined) throw new Error('Balanced did not expose its embedding space')
      expect(balancedSpace.id).not.toBe(gw.profile.embeddingSpace.spaceId)
      const qEmb = await port.embed({
        texts: ['What changed in release?'],
        role: 'query',
        embedding_space_id: balancedSpace.id,
      })
      const dEmb = await port.embed({
        texts: ['Release note entry'],
        role: 'document',
        embedding_space_id: balancedSpace.id,
      })
      const expectedEncoder = {
        embedding_space_id: balancedSpace.id,
        model_id: `${embedAsset.repoId}/${embedAsset.name}`,
        model_revision: embedAsset.revision,
      }
      expect(qEmb).toMatchObject(expectedEncoder)
      const ranked = await managed.rerank?.({
        query: 'release', candidates: [{ id: 'a', text: 'other' }, { id: 'b', text: 'note' }, { id: 'c', text: 'change' }],
        deadline_ms: 5_000,
      })
      expect(ranked?.scores.map(score => score.id)).toEqual(['b', 'c', 'a'])
      expect(dEmb).toMatchObject(expectedEncoder)
      expect(qEmb.vectors[0]).toEqual([0.6, 0.8, 0])
      expect(dEmb.vectors[0]).toEqual([0.6, 0.8, 0])
      expect(observedEmbedInputs[0]).toBe('Instruct: Test query.\nQuery: What changed in release?')
      expect(observedEmbedInputs[1]).toBe('Release note entry')

      // Deterministic tie-break on equal scores ('cand-a' before 'cand-b').
      const rr = await port.rerank({
        query: 'release note',
        candidates: [
          { id: 'cand-low', text: 'irrelevant' },
          { id: 'cand-b', text: 'tie-b' },
          { id: 'cand-a', text: 'tie-a' },
        ],
      })
      expect(rr.scores.map(s => s.id)).toEqual(['cand-a', 'cand-b', 'cand-low'])

      // Simulate unexpected embedder crash -> automatic bounded backoff restart on next embed().
      spawnCalls[0]?.triggerCrash(137)
      const afterCrashEmb = await mgr.embed({ texts: ['post-crash recovery'], role: 'document' })
      expect(afterCrashEmb.vectors).toHaveLength(1)
      expect(sleepDelays).toContain(25)

      // Wait for idle eviction timer (80ms) to unload cleanly.
      await new Promise((r) => { setTimeout(r, 140) })
      const idleStatus = await mgr.getStatus()
      expect(idleStatus.runtimeState).toBe('stopped')
      expect(kills.length).toBeGreaterThanOrEqual(2)

      expect(managed.currentEmbeddingSpace?.()).toBeUndefined()
      await mgr.setActiveTier('tier1_eco')
      await mgr.startRuntime({ tier: 'tier1_eco', port: 19201 })
      const ecoSpace = managed.currentEmbeddingSpace?.()
      if (ecoSpace === undefined) throw new Error('Eco did not expose its embedding space')
      expect(ecoSpace.id).not.toBe(balancedSpace.id)
      expect(managed.isRerankerReady()).toBe(false)
      await expect(managed.embed({ texts: ['Wrong space'], role: 'query', embedding_space_id: balancedSpace.id }))
        .rejects.toMatchObject({ code: 'EMBEDDING_SPACE_MISMATCH' })
      await mgr.setActiveTier('tier1_balanced')
      await mgr.startRuntime({ tier: 'tier1_balanced', port: 19201, rerankPort: 19202 })
      expect(managed.currentEmbeddingSpace?.()?.id).toBe(balancedSpace.id)
      expect(managed.isRerankerReady()).toBe(true)

      await mgr.dispose()
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('managed llama-server recovery', () => {
  const embedFile = Buffer.from('embedding model')
  const rerankFile = Buffer.from('reranker model')
  const base = { tier: 'tier1_balanced', revision: 'main', estimatedRamMb: 512, optional: false } as const
  const embedAsset: LocalModelAssetSpec = {
    ...base, id: 'embed', role: 'embedding', name: 'embed.gguf', repoId: 'test/embed', urlPath: '/embed.gguf',
    sha256: sha256Buffer(embedFile), bytes: embedFile.byteLength, dimensions: 2, pooling: 'last',
  }
  const rerankAsset: LocalModelAssetSpec = {
    ...base, id: 'rerank', role: 'reranker', name: 'rerank.gguf', repoId: 'test/rerank', urlPath: '/rerank.gguf',
    sha256: sha256Buffer(rerankFile), bytes: rerankFile.byteLength, pooling: 'rank',
  }

  function recovery(options: { readonly reranker?: boolean; readonly healthy?: () => boolean; readonly broken?: () => boolean } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'orsus-runtime-recovery-'))
    onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
    writeFileSync(join(dir, embedAsset.name), embedFile)
    if (options.reranker !== false) writeFileSync(join(dir, rerankAsset.name), rerankFile)
    const binaryPath = join(dir, 'llama-server')
    writeFileSync(binaryPath, '', { mode: 0o755 })
    const servers: { readonly role: string; readonly crash: () => void; stopped: boolean }[] = []
    const mgr = new OrsusLocalModelManager({
      storageDir: dir, assets: [embedAsset, rerankAsset], binaryPath,
      restartBackoffBaseMs: 1, restartBackoffMaxMs: 1, maxRestartAttempts: 2, healthPollIntervalMs: 1,
      totalMemBytesImpl: () => 16 * 1024 ** 3, freeMemBytesImpl: () => 8 * 1024 ** 3, freeDiskBytesImpl: () => 20 * 1024 ** 3,
      spawnImpl: (_command, args) => {
        const fake = makeFakeChildProcess(() => { server.stopped = true })
        const server = {
          role: args.includes('--reranking') ? 'reranker' : 'embedding', stopped: false,
          crash: () => { server.stopped = true; fake.triggerCrash(1) },
        }
        servers.push(server)
        if (options.broken?.() === true) setImmediate(server.crash)
        return fake.proc
      },
      fetchImpl: async (url) => {
        if (url.endsWith('/health')) return new Response(null, { status: options.healthy?.() === false ? 503 : 200 })
        if (url.endsWith('/v1/embeddings')) return Response.json({ data: [{ index: 0, embedding: [3, 4] }] })
        return Response.json({ results: [{ index: 0, relevance_score: 1 }] })
      },
    })
    onTestFinished(() => mgr.dispose())
    const running = () => servers.filter(server => !server.stopped).map(server => server.role)
    return { mgr, port: mgr.createLocalRetrievalPort(), servers, running }
  }
  const rerankInput = { query: 'release', candidates: [{ id: 'a', text: 'note' }] }

  it('keeps embeddings available when a request asks for a reranker that is not installed', async () => {
    const { mgr, port, running } = recovery({ reranker: false })
    await mgr.startRuntime({ tier: 'tier1_balanced' })
    for (let request = 0; request < 3; request += 1) {
      await expect(mgr.rerank(rerankInput)).rejects.toMatchObject({ code: 'CONFIGURATION_ERROR' })
    }
    expect(port.isEmbeddingReady()).toBe(true)
    expect((await mgr.getStatus()).runtimeState).toBe('running')
    expect(running()).toEqual(['embedding'])
  })

  it('restarts only the server that ended', async () => {
    const { mgr, servers, running } = recovery()
    await mgr.startRuntime({ tier: 'tier1_balanced' })
    servers[1]!.crash()
    await expect(mgr.rerank(rerankInput)).resolves.toMatchObject({ items: [{ id: 'a' }] })
    expect(servers.map(server => server.role)).toEqual(['embedding', 'reranker', 'reranker'])
    servers[0]!.crash()
    await mgr.embed({ texts: ['note'], role: 'document' })
    expect(servers.map(server => server.role)).toEqual(['embedding', 'reranker', 'reranker', 'embedding'])
    expect(running()).toEqual(['reranker', 'embedding'])
    await mgr.stopRuntime()
    expect(running()).toEqual([])
  })

  it('shares one restart between requests that arrive together', async () => {
    const { mgr, servers, running } = recovery()
    await mgr.startRuntime({ tier: 'tier1_balanced' })
    servers[0]!.crash()
    await Promise.all(Array.from({ length: 6 }, () => mgr.embed({ texts: ['note'], role: 'document' })))
    expect(servers).toHaveLength(3)
    expect(running()).toEqual(['reranker', 'embedding'])
  })

  it('starts one pair of servers for starts that arrive together', async () => {
    const { mgr, running } = recovery()
    const [first, second] = await Promise.all([mgr.startRuntime({ tier: 'tier1_balanced' }), mgr.startRuntime({ tier: 'tier1_balanced' })])
    expect(first).toBe(second)
    expect(running()).toEqual(['embedding', 'reranker'])
  })

  it('leaves no server behind when it is stopped while starting', async () => {
    const { mgr, servers, running } = recovery({ healthy: () => false })
    const start = expect(mgr.startRuntime({ tier: 'tier1_balanced' })).rejects.toThrow('stopped while it was starting')
    await expect.poll(() => servers.length).toBe(1)
    await mgr.stopRuntime()
    expect(running()).toEqual([])
    await start
    expect(await mgr.getStatus()).toMatchObject({ runtimeState: 'stopped', lastError: null })
  })

  it('ends every start that was waiting when it is stopped', async () => {
    let healthy = false
    const { mgr, servers, running } = recovery({ healthy: () => healthy })
    const starts = Array.from({ length: 3 }, () =>
      expect(mgr.startRuntime({ tier: 'tier1_balanced' })).rejects.toThrow('stopped while it was starting'))
    await expect.poll(() => servers.length).toBe(1)
    healthy = true
    await mgr.stopRuntime()
    await Promise.all(starts)
    expect(servers).toHaveLength(1)
    expect(running()).toEqual([])
    expect((await mgr.getStatus()).runtimeState).toBe('stopped')
  })

  it.each(['stopped', 'changed'] as const)('ends a restart when the runtime is %s at its beginning', async (event) => {
    const { mgr, servers, running } = recovery()
    await mgr.startRuntime({ tier: 'tier1_balanced' })
    servers[1]!.crash()
    const request = expect(mgr.rerank(rerankInput)).rejects.toThrow('stopped or changed while it was restarting')
    if (event === 'stopped') await mgr.stopRuntime()
    else await mgr.setActiveTier('tier0_zero_download', { triggerReindex: false })
    await request
    expect(servers).toHaveLength(2)
    expect(running()).toEqual([])
  })

  it('restarts a reranker again after a start repaired it', async () => {
    let broken = false
    const { mgr, servers, running } = recovery({ broken: () => broken, healthy: () => !broken })
    await mgr.startRuntime({ tier: 'tier1_balanced' })
    broken = true
    servers[1]!.crash()
    await expect(mgr.rerank(rerankInput)).rejects.toThrow('exceeded maxRestartAttempts')
    broken = false
    await mgr.startRuntime()
    servers.at(-1)!.crash()
    await expect(mgr.rerank(rerankInput)).resolves.toMatchObject({ items: [{ id: 'a' }] })
    expect(running()).toEqual(['embedding', 'reranker'])
  })
})

describe('managed llama-server that cannot start', () => {
  it.skipIf(process.platform === 'win32')('reports the start failure of an executable file whose interpreter is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orsus-runtime-start-'))
    onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
    const model = Buffer.from('model')
    const asset: LocalModelAssetSpec = {
      id: 'start_test', tier: 'tier1_eco', role: 'embedding', name: 'start.gguf', repoId: 'test/start', revision: 'main', urlPath: '/start.gguf',
      sha256: sha256Buffer(model), bytes: model.byteLength, estimatedRamMb: 512, dimensions: 3, pooling: 'last', optional: false,
    }
    writeFileSync(join(dir, asset.name), model)
    const binaryPath = join(dir, 'llama-server')
    writeFileSync(binaryPath, '#!/nonexistent/interpreter\n', { mode: 0o755 })
    const mgr = new OrsusLocalModelManager({
      storageDir: dir, assets: [asset], binaryPath, fetchImpl: async () => { throw new Error('not listening') },
      totalMemBytesImpl: () => 16 * 1024 * 1024 * 1024, freeMemBytesImpl: () => 8 * 1024 * 1024 * 1024,
    })
    onTestFinished(() => mgr.dispose())
    await expect(mgr.startRuntime({ port: 19301 })).rejects.toThrow('llama-server (embedding) could not be started: spawn')
  })
})

describe('runtime download failures and pack removal', () => {
  const emptyStorage = () => {
    const dir = mkdtempSync(join(tmpdir(), 'orsus-runtime-fail-'))
    onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
    return dir
  }
  const manager = (storageDir: string) => new OrsusLocalModelManager({
    storageDir, target: 'darwin-arm64', fetchImpl: async () => new Response(null, { status: 404 }),
    totalMemBytesImpl: () => 32 * 1024 * 1024 * 1024, freeDiskBytesImpl: () => 50 * 1024 * 1024 * 1024,
  })

  it('reports a failed runtime download in its status, whatever was thrown', async () => {
    const mgr = manager(emptyStorage())
    await expect(mgr.provisionRuntime()).rejects.toBeInstanceOf(ModelGatewayError)
    expect((await mgr.getStatus()).downloadState).toBe('error')
    await expect(mgr.provisionRuntime({ onProgress: () => { throw 'stopped by the caller' } }))
      .rejects.toBe('stopped by the caller')
    expect((await mgr.getStatus()).lastError).toBe('stopped by the caller')
  })

  it('removes the runtime with the last pack, and says when it cannot', async () => {
    const dir = emptyStorage()
    const runtime = join(dir, 'runtime')
    mkdirSync(runtime)
    chmodSync(dir, 0o500)
    onTestFinished(() => { chmodSync(dir, 0o700) })
    await expect(manager(dir).removeTierPack('eco', { removeRuntimeIfUnused: true })).rejects.toThrow()
    chmodSync(dir, 0o700)
    expect(await manager(dir).removeTierPack('eco', { removeRuntimeIfUnused: true })).toEqual([runtime])
    expect(await manager(dir).removeTierPack('eco', { removeRuntimeIfUnused: true })).toEqual([])
  })
})
