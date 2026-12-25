/**
 * Agent-window surfaces for `@moonweaveai/orsus-experimental-client-ui-customize`: registers the right-sidebar
 * `"Automations"` and `"Customize"` tabs (with tab titles and guide entries) and the `automation_create` chat card.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/agent-window
 */
import { createElement, type ReactNode } from 'react'
import { Zap } from 'lucide-react'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import { IconPersonalizationOutlineRegular, kit, type IconProps } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { SidebarRightTabDefinition } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { ToolCallViewProps } from '@moonweaveai/orsus-client-ui-tool/client'
import { CustomizeController } from '../controller.ts'
import { en as customizeEn, NS as CUSTOMIZE_NS, zh as customizeZh } from '../locales.ts'
import { AutomationCreateCardView } from './AutomationCreateCard.tsx'
import { AutomationsGuideEntry, AutomationsTabTitle, AutomationsTabView } from './AutomationsTab.tsx'
import { CustomizeGuideEntry, CustomizeTabTitle, CustomizeTabView } from './CustomizeTab.tsx'
import { AGENT_WINDOW_NS, agentWindowEn, agentWindowZh } from './locales.ts'
import {
  createAgentWindowBridge,
  type AgentWindowDeps,
} from './services.ts'

export type { AgentWindowDeps } from './services.ts'

const AUTOMATIONS_TAB_ID = '@moonweaveai/orsus-experimental-client-ui-customize/agent-window/automations'
const CUSTOMIZE_TAB_ID = '@moonweaveai/orsus-experimental-client-ui-customize/agent-window/customize'
const AUTOMATIONS_TAB_KIND = 'automations'
const CUSTOMIZE_TAB_KIND = 'customize'
interface SidebarRightTabsLike {
  register(definition: SidebarRightTabDefinition): () => void
}

function readSidebarTabs(ctx: Context): SidebarRightTabsLike | undefined {
  const raw = kit.optionalService(ctx, 'sidebarRightTabs')
  if (typeof raw === 'object' && raw !== null && 'register' in raw && typeof raw.register === 'function') {
    return raw as SidebarRightTabsLike
  }
  return undefined
}

const CREATE_TOOL_KEY = 'automation_create'

function AutomationsGuideGlyph({ size = 16, className }: IconProps): ReactNode {
  return createElement(Zap, { size, className, 'aria-hidden': true })
}

type TabBodyProps = PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'agentWindow'>
type TabTitleProps = PropsRuntime<'sidebar.right.pane.tab.title'> & PropsLocale<'agentWindow'>
type GuideEntryProps = PropsRuntime<'sidebar.right.tab.guide.entry'> & PropsLocale<'agentWindow'>
type ToolCardProps = ToolCallViewProps & PropsLocale<'agentWindow'>

/**
 * Register the right-sidebar `"Automations"` and `"Customize"` tabs and the `automation_create` chat tool card.
 *
 * `ctx` requires:
 * - `ctx.slots` (`@moonweaveai/orsus-client-ui-renderer/client`)
 * - `ctx.locale` (`@moonweaveai/orsus-client-locale/client`)
 * - `ctx.workspaceStore` (`@moonweaveai/orsus-experimental-client-workspace-store/client`)
 *
 * `ctx` optionally consumes when present:
 * - `ctx.sidebarRightTabs` (`@moonweaveai/orsus-client-ui-sidebar-right/client`) for right-sidebar tab registration
 * - `ctx.sessions` and `ctx.conversation` for Session message-box drafts, agent names, and `/permission` commands
 * - `ctx.modelDirectories` (`@moonweaveai/orsus-client-ui-model-selection/client`) for Session model selection
 * - `remote.integrations` for per-Session and per-agent connected-app `selection` / `select`
 * - `remote.skills` for reading Session skills
 * - `ctx.layout`, `pluginNavigation`, and `uiPeopleOpenAgentProfile` for opening Automations, Plugins, and agent settings
 *
 * `deps` optionally shares the parent `apply(ctx)` singletons so nothing loads or polls twice:
 * - `controller`: existing {@link CustomizeController} over `ctx.workspaceStore`
 * - `integrations`: existing `connectApps(ctx)` handle
 * - `openAutomationsPanel`: callback selecting the standalone Automations panel
 * - `openCustomizeTab`: callback selecting `'apps' | 'skills' | 'plugins'` on the Customize panel
 *
 * @param ctx - browser plugin context.
 * @param deps - optional shared controller, connected-apps source, and panel navigation callbacks.
 */
