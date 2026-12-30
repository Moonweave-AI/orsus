/** Keyed toolview for Computer Use (`cua`, `computer`, and built-in `browser_*`) step frames. */

import type { Context } from '@moonweaveai/cordis'
import { useCallback, useState } from 'react'
import {
  ActivityGlyph, activityOfMethod, IconFollowsystemOutlineRegular, IconGlobeOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {
  ComputerDockBackToLiveDetail, ComputerDockFocusFrameDetail, ToolCallViewProps,
} from '../../contract/slots.ts'
import { CONVERSATION_NS as NS } from '../../locale.ts'
import { CUA_TOOL_NS, cuaToolEn, cuaToolZh, type CuaToolKey } from '../../locales.ts'
import { ToolRow } from '../components/ToolRow.tsx'
import { cuaRefusalCode } from '../models/cua-refusal.ts'
import {
  classifyComputerSurface, COMPUTER_DOCK_BACK_TO_LIVE_EVENT, COMPUTER_DOCK_FOCUS_FRAME_EVENT,
  cuaStepFrameModel, extractCuaMethodFromBlock, localizedCuaActionLabel,
} from '../models/cua-step-frame-model.ts'
import { toolRowModel, toolTiming } from '../models/tool-call-model.ts'

type CuaRowInjected = {
  readonly tc: TranslateNS<'toolCua'>
  readonly hasLiveViewport?: boolean | undefined
  readonly onFocusStepFrame?: ((detail: ComputerDockFocusFrameDetail) => void) | undefined
  readonly onBackToLive?: ((detail: ComputerDockBackToLiveDetail) => void) | undefined
}

type CuaRowProps = ToolCallViewProps & PropsLocale<'conversation'> & InjectFace<CuaRowInjected>

function fallbackTranslate(key: CuaToolKey, params?: Record<string, string | number>): string {
  const template = cuaToolEn[key]
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/gu, (_match, name: string) => {
    const value = params[name]
    return value === undefined ? '' : String(value)
  })
}

/**
 * Bind a localized CUA translator from the client context, falling back to English copy when
 * the locale service is absent in isolated tests.
 * @param ctx - Optional client context.
 * @returns CUA namespace translator.
 */
export function bindCuaTranslator(ctx?: Context): TranslateNS<'toolCua'> {
  const locale = ctx?.get('locale')
  if (locale !== undefined) return locale.bind(CUA_TOOL_NS)
  return fallbackTranslate as TranslateNS<'toolCua'>
}

