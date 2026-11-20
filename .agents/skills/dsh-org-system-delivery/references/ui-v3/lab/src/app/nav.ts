/** Sidebar navigation model (inventory §1.2 NAVIGATION_LAYOUT). */
import type { ComponentType } from 'react'
import { IconBriefcase, IconCalendar, IconChart, IconChat, IconHome, IconInbox, IconKanban, IconOrg, IconPuzzle, IconRadar, IconSettings, IconTarget, IconUsers, IconZap, type IconProps } from '../ds/index.ts'
import { ROUTES } from './routes.ts'

export type BadgeKind = 'needs' | 'chat' | 'workforce'
export interface NavItem { id: string; route: string; icon: ComponentType<IconProps>; labelKey: string; badge?: BadgeKind; shortcut?: string }
export interface NavGroup { id: string; labelKey: string; items: NavItem[] }

export const NAV_GROUPS: NavGroup[] = [
  { id: 'personal', labelKey: 'shell.group.personal', items: [
    { id: 'home', route: ROUTES.home, icon: IconHome, labelKey: 'shell.nav.home', shortcut: 'h' },
    { id: 'inbox', route: ROUTES.inbox, icon: IconInbox, labelKey: 'shell.nav.inbox', badge: 'needs', shortcut: 'i' },
    { id: 'planner', route: ROUTES.planner, icon: IconCalendar, labelKey: 'shell.nav.planner', shortcut: 'p' },
    { id: 'chat', route: ROUTES.chat, icon: IconChat, labelKey: 'shell.nav.chat', badge: 'chat', shortcut: 'c' },
  ] },
  { id: 'organization', labelKey: 'shell.group.organization', items: [
    { id: 'org', route: ROUTES.org, icon: IconOrg, labelKey: 'shell.nav.org', shortcut: 'o' },
    { id: 'members', route: ROUTES.members, icon: IconUsers, labelKey: 'shell.nav.members', shortcut: 'm' },
    { id: 'workforce', route: ROUTES.workforce, icon: IconBriefcase, labelKey: 'shell.nav.workforce', badge: 'workforce', shortcut: 'w' },
  ] },
  { id: 'work', labelKey: 'shell.group.work', items: [
    { id: 'work', route: ROUTES.work, icon: IconKanban, labelKey: 'shell.nav.work', shortcut: 't' },
  ] },
  { id: 'automation', labelKey: 'shell.group.automation', items: [
    { id: 'goals', route: ROUTES.goals, icon: IconTarget, labelKey: 'shell.nav.goals', shortcut: 'g' },
    { id: 'automations', route: ROUTES.automations, icon: IconZap, labelKey: 'shell.nav.automations', shortcut: 'a' },
  ] },
  { id: 'insights', labelKey: 'shell.group.insights', items: [
    { id: 'signals', route: ROUTES.signals, icon: IconRadar, labelKey: 'shell.nav.signals', shortcut: 's' },
    { id: 'dashboards', route: ROUTES.dashboards, icon: IconChart, labelKey: 'shell.nav.dashboards', shortcut: 'd' },
  ] },
]
export const NAV_FOOTER: NavItem[] = [
  { id: 'plugins', route: ROUTES.plugins, icon: IconPuzzle, labelKey: 'shell.nav.plugins', shortcut: 'l' },
]
/** Settings is not a navigation item: it opens from the account menu or with ⌘, (palette and `g ,` still reach it). */
export const SETTINGS_NAV: NavItem = { id: 'settings', route: ROUTES.settings, icon: IconSettings, labelKey: 'shell.nav.settings', shortcut: ',' }
export const ALL_NAV: NavItem[] = [...NAV_GROUPS.flatMap((g) => g.items), ...NAV_FOOTER, SETTINGS_NAV]
/** Mobile bottom tab bar (≤760px): four destinations and a menu. */
export const TAB_BAR = ['home', 'inbox', 'work', 'chat']

export function isActive(item: NavItem, path: string): boolean { if (item.id === 'members' && path.startsWith('/resident/')) return true; return path === item.route || path.startsWith(item.route + '/') }
