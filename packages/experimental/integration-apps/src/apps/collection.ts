/** A live collection uses the same validated read for account checks, the Apps page and agent calls. */

import type {
  AppContext, AppDefinition, AppPresentation, LocalText, OperationDefinition, ResultView,
} from '@moonweaveai/orsus-experimental-integrations'
import { defineApp, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { z } from 'zod'

type Collection = Pick<AppDefinition, 'name' | 'family' | 'summary' | 'cost' | 'auth' | 'server' | 'tested' | 'mark'> & {
  id: string
  accent: string
  example: LocalText
  list: {
    id: string
    title: LocalText
    description: string
    view: ResultView
    read: (context: AppContext) => Promise<readonly Record<string, string | number | boolean | null>[]>
  }
  extra?: readonly OperationDefinition[]
  results?: AppPresentation['results']
  scope?: AppPresentation['scope']
  events?: NonNullable<AppDefinition['events']>
}

/**
 * Use a read with no parameters as a live view. Only the first page up to the configured item limit is retained.
 * @param spec - Fixed routes, credentials, row projection and display metadata of the provider.
 * @returns An app registered by the connected-apps plugin.
 */
export function collectionApp(spec: Collection): AppDefinition {
  const { list, example, extra, results, scope, events, accent, ...app } = spec
  const read = operation({
    id: list.id, title: list.title, description: list.description, effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const rows = await list.read(context)
      return { data: rows.slice(0, context.maxItems), more: rows.length > context.maxItems }
    },
  })
  return defineApp({
    ...app,
    operations: [read, ...extra ?? []],
    ...events === undefined ? {} : { events },
    presentation: {
      accent,
      ...scope === undefined ? {} : { scope },
      views: [{
        id: 'overview', title: list.title, operation: list.id, input: {},
        empty: { en: 'No items visible to this connection', zh: '此连接下暂无可见内容' },
      }],
      results: { [list.id]: list.view, ...results },
    },
    examples: [
      { en: `Show me ${app.name} · ${list.title.en}`, zh: `查看 ${app.name} 的${list.title.zh}` },
      example,
    ],
    async check(context) {
      const rows = await list.read(context)
      return {
        account: new URL(context.connection.baseUrl).host,
        detail: { en: `${rows.length} items on this page`, zh: `本页有 ${rows.length} 条记录` },
      }
    },
  })
}
