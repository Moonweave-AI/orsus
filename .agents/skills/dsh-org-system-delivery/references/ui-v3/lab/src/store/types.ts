/** Domain model for the v3 lab (prototype only). Mirrors the objects in research/inventory.md §3. */
import type { PlanBlock } from './domains/personalSeed.ts'
export type Id = string
/** Bilingual seed copy or plain user-typed text. */
export type Loc = { en: string; zh: string }
export type Text = string | Loc
export type Accent = 'indigo' | 'violet' | 'teal' | 'green' | 'amber' | 'rose'

export interface Base {
  id: Id
  createdAt: number
  updatedAt: number
  revision: number
  /** Soft delete: entity is in the trash until purged. */
  deletedAt?: number
  archivedAt?: number
}

export interface Account {
  id: Id
  name: string
  email: string
  handle: string
  hue: number
  plan: 'Free' | 'Pro' | 'Team'
  credit: number
  used: number
  limit: number
  resetsInDays: number
  provider: 'password' | 'google' | 'github' | 'apple' | 'api-key'
}

export interface Mount { id: Id; path: string; synced: boolean }
export interface Space extends Base {
  name: Text
  purpose: Text
  icon: string
  accent: Accent
  mounts: Mount[]
  ownerId: Id
  plan: string
}

export type MemberRole = 'owner' | 'admin' | 'member' | 'guest'
export interface Member extends Base {
  spaceId: Id
  name: Text
  email: string
  title: Text
  role: MemberRole
  hue: number
  lastSeenAt: number
  invitedAt?: number
}

export interface Block { id: Id; type: 'p' | 'h' | 'h2' | 'todo' | 'quote' | 'ul' | 'ol' | 'callout' | 'code' | 'table' | 'divider'; text: Text; done?: boolean; /** Table cells (first row is the header). */ rows?: string[][] }
export interface Comment { id: Id; authorId: Id; at: number; body: Text; resolved?: boolean }
export interface Page extends Base {
  spaceId: Id
  title: Text
  icon: string
  blocks: Block[]
  comments: Comment[]
  audience: 'private' | 'space' | 'link'
  parentId?: Id
}

export type Health = 'on-track' | 'at-risk' | 'off-track'
export interface Milestone { id: Id; title: Text; due: string; done: boolean }
export interface Project extends Base {
  spaceId: Id
  key: string
  name: Text
  goal: Text
  ownerId: Id
  memberIds: Id[]
  health: Health
  state: 'active' | 'done'
  milestones: Milestone[]
  folder?: string
  /** Per-member project role (C2 people autosave); owner is implied by `ownerId`. */
  roles?: Record<Id, 'editor' | 'viewer'>
}

export type TaskStatus = 'todo' | 'doing' | 'review' | 'done' | 'cancelled'
export type Priority = 'low' | 'medium' | 'high' | 'urgent'
export interface PlanItem { id: Id; title: Text; status: 'proposed' | 'accepted' | 'dropped' | 'done' }
export interface RunOutput { name: string; kind: 'doc' | 'diff' | 'data' | 'link'; size: string }
export interface Run {
  id: Id
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
  startedAt: number
  finishedAt?: number
  step: number
  steps: Text[]
  cost: number
  outputs: RunOutput[]
}
export interface Review {
  state: 'pending' | 'accepted' | 'changes'
  evidence: Text[]
  files: number
  additions: number
  deletions: number
  note?: Text
}
export interface Task extends Base {
  spaceId: Id
  key: string
  title: Text
  description: Text
  projectId: Id
  assigneeId?: Id | undefined
  creatorId: Id
  status: TaskStatus
  priority: Priority
  due?: string | undefined
  labels: Text[]
  plan: PlanItem[]
  run?: Run
  review?: Review | undefined
  comments: Comment[]
}

export interface ToolCall { id: Id; name: string; server?: string; arg: string; status: 'ok' | 'running' | 'failed'; ms: number; result?: string; diff?: { add: number; del: number } }
export interface Approval { id: Id; title: Text; reason: Text; risk: 'low' | 'risky'; effects: Text[]; status: 'pending' | 'approved' | 'denied'; scope?: 'once' | 'hour' | 'always' }
export interface Question { id: Id; title: Text; options: Text[]; answer?: number }
export interface ChatMessage { id: Id; role: 'user' | 'assistant'; text: Text; at: number; tools?: ToolCall[]; approval?: Approval; question?: Question }
export interface Session extends Base {
  title: Text
  workspaceId?: Id
  model: string
  preset: Text
  pinned: boolean
  status: 'idle' | 'running' | 'needs-you'
  forkOf?: Id
  messages: ChatMessage[]
}
export interface Workspace extends Base { name: string; path: string }

