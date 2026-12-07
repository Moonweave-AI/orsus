/**
 * SearXNG JSON search response fields this provider reads.
 * @module @moonweaveai/cantilune-web-search-searxng/types
 */

/** One `results[]` entry. Absent optional fields are omitted rather than invented. */
export interface SearxngResult {
  /** Result URL. Entries without a non-empty string URL are dropped. */
  url?: string
  /** Page title. */
  title?: string | null
  /** Excerpt SearXNG already extracted. */
  content?: string | null
  /** Publication time as supplied by the upstream engine. */
  publishedDate?: string | null
  /** Upstream engine name attached to the indexed result. */
  engine?: string
}

/** One direct answer, when the instance returns any. */
export interface SearxngAnswer {
  /** Answer text. */
  answer?: string
}

/** JSON body of `GET /search?format=json`. */
export interface SearxngSearchResponse {
  /** Ranked results. */
  results?: readonly SearxngResult[]
  /** Optional direct answers. A string answer is accepted as well as `{ answer }`. */
  answers?: readonly (string | SearxngAnswer)[]
  /** Engine failure reports, if the instance includes them. */
  unresponsive_engines?: readonly unknown[]
}