export function registerAgentWindow(ctx: Context, deps?: AgentWindowDeps): void {
  ctx.effect(
    () => ctx.locale.register(AGENT_WINDOW_NS, { en: agentWindowEn, zh: agentWindowZh }),
    'client-ui-customize/agent-window: dictionaries',
  )
  const customizeT = ctx.locale.bind(CUSTOMIZE_NS)
  if (customizeT('locale.code') === 'locale.code') {
    ctx.effect(
      () => ctx.locale.register(CUSTOMIZE_NS, { en: customizeEn, zh: customizeZh }),
      'client-ui-customize/agent-window: fallback customize dictionaries',
    )
  }
  const t = ctx.locale.bind(AGENT_WINDOW_NS)

  const ownController = deps?.controller === undefined
  const controller = deps?.controller ?? new CustomizeController(ctx.workspaceStore)
  if (ownController) {
    ctx.effect(() => {
      controller.start()
      return () => undefined
    }, 'client-ui-customize/agent-window: start controller')
  }

  const bridge = createAgentWindowBridge({
    ctx,
    store: ctx.workspaceStore,
    controller,
    deps,
    t,
    customizeT,
  })

  const AutomationsBody = ({ sessionId, useTabInfo }: TabBodyProps): ReactNode =>
    createElement(AutomationsTabView, { sessionId, bridge, useTabInfo })
  const AutomationsTitle = ({ t: localT }: TabTitleProps): ReactNode =>
    createElement(AutomationsTabTitle, { label: localT('tab.automations') })
  const AutomationsGuide = (props: GuideEntryProps): ReactNode =>
    createElement(AutomationsGuideEntry, {
      entryId: props.entryId,
      kind: props.kind,
      title: props.title,
      ...(props.description === undefined ? {} : { description: props.description }),
      useTabInfo: props.useTabInfo,
    })

  const CustomizeBody = ({ sessionId, useTabInfo }: TabBodyProps): ReactNode =>
    createElement(CustomizeTabView, { sessionId, bridge, useTabInfo })
  const CustomizeTitle = ({ t: localT }: TabTitleProps): ReactNode =>
    createElement(CustomizeTabTitle, { label: localT('tab.customize') })
  const CustomizeGuide = (props: GuideEntryProps): ReactNode =>
    createElement(CustomizeGuideEntry, {
      entryId: props.entryId,
      kind: props.kind,
      title: props.title,
      ...(props.description === undefined ? {} : { description: props.description }),
      useTabInfo: props.useTabInfo,
    })

  const AutomationCreateToolCard = (props: ToolCardProps): ReactNode =>
    createElement(AutomationCreateCardView, { toolProps: props, bridge })

  ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
    name: 'tool.call.toolview',
    key: CREATE_TOOL_KEY,
    locale: AGENT_WINDOW_NS,
  }, AutomationCreateToolCard)), 'client-ui-customize/agent-window: automation_create card')

  let tabsRegistered = false
  const mountSidebarTabs = (scope: Context, tabs: SidebarRightTabsLike): void => {
    if (tabsRegistered) return
    tabsRegistered = true
    scope.effect(() => {
      const disposeAutoType = tabs.register({
        id: AUTOMATIONS_TAB_ID,
        kind: AUTOMATIONS_TAB_KIND,
        priority: 'builtin',
        title: () => t('tab.automations'),
        guide: [{
          id: 'automations',
          order: 34,
          title: () => t('tab.automations'),
          description: () => t('tab.automations.desc'),
          icon: AutomationsGuideGlyph,
        }],
      })
      const disposeCustomizeType = tabs.register({
        id: CUSTOMIZE_TAB_ID,
        kind: CUSTOMIZE_TAB_KIND,
        priority: 'builtin',
        title: () => t('tab.customize'),
        guide: [{
          id: 'customize',
          order: 35,
          title: () => t('tab.customize'),
          description: () => t('tab.customize.desc'),
          icon: IconPersonalizationOutlineRegular,
        }],
      })
      const disposeAutoBody = scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
        name: 'sidebar.right.pane.tab',
        key: AUTOMATIONS_TAB_ID,
        locale: AGENT_WINDOW_NS,
      }, AutomationsBody))
      const disposeAutoTitle = scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
        name: 'sidebar.right.pane.tab.title',
        key: AUTOMATIONS_TAB_ID,
        locale: AGENT_WINDOW_NS,
      }, AutomationsTitle))
      const disposeAutoGuide = scope.slots.inject('sidebar.right.tab.guide.entry', () => scope.slots.register({
        name: 'sidebar.right.tab.guide.entry',
        key: AUTOMATIONS_TAB_ID,
        locale: AGENT_WINDOW_NS,
      }, AutomationsGuide))
      const disposeCustomizeBody = scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
        name: 'sidebar.right.pane.tab',
        key: CUSTOMIZE_TAB_ID,
        locale: AGENT_WINDOW_NS,
      }, CustomizeBody))
      const disposeCustomizeTitle = scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
        name: 'sidebar.right.pane.tab.title',
        key: CUSTOMIZE_TAB_ID,
        locale: AGENT_WINDOW_NS,
      }, CustomizeTitle))
      const disposeCustomizeGuide = scope.slots.inject('sidebar.right.tab.guide.entry', () => scope.slots.register({
        name: 'sidebar.right.tab.guide.entry',
        key: CUSTOMIZE_TAB_ID,
        locale: AGENT_WINDOW_NS,
      }, CustomizeGuide))

      return () => {
        tabsRegistered = false
        disposeCustomizeGuide()
        disposeCustomizeTitle()
        disposeCustomizeBody()
        disposeAutoGuide()
        disposeAutoTitle()
        disposeAutoBody()
        disposeCustomizeType()
        disposeAutoType()
      }
    }, 'client-ui-customize/agent-window: sidebar tabs')
  }

  const immediateTabs = readSidebarTabs(ctx)
  if (immediateTabs !== undefined) {
    mountSidebarTabs(ctx, immediateTabs)
  } else {
    ctx.inject(['sidebarRightTabs'], (scope) => {
      const lateTabs = readSidebarTabs(scope)
      if (lateTabs !== undefined) mountSidebarTabs(scope, lateTabs)
    })
  }
}
