/**
 * Zero-dependency deterministic local semantic embedder using BM25-TF weighted morphological stems, semantic root
 * clusters, and character trigrams projected via signed CountSketch hashing onto a unit sphere.
 * @module @moonweaveai/orsus-experimental-memory-sqlite/src/local-embedder
 */

/** Canonical model identifier stored in `fact_vectors` for built-in local embeddings. */
export const LOCAL_SEMANTIC_MODEL = 'local-semantic-v1'

/** Default vector dimensionality for {@link LocalSemanticEmbedder}. */
export const LOCAL_SEMANTIC_DIMENSIONS = 384

/** Minimum cosine similarity for local hashed vectors to suppress random hash-collision noise. */
export const LOCAL_VECTOR_MIN_SIMILARITY = 0.22

const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

/** Lightweight semantic root clusters so common engineering and workspace synonyms share dense dimensions. */
const SEMANTIC_CLUSTERS: Readonly<Record<string, string>> = {
  // Deployment & releases
  deploy: 'cluster_deploy',
  release: 'cluster_deploy',
  rollout: 'cluster_deploy',
  ship: 'cluster_deploy',
  publish: 'cluster_deploy',
  staging: 'cluster_deploy',
  // Auth & security
  auth: 'cluster_auth',
  login: 'cluster_auth',
  oauth: 'cluster_auth',
  token: 'cluster_auth',
  credential: 'cluster_auth',
  secret: 'cluster_auth',
  permission: 'cluster_auth',
  security: 'cluster_auth',
  // Database & storage
  db: 'cluster_db',
  database: 'cluster_db',
  sqlite: 'cluster_db',
  postgres: 'cluster_db',
  mysql: 'cluster_db',
  schema: 'cluster_db',
  migration: 'cluster_db',
  storage: 'cluster_db',
  // Performance & latency
  perf: 'cluster_perf',
  performance: 'cluster_perf',
  latency: 'cluster_perf',
  speed: 'cluster_perf',
  benchmark: 'cluster_perf',
  cache: 'cluster_perf',
  // Bugs & incidents
  bug: 'cluster_issue',
  defect: 'cluster_issue',
  issue: 'cluster_issue',
  incident: 'cluster_issue',
  outage: 'cluster_issue',
  error: 'cluster_issue',
  failure: 'cluster_issue',
  // Configuration & settings
  config: 'cluster_config',
  setting: 'cluster_config',
  option: 'cluster_config',
  preference: 'cluster_config',
  // Infrastructure & containers
  k8s: 'cluster_infra',
  kubernetes: 'cluster_infra',
  docker: 'cluster_infra',
  container: 'cluster_infra',
  cluster: 'cluster_infra',
  server: 'cluster_infra',
  host: 'cluster_infra',
  // Testing & verification
  test: 'cluster_test',
  spec: 'cluster_test',
  verify: 'cluster_test',
  check: 'cluster_test',
  ci: 'cluster_test',
  // Documentation & specs
  doc: 'cluster_doc',
  guide: 'cluster_doc',
  readme: 'cluster_doc',
  manual: 'cluster_doc',
  // Memory & knowledge
  memory: 'cluster_memory',
  recall: 'cluster_memory',
  remember: 'cluster_memory',
  knowledge: 'cluster_memory',
  fact: 'cluster_memory',
  // UI & frontend
  ui: 'cluster_ui',
  frontend: 'cluster_ui',
  interface: 'cluster_ui',
  component: 'cluster_ui',
  layout: 'cluster_ui',
  theme: 'cluster_ui',
  // API & RPC
  api: 'cluster_api',
  endpoint: 'cluster_api',
  route: 'cluster_api',
  rpc: 'cluster_api',
  webhook: 'cluster_api',
  // Schedule & meetings
  schedule: 'cluster_schedule',
  calendar: 'cluster_schedule',
  meeting: 'cluster_schedule',
  sync: 'cluster_schedule',
  cron: 'cluster_schedule',
  // Finance & billing
  invoice: 'cluster_billing',
  billing: 'cluster_billing',
  payment: 'cluster_billing',
  payout: 'cluster_billing',
  expense: 'cluster_billing',
  budget: 'cluster_billing',
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'her', 'was', 'one', 'our', 'out',
  'has', 'his', 'how', 'its', 'may', 'now', 'she', 'that', 'this', 'with', 'from', 'they', 'been',
  'have', 'were', 'will', 'would', 'there', 'their', 'what', 'when', 'where', 'which', 'about',
  'into', 'than', 'then', 'them', 'these', 'those', 'very', 'just', 'also', 'only', 'over', 'such',
])

const SUFFIXES = [
  'ization', 'ation', 'ition', 'ment', 'ness', 'ance', 'ence', 'able', 'ible', 'ting', 'ing',
  'ied', 'ies', 'ed', 'er', 'es', 'ly', 'al', 's',
] as const

