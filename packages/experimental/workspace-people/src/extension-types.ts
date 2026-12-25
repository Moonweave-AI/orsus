/**
 * Extension taxonomy and install input shared by the Host plugin kinds and the browser Customize page. Free of Host
 * services, so browser bundles can import it.
 * @module @moonweaveai/orsus-experimental-workspace-people/extension-types
 */

/** Canonical semantic domain categories shared across plugins, MCP servers, and skills. */
export const EXTENSION_DOMAIN_CATEGORIES = [
  'development',
  'research',
  'docs',
  'browser-desktop',
  'data-ops',
  'communication',
  'custom',
] as const

/** Domain categories including the `'all'` filter sentinel. */
export const EXTENSION_CATEGORIES = ['all', ...EXTENSION_DOMAIN_CATEGORIES] as const

/** Concrete semantic domain assigned to one plugin, MCP connector, or skill. */
export type ExtensionDomainCategory = (typeof EXTENSION_DOMAIN_CATEGORIES)[number]

/** Unified filter taxonomy across plugins, MCP servers, and skills. */
export type ExtensionCategory = (typeof EXTENSION_CATEGORIES)[number]

/** Semantic display category of a capability, bundle, connector, or skill. */
export type PluginCategory = ExtensionDomainCategory

/** Logical catalog grouping of a plugin or connector row. */
export type PluginGroup = 'bundle' | 'capability' | 'runtime' | 'connector'

/** Optional overrides supplied by the user in the unified "Add from Internet" dialog. */
export interface UniversalInstallInput {
  readonly source: string
  readonly name?: string | undefined
  readonly category?: ExtensionDomainCategory | undefined
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly cwd?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly auth?: 'oauth' | 'apikey' | 'local' | undefined
  readonly transport?: 'stdio' | 'streamable-http' | undefined
  readonly agents?: readonly string[] | undefined
  readonly grantAgents?: boolean | undefined
  /** Packages whose install scripts the member allows; read for a bundle. */
  readonly approvedBuilds?: string[] | undefined
}
