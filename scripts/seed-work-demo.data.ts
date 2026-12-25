/** Lab-like demo rows of the work area, as day offsets from the seed day. Titles are English lab copy. */

/** One project row of the demo. */
export interface DemoProject {
  id: string
  name: string
  lead: string | null
  members: readonly string[]
  health: 'on' | 'risk' | 'off'
  due: number
  hue: string
  goal?: string
  kr?: string
  description: string
}
/** One task row of the demo. */
export interface DemoTask {
  id: string
  title: string
  status: 'backlog' | 'todo' | 'progress' | 'review' | 'done' | 'canceled'
  prio: number
  assignee: string | null
  project: string
  due: number | null
  /** Start day offset; defaults to four days before `due`. */
  start?: number
  est?: number
  blocked?: boolean
  blockedBy?: readonly string[]
  relates?: readonly string[]
  recurring?: boolean
  desc?: string
  subs?: readonly { readonly title: string; readonly done: boolean }[]
}
/** One milestone row of the demo. */
export interface DemoMilestone { id: string; project: string; title: string; at: number }
/** One calendar block of the demo. */
export interface DemoBlock {
  id?: string
  title: string
  day: number
  from: number
  to: number
  who: string | null
  kind: 'focus' | 'run' | 'meeting'
  task?: string
  state?: 'planned' | 'running' | 'done' | 'canceled'
  repeat?: 'weekly' | 'weekdays'
}

/** Projects of the demo. */
export const DEMO_PROJECTS: readonly DemoProject[] = [
  { id: 'launch', name: 'v2.0 launch', lead: 'chika', members: ['chika', 'yuki', 'sam', 'atlas'], health: 'risk', due: 18, hue: 'var(--dsw-accent-text)', goal: 'Ship v2.0 by Dec 20', kr: 'KR 2 · 90% beta pass rate',
    description: 'Ship the new sign-in, the billing update and the release notes to every customer.' },
  { id: 'onboard', name: 'Customer onboarding', lead: 'yuki', members: ['yuki', 'scout'], health: 'on', due: 13, hue: 'var(--dsw-info-fg)', goal: 'Cut onboarding to 3 days', kr: 'KR 1 · 70% week-one activation',
    description: 'New customers reach their first result in three days instead of ten.' },
  { id: 'finance', name: 'Finance automation', lead: 'ledger', members: ['chika', 'ledger'], health: 'on', due: 9, hue: 'var(--dsw-success-fg)', goal: 'Close the books in 2 days', kr: 'KR 3 · reconciliation gap under 0.5%',
    description: 'The monthly books close by themselves; people only check the exceptions.' },
  { id: 'kb', name: 'Knowledge base', lead: 'sam', members: ['sam', 'scout'], health: 'off', due: 30, hue: 'var(--dsw-warn-fg)', goal: 'Reach 90% docs coverage', kr: 'KR 1 · every key flow has a runbook',
    description: 'Every important procedure has one current page that people and agents can follow.' },
]

/** Tasks of the demo. */
export const DEMO_TASKS: readonly DemoTask[] = [
  {
    id: 'CAN-142', title: 'Fix login timeout after idle', status: 'progress', prio: 1, assignee: 'atlas', project: 'launch', due: 2, start: -4,
    est: 3, relates: ['CAN-130'],
    desc: 'After 30 idle minutes the session token has expired but the UI still looks signed in; the next request bounces to the sign-in page and drops the draft. The refresh token should renew silently when the window becomes visible, and on failure the draft is saved before asking to sign in again.',
    subs: [
      { title: 'Reproduce and record the shortest steps', done: true },
      { title: 'Confirm token TTL and refresh window', done: true },
      { title: 'Renew silently when the window is visible', done: false },
      { title: 'Save the draft when renewal fails', done: false },
      { title: 'Add a regression test', done: false },
    ],
  },
  { id: 'CAN-139', title: 'Draft v2.0 release notes', status: 'progress', prio: 2, assignee: 'scout', project: 'launch', due: 3, start: -2, est: 2 },
  { id: 'CAN-145', title: 'Migrate billing webhooks to v3', status: 'todo', prio: 2, assignee: 'atlas', project: 'finance', due: 8, start: 3, est: 5, blockedBy: ['CAN-142'] },
  { id: 'CAN-137', title: 'Reconcile November invoices', status: 'review', prio: 3, assignee: 'ledger', project: 'finance', due: 1, start: -6, est: 2 },
  { id: 'CAN-150', title: 'Prepare the Acme onboarding checklist', status: 'todo', prio: 3, assignee: 'yuki', project: 'onboard', due: 8, start: 2, est: 2 },
  { id: 'CAN-151', title: 'Weekly customer digest', status: 'todo', prio: 4, assignee: 'scout', project: 'onboard', due: 4, start: 1, recurring: true },
  { id: 'CAN-133', title: 'Review permission prompt copy', status: 'done', prio: 4, assignee: 'sam', project: 'launch', due: -3, start: -9 },
  { id: 'CAN-128', title: 'Seed data for staging', status: 'done', prio: 3, assignee: 'atlas', project: 'launch', due: -5, start: -10 },
  { id: 'CAN-155', title: 'Choose an analytics vendor', status: 'backlog', prio: 0, assignee: 'chika', project: 'onboard', due: null },
  { id: 'CAN-156', title: 'Import Q3 vendor contracts', status: 'backlog', prio: 4, assignee: 'ledger', project: 'finance', due: null },
  { id: 'CAN-147', title: 'Design Inbox empty states', status: 'review', prio: 3, assignee: 'yuki', project: 'launch', due: 1, est: 2 },
  { id: 'CAN-148', title: 'Write the incident triage runbook', status: 'progress', prio: 3, assignee: 'sam', project: 'kb', due: 9, start: -3, est: 4 },
  { id: 'CAN-152', title: 'Tag knowledge base articles', status: 'todo', prio: 4, assignee: 'scout', project: 'kb', due: 14, start: 7 },
  { id: 'CAN-153', title: 'Retire the legacy export endpoint', status: 'todo', prio: 2, assignee: 'atlas', project: 'launch', due: 12, start: 6, blockedBy: ['CAN-139'] },
  { id: 'CAN-130', title: 'Security review of the agent sandbox', status: 'todo', prio: 1, assignee: 'sam', project: 'launch', due: 5, start: -1, blocked: true, relates: ['CAN-142'], est: 3 },
  { id: 'CAN-158', title: 'Plan the launch-week schedule', status: 'todo', prio: 2, assignee: 'chika', project: 'launch', due: 16, start: 8 },
  { id: 'CAN-160', title: 'Cluster beta feedback themes', status: 'progress', prio: 3, assignee: 'scout', project: 'onboard', due: 5, start: -3 },
  { id: 'CAN-161', title: 'Reprice the annual plan', status: 'canceled', prio: 4, assignee: 'chika', project: 'finance', due: null },
  { id: 'CAN-163', title: 'Backfill October expense categories', status: 'done', prio: 4, assignee: 'ledger', project: 'finance', due: -2 },
  { id: 'CAN-165', title: 'Smoke test the desktop installer', status: 'todo', prio: 2, assignee: 'atlas', project: 'launch', due: 9, start: 5, blockedBy: ['CAN-142'] },
  { id: 'CAN-166', title: 'Link sandbox events to their docs', status: 'todo', prio: 3, assignee: null, project: 'kb', due: null },
]

