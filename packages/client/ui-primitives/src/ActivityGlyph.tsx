import {
  Brain, Camera, Check, Eye, Globe, Hand, Hourglass, Keyboard, MousePointer2, MousePointerClick, Move, Pause,
  ScrollText, SquareTerminal, TextCursor,
} from 'lucide-react'
import css from './ActivityGlyph.module.css'

const ICONS = {
  thinking: Brain, move: MousePointer2, click: MousePointerClick, drag: Move, type: Keyboard, select: TextCursor,
  read: Eye, screenshot: Camera, scroll: ScrollText, waiting: Hourglass, command: SquareTerminal, open: Globe,
  done: Check, needsYou: Hand, paused: Pause,
}

/** What an agent is doing right now. */
export type AgentActivityKind = keyof typeof ICONS

/** Method names of computer and browser tools mapped to activities; the first match wins. */
const METHOD_ACTIVITIES: readonly (readonly [RegExp, AgentActivityKind])[] = [
  [/screenshot|capture|snapshot/u, 'screenshot'], [/drag/u, 'drag'], [/click|press_button|tap/u, 'click'],
  [/type|key|fill|input|paste|setvalue/u, 'type'], [/scroll/u, 'scroll'], [/select/u, 'select'], [/move|hover/u, 'move'],
  [/wait|sleep/u, 'waiting'], [/open|navigate|goto|launch/u, 'open'], [/exec|run|shell|command/u, 'command'],
  [/read|look|observe|inspect|get_|getstate|list|find|extract/u, 'read'],
]

/**
 * Classify one computer, browser, or shell method as the activity its icon shows.
 * @param method - method or tool name, in any case.
 * @returns the matching activity, or `thinking` when none matches.
 */
export function activityOfMethod(method: string): AgentActivityKind {
  const name = method.toLowerCase()
  return METHOD_ACTIVITIES.find(([pattern]) => pattern.test(name))?.[1] ?? 'thinking'
}

/**
 * The one animated icon for an agent's current activity, shared by the screen bar, its dock icon and the chat.
 * The motion stops under `prefers-reduced-motion` and when `still` is set; the icon alone still names the activity.
 * @param props - activity, icon size in pixels, and whether to hold the icon still (finished steps).
 * @returns a decorative icon; put the activity's name in text beside it.
 */
export function ActivityGlyph({ kind, size = 14, still = false }: {
  readonly kind: AgentActivityKind
  readonly size?: number | undefined
  readonly still?: boolean | undefined
}) {
  const Icon = ICONS[kind]
  return (
    <span key={kind} className={css.glyph} data-activity={kind} data-still={still || undefined} aria-hidden="true">
      <Icon size={size} aria-hidden="true" />
    </span>
  )
}
