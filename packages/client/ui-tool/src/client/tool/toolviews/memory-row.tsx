/** Keyed toolview for memory_recall, memory_remember, memory_request_forget, and memory_consolidate. */

import type { Context } from '@moonweaveai/cordis'
import { IconEditOutlineRegular, IconSearchOutlineRegular, IconSparkleRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type { ToolCallViewProps } from '../../contract/slots.ts'
import { CONVERSATION_NS as NS } from '../../locale.ts'
import { MEMORY_TOOL_NS, memoryToolEn, memoryToolZh, type MemoryToolKey } from '../../locales.ts'
import { ToolRow } from '../components/ToolRow.tsx'
import { memoryProcessCardModel, type MemoryProcessCardModel } from '../models/memory-process-model.ts'
import { toolRowModel, toolTiming } from '../models/tool-call-model.ts'

type MemoryRowInjected = {
  readonly tm: TranslateNS<'toolMemory'>
}

type MemoryRowProps = ToolCallViewProps & PropsLocale<'conversation'> & InjectFace<MemoryRowInjected>

function fallbackTranslate(key: MemoryToolKey, params?: Record<string, string | number>): string {
  const template = memoryToolEn[key]
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/gu, (_match, name: string) => {
    const value = params[name]
    return value === undefined ? '' : String(value)
  })
}

function bindMemoryTranslator(ctx: Context): TranslateNS<'toolMemory'> {
  const locale = ctx.get('locale')
  if (locale !== undefined) return locale.bind(MEMORY_TOOL_NS)
  return fallbackTranslate as TranslateNS<'toolMemory'>
}

function memoryRowTitle(toolName: string, tm: TranslateNS<'toolMemory'>): string {
  switch (toolName) {
    case 'memory_recall': return tm('title.recall')
    case 'memory_remember': return tm('title.remember')
    case 'memory_request_forget': return tm('title.forget')
    case 'memory_consolidate': return tm('title.consolidate')
    default: return tm('title.recall')
  }
}

function memoryRowIcon(toolName: string) {
  if (toolName === 'memory_recall') return <IconSearchOutlineRegular size={14} />
  if (toolName === 'memory_consolidate') return <IconSparkleRegular size={14} />
  return <IconEditOutlineRegular size={14} />
}

function memoryRowSummarySuffix(
  card: MemoryProcessCardModel | null,
  tm: TranslateNS<'toolMemory'>,
): string | null {
  if (card === null) return null
  if (card.operation === 'recall') {
    const parts: string[] = [tm('metric.facts', { count: card.count })]
    if (card.pprHops > 0) parts.push(tm('metric.hops', { hops: card.pprHops }))
    if (card.tokenBudgetMax > 0) parts.push(tm('metric.tokens', { used: card.tokenBudgetUsed, max: card.tokenBudgetMax }))
    return parts.join(' · ')
  }
  if (card.operation === 'remember') {
    const first = card.writtenRecords[0]
    if (first === undefined) return null
    const parts: string[] = []
    if (first.scopeLayer !== undefined) {
      const layerKey = `layer.${first.scopeLayer}` as MemoryToolKey
      parts.push(tm(layerKey))
    }
    const kindKey = `kind.${first.kind}` as MemoryToolKey
    parts.push(tm(kindKey))
    return parts.join(' · ')
  }
  if (card.operation === 'forget') {
    const statusKey: MemoryToolKey = card.status === 'archived'
      ? 'status.archived'
      : card.status === 'already-pending'
        ? 'status.alreadyPending'
        : 'status.pending'
    return tm(statusKey)
  }
  return [
    tm('metric.promoted', { count: card.promoted }),
    tm('metric.merged', { count: card.merged }),
  ].join(' · ')
}

/**
 * Conversation tool row rendering the live collapsible Memory Process Trace Card.
 * @param props - tool call block, disclosure hook, conversation translator, and memory trace translator.
 * @returns the collapsible tool row with embedded MemoryProcessCard.
 */
export function MemoryRow({ toolName, block, inspect, useDisclosure, t, tm }: MemoryRowProps) {
  const model = toolRowModel(toolName, block)
  const memoryCard = memoryProcessCardModel(toolName, block)
  const suffix = memoryRowSummarySuffix(memoryCard, tm)
  const summary = model.summary !== ''
    ? model.summary
    : memoryCard?.operation === 'recall'
      ? memoryCard.query
      : memoryCard?.operation === 'remember'
        ? memoryCard.writtenRecords[0]?.statement ?? ''
        : memoryCard?.operation === 'forget'
          ? memoryCard.factId
          : memoryCard?.operation === 'consolidate'
            ? memoryCard.summary
            : ''
  return (
    <ToolRow
      useDisclosure={useDisclosure}
      t={t}
      variant={model.variant}
      toolName={toolName}
      icon={memoryRowIcon(toolName)}
      title={memoryRowTitle(toolName, tm)}
      summary={summary}
      summarySuffix={suffix}
      bodyRaw={model.bodyRaw}
      output={model.output}
      errorSummary={model.errorSummary}
      memoryTrace={memoryCard === null ? null : { model: memoryCard, tm }}
      state={model.state}
      timing={toolTiming(block)}
      inspect={inspect}
    />
  )
}

const MEMORY_TOOL_KEYS = [
  'memory_recall',
  'memory_remember',
  'memory_request_forget',
  'memory_consolidate',
] as const

/** Registers the Memory Process Trace card toolview for all four memory tools. */
export const memoryToolview = {
  name: 'memory-toolview',
  inject: ['slots'],
  apply(ctx: Context): void {
    ctx.inject(['locale'], (localeScope) => {
      localeScope.effect(
        () => localeScope.locale.register(MEMORY_TOOL_NS, { en: memoryToolEn, zh: memoryToolZh }),
        'ui-tool: memory process trace locale',
      )
    })
    const injectTranslator = (): MemoryRowInjected => ({ tm: bindMemoryTranslator(ctx) })
    ctx.slots.inject('tool.call.toolview', function* () {
      for (const key of MEMORY_TOOL_KEYS) {
        yield ctx.slots.register({ name: 'tool.call.toolview', key, locale: NS, inject: injectTranslator }, MemoryRow)
      }
    })
  },
}
