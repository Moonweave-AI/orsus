/** Address of the current client graph, shared by both halves of this package. */

/** Authenticated exact route answering `GET` with the composed client graph. */
export const GRAPH_ENDPOINT = '/api/plugins/graph'

/**
 * Document-relative form of {@link GRAPH_ENDPOINT} used by the browser half.
 * See .agents/notes/implemented/architecture/2026-09-14-web-document-relative-app-routes.md.
 */
export const GRAPH_ROUTE = GRAPH_ENDPOINT.slice(1)
