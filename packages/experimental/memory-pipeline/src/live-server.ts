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
  isQualifiedNamespace,
  type EmbeddedAngularSearchConfig,
  type EmbeddedMemoryStorage,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import {
  ModelGateway,
  loadRuntimeCredentials,
  type NamedProfileId,
} from '@moonweaveai/orsus-experimental-memory-models'
import {
  createPgMemoryEngine, resolveDenseSearchPolicy, type PgDenseSearchConfig, type PgMemoryEngine,
} from '@moonweaveai/orsus-experimental-memory-pg'
import { createMemoryMathAdapter } from './adapters/math-adapter.ts'
import { createModelGatewayAdapter } from './adapters/model-gateway.ts'
import { PgStorageAdapter } from './adapters/pg-storage.ts'
import {
  createMemoryHttpServer,
  type HttpPrincipalAuthenticator,
  type MemoryHttpServerHandle,
} from './api/server.ts'
import { resolvePipelineConfig } from './config.ts'
import { MemoryPipelineError } from './errors.ts'
import { MemoryPipeline } from './pipeline.ts'
import type { CompleteMemoryStoragePort } from './ports.ts'
import type { PrincipalContext, QualifiedNamespace } from './types.ts'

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
  /** Optional SQLite angular index search effort. */
  readonly angularSearch?: EmbeddedAngularSearchConfig | undefined
  /** Model & pipeline profile (default `api_gemini_balanced_local_light` or `api_deepseek_local_06b`). */
  readonly profile?: NamedProfileId | undefined
  /** Optional PostgreSQL host (default `MEMORY_PG_HOST` or `127.0.0.1`). */
  readonly pgHost?: string | undefined
  /** Optional PostgreSQL port (default `MEMORY_PG_PORT` or `5439`). */
  readonly pgPort?: number | undefined
  /** Optional PostgreSQL database name (default `POSTGRES_DB` or `agent_memory`). */
  readonly pgDatabase?: string | undefined
  /** Indexed PostgreSQL candidate search and reranking limits. */
  readonly postgresDenseSearch?: PgDenseSearchConfig | undefined
  /** Optional explicit `.env` search paths for credential loading. */
  readonly envFilePaths?: readonly string[] | undefined
  /** Optional pipeline configuration overrides merged through `resolvePipelineConfig`. */
  readonly configOverrides?: Readonly<Record<string, unknown>> | undefined
  /** Trusted in-process engine clock for isolated replay. HTTP requests cannot override the clock. */
  readonly now?: (() => Date) | undefined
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
  /** Trusted scoped service grants for startup replay and background projection. */
  readonly retainWorkerPrincipals?: readonly PrincipalContext[] | undefined
}

