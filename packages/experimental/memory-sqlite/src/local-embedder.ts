/**
 * Zero-dependency, dictionary-free lexical CountSketch vectorizer used as a local fallback when no external dense
 * embedding model is configured. Projects Unicode word tokens and character n-grams onto a unit sphere without
 * static synonym tables, stopword lists, or language-specific suffix dictionaries.
 * @module @moonweaveai/orsus-experimental-memory-sqlite/src/local-embedder
 */

/** Canonical model identifier stored in `fact_vectors` for built-in local lexical projections. */
export const LOCAL_SEMANTIC_MODEL = 'local-lexical-v2'

/** Default vector dimensionality for {@link LocalSemanticEmbedder}. */
export const LOCAL_SEMANTIC_DIMENSIONS = 384

/** Minimum cosine similarity for local hashed vectors to suppress random hash-collision noise. */
export const LOCAL_VECTOR_MIN_SIMILARITY = 0.22

const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const UPPER_SHORT_RE = /^[\p{Lu}\p{N}]{2}$/u

/** FNV-1a 32-bit hash with an optional seed salt for independent index and sign projections. */
function fnv1a(input: string, seed: number): number {
  let hash = (0x811c9dc5 ^ seed) >>> 0
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

/** Extract language-agnostic lexical word and subword character n-gram features from Unicode text. */
function extractFeatures(text: string): Map<string, number> {
  const counts = new Map<string, number>()
  const add = (feature: string, weight: number): void => {
    counts.set(feature, (counts.get(feature) ?? 0) + weight)
  }
  const normalized = text.normalize('NFC')
  const rawTokens = normalized.split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean)
  for (const rawToken of rawTokens) {
    const token = rawToken.toLowerCase()
    const chars = Array.from(token)
    if (CJK_RE.test(token)) {
      if (chars.length === 1) {
        add(`cjk1:${token}`, 0.5)
        continue
      }
      for (let i = 0; i + 2 <= chars.length; i += 1) {
        add(`cjk2:${chars.slice(i, i + 2).join('')}`, chars.length === 2 ? 1.5 : 0.9)
      }
      if (chars.length >= 3) {
        for (let i = 0; i + 3 <= chars.length; i += 1) {
          add(`cjk3:${chars.slice(i, i + 3).join('')}`, 1.3)
        }
      }
      continue
    }
    if (chars.length < 3 && !(chars.length === 2 && UPPER_SHORT_RE.test(rawToken))) continue
    add(`w:${token}`, chars.length === 2 ? 1.5 : 1.4)
    if (chars.length >= 4) {
      for (let i = 0; i + 3 <= chars.length; i += 1) {
        add(`g3:${chars.slice(i, i + 3).join('')}`, 0.7)
      }
    }
    if (chars.length >= 5) {
      for (let i = 0; i + 4 <= chars.length; i += 1) {
        add(`g4:${chars.slice(i, i + 4).join('')}`, 0.85)
      }
    }
  }
  return counts
}

/**
 * Deterministic, dictionary-free local lexical vectorizer used automatically when no external dense embedding model
 * is configured. Implements both synchronous {@link embedText} and the async {@link embed} protocol.
 */
export class LocalSemanticEmbedder {
  /** Model route label stored alongside vectors. */
  readonly model: string
  /** Number of dense dimensions emitted per vector. */
  readonly dimensions: number

  /**
   * @param dimensions - number of projection buckets; defaults to {@link LOCAL_SEMANTIC_DIMENSIONS}.
   * @param model - route identifier stored with vectors; defaults to {@link LOCAL_SEMANTIC_MODEL}.
   */
  constructor(dimensions: number = LOCAL_SEMANTIC_DIMENSIONS, model: string = LOCAL_SEMANTIC_MODEL) {
    this.dimensions = dimensions
    this.model = model
  }

  /**
   * Project one text onto a unit-length lexical vector.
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
