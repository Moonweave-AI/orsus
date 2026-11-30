/** Lab-like demo rows of the work area, as day offsets from the seed day. Titles are English lab copy. */

/** One project row of the demo. */
export interface DemoProject { id: string; name: string; lead: string | null; health: 'on' | 'risk' | 'off'; due: number; hue: string }
/** One task row of the demo. */
export interface DemoTask {
  id: string
  title: string
  status: 'backlog' | 'todo' | 'progress' | 'review' | 'done' | 'canceled'
  prio: number
  assignee: string | null
  project: string
  due: number | null
}
/** One milestone row of the demo. */
export interface DemoMilestone { id: string; project: string; title: string; at: number }
/** One calendar block of the demo. */
export interface DemoBlock {
  title: string
  day: number
  from: number
  to: number
  who: string | null
  kind: 'focus' | 'run' | 'meeting'
  repeat?: 'weekly' | 'weekdays'
}

/** Projects of the demo. */
export const DEMO_PROJECTS: readonly DemoProject[] = [
  { id: 'launch', name: 'v2.0 launch', lead: 'chika', health: 'risk', due: 18, hue: 'var(--dsx-cat-violet)' },
  { id: 'onboard', name: 'Customer onboarding', lead: 'yuki', health: 'on', due: 13, hue: 'var(--dsx-cat-sky)' },
  { id: 'finance', name: 'Finance automation', lead: 'ledger', health: 'on', due: 9, hue: 'var(--dsx-cat-emerald)' },
  { id: 'kb', name: 'Knowledge base', lead: 'sam', health: 'off', due: 30, hue: 'var(--dsx-cat-amber)' },
]

/** Tasks of the demo. */
export const DEMO_TASKS: readonly DemoTask[] = [
  { id: 'CAN-142', title: 'Fix login timeout after idle', status: 'progress', prio: 1, assignee: 'atlas', project: 'launch', due: 2 },
  { id: 'CAN-139', title: 'Draft v2.0 release notes', status: 'progress', prio: 2, assignee: 'scout', project: 'launch', due: 3 },
  { id: 'CAN-145', title: 'Migrate billing webhooks to v3', status: 'todo', prio: 2, assignee: 'atlas', project: 'finance', due: 8 },
  { id: 'CAN-137', title: 'Reconcile November invoices', status: 'review', prio: 3, assignee: 'ledger', project: 'finance', due: 1 },
  { id: 'CAN-150', title: 'Prepare the Acme onboarding checklist', status: 'todo', prio: 3, assignee: 'yuki', project: 'onboard', due: 8 },
  { id: 'CAN-151', title: 'Weekly customer digest', status: 'todo', prio: 4, assignee: 'scout', project: 'onboard', due: 4 },
  { id: 'CAN-133', title: 'Review permission prompt copy', status: 'done', prio: 4, assignee: 'sam', project: 'launch', due: -3 },
  { id: 'CAN-128', title: 'Seed data for staging', status: 'done', prio: 3, assignee: 'atlas', project: 'launch', due: -5 },
  { id: 'CAN-155', title: 'Choose an analytics vendor', status: 'backlog', prio: 0, assignee: 'chika', project: 'onboard', due: null },
  { id: 'CAN-156', title: 'Import Q3 vendor contracts', status: 'backlog', prio: 4, assignee: 'ledger', project: 'finance', due: null },
  { id: 'CAN-147', title: 'Design Inbox empty states', status: 'review', prio: 3, assignee: 'yuki', project: 'launch', due: 1 },
  { id: 'CAN-148', title: 'Write the incident triage runbook', status: 'progress', prio: 3, assignee: 'sam', project: 'kb', due: 9 },
  { id: 'CAN-152', title: 'Tag knowledge base articles', status: 'todo', prio: 4, assignee: 'scout', project: 'kb', due: 14 },
  { id: 'CAN-153', title: 'Retire the legacy export endpoint', status: 'todo', prio: 2, assignee: 'atlas', project: 'launch', due: 12 },
  { id: 'CAN-130', title: 'Security review of the agent sandbox', status: 'todo', prio: 1, assignee: 'sam', project: 'launch', due: 5 },
  { id: 'CAN-158', title: 'Plan the launch-week schedule', status: 'todo', prio: 2, assignee: 'chika', project: 'launch', due: 16 },
  { id: 'CAN-160', title: 'Cluster beta feedback themes', status: 'progress', prio: 3, assignee: 'scout', project: 'onboard', due: 5 },
  { id: 'CAN-161', title: 'Reprice the annual plan', status: 'canceled', prio: 4, assignee: 'chika', project: 'finance', due: null },
  { id: 'CAN-163', title: 'Backfill October expense categories', status: 'done', prio: 4, assignee: 'ledger', project: 'finance', due: -2 },
  { id: 'CAN-165', title: 'Smoke test the desktop installer', status: 'todo', prio: 2, assignee: 'atlas', project: 'launch', due: 9 },
  { id: 'CAN-166', title: 'Link sandbox events to their docs', status: 'todo', prio: 3, assignee: null, project: 'kb', due: null },
]

