/** Wire types for the active Cantilune plugin package inventory. */

/** One active plugin package, with its version when available. */
export interface CantilunePluginPackageIdentity {
  readonly name: string
  readonly version?: string
}

/** Versioned full package inventory carried by each official Cantilune request. */
export interface CantilunePluginPackageInventoryExtension {
  readonly version: 1
  readonly packages: readonly CantilunePluginPackageIdentity[]
}

declare module '@moonweaveai/cantilune-cantilune-llm-api-extensions/types' {
  interface CantiluneLlmApiExtensionMap {
    dsh_plugin_packages: CantilunePluginPackageInventoryExtension
  }
}
