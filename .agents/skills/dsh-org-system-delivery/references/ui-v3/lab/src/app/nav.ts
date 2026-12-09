/** Sidebar navigation model: Workspace + Team Features + Plugins + Space / Files / Work Sessions. */
import type { ComponentType } from 'react'
import { IconCalendar, IconChart, IconChat, IconHome, IconInbox, IconKanban, IconMemory, IconOrg, IconPuzzle, IconSettings, IconTarget, IconZap, type IconProps } from '../ds/index.ts'
import { ROUTES } from './routes.ts'

export type BadgeKind = 'needs' | 'chat'
export interface NavItem { id: string; route: string; icon: ComponentType<IconProps>; labelKey: string; badge?: BadgeKind; shortcut?: string }
export interface NavGroup { id: string; labelKey: string; items: NavItem[] }

export const NAV_GROUPS: NavGroup[] = [
  { id: 'personal', labelKey: 'shell.group.personal', items: [
    { id: 'home', route: ROUTES.home, icon: IconHome, labelKey: 'shell.nav.home', shortcut: 'h' },
    { id: 'inbox', route: ROUTES.inbox, icon: IconInbox, labelKey: 'shell.nav.inbox', badge: 'needs', shortcut: 'i' },
    { id: 'chat', route: ROUTES.chat, icon: IconChat, labelKey: 'shell.nav.chat', badge: 'chat', shortcut: 'c' },
    { id: 'org', route: ROUTES.org, icon: IconOrg, labelKey: 'shell.nav.org', shortcut: 'o' },
    { id: 'memory', route: ROUTES.memory, icon: IconMemory, labelKey: 'shell.nav.memory', shortcut: 'm' },
  ] },
  { id: 'work', labelKey: 'shell.group.work', items: [
    { id: 'work', route: ROUTES.work, icon: IconKanban, labelKey: 'shell.nav.work', shortcut: 't' },
    { id: 'planner', route: ROUTES.planner, icon: IconCalendar, labelKey: 'shell.nav.planner', shortcut: 'p' },
    { id: 'goals', route: ROUTES.goals, icon: IconTarget, labelKey: 'shell.nav.goals', shortcut: 'g' },
    { id: 'automations', route: ROUTES.automations, icon: IconZap, labelKey: 'shell.nav.automations', shortcut: 'a' },
    { id: 'dashboards', route: ROUTES.dashboards, icon: IconChart, labelKey: 'shell.nav.dashboards', shortcut: 'd' },
  ] },
]
export const NAV_FOOTER: NavItem[] = [
  { id: 'plugins', route: ROUTES.plugins, icon: IconPuzzle, labelKey: 'shell.nav.plugins', shortcut: 'l' },
]
/** Settings opens from the account menu or ⌘,. */
export const SETTINGS_NAV: NavItem = { id: 'settings', route: ROUTES.settings, icon: IconSettings, labelKey: 'shell.nav.settings', shortcut: ',' }
export const ALL_NAV: NavItem[] = [...NAV_GROUPS.flatMap((g) => g.items), ...NAV_FOOTER, SETTINGS_NAV]
export const TAB_BAR = ['home', 'inbox', 'work', 'chat']

export function isActive(item: NavItem, path: string): boolean {
  if (item.id === 'org' && path.startsWith('/resident/')) return true
  return path === item.route || path.startsWith(item.route + '/')
}
