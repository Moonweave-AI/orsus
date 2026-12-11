/**
 * Live Ch. 20.1 HTTP REST API server launcher supporting BOTH zero-Docker embedded `node:sqlite`
 * storage (`--storage embedded`) and PostgreSQL 17 + ParadeDB + pgvector (`--storage postgres`),
 * paired with real `@moonweaveai/orsus-experimental-memory-models` (`ModelGateway`) and
 * `@moonweaveai/orsus-experimental-memory-math`.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/live-server
 */

import { timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  createEmbeddedMemoryStorage,
  type EmbeddedMemoryStorage,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import {
  ModelGateway,
  PINNED_LOCAL_MODEL_REVISIONS,
  loadRuntimeCredentials,
  type NamedProfileId,
} from '@moonweaveai/orsus-experimental-memory-models'
import { createPgMemoryEngine, type PgMemoryEngine } from '@moonweaveai/orsus-experimental-memory-pg'
import { createMemoryMathAdapter } from './adapters/math-adapter.ts'
import { createModelGatewayAdapter } from './adapters/model-gateway.ts'
import { PgStorageAdapter } from './adapters/pg-storage.ts'
import {
  createMemoryHttpServer,
  type HttpPrincipalAuthenticator,
  type MemoryHttpServerHandle,
} from './api/server.ts'
import { MemoryPipeline } from './pipeline.ts'
import type { MemoryStoragePort } from './ports.ts'
import type { PrincipalContext, QualifiedNamespace } from './types.ts'

/** Pinned `Qwen/Qwen3-Embedding-0.6B` space identifier shared across frozen profiles. */
export const DEFAULT_LIVE_EMBEDDING_SPACE_ID =
  'emb-qwen-qwen3-embedding-0.6b-r97b0c614be4d-d1024-last_valid_token-ab1a3beade'

/** Configuration options for {@link startLiveMemoryServer}. */
export interface LiveMemoryServerOptions {
  /** Bind address for the HTTP server (default `127.0.0.1`). */
  readonly host?: string | undefined
  /** TCP port for the HTTP server (default `8787`, or `0` for ephemeral). */
  readonly port?: number | undefined
  /** Storage backend: `'embedded'` (zero-Docker `node:sqlite`) or `'postgres'` (PG17 ParadeDB). */
  readonly storageMode?: 'embedded' | 'postgres' | undefined
  /** SQLite file path when `storageMode === 'embedded'` (default `<ORSUS_HOME>/memory/agent-memory.sqlite`). */
  readonly embeddedDbPath?: string | undefined
  /** Model & pipeline profile (default `api_gemini_balanced_local_light` or `api_deepseek_local_06b`). */
  readonly profile?: NamedProfileId | undefined
  /** Optional PostgreSQL host (default `MEMORY_PG_HOST` or `127.0.0.1`). */
  readonly pgHost?: string | undefined
  /** Optional PostgreSQL port (default `MEMORY_PG_PORT` or `5439`). */
  readonly pgPort?: number | undefined
  /** Optional PostgreSQL database name (default `POSTGRES_DB` or `agent_memory`). */
  readonly pgDatabase?: string | undefined
  /** Optional explicit `.env` search paths for credential loading. */
  readonly envFilePaths?: readonly string[] | undefined
  /** Optional pipeline configuration overrides merged through `resolvePipelineConfig`. */
  readonly configOverrides?: Readonly<Record<string, unknown>> | undefined
  /** Optional shared bearer token required on `Authorization: Bearer <token>` requests. */
  readonly bearerToken?: string | undefined
  /**
   * Allow loopback evaluation clients (`eval_runner.py`, `lifecycle_runner.py`) to authenticate
   * via `x-tenant-id` + `x-principal-scopes` headers without a Bearer token.
   * Defaults to `true` only when bound to loopback (`127.0.0.1`, `::1`, `localhost`).
   */
  readonly allowEvalHeaders?: boolean | undefined
  /** Enable ModelGateway response caching (default `true`). */
  readonly enableCaching?: boolean | undefined
  /** Optional custom principal authenticator overriding the default header/Bearer resolver. */
  readonly authenticate?: HttpPrincipalAuthenticator | undefined
}

/** Running live server handle returned by {@link startLiveMemoryServer}. */
export interface LiveMemoryServerHandle {
  readonly url: string
  readonly host: string
  readonly port: number
  readonly storageMode: 'embedded' | 'postgres'
  readonly pipeline: MemoryPipeline
  readonly storage: MemoryStoragePort
  readonly engine: PgMemoryEngine | null
  readonly embeddedStorage: EmbeddedMemoryStorage | null
  readonly gateway: ModelGateway
  readonly httpServer: MemoryHttpServerHandle
  /** Gracefully stop the HTTP listener and close storage handles. */
  close(): Promise<void>
}

function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost'
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

function parseQualifiedNamespace(raw: string): QualifiedNamespace | undefined {
  const trimmed = raw.trim()
  const colonIdx = trimmed.indexOf(':')
  if (colonIdx <= 0 || colonIdx >= trimmed.length - 1) return undefined
  const prefix = trimmed.slice(0, colonIdx)
  const suffix = trimmed.slice(colonIdx + 1)
  switch (prefix) {
    case 'user':
      return `user:${suffix}`
    case 'project':
      return `project:${suffix}`
    case 'session':
      return `session:${suffix}`
    case 'team':
      return `team:${suffix}`
    case 'agent_private':
      return `agent_private:${suffix}`
    case 'environment':
      return `environment:${suffix}`
    default:
      return undefined
  }
}

function parseQualifiedScopes(raw: string | string[] | undefined): readonly QualifiedNamespace[] {
  if (raw === undefined) return []
  const text = Array.isArray(raw) ? raw.join(',') : raw
  const scopes: QualifiedNamespace[] = []
  for (const piece of text.split(',')) {
    const parsed = parseQualifiedNamespace(piece)
    if (parsed !== undefined) {
      scopes.push(parsed)
    }
  }
  return [...new Set(scopes)]
}

function defaultEnvPaths(): readonly string[] {
  const extra = process.env['MEMORY_ENV_FILE'] ?? process.env['MEMORY_GEMINI_ENV_FILE']
  const candidates = [
    ...(extra !== undefined && extra.trim().length > 0 ? [resolve(extra.trim())] : []),
    resolve(process.cwd(), '.env'),
    resolve(import.meta.dirname, '..', '..', '..', '..', '.env'),
    resolve(import.meta.dirname, '..', '..', '..', '..', '..', '..', '.env'),
  ]
  return [...new Set(candidates)].filter(p => existsSync(p))
}

/**
 * Start a live Ch. 20.1 HTTP REST API server backed by either zero-Docker embedded `node:sqlite`
 * (`storageMode: 'embedded'`) or real PostgreSQL 17 (`storageMode: 'postgres'`), paired with
 * real `@moonweaveai/orsus-experimental-memory-math` and {@link ModelGateway}.
 * Lazily registers the pinned `Qwen3-Embedding-0.6B` embedding space per tenant and indexes newly ingested
 * observations synchronously so interactive and benchmark clients can search immediately after ingest.
 * @param options - host, port, storage mode, profile, database connection, and authentication settings.
 * @returns running {@link LiveMemoryServerHandle}.
 */
export async function startLiveMemoryServer(
  options: LiveMemoryServerOptions = {},
): Promise<LiveMemoryServerHandle> {
  const host = options.host ?? process.env['MEMORY_API_HOST'] ?? '127.0.0.1'
  const port = options.port ?? Number(process.env['MEMORY_API_PORT'] ?? '8787')
  const storageMode: 'embedded' | 'postgres' =
    options.storageMode
    ?? (process.env['MEMORY_STORAGE_MODE'] === 'embedded' ? 'embedded' : 'postgres')
  const modelProfile: NamedProfileId = options.profile ?? 'api_deepseek_local_06b'
  const allowEvalHeaders = options.allowEvalHeaders ?? isLoopbackHost(host)
  const expectedToken = options.bearerToken ?? process.env['MEMORY_API_TOKEN']

  const envFilePaths = options.envFilePaths ?? defaultEnvPaths()
  const credentials = loadRuntimeCredentials({ envFilePaths })
  const gateway = new ModelGateway({
    profile: modelProfile,
    credentials,
    enableCaching: options.enableCaching ?? true,
  })

  let pgEngine: PgMemoryEngine | null = null
  let pgAdapter: PgStorageAdapter | null = null
  let embeddedStorage: EmbeddedMemoryStorage | null = null
  let storage: MemoryStoragePort

  if (storageMode === 'embedded') {
    const defaultDb = join(process.env['ORSUS_HOME'] ?? join(homedir(), '.orsus'), 'memory', 'agent-memory.sqlite')
    embeddedStorage = createEmbeddedMemoryStorage({
      dbPath: options.embeddedDbPath ?? process.env['MEMORY_EMBEDDED_DB_PATH'] ?? defaultDb,
    })
    storage = embeddedStorage
  } else {
    pgEngine = createPgMemoryEngine({
      host: options.pgHost ?? process.env['MEMORY_PG_HOST'] ?? '127.0.0.1',
      port: options.pgPort ?? Number(process.env['MEMORY_PG_PORT'] ?? '5439'),
      database: options.pgDatabase ?? process.env['POSTGRES_DB'] ?? 'agent_memory',
      appUser: process.env['MEMORY_PG_APP_USER'] ?? 'memory_app',
      appPassword: process.env['MEMORY_PG_APP_PASSWORD'] ?? 'memory_app_dev',
      migratorUser: process.env['MEMORY_PG_MIGRATOR_USER'] ?? 'memory_migrator',
      migratorPassword: process.env['MEMORY_PG_MIGRATOR_PASSWORD'] ?? 'memory_migrator_dev',
      maxPoolSize: 12,
      statementTimeoutMs: 20_000,
    })
    await pgEngine.migrate()
    pgAdapter = new PgStorageAdapter(pgEngine)
    storage = pgAdapter
  }

  const models = createModelGatewayAdapter({ gateway })
  const math = createMemoryMathAdapter()
  const pipeline = new MemoryPipeline({
    storage,
    models,
    math,
    config: options.configOverrides,
  })

  const embeddingSpaceId = pipeline.config.runtime.embedding_space_id
  const registeredTenants = new Set<string>()
  const inflightRegistrations = new Map<string, Promise<void>>()
  const qwenEmbedRevision =
    PINNED_LOCAL_MODEL_REVISIONS['Qwen/Qwen3-Embedding-0.6B']
    ?? '97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3'

  const ensureTenantEmbeddingSpace = async (
    tenantId: string,
    scopes: readonly QualifiedNamespace[],
  ): Promise<void> => {
    if (registeredTenants.has(tenantId)) return
    const existing = inflightRegistrations.get(tenantId)
    if (existing !== undefined) {
      await existing
      return
    }
    const work = (async () => {
      if (pgEngine !== null) {
        await pgEngine.search.registerEmbeddingSpace(
          { tenantId, scopeSet: scopes.length > 0 ? scopes : ['project:default'] },
          {
            embeddingSpaceId,
            modelId: 'Qwen/Qwen3-Embedding-0.6B',
            modelRevision: qwenEmbedRevision,
            tokenizerRevision: qwenEmbedRevision,
            dimensions: pipeline.config.runtime.embedding_dim,
            storageType: pipeline.config.runtime.embedding_dim === 1024 ? 'vector_1024' : 'vector_generic',
            pooling: 'last_valid_token',
            normalize: true,
            queryTemplateVersion: 'memory-query-v1',
            documentTemplateVersion: 'none',
            maxInputTokens: 8192,
            outputDtype: 'float16',
            distanceMetric: 'cosine',
            status: 'active',
          },
        )
      } else if (embeddedStorage !== null) {
        await embeddedStorage.registerEmbeddingSpace({
          tenant_id: tenantId,
          embedding_space_id: embeddingSpaceId,
          model_id: 'Qwen/Qwen3-Embedding-0.6B',
          model_revision: qwenEmbedRevision,
          tokenizer_revision: qwenEmbedRevision,
          dimensions: pipeline.config.runtime.embedding_dim,
          pooling: 'last_valid_token',
          normalize: true,
          query_template_version: 'memory-query-v1',
          document_template_version: 'none',
          status: 'active',
          created_at: new Date().toISOString(),
        })
      }
      registeredTenants.add(tenantId)
    })()
    inflightRegistrations.set(tenantId, work)
    try {
      await work
    } finally {
      inflightRegistrations.delete(tenantId)
    }
  }

  const defaultAuthenticate: HttpPrincipalAuthenticator = async (
    req: IncomingMessage,
  ): Promise<PrincipalContext | null> => {
    const authHeader = req.headers['authorization']
    const tenantHeader = req.headers['x-tenant-id']
    const scopesHeader = req.headers['x-principal-scopes']
    const parsedScopes = parseQualifiedScopes(scopesHeader)

    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim()
      if (token.length === 0) return null
      if (expectedToken !== undefined && expectedToken.length > 0 && !constantTimeEquals(token, expectedToken)) {
        return null
      }
      const tenantId = typeof tenantHeader === 'string' && tenantHeader.trim().length > 0
        ? tenantHeader.trim()
        : 'default'
      const scopes: readonly QualifiedNamespace[] = parsedScopes.length > 0
        ? parsedScopes
        : ['project:default', 'user:default', 'session:default']
      await ensureTenantEmbeddingSpace(tenantId, scopes)
      return {
        tenant_id: tenantId,
        principal_id: expectedToken !== undefined ? 'authenticated-api-client' : token,
        actor_type: 'user',
        allowed_namespaces: scopes,
        writable_namespaces: scopes,
        deletable_namespaces: scopes,
        acl_version: 1,
      }
    }

    if (allowEvalHeaders && typeof tenantHeader === 'string' && tenantHeader.trim().length > 0) {
      const tenantId = tenantHeader.trim()
      const scopes: readonly QualifiedNamespace[] = parsedScopes.length > 0
        ? parsedScopes
        : ['project:default']
      await ensureTenantEmbeddingSpace(tenantId, scopes)
      return {
        tenant_id: tenantId,
        principal_id: 'loopback-eval-client',
        actor_type: 'service',
        allowed_namespaces: scopes,
        writable_namespaces: scopes,
        deletable_namespaces: scopes,
        acl_version: 1,
      }
    }

    return null
  }

  const customAuth = options.authenticate
  const authenticate: HttpPrincipalAuthenticator = customAuth === undefined
    ? defaultAuthenticate
    : async (req) => {
      const principal = await customAuth(req)
      if (principal !== null) {
        await ensureTenantEmbeddingSpace(principal.tenant_id, principal.allowed_namespaces)
      }
      return principal
    }

  const httpServer = createMemoryHttpServer({
    pipeline,
    authenticate,
    onObservationIngested: async (principal, observationId) => {
      if (pgAdapter === null) return
      const [obs] = await storage.getObservationsByIds(principal.tenant_id, [observationId])
      if (obs === undefined || obs.content === null || obs.content.trim().length === 0) return
      let vector: readonly number[] | null = null
      try {
        const embedded = await models.embed({
          texts: [obs.content],
          role: 'document',
          embedding_space_id: embeddingSpaceId,
        })
        vector = embedded.vectors[0] ?? null
      } catch (_embedError: unknown) {
        // Section 9.9.3: if embedding worker is unavailable, preserve durable observation and BM25 index.
        vector = null
      }
      await pgAdapter.indexObservationForSearch(obs, embeddingSpaceId, vector)
    },
  })

  const closeStorage = async (): Promise<void> => {
    if (pgEngine !== null) await pgEngine.close()
    if (embeddedStorage !== null) embeddedStorage.close()
  }

  try {
    const info = await httpServer.listen(port, host)
    return {
      url: info.url,
      host: info.host,
      port: info.port,
      storageMode,
      pipeline,
      storage,
      engine: pgEngine,
      embeddedStorage,
      gateway,
      httpServer,
      close: async () => {
        await httpServer.close()
        await closeStorage()
      },
    }
  } catch (err: unknown) {
    await closeStorage()
    throw err
  }
}