/** Milestones of the demo. */
export const DEMO_MILESTONES: readonly DemoMilestone[] = [
  { id: 'm1', project: 'launch', title: 'Beta freeze', at: 7 },
  { id: 'm2', project: 'launch', title: 'v2.0 launch', at: 18 },
  { id: 'm3', project: 'finance', title: 'Books closed', at: 9 },
  { id: 'm4', project: 'onboard', title: 'Acme go-live', at: 13 },
  { id: 'm5', project: 'kb', title: 'Runbook v1', at: 14 },
]

/** Calendar blocks of the demo. */
export const DEMO_BLOCKS: readonly DemoBlock[] = [
  { title: 'Focus: sandbox review', day: 0, from: 9, to: 11, who: 'chika', kind: 'focus' },
  { title: 'Atlas run: login timeout', day: 0, from: 10.5, to: 12.25, who: 'atlas', kind: 'run' },
  { title: 'Release review', day: 0, from: 14, to: 15, who: 'chika', kind: 'meeting', repeat: 'weekly' },
  { title: 'Scout run: release notes', day: 1, from: 9, to: 10.5, who: 'scout', kind: 'run' },
  { title: 'Ledger run: invoices', day: 1, from: 15.5, to: 16.5, who: 'ledger', kind: 'run' },
  { title: 'Focus: launch schedule', day: 2, from: 10, to: 12, who: 'chika', kind: 'focus' },
  { title: 'Atlas run: installer smoke', day: 5, from: 9, to: 11, who: 'atlas', kind: 'run' },
  { title: 'Beta freeze review', day: 7, from: 10, to: 11, who: 'chika', kind: 'meeting' },
  { title: 'Focus: runbook draft', day: -1, from: 14, to: 16, who: 'chika', kind: 'focus' },
  { title: 'Review the release notes draft', day: 2, from: 14, to: 15, who: 'chika', kind: 'focus' },
  { title: 'Scout weekly run', day: 4, from: 9, to: 9.75, who: 'scout', kind: 'run' },
]

/** Labels of the demo: id, name, and color token. */
export const DEMO_LABELS: readonly { id: string; name: string; color: string }[] = [
  { id: 'bug', name: 'Bug', color: 'var(--dsx-cat-rose)' },
  { id: 'feature', name: 'Feature', color: 'var(--dsx-cat-violet)' },
  { id: 'docs', name: 'Docs', color: 'var(--dsx-cat-sky)' },
  { id: 'ops', name: 'Ops', color: 'var(--dsx-cat-amber)' },
]

/** Labels per task id. */
export const DEMO_TASK_LABELS: Readonly<Record<string, readonly string[]>> = {
  'CAN-142': ['bug'], 'CAN-139': ['docs'], 'CAN-145': ['feature'], 'CAN-137': ['ops'], 'CAN-150': ['docs'], 'CAN-151': ['docs'], 'CAN-148': ['docs', 'ops'],
  'CAN-152': ['docs'], 'CAN-153': ['feature'], 'CAN-130': ['ops'], 'CAN-158': ['docs'], 'CAN-160': ['feature'], 'CAN-165': ['bug'], 'CAN-166': ['docs'], 'CAN-156': ['ops'],
}