function dispatchWindowEvent(name: string, detail: unknown): void {
  if (typeof globalThis.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return
  globalThis.dispatchEvent(new CustomEvent(name, { detail }))
}

interface OptionalComputerDock {
  focusFrame?: (detail: ComputerDockFocusFrameDetail) => void
  backToLive?: (detail: ComputerDockBackToLiveDetail) => void
}

function readComputerDock(ctx: Context): OptionalComputerDock | undefined {
  const service = (ctx as { get(name: string): unknown }).get('computerDock')
  return typeof service === 'object' && service !== null ? service : undefined
}

function createDockHandlers(ctx: Context): {
  onFocusStepFrame: (detail: ComputerDockFocusFrameDetail) => void
  onBackToLive: (detail: ComputerDockBackToLiveDetail) => void
} {
  return {
    onFocusStepFrame: (detail) => {
      readComputerDock(ctx)?.focusFrame?.(detail)
      dispatchWindowEvent(COMPUTER_DOCK_FOCUS_FRAME_EVENT, detail)
    },
    onBackToLive: (detail) => {
      readComputerDock(ctx)?.backToLive?.(detail)
      dispatchWindowEvent(COMPUTER_DOCK_BACK_TO_LIVE_EVENT, detail)
    },
  }
}

const STEPS_FOLDED_KEY = 'orsus.computerSteps.folded'

function readStepsFolded(): boolean {
  try { return globalThis.localStorage.getItem(STEPS_FOLDED_KEY) !== '0' } catch (_error) {
    // Restricted storage keeps the default: steps folded.
    return true
  }
}

/** Disclosure of one computer step: folded by default until the reader expands a step, which later steps remember. */
function useStepDisclosure(): ReturnType<ToolCallViewProps['useDisclosure']> {
  const [expanded, setOpen] = useState(() => !readStepsFolded())
  const setExpanded = useCallback((open: boolean) => {
    setOpen(open)
    try { globalThis.localStorage.setItem(STEPS_FOLDED_KEY, open ? '0' : '1') } catch (_error) {
      // Restricted storage only loses the remembered choice.
    }
  }, [])
  return { expanded, setExpanded, toggle: () => { setExpanded(!expanded) } }
}

/**
 * Conversation tool row rendering a Computer Use or Browser step frame card derived purely from
 * raw Session events and persisted `CuaResultMeta`.
 * @param props - Tool call stage props, disclosure hook, translators, and dock navigation callbacks.
 * @returns Collapsible tool row with embedded {@link CuaStepFrameCard}.
 */
export function CuaStepRow({
  toolName, block, sessionId, loadImage, inspect, t, tc, hasLiveViewport = false, onFocusStepFrame, onBackToLive,
}: CuaRowProps) {
  const model = toolRowModel(toolName, block)
  const stepModel = cuaStepFrameModel(toolName, block)
  const surface = stepModel?.surface ?? classifyComputerSurface(toolName) ?? 'computer'
  const title = surface === 'browser' ? tc('title.browser') : tc('title.computer')
  const rawMethod = stepModel?.method ?? extractCuaMethodFromBlock(toolName, block)
  const actionLabel = rawMethod === undefined ? undefined : localizedCuaActionLabel(rawMethod, tc)
  // A running step moves like the screen bar does; a finished one keeps the surface's still icon.
  const icon = model.state === 'running'
    ? <ActivityGlyph kind={activityOfMethod(rawMethod ?? toolName)} />
    : surface === 'browser'
      ? <IconGlobeOutlineRegular size={14} />
      : <IconFollowsystemOutlineRegular size={14} />
  const summaryParts = stepModel === null
    ? [actionLabel]
    : [actionLabel, stepModel.targetApp, stepModel.targetLabel]
  const summary = summaryParts.filter((part): part is string => part !== undefined && part !== '').join(' · ')

  // The collapsed line says what to do next; the recorded error stays in the row's output.
  const refusal = cuaRefusalCode(model.errorSummary)
  const errorSummary = refusal === undefined ? model.errorSummary : tc(`step.refused.${refusal}`)

  return (
    <ToolRow
      useDisclosure={useStepDisclosure}
      t={t}
      variant={model.variant}
      toolName={toolName}
      icon={icon}
      title={title}
      summary={summary}
      bodyRaw={model.state === 'error' ? model.bodyRaw : null}
      output={model.state === 'error' ? model.output : null}
      errorSummary={errorSummary}
      cuaStep={stepModel === null ? null : {
        model: stepModel,
        tc,
        sessionId: String(sessionId),
        loadImage,
        showDockControls: hasLiveViewport,
        onFocusInSidePanel: onFocusStepFrame,
        onBackToLive,
      }}
      state={model.state}
      timing={toolTiming(block)}
      inspect={inspect}
    />
  )
}

const CUA_TOOL_KEYS = [
  'cua',
  'computer',
  'browser',
  'browser_navigate',
  'browser_click',
  'browser_type',
  'browser_snapshot',
  'browser_screenshot',
  'browser_scroll',
  'browser_press_key',
  'browser_wait',
  'browser_back',
  'browser_tabs',
] as const

/** Registers the Computer Use step-frame toolview for `cua` and built-in browser tools. */
export const cuaStepToolview = {
  name: 'cua-step-toolview',
  inject: ['slots'],
  apply(ctx: Context): void {
    ctx.inject(['locale'], (localeScope) => {
      localeScope.effect(
        () => localeScope.locale.register(CUA_TOOL_NS, { en: cuaToolEn, zh: cuaToolZh }),
        'ui-tool: computer use step frame locale',
      )
    })
    const { onFocusStepFrame, onBackToLive } = createDockHandlers(ctx)
    const injectDeps = (): CuaRowInjected => ({
      tc: bindCuaTranslator(ctx),
      hasLiveViewport: readComputerDock(ctx) !== undefined,
      onFocusStepFrame,
      onBackToLive,
    })
    ctx.slots.inject('tool.call.toolview', function* () {
      for (const key of CUA_TOOL_KEYS) {
        yield ctx.slots.register({ name: 'tool.call.toolview', key, locale: NS, inject: injectDeps }, CuaStepRow)
      }
    })
  },
}
