/** Lucide glyphs the task views pass to kit controls, wrapped once to the kit icon convention. */

import { Archive, Ban, CalendarDays, CalendarX, ChevronDown, ChevronUp, CircleDot, Columns3, Copy, ExternalLink, Flag, FolderKanban, GanttChartSquare, Link2, List, ListChecks, MoreHorizontal, PanelRight, Play, Plus, RefreshCw, Search, Tag, Trash2, UserRound, X, Merge, type LucideIcon } from 'lucide-react'
import type { lab } from '@moonweaveai/orsus-client-ui-primitives'

const wrap = (Icon: LucideIcon): lab.LabIcon => function Glyph({ size = 16 }) { return <Icon size={size} strokeWidth={1.5} aria-hidden="true" /> }

/** Kit-convention glyphs by name. */
export const G = {
  archive: wrap(Archive), ban: wrap(Ban), calendarDays: wrap(CalendarDays), calendarX: wrap(CalendarX), circleDot: wrap(CircleDot),
  columns: wrap(Columns3),
  copy: wrap(Copy), down: wrap(ChevronDown), external: wrap(ExternalLink), flag: wrap(Flag), folder: wrap(FolderKanban),
  gantt: wrap(GanttChartSquare), link: wrap(Link2), list: wrap(List),
  listChecks: wrap(ListChecks), more: wrap(MoreHorizontal), panelRight: wrap(PanelRight), play: wrap(Play), plus: wrap(Plus), refresh:
    wrap(RefreshCw), search: wrap(Search),
  tag: wrap(Tag), trash: wrap(Trash2), up: wrap(ChevronUp), user: wrap(UserRound), x: wrap(X), merge: wrap(Merge),
} as const