/** FNV-1a 32-bit hash with an optional seed salt for independent index and sign projections. */
function fnv1a(input: string, seed: number): number {
  let hash = (0x811c9dc5 ^ seed) >>> 0
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

/** Light morphological stemmer so inflected forms map to the same root token. */
function stemToken(token: string): string {
  if (token.length <= 4) return token
  for (const suffix of SUFFIXES) {
    if (token.endsWith(suffix) && token.length - suffix.length >= 3) {
      return token.slice(0, token.length - suffix.length)
    }
  }
  return token
}

/** Extract weighted features (stems, semantic clusters, and character trigrams) from text. */
function extractFeatures(text: string): Map<string, number> {
  const counts = new Map<string, number>()
  const add = (feature: string, weight: number): void => {
    counts.set(feature, (counts.get(feature) ?? 0) + weight)
  }
  const normalized = text.normalize('NFC').toLowerCase()
  const rawTokens = normalized.split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean)
  for (const token of rawTokens) {
    const chars = Array.from(token)
    if (CJK_RE.test(token)) {
      if (chars.length >= 3) {
        for (let i = 0; i + 3 <= chars.length; i += 1) {
          add(`cjk3:${chars.slice(i, i + 3).join('')}`, 1.0)
        }
        for (let i = 0; i + 2 <= chars.length; i += 1) {
          add(`cjk2:${chars.slice(i, i + 2).join('')}`, 0.5)
        }
      }
      continue
    }
    if (chars.length < 3 || STOPWORDS.has(token)) continue
    const stem = stemToken(token)
    add(`w:${stem}`, 2.0)
    const cluster = SEMANTIC_CLUSTERS[token] ?? SEMANTIC_CLUSTERS[stem]
    if (cluster !== undefined) add(`c:${cluster}`, 2.2)
    if (chars.length >= 5) {
      for (let i = 0; i + 4 <= chars.length; i += 1) {
        add(`g4:${chars.slice(i, i + 4).join('')}`, 0.12)
      }
    }
  }
  return counts
}

/**
 * Deterministic zero-dependency local semantic embedder used automatically when no external dense embedding model
 * is configured. Implements both synchronous {@link embedText} and the async {@link embed} protocol.
 */
export class LocalSemanticEmbedder {
  /** Model route label stored alongside vectors. */
  readonly model: string
  /** Number of dense dimensions emitted per vector. */
  readonly dimensions: number

  /**
   * @param dimensions - number of dense projection buckets; defaults to {@link LOCAL_SEMANTIC_DIMENSIONS}.
   * @param model - route identifier stored with vectors; defaults to {@link LOCAL_SEMANTIC_MODEL}.
   */
  constructor(dimensions: number = LOCAL_SEMANTIC_DIMENSIONS, model: string = LOCAL_SEMANTIC_MODEL) {
    this.dimensions = dimensions
    this.model = model
  }

  /**
   * Project one text onto a unit-length dense vector.
   * @param text - statement or query text.
   * @returns a unit Float32Array, or `undefined` when the text contains no usable tokens.
   */
  embedText(text: string): Float32Array | undefined {
    const features = extractFeatures(text)
    if (features.size === 0) return undefined
    const vector = new Float32Array(this.dimensions)
    for (const [feature, rawWeight] of features) {
      // Positive sublinear TF saturation keeps repeated tokens from dominating the projection.
      const weight = Math.log1p(rawWeight)
      const h1 = fnv1a(feature, 0x2f6e2b1)
      const h2 = fnv1a(feature, 0x9e3779b1)
      const bucket1 = h1 % this.dimensions
      const sign1 = (h2 & 1) === 0 ? 1 : -1
      vector[bucket1] = (vector[bucket1] ?? 0) + sign1 * weight
    }
    let sumSq = 0
    for (let i = 0; i < this.dimensions; i += 1) {
      const value = vector[i] ?? 0
      sumSq += value * value
    }
    if (sumSq === 0) return undefined
    const invNorm = 1 / Math.sqrt(sumSq)
    for (let i = 0; i < this.dimensions; i += 1) {
      vector[i] = (vector[i] ?? 0) * invNorm
    }
    return vector
  }

  /**
   * Async embedder interface compatible with `MemoryEmbedder`.
   * @param _model - requested model route name.
   * @param texts - texts to embed.
   * @param signal - cancellation signal.
   * @returns unit vectors for each text.
   */
  // oxlint-disable-next-line typescript/require-await -- conforms to async MemoryEmbedder contract
  async embed(_model: string, texts: readonly string[], signal: AbortSignal): Promise<readonly (readonly number[])[]> {
    signal.throwIfAborted()
    return texts.map((text) => {
      const vector = this.embedText(text)
      if (vector !== undefined) return Array.from(vector)
      const fallback = new Array<number>(this.dimensions).fill(0)
      fallback[0] = 1
      return fallback
    })
  }
}
