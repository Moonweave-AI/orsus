/** Keyed toolview for memory_recall, memory_remember, memory_request_forget, and memory_consolidate. */

import type { Context } from '@moonweaveai/cordis'
import { IconEditOutlineRegular, IconSearchOutlineRegular, IconSparkleRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type { ToolCallViewProps } from '../../contract/slots.ts'
import { CONVERSATION_NS as NS } from '../../locale.ts'
import { MEMORY_TOOL_NS, memoryToolEn, memoryToolZh, type MemoryToolKey } from '../../locales.ts'
import { MemoryChip } from '../components/MemoryChip.tsx'
import { RecalledMemoryTail } from '../components/RecalledMemoryTail.tsx'
import { ToolRow } from '../components/ToolRow.tsx'
import {
  MEMORY_NAVIGATE_EVENT, MEMORY_PANEL_ID, memoryChipModel, type MemoryChipNavigationTarget,
} from '../models/memory-chip-model.ts'
import { memoryForgetStatusKeys, memoryProcessCardModel, memoryRecallCounts, type MemoryProcessCardModel } from '../models/memory-process-model.ts'
import { toolRowModel, toolTiming } from '../models/tool-call-model.ts'

/** Memory translator and Memory Studio navigation shared by the tool row and the recall chip. */
export type MemoryRowInjected = {
  readonly tm: TranslateNS<'toolMemory'>
  readonly openMemory?: ((target: MemoryChipNavigationTarget) => void) | undefined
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
    const parts = memoryRecallCounts(card, tm)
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
    return tm(memoryForgetStatusKeys[card.status])
  }
  return [
    tm('metric.promoted', { count: card.promoted }),
    tm('metric.merged', { count: card.merged }),
  ].join(' · ')
}

function dispatchMemoryNavigateEvent(target: MemoryChipNavigationTarget): boolean {
  if (typeof globalThis.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return false
  return !globalThis.dispatchEvent(new CustomEvent(MEMORY_NAVIGATE_EVENT, { detail: target, cancelable: true }))
}

function trySelectMemoryPanel(ctx: Context): void {
  const layout: unknown = (ctx as { get(name: string): unknown }).get('layout')
  if (typeof layout !== 'object' || layout === null) return
  const selectPanel: unknown = Reflect.get(layout, 'selectPanel')
  if (typeof selectPanel !== 'function') return
  try {
    Reflect.apply(selectPanel, layout, [MEMORY_PANEL_ID])
  } catch (error) {
    // Compositions without Memory Studio mounted still receive the navigation event.
    void error
  }
}

interface OptionalMemoryNavigation {
  openFact?: (target: MemoryChipNavigationTarget) => void
}

function createMemoryNavigator(ctx: Context): (target: MemoryChipNavigationTarget) => void {
  return (target) => {
    const candidate = (ctx as { get(name: string): unknown }).get('memoryNavigation')
    const navigation: OptionalMemoryNavigation | undefined = typeof candidate === 'object' && candidate !== null
      ? candidate
      : undefined
    if (typeof navigation?.openFact === 'function') {
      navigation.openFact(target)
    } else if (!dispatchMemoryNavigateEvent(target)) {
      trySelectMemoryPanel(ctx)
    }
  }
}

/**
 * Conversation tool row rendering the live collapsible Memory Process Trace Card plus quiet inline Memory chips.
 * @param props - tool call block, disclosure hook, conversation translator, and memory trace translator.
 * @returns the collapsible tool row with embedded MemoryProcessCard and optional MemoryChip.
 */
export function MemoryRow({ toolName, block, inspect, useDisclosure, t, tm, openMemory }: MemoryRowProps) {
  const model = toolRowModel(toolName, block)
  const memoryCard = memoryProcessCardModel(toolName, block)
  const chip = memoryChipModel(toolName, block)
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
  const handleOpenMemory = openMemory ?? dispatchMemoryNavigateEvent
  return (
    <>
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
      {chip !== null && <MemoryChip model={chip} tm={tm} onOpen={handleOpenMemory} />}
    </>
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
    const openMemory = createMemoryNavigator(ctx)
    const injectTranslator = (): MemoryRowInjected => ({ tm: bindMemoryTranslator(ctx), openMemory })
    ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
      name: 'conversation.chat.turnTail', id: 'recalled-memory', order: -10, locale: NS, inject: injectTranslator,
    }, RecalledMemoryTail))
    ctx.slots.inject('tool.call.toolview', function* () {
      for (const key of MEMORY_TOOL_KEYS) {
        yield ctx.slots.register({ name: 'tool.call.toolview', key, locale: NS, inject: injectTranslator }, MemoryRow)
      }
    })
  },
}
