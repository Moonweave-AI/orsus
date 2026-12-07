/** Wire types for the active Orsus plugin package inventory. */

/** One active plugin package, with its version when available. */
export interface OrsusPluginPackageIdentity {
  readonly name: string
  readonly version?: string
}

/** Versioned full package inventory carried by each official Orsus request. */
export interface OrsusPluginPackageInventoryExtension {
  readonly version: 1
  readonly packages: readonly OrsusPluginPackageIdentity[]
}

declare module '@moonweaveai/orsus-llm-api-extensions/types' {
  interface OrsusLlmApiExtensionMap {
    dsh_plugin_packages: OrsusPluginPackageInventoryExtension
  }
}
