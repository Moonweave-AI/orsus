/**
 * OpenAI-compatible HTTP dense vector embedder configurable directly from `cordis.yml`.
 * Supports OpenAI, Azure/compatible gateways, and local Ollama (`/v1/embeddings`).
 * @module @moonweaveai/orsus-experimental-memory-sqlite/src/http-embedder
 */

import { MemorySqliteError } from './errors.ts'

/** Configuration for the built-in OpenAI-compatible HTTP dense vector embedder. */
export interface HttpEmbeddingConfig {
  /** Base URL of an OpenAI-compatible API (e.g. `https://api.openai.com/v1` or `http://127.0.0.1:11434/v1`). */
  readonly baseUrl: string
  /** Optional environment variable name carrying the bearer API key (defaults to `CANTILUNE_API_KEY`). */
  readonly apiKeyEnv?: string | undefined
  /** Request timeout in milliseconds (defaults to `12000`). */
  readonly timeoutMs?: number | undefined
}

/**
 * OpenAI-compatible HTTP dense vector embedder implementing `MemoryEmbedder`.
 */
export class HttpMemoryEmbedder {
  private readonly endpoint: string
  private readonly apiKeyEnv: string
  private readonly timeoutMs: number

  /**
   * @param config - base URL, optional API key env name, and timeout.
   */
  constructor(config: HttpEmbeddingConfig) {
    const trimmed = config.baseUrl.replace(/\/+$/u, '')
    this.endpoint = trimmed.endsWith('/embeddings') ? trimmed : `${trimmed}/embeddings`
    this.apiKeyEnv = config.apiKeyEnv?.trim() || 'CANTILUNE_API_KEY'
    this.timeoutMs = config.timeoutMs ?? 12_000
  }

  /**
   * Request dense embeddings for one or more texts from the configured `/embeddings` endpoint.
   * @param model - embedding model identifier (e.g. `text-embedding-3-small`, `nomic-embed-text`).
   * @param texts - input strings to embed.
   * @param signal - cancellation signal.
   * @returns dense float arrays aligned with `texts`.
   */
  async embed(model: string, texts: readonly string[], signal: AbortSignal): Promise<readonly (readonly number[])[]> {
    signal.throwIfAborted()
    if (texts.length === 0) return []
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort() }, this.timeoutMs)
    const combined = AbortSignal.any([signal, controller.signal])
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      const apiKey = process.env[this.apiKeyEnv]?.trim()
      if (apiKey !== undefined && apiKey.length > 0) {
        headers['authorization'] = `Bearer ${apiKey}`
      }
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model, input: texts }),
        signal: combined,
      })
      if (!response.ok) {
        throw new MemorySqliteError(
          `memory-sqlite: embedding endpoint returned HTTP ${response.status}`,
          'MEMORY_SQLITE_EMBEDDING_INVALID',
        )
      }
      const payload: unknown = await response.json()
      const rawData = typeof payload === 'object' && payload !== null && 'data' in payload
        ? (payload as { readonly data?: unknown }).data
        : undefined
      if (!Array.isArray(rawData) || rawData.length !== texts.length) {
        throw new MemorySqliteError(
          'memory-sqlite: embedding endpoint returned an unexpected number of vectors',
          'MEMORY_SQLITE_EMBEDDING_INVALID',
        )
      }
      const parsed: { readonly index: number; readonly embedding: readonly number[] }[] = rawData.map((entry, idx) => {
        if (typeof entry !== 'object' || entry === null) {
          throw new MemorySqliteError('memory-sqlite: malformed embedding entry in response', 'MEMORY_SQLITE_EMBEDDING_INVALID')
        }
        const rec = entry as { readonly index?: unknown; readonly embedding?: unknown }
        if (!Array.isArray(rec.embedding) || !rec.embedding.every(n => typeof n === 'number')) {
          throw new MemorySqliteError('memory-sqlite: missing embedding array in response', 'MEMORY_SQLITE_EMBEDDING_INVALID')
        }
        return {
          index: typeof rec.index === 'number' ? rec.index : idx,
          embedding: rec.embedding,
        }
      })
      parsed.sort((a, b) => a.index - b.index)
      return parsed.map(entry => entry.embedding)
    } finally {
      clearTimeout(timer)
    }
  }
}
