/**
 * Code servers that a member connected as MCP servers. Agents use such a connection in conversations, but the Code
 * review page reads pull requests with an access token, so the page names what is missing.
 */
import type { EntityBase } from '@moonweaveai/orsus-experimental-client-workspace-store/client'

/** Code server products the page can list once an access token is added. */
export type CodeProduct = 'github' | 'gitlab' | 'gitea' | 'forgejo'

/** One MCP connection to a code server. */
export interface McpAccount {
  readonly id: string
  /** The name the member sees under Plugins. */
  readonly name: string
  readonly product: CodeProduct
}

/** Product names as their owners write them. */
export const PRODUCT_NAMES: Readonly<Record<CodeProduct, string>> = {
  github: 'GitHub', gitlab: 'GitLab', gitea: 'Gitea', forgejo: 'Forgejo',
}

/**
 * Pick the connected MCP servers that lead to a code server.
 * @param plugins - cached `plugin` entities of the workspace.
 * @returns one account for each switched-on connector whose name or address names a product.
 */
export function mcpCodeAccounts(plugins: readonly EntityBase[]): readonly McpAccount[] {
  return plugins.flatMap((entity) => {
    const plugin = entity as EntityBase & {
      readonly kind?: unknown
      readonly installed?: unknown
      readonly on?: unknown
      readonly name?: unknown
      readonly url?: unknown
    }
    if (plugin.kind !== 'connector' || plugin.installed !== true || plugin.on !== true) return []
    const name = typeof plugin.name === 'string' && plugin.name !== '' ? plugin.name : String(plugin.id)
    const words = [name, plugin.url].filter(word => typeof word === 'string').join(' ').toLowerCase()
    const product = /\b(github|gitlab|gitea|forgejo)/u.exec(words)?.[1] as CodeProduct | undefined
    return product === undefined ? [] : [{ id: String(plugin.id), name, product }]
  })
}
