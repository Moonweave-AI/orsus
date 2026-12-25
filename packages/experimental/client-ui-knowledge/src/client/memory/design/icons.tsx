/**
 * One Lucide icon per memory meaning.
 */

import {
  BookOpen, Bot, ChevronDown, ChevronRight, Clock, Code,
  CreditCard, Ellipsis, FileText, Folder, FolderKanban, GitCompare, Globe,
  History, Inbox, Layers, Link2, List,
  MessageSquare, Minus, Network, PanelLeftClose, PanelLeftOpen,
  PanelRight, Pause, Pencil, Pin, Play, Plus, Puzzle, Rocket,
  Scan, Search, Settings, ShieldCheck, SlidersHorizontal, Sparkles, SquareCheck,
  CircleCheck, Tag, Target, Trash2, User, Users, Workflow, X,
  Archive, ArrowRight, ArrowUpDown, CalendarDays, Check, Crosshair, Download,
  ExternalLink, GitMerge, ListFilter, PencilLine, RefreshCw, RotateCcw,
  type LucideIcon,
} from 'lucide-react'
import type { CSSProperties, ReactElement } from 'react'

/** Canonical icon names used across the Memory page and Map cards. */
export type MemoryIconName =
  | 'search' | 'layers' | 'pin' | 'inbox' | 'folder' | 'settings' | 'settings-2' | 'git-compare'
  | 'panel-left-close' | 'panel-left-open' | 'panel-right' | 'book-open' | 'sliders-horizontal' | 'clock' | 'workflow' | 'user'
  | 'users' | 'folder-kanban' | 'bot' | 'doc' | 'network' | 'list' | 'history' | 'link-2'
  | 'more-horizontal' | 'plus' | 'minus' | 'trash-2' | 'pencil' | 'chevron-right' | 'chevron-down' | 'x'
  | 'pause' | 'play' | 'sparkles' | 'sparkles-detailed' | 'expand' | 'shield-check' | 'globe' | 'code'
  | 'check-square' | 'message-square' | 'target' | 'rocket' | 'credit-card' | 'puzzle' | 'rotate-ccw' | 'crosshair'
  | 'archive' | 'refresh-cw' | 'pencil-line' | 'check' | 'download' | 'filter' | 'arrow-up-down' | 'git-merge'
  | 'calendar' | 'external-link' | 'arrow-right' | 'tag' | 'check-circle'

const ICONS: Record<MemoryIconName, LucideIcon> = {
  search: Search, layers: Layers, pin: Pin, inbox: Inbox, folder: Folder,
  settings: Settings, 'settings-2': Settings, 'git-compare': GitCompare, 'panel-left-close': PanelLeftClose, 'panel-left-open': PanelLeftOpen,
  'panel-right': PanelRight, 'book-open': BookOpen, 'sliders-horizontal': SlidersHorizontal, clock: Clock, workflow: Workflow,
  user: User, users: Users, 'folder-kanban': FolderKanban, bot: Bot, doc: FileText,
  network: Network, list: List, history: History, 'link-2': Link2, 'more-horizontal': Ellipsis,
  plus: Plus, minus: Minus, 'trash-2': Trash2, pencil: Pencil, 'chevron-right': ChevronRight, 'chevron-down': ChevronDown, x: X,
  pause: Pause, play: Play, sparkles: Sparkles, 'sparkles-detailed': Sparkles,
  expand: Scan, 'shield-check': ShieldCheck, globe: Globe, code: Code, 'check-square': SquareCheck,
  'message-square': MessageSquare, target: Target, rocket: Rocket, 'credit-card': CreditCard,
  puzzle: Puzzle, 'rotate-ccw': RotateCcw, crosshair: Crosshair, archive: Archive, 'refresh-cw': RefreshCw, 'pencil-line': PencilLine,
  check: Check, download: Download, filter: ListFilter, 'arrow-up-down': ArrowUpDown,
  'git-merge': GitMerge, calendar: CalendarDays, 'external-link': ExternalLink, 'arrow-right': ArrowRight, tag: Tag, 'check-circle': CircleCheck,
}

/** Props for {@link MemoryIcon}. */
export interface MemoryIconProps {
  readonly name: MemoryIconName
  readonly size?: number | undefined
  readonly className?: string | undefined
  readonly style?: CSSProperties | undefined
}

/**
 * Render the icon of one meaning.
 * @param props - icon name, size, and optional styling.
 * @returns inline SVG element.
 */
export function MemoryIcon({ name, size = 16, className, style }: MemoryIconProps): ReactElement {
  const Icon = ICONS[name]
  return <Icon data-icon="" size={size} aria-hidden="true" className={className} style={style} />
}

/**
 * Map a memory record kind or entity type to its canonical Lucide icon name.
 * @param kind - memory kind or entity type identifier.
 * @returns matching icon name.
 */
export function iconForObjectKind(kind: string): MemoryIconName {
  switch (kind.toLowerCase()) {
    case 'fact':
    case 'knowledge':
    case 'concept':
      return 'book-open'
    case 'preference':
      return 'sliders-horizontal'
    case 'episode':
      return 'clock'
    case 'procedure':
      return 'workflow'
    case 'person':
      return 'user'
    case 'team':
      return 'users'
    case 'project':
      return 'rocket'
    case 'agent':
      return 'bot'
    case 'technology':
    case 'system':
      return 'code'
    case 'vendor':
    case 'finance':
      return 'credit-card'
    case 'app':
      return 'puzzle'
    case 'document':
    case 'page':
      return 'doc'
    case 'task':
      return 'check-square'
    case 'goal':
      return 'target'
    case 'session':
    case 'comms':
      return 'message-square'
    case 'manual':
      return 'pencil'
    default:
      return 'book-open'
  }
}

/**
 * Map a structured object reference kind (`task`, `page`, `project`, `comms`, `goal`, `session`, `manual`)
 * to its canonical Lucide citation icon.
 * @param kind - object reference kind.
 * @returns matching citation icon name.
 */
export function iconForReferenceKind(kind: string): MemoryIconName {
  switch (kind.toLowerCase()) {
    case 'task':
      return 'check-square'
    case 'page':
    case 'document':
      return 'doc'
    case 'project':
      return 'rocket'
    case 'comms':
    case 'session':
      return 'message-square'
    case 'goal':
      return 'target'
    case 'agent':
      return 'bot'
    case 'person':
      return 'user'
    case 'manual':
      return 'pencil'
    default:
      return 'link-2'
  }
}

/**
 * Adapt a memory glyph to the icon component that IconButton renders.
 * @param name - glyph name.
 * @returns icon component drawing that glyph.
 */
export function memoryGlyph(name: MemoryIconName): (props: { size?: number }) => ReactElement {
  return ({ size }) => <MemoryIcon name={name} size={size ?? 16} />
}