export interface Channel extends Base { spaceId: Id; name: Text; topic: Text; memberIds: Id[]; unread: number }
export interface ChannelMessage extends Base {
  channelId: Id
  authorId: Id
  body: Text
  at: number
  taskId?: Id
  /** Session id of the agent run that produced this reply. */
  runId?: Id
  card?: { kind: 'reassign' | 'freeze' | 'escalate'; toId?: Id; reason?: Text }
}

export type InboxKind = 'approval' | 'draft' | 'requisition' | 'proposal' | 'mention' | 'assignment' | 'reminder' | 'brief' | 'alert'
export interface InboxItem extends Base {
  spaceId: Id
  kind: InboxKind
  title: Text
  summary: Text
  fromId: Id
  state: 'open' | 'later' | 'approved' | 'rejected' | 'done'
  needsYou: boolean
  ref?: { type: string; id: Id }
  replies: Comment[]
  laterUntil?: number
}

export interface Circle extends Base { spaceId: Id; name: Text; purpose: Text; parentId?: Id; domains: Text[] }
export interface Role extends Base { spaceId: Id; circleId: Id; name: Text; purpose: Text; kind: 'standing' | 'temporary' }
export interface Assignment extends Base { roleId: Id; holderId: Id; holderKind: 'human' | 'agent'; since: number; endedAt?: number; autonomy: 'ask' | 'notify' | 'auto' }

export type ResidentState = 'requisition' | 'rejected' | 'assembly' | 'probation' | 'active' | 'improvement' | 'dormant' | 'offboarding' | 'archived'
export interface Duty { id: Id; title: Text; cadence: Text }
export interface AutonomyRule { capability: string; level: 'ask' | 'notify' | 'auto'; cap?: string }
export interface Fact { id: Id; text: Text; source: Text; at: number; corrected?: boolean }
export interface AgentCapabilities {
  model: string
  systemPrompt: Text
  skills: string[]
  mcpServers: string[]
  plugins: string[]
}
export interface Resident extends Base {
  spaceId: Id
  name: Text
  model: string
  roleId: Id
  circleId: Id
  state: ResidentState
  hue: number
  charter: { text: Text; version: number; status: 'approved' | 'draft' | 'pending' }
  systemPrompt?: Text | undefined
  skills?: string[] | undefined
  mcpServers?: string[] | undefined
  plugins?: string[] | undefined
  duties: Duty[]
  autonomy: AutonomyRule[]
  facts: Fact[]
  probation?: { day: number; total: number; decisionDueAt?: number; scorecard: { label: Text; value: number }[]; hiddenTests: { pass: number; total: number } }
  stats: { tasksDone: number; cost: number; uptime: number; accept: number }
  heartbeatAt: number
  budget: number
  paused: boolean
}
export interface Requisition extends Base {
  spaceId: Id
  roleName: Text
  circleId: Id
  purpose: Text
  kind: 'standing' | 'temporary'
  duties: Text[]
  budget: number
  autonomy: 'ask' | 'notify' | 'auto'
  model?: string | undefined
  systemPrompt?: Text | undefined
  skills?: string[] | undefined
  mcpServers?: string[] | undefined
  plugins?: string[] | undefined
  requesterId: Id
  state: 'pending' | 'approved' | 'rejected' | 'assembling' | 'cancelled'
  decisionNote?: Text
}
export interface Offboarding extends Base {
  residentId: Id
  reason: Text
  state: 'proposal' | 'executing' | 'failed' | 'done'
  steps: { id: Id; title: Text; done: boolean }[]
  handoffToId?: Id
}
export interface RehireProposal extends Base { residentId: Id; state: 'pending' | 'approved' | 'rejected'; note: Text }

export interface CheckIn { at: number; value: number; note?: Text }
export interface KeyResult { id: Id; title: Text; kind: 'manual' | 'metric'; start: number; target: number; current: number; unit: string; checkIns: CheckIn[] }
export interface Objective extends Base { spaceId: Id; title: Text; ownerId: Id; participantIds?: Id[] | undefined; start: string; end: string; krs: KeyResult[]; confidence: Health }

