/** Lines for code servers that are connected through MCP only, each with the one step that lists them here. */
import type { ReactNode } from 'react'
import { Button } from '@moonweaveai/orsus-client-ui-primitives'
import { PRODUCT_NAMES, type CodeProduct, type McpAccount } from './mcp-accounts.ts'
import type { Translate } from './shared.tsx'
import css from './SourceIssues.module.css'

/**
 * Name each MCP connection the page cannot list.
 * @param props - the connections, the products that already have a source, the translator, and the way to add one.
 * @returns one line for each, or nothing when every product has a source.
 */
export function McpAccounts({ accounts, sourced, t, add }: {
  accounts: readonly McpAccount[]
  sourced: readonly string[]
  t: Translate
  add: (app: CodeProduct) => void
}): ReactNode {
  const missing = accounts.filter(account => !sourced.includes(account.product))
  if (missing.length === 0) return null
  return (
    <div className={css.panel}>
      {missing.map(account => (
        <div key={account.id} className={css.source} role="status">
          <p>{t('mcp.missing', { name: account.name, product: PRODUCT_NAMES[account.product] })}</p>
          <Button variant="secondary" size="xs" onClick={() => { add(account.product) }}>{t('mcp.add')}</Button>
        </div>
      ))}
    </div>
  )
}