/** Milestones of the demo. The first three sit near `today` so they always appear in the current month grid. */
export const DEMO_MILESTONES: readonly DemoMilestone[] = [
  { id: 'm1', project: 'launch', title: 'Beta freeze', at: -1 },
  { id: 'm4', project: 'onboard', title: 'Acme go-live', at: 0 },
  { id: 'm5', project: 'kb', title: 'Runbook v1', at: 2 },
  { id: 'm3', project: 'finance', title: 'Books closed', at: 9 },
  { id: 'm2', project: 'launch', title: 'v2.0 launch', at: 18 },
]

/** Calendar blocks of the demo. */
export const DEMO_BLOCKS: readonly DemoBlock[] = [
  { id: 'b1', title: 'Focus: sandbox review', day: 0, from: 9, to: 11, who: 'chika', kind: 'focus', task: 'CAN-130' },
  { id: 'b2', title: 'Atlas run: login timeout', day: 0, from: 10.5, to: 12.25, who: 'atlas', kind: 'run', task: 'CAN-142', state: 'running' },
  { id: 'b3', title: 'Release review', day: 0, from: 14, to: 15, who: 'chika', kind: 'meeting', repeat: 'weekly' },
  { id: 'b4', title: 'Scout run: release notes', day: 1, from: 9, to: 10.5, who: 'scout', kind: 'run', task: 'CAN-139', state: 'planned' },
  { id: 'b6', title: 'Ledger run: invoices', day: 1, from: 15.5, to: 16.5, who: 'ledger', kind: 'run', task: 'CAN-137', state: 'planned' },
  { id: 'b7', title: 'Focus: launch schedule', day: 2, from: 10, to: 12, who: 'chika', kind: 'focus' },
  { id: 'b9', title: 'Atlas run: installer smoke', day: 5, from: 9, to: 11, who: 'atlas', kind: 'run', task: 'CAN-165', state: 'planned' },
  { id: 'b10', title: 'Beta freeze review', day: 7, from: 10, to: 11, who: 'chika', kind: 'meeting' },
  { id: 'b11', title: 'Focus: runbook draft', day: -1, from: 14, to: 16, who: 'chika', kind: 'focus', task: 'CAN-148' },
  { id: 'b13', title: 'Review the release notes draft', day: 2, from: 14, to: 15, who: 'chika', kind: 'focus', task: 'CAN-139' },
  { id: 'b12', title: 'Scout weekly run', day: 4, from: 9, to: 9.75, who: 'scout', kind: 'run', task: 'CAN-151', state: 'planned' },
]

/** Labels of the demo: id, name, and color token. */
export const DEMO_LABELS: readonly { id: string; name: string; color: string }[] = [
  { id: 'bug', name: 'Bug', color: 'var(--dsw-cat-rose)' },
  { id: 'feature', name: 'Feature', color: 'var(--dsw-cat-violet)' },
  { id: 'docs', name: 'Docs', color: 'var(--dsw-cat-sky)' },
  { id: 'ops', name: 'Ops', color: 'var(--dsw-cat-amber)' },
  { id: 'design', name: 'Design', color: 'var(--dsw-success-dot)' },
]

/** Labels per task id. */
export const DEMO_TASK_LABELS: Readonly<Record<string, readonly string[]>> = {
  'CAN-142': ['bug'], 'CAN-139': ['docs'], 'CAN-145': ['feature'], 'CAN-137': ['ops'], 'CAN-150': ['docs'], 'CAN-151': ['docs'], 'CAN-133': ['design'],
  'CAN-128': ['ops'], 'CAN-147': ['design'], 'CAN-148': ['docs', 'ops'], 'CAN-152': ['docs'], 'CAN-153': ['feature'], 'CAN-130': ['ops'],
  'CAN-158': ['docs'], 'CAN-160': ['feature'], 'CAN-163': ['ops'], 'CAN-165': ['bug'], 'CAN-166': ['docs'], 'CAN-156': ['ops'],
}
