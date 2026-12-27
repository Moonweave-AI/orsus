/** Example automations. Each one fills the editor; nothing is saved until the member does. */
import {
  Bell, Bug, CalendarDays, ChartColumn, Clock, Code, FileText, GitPullRequest, Hash, ListChecks, Megaphone,
  MessageSquare, Package, ShieldCheck, Tags, AtSign, CircleDot, type LucideIcon,
} from 'lucide-react'
import { REPLY_DRAFT_CHANNEL } from '@moonweaveai/orsus-experimental-automations/types'
import type { CustomizeKey, CustomizeT } from '../locales.ts'
import type { AutomationConnection } from './apps.ts'
import { blankAction, emptyForm, type RuleForm, type TriggerForm } from './model.ts'

/** Example categories in tab order. */
export const CATEGORIES = ['forYou', 'engineering', 'triage', 'reports', 'security', 'support'] as const

/** One example category. */
export type Category = typeof CATEGORIES[number]

/** One example card. */
export interface Template {
  readonly id: string
  readonly categories: readonly Category[]
  readonly icon: LucideIcon
  /** Category colour role of the mark. */
  readonly hue: 'teal' | 'indigo' | 'slate' | 'sky' | 'orange' | 'emerald' | 'violet' | 'rose'
  readonly fromIcon: LucideIcon
  readonly toIcon: LucideIcon
  readonly trigger: Partial<TriggerForm>
}

type Ex = 'bugs' | 'answers' | 'wrapup' | 'requests' | 'priority' | 'check' | 'review' | 'triage' | 'mention' | 'deps' | 'alerts'

const weekly = (day: number, time: string): Partial<TriggerForm> => ({ type: 'schedule', frequency: 'weekly', days: [day], time })

/** The examples, in the order the cards show. */
export const TEMPLATES: readonly (Template & { readonly id: Ex })[] = [
  { id: 'bugs', categories: ['forYou', 'engineering'], icon: Bug, hue: 'teal', fromIcon: CircleDot, toIcon: Code, trigger: { type: 'integration', trigger: 'issue.opened' } },
  { id: 'answers', categories: ['forYou', 'support'], icon: MessageSquare, hue: 'indigo', fromIcon: Hash, toIcon: MessageSquare, trigger: { type: 'chat', channel: REPLY_DRAFT_CHANNEL } },
  { id: 'wrapup', categories: ['forYou', 'reports'], icon: CalendarDays, hue: 'slate', fromIcon: CalendarDays, toIcon: Megaphone, trigger: weekly(5, '16:00') },
  { id: 'requests', categories: ['forYou', 'reports'], icon: FileText, hue: 'sky', fromIcon: CalendarDays, toIcon: FileText, trigger: weekly(1, '10:00') },
  { id: 'priority', categories: ['forYou', 'triage'], icon: ChartColumn, hue: 'orange', fromIcon: Clock, toIcon: ListChecks, trigger: { type: 'schedule', frequency: 'daily', days: [0, 1, 2, 3, 4, 5, 6], time: '09:00' } },
  { id: 'check', categories: ['forYou', 'reports'], icon: Package, hue: 'emerald', fromIcon: CalendarDays, toIcon: Bell, trigger: weekly(1, '09:00') },
  { id: 'review', categories: ['engineering'], icon: GitPullRequest, hue: 'violet', fromIcon: GitPullRequest, toIcon: Code, trigger: { type: 'integration', trigger: 'pull-request.opened' } },
  { id: 'triage', categories: ['triage', 'engineering'], icon: Tags, hue: 'orange', fromIcon: CircleDot, toIcon: ListChecks, trigger: { type: 'integration', trigger: 'issue.opened' } },
  { id: 'mention', categories: ['triage', 'support'], icon: AtSign, hue: 'indigo', fromIcon: AtSign, toIcon: MessageSquare, trigger: { type: 'record', event: 'mention' } },
  { id: 'deps', categories: ['security'], icon: ShieldCheck, hue: 'rose', fromIcon: CalendarDays, toIcon: Bell, trigger: weekly(2, '09:00') },
  { id: 'alerts', categories: ['security'], icon: ShieldCheck, hue: 'slate', fromIcon: Hash, toIcon: Bell, trigger: { type: 'chat' } },
]

/**
 * The copy key of one part of an example.
 * @param id - example.
 * @param part - title when empty.
 * @returns the key.
 */
export function exampleKey(id: Ex, part: '' | '.body' | '.from' | '.to' | '.ask' = ''): CustomizeKey {
  return `au.ex.${id}${part}`
}

/**
 * Fill the editor from an example. A change in a connected app takes the first connection that can report it; without
 * one the connection stays empty and the editor says what is missing.
 * @param template - example.
 * @param t - copy.
 * @param agent - agent preselected for the step; empty when there is none.
 * @param connections - connected accounts.
 * @returns the filled form.
 */
export function formOfTemplate(
  template: (typeof TEMPLATES)[number], t: CustomizeT, agent: string, connections: readonly AutomationConnection[],
): RuleForm {
  const base = emptyForm(agent)
  const trigger: TriggerForm = { ...base.trigger, ...template.trigger }
  const connection = trigger.type === 'integration'
    ? connections.find(candidate => candidate.triggers.some(change => change.id === trigger.trigger))?.id ?? ''
    : ''
  const ask = blankAction('ask-resident', agent)
  return {
    ...base,
    title: t(exampleKey(template.id)),
    trigger: { ...trigger, connection },
    actions: [{ ...ask, instruction: t(exampleKey(template.id, '.ask')) } as RuleForm['actions'][number]],
  }
}