export interface Automation extends Base {
  spaceId: Id
  kind: 'schedule' | 'rule'
  name: Text
  when: Text
  what: Text
  whoId: Id
  needsApproval: boolean
  enabled: boolean
  nextRunAt?: number
  lastStatus?: 'ok' | 'failed' | 'needs-approval'
  /** Builder fields (F1/F2): trigger, schedule, condition, channel. */
  spec?: Record<string, string>
}
export interface AutomationRun extends Base { automationId: Id; at: number; status: 'ok' | 'failed' | 'skipped' | 'needs-approval'; ms: number; summary: Text }

export interface Story extends Base { spaceId: Id; title: Text; summary: Text; source: string; relevance: number; at: number; severity: 'info' | 'watch' | 'urgent'; saved: boolean; taskId?: Id }
/** Chart kinds a dashboard card can show; `data`, `labels`/`labelsZh` and optional `series` feed each kind (see `DashCharts.tsx`). */
export type DashChartKind = 'line' | 'area' | 'bar' | 'stacked' | 'donut' | 'barlist' | 'radial' | 'gauge' | 'funnel' | 'radar' | 'heatmap' | 'tracker'
export interface DashSeries { id: string; label: Text; data: number[] }
export interface DashCard { id: Id; kind: 'stat' | 'chart' | 'list'; title: Text; value: string; unit?: string; delta?: string; data: number[]; chart?: DashChartKind; labels?: string[]; labelsZh?: string[]; series?: DashSeries[]; caption?: Text }
export interface Dashboard extends Base { spaceId: Id; name: Text; summary: Text; cards: DashCard[]; shared: boolean }

export interface Plugin extends Base { name: string; desc: Text; kind: 'builtin' | 'market' | 'installed'; enabled: boolean; version: string; author: string; installing?: number }

export interface Settings {
  defaultPermission: 'read-only' | 'workspace-write' | 'auto-review' | 'full-access'
  fontSize: number
  notifications: boolean
  weekStartsOn: 0 | 1
  defaultModel: string
}

export interface Revision { id: Id; entityId: Id; entityType: string; rev: number; at: number; actorId: Id; summary: Text; changes: { field: string; from: unknown; to: unknown }[]; before: unknown }
export interface Activity { id: Id; at: number; actorId: Id; verb: string; entityType: string; entityId: Id; title: Text; summary?: Text; spaceId?: Id }

export interface Collections {
  spaces: Space[]; members: Member[]; pages: Page[]; projects: Project[]; tasks: Task[]
  sessions: Session[]; workspaces: Workspace[]; channels: Channel[]; messages: ChannelMessage[]
  inbox: InboxItem[]; circles: Circle[]; roles: Role[]; assignments: Assignment[]
  residents: Resident[]; requisitions: Requisition[]; offboardings: Offboarding[]; rehires: RehireProposal[]
  objectives: Objective[]; automations: Automation[]; automationRuns: AutomationRun[]
  stories: Story[]; dashboards: Dashboard[]; plugins: Plugin[]; blocks: PlanBlock[]
}
export type CollectionName = keyof Collections

export interface State {
  v: number
  account: Account | null
  currentSpaceId: Id | null
  meId: Id
  settings: Settings
  c: Collections
  revisions: Record<Id, Revision[]>
  activity: Activity[]
  seq: number
  org?: import('./domains/org.ts').OrgState
  sp?: import('./domains/space.ts').SpState
  mem?: import('./domains/memory.ts').MemState
}

export type ScreenState = 'normal' | 'loading' | 'empty' | 'error' | 'offline' | 'forbidden' | 'conflict'
export type ErrorKind = 'error' | 'offline' | 'forbidden' | 'conflict' | 'missing'

/** Typed failure thrown by simulated Remote methods. */
export class RemoteError extends Error {
  kind: ErrorKind
  theirs?: unknown
  constructor(kind: ErrorKind, message: string, theirs?: unknown) { super(message); this.name = 'RemoteError'; this.kind = kind; this.theirs = theirs }
}

/** Realm-safe check (the store may live in the parent window while screens run in the device iframe). */
export function isRemoteError(e: unknown): e is RemoteError {
  return typeof e === 'object' && e !== null && (e as { name?: string }).name === 'RemoteError'
}