/** Running live server handle returned by {@link startLiveMemoryServer}. */
export interface LiveMemoryServerHandle {
  readonly url: string
  readonly host: string
  readonly port: number
  readonly storageMode: 'embedded' | 'postgres'
  readonly pipeline: MemoryPipeline
  readonly storage: CompleteMemoryStoragePort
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

function parseQualifiedScopes(raw: string | string[] | undefined): readonly QualifiedNamespace[] {
  if (raw === undefined) return []
  const text = Array.isArray(raw) ? raw.join(',') : raw
  const scopes: QualifiedNamespace[] = []
  for (const piece of text.split(',')) {
    const parsed = piece.trim()
    if (isQualifiedNamespace(parsed)) {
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
 * Registers the selected embedding space for authorized background tenants and indexes canonical source
 * spans asynchronously. Newly committed verbatim source text is immediately available to lexical search.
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
  const postgresDenseSearch = resolveDenseSearchPolicy(options.postgresDenseSearch)

  const envFilePaths = options.envFilePaths ?? defaultEnvPaths()
  const credentials = loadRuntimeCredentials({ envFilePaths })
  const gateway = new ModelGateway({
    profile: modelProfile,
    credentials,
    enableCaching: options.enableCaching ?? true,
  })

  const selectedSpace = gateway.profile.embeddingSpace
  const resolvedConfig = resolvePipelineConfig(options.configOverrides)
  const runtimeOverrides = options.configOverrides?.['runtime']
  if (typeof runtimeOverrides === 'object' && runtimeOverrides !== null
    && ((Object.hasOwn(runtimeOverrides, 'embedding_space_id') && resolvedConfig.runtime.embedding_space_id !== selectedSpace.spaceId)
      || (Object.hasOwn(runtimeOverrides, 'embedding_dim') && resolvedConfig.runtime.embedding_dim !== selectedSpace.dimensions))) {
    throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: 'Live pipeline embedding configuration must match the selected model profile.' })
  }
  const pipelineConfig = {
    ...resolvedConfig,
    runtime: { ...resolvedConfig.runtime, embedding_space_id: selectedSpace.spaceId, embedding_dim: selectedSpace.dimensions },
  }
  let pgEngine: PgMemoryEngine | null = null
  let embeddedStorage: EmbeddedMemoryStorage | null = null
  let storage: CompleteMemoryStoragePort

  if (storageMode === 'embedded') {
    const defaultDb = join(process.env['ORSUS_HOME'] ?? join(homedir(), '.orsus'), 'memory', 'agent-memory.sqlite')
    embeddedStorage = createEmbeddedMemoryStorage({
      dbPath: options.embeddedDbPath ?? process.env['MEMORY_EMBEDDED_DB_PATH'] ?? defaultDb,
      angularSearch: options.angularSearch,
      sourceSpanMaxCodePoints: pipelineConfig.retain.source_span_max_codepoints,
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
      denseSearch: postgresDenseSearch,
      sourceSpanMaxCodePoints: pipelineConfig.retain.source_span_max_codepoints,
    })
    await pgEngine.migrate()
    storage = new PgStorageAdapter(pgEngine)
  }

  const models = createModelGatewayAdapter({ gateway })
  const math = createMemoryMathAdapter()
  const pipeline = new MemoryPipeline({
    storage,
    models,
    math,
    config: pipelineConfig,
    ...(options.now === undefined ? {} : { now: options.now }),
  })

  const registeredTenants = new Set<string>()
  const inflightRegistrations = new Map<string, Promise<void>>()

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
            embeddingSpaceId: selectedSpace.spaceId,
            modelId: selectedSpace.modelId,
            modelRevision: selectedSpace.modelRevision,
            tokenizerRevision: selectedSpace.tokenizerRevision,
            dimensions: selectedSpace.dimensions,
            pooling: selectedSpace.pooling,
            normalize: selectedSpace.normalize,
            queryTemplateVersion: selectedSpace.queryTemplateVersion,
            documentTemplateVersion: selectedSpace.documentTemplateVersion,
            maxInputTokens: selectedSpace.maxInputTokens,
            outputDtype: selectedSpace.outputDtype,
            distanceMetric: 'cosine',
            status: 'active',
          },
        )
      } else if (embeddedStorage !== null) {
        await embeddedStorage.registerEmbeddingSpace({
          tenant_id: tenantId,
          embedding_space_id: selectedSpace.spaceId,
          model_id: selectedSpace.modelId,
          model_revision: selectedSpace.modelRevision,
          tokenizer_revision: selectedSpace.tokenizerRevision,
          dimensions: selectedSpace.dimensions,
          pooling: selectedSpace.pooling,
          normalize: selectedSpace.normalize,
          query_template_version: selectedSpace.queryTemplateVersion,
          document_template_version: selectedSpace.documentTemplateVersion,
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

  const defaultScopes: readonly QualifiedNamespace[] = ['project:default', 'user:default', 'session:default']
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
      const scopes: readonly QualifiedNamespace[] = parsedScopes.length > 0 ? parsedScopes : defaultScopes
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

  const retainWorkerPrincipals: readonly PrincipalContext[] = options.retainWorkerPrincipals ?? (customAuth === undefined ? [{
    tenant_id: 'default',
    principal_id: 'memory-projection-worker',
    actor_type: 'service',
    acl_version: 1,
    allowed_namespaces: defaultScopes,
    writable_namespaces: defaultScopes,
    deletable_namespaces: [],
  }] : [])
  const httpServer = createMemoryHttpServer({ pipeline, authenticate, retainWorkerPrincipals })

  const closeStorage = async (): Promise<void> => {
    if (pgEngine !== null) await pgEngine.close()
    if (embeddedStorage !== null) embeddedStorage.close()
  }

  try {
    for (const principal of retainWorkerPrincipals) {
      if (principal.actor_type !== 'service') continue
      const writableScopes = principal.allowed_namespaces.filter(namespace => principal.writable_namespaces.includes(namespace))
      if (writableScopes.length > 0) await ensureTenantEmbeddingSpace(principal.tenant_id, writableScopes)
    }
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
