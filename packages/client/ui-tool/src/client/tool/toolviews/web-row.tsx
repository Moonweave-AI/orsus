import type { Context } from '@moonweaveai/cordis'
import { IconBrowseOutlineRegular, IconGlobeOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/cantilune-client-ui-slots'
import type { ToolCallViewProps } from '../../contract/slots.ts'
import { webCardModel, webFetchHref } from '../models/web-card-model.ts'
import { toolRowModel, toolTiming } from '../models/tool-call-model.ts'
import { ToolRow } from '../components/ToolRow.tsx'
import { CONVERSATION_NS as NS } from '../../locale.ts'

type WebRowProps = ToolCallViewProps & PropsLocale<'conversation'>

const WEB_TITLE_KEYS = {
  web_search: 'tool.title.webSearch',
  web_fetch: 'tool.title.webFetch',
} as const

/**
 * Render a search or fetch call. A failed fetch keeps its address in plain text.
 * @param props - The recorded call and its disclosure, inspection, and locale controls.
 * @returns The web tool row.
 */
export function WebRow({ toolName, block, inspect, useDisclosure, t }: WebRowProps) {
  const model = toolRowModel(toolName, block)
  const web = webCardModel(block)
  const icon = toolName === 'web_fetch' ? <IconBrowseOutlineRegular size={14} /> : <IconGlobeOutlineRegular size={14} />
  const address = webFetchHref(block)
  const failedAddress = model.state === 'error' ? address : undefined
  return (
    <ToolRow
      useDisclosure={useDisclosure}
      t={t}
      variant={model.variant}
      toolName={toolName}
      icon={icon}
      title={t(toolName === 'web_search'
        ? WEB_TITLE_KEYS.web_search
        : toolName === 'web_fetch' ? WEB_TITLE_KEYS.web_fetch : model.titleKey)}
      summary={failedAddress ?? model.summary}
      output={model.output}
      errorSummary={failedAddress === undefined ? model.errorSummary : null}
      web={web}
      href={address}
      state={model.state}
      timing={toolTiming(block)}
      inspect={inspect}
    />
  )
}

/** Registers the web search and fetch conversation rows. */
export const webToolview = {
  name: 'web-toolview',
  inject: ['slots'],
  apply(ctx: Context): void {
    ctx.slots.inject('tool.call.toolview', function* () {
      yield ctx.slots.register({ name: 'tool.call.toolview', key: 'web_search', locale: NS }, WebRow)
      yield ctx.slots.register({ name: 'tool.call.toolview', key: 'web_fetch', locale: NS }, WebRow)
    })
  },
}
