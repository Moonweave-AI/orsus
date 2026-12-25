/**
 * Browser-safe failure vocabulary of the configuration surfaces this package
 * serves. The redacted views themselves live with their seam in
 * `@moonweaveai/orsus-settings/types`, whose Cordis event declarations already
 * register that file for the Client compilation face.
 *
 * @module @moonweaveai/orsus-api-settings-controller/types
 */

import type { JsonValue } from '@moonweaveai/orsus-util-values'

declare module '@moonweaveai/orsus-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /**
     * Every seam refusal that is not a stale write: an unregistered or malformed
     * namespace, a read-only provider, schema validation, storage.
     */
    'settings/rejected': { readonly ns: string; readonly reason?: 'overridden' }
    /**
     * The stored revision moved after the caller read it. Its own outcome rather
     * than an invalid request: the caller must re-read and re-apply.
     */
    'settings/conflict': { readonly ns: string; readonly expected: number; readonly actual: number }
    /**
     * The provider refused a valid credential write, for example because the
     * stored document no longer parses. The details name only the reference,
     * never the value.
     */
    'credential/rejected': { readonly ref: string }
    /** The caller's preferences moved after it read them; re-read and re-apply. */
    'member-preferences/conflict': { readonly code: string }
    /** A preference value, theme name, or theme reference was refused. */
    'member-preferences/rejected': { readonly code: string }
    /** Only the owner session edits preferences. */
    'member-preferences/forbidden': Record<string, never>
    /** The MCP connection, sign-in, or profile edit for `server` was refused; `server` is empty for a draft test. */
    'mcp/rejected': { readonly server: string }
    /** Connectors and plugin configuration are managed from the owner session only. */
    'mcp/forbidden': Record<string, never>
    /** The profile entry `id` is not active, or has no editable configuration. */
    'plugin-config/not-found': { readonly id: string }
    /** The profile refused the configuration edit for `id`, for example a failed schema check or a higher layer. */
    'plugin-config/rejected': { readonly id: string }
    /** Plugin configuration is edited from the owner session only. */
    'plugin-config/forbidden': Record<string, never>
    /** A folder was not offered for trust, or the list of trusted folders could not be read or written. */
    'skill-folders/rejected': Record<string, never>
    /** Folders are trusted from the owner session only. */
    'skill-folders/forbidden': Record<string, never>
  }
}

/** Which project folders may load their skills. */
export interface SkillFoldersView {
  /** Real paths a person trusted, with the names of the project skills found in each; none when the folder is gone. */
  readonly trusted: readonly { readonly folder: string; readonly skills: readonly string[] }[]
  /** Workspace project folders whose skills are not loaded, with the names found in them. */
  readonly untrusted: readonly { readonly folder: string; readonly skills: readonly string[] }[]
}

/** Confirmation that the settings document was handed to the native editor. */
export interface SettingsDocumentOpenValue {
  readonly opened: true
}

/** Where one connector's connection stands, as `McpServerState` reports it. */
export interface McpConnectionView {
  readonly status: 'connecting' | 'connected' | 'reconnecting' | 'failed'
  readonly toolCount: number
  readonly failedAttempts: number
  readonly maxAttempts: number
  readonly lastError?: string
  readonly connectedAt?: number
  readonly protocolVersion?: string
}

/** One configured MCP server as the Connectors page lists it. */
export interface McpServerView {
  readonly name: string
  /** The server signs in with OAuth. */
  readonly oauth: boolean
  /** Absent when the server's provider supervises no connection. */
  readonly connection?: McpConnectionView
  /** Profile entry that configures the server, when the active profile composes one. */
  readonly entryId?: string
  /** The profile patch inserted the entry, so {@link McpServerView.entryId} can be removed from the page. */
  readonly removable: boolean
}

/** Outcome of one test connection with a draft configuration; a failed connection is a result. */
export type McpTestView =
  | {
    readonly ok: true
    readonly tools: readonly { readonly name: string; readonly description?: string | undefined }[]
    readonly protocolEra: string
    readonly protocolVersion?: string | undefined
    readonly durationMs: number
  }
  | { readonly ok: false; readonly error: string; readonly durationMs: number }

/** Whether tokens are held for one OAuth server and what they cover; never a token. */
export interface McpOAuthStatusView {
  readonly signedIn: boolean
  readonly scope?: string
  readonly expiresAt?: number
  readonly refreshable: boolean
}

/** Start of a sign-in: already authorized, or the authorization URL to open. */
export type McpOAuthBeginView =
  | { readonly status: 'authorized' }
  | { readonly status: 'redirect'; readonly authorizationUrl: string }

/** Outcome of a revoke: whether the authorization server revoked the tokens, with the reason when it did not. */
export interface McpOAuthRevokeView {
  readonly revoked: boolean
  readonly reason?: string
}

/** One active profile entry whose configuration a page can edit. */
export interface PluginConfigEntryView {
  /** Profile entry id. */
  readonly id: string
  /** Module the entry loads. */
  readonly name: string
  /** The plugin declares a configuration schema. */
  readonly hasSchema: boolean
}

/** What the schema-driven configuration page renders for one entry; secret fields are absent from every layer. */
export interface PluginConfigView {
  readonly id: string
  readonly name: string
  /** `Config` schema as JSON, absent for a plugin without one. */
  readonly schema?: JsonValue
  /** Config the layers beneath the profile give the entry. */
  readonly inherited: Record<string, JsonValue>
  /** Config the profile patch sets. */
  readonly override: Record<string, JsonValue>
  /** Config the entry runs with. */
  readonly effective: Record<string, JsonValue>
  /** Top-level keys whose effective value differs from the profile's layer: a home patch or overlay wins. */
  readonly overriddenByHigherLayer: readonly string[]
  /** `role('secret')` field paths; `set` tells whether a value is stored. Their values never cross. */
  readonly secrets: readonly { readonly path: readonly string[]; readonly set: boolean }[]
  /** The profile patch inserted this entry. */
  readonly profileOwned: boolean
}
