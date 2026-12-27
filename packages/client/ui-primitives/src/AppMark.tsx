/**
 * Mark of a connected app or catalogue product: the bundled simple-icons artwork (CC0, pinned by this package) in its
 * brand colour, a plain glyph for an app that stands for a standard, or the first letter of the name. Only marks of apps
 * and catalogue entries are bundled.
 */
import clsx from 'clsx'
import {
  Bell,
  BookOpen,
  Bot,
  CalendarDays,
  CheckSquare,
  CloudSun,
  Code2,
  ContactRound,
  Database,
  Folder,
  Globe,
  Landmark,
  Mail,
  MessageSquare,
  Music,
  Network,
  Package,
  Palette,
  Rss,
  Terminal,
  Video,
  Workflow,
  type LucideIcon,
} from 'lucide-react'
import type { CSSProperties } from 'react'
import type { SimpleIcon } from 'simple-icons'
import * as bundledMarks from './app-marks.ts'
import css from './AppMark.module.css'

/** Glyphs of apps that speak a standard to any server and so have no brand. */
const GLYPHS: ReadonlyMap<string, LucideIcon> = new Map([
  ['generic:calendar', CalendarDays],
  ['generic:contacts', ContactRound],
  ['generic:mail', Mail],
  ['generic:files', Folder],
  ['generic:model', Bot],
  ['generic:code', Code2],
  ['generic:chat', MessageSquare],
  ['generic:network', Network],
  ['generic:bell', Bell],
  ['generic:rss', Rss],
  ['generic:database', Database],
  ['generic:globe', Globe],
  ['generic:book', BookOpen],
  ['generic:video', Video],
  ['generic:music', Music],
  ['generic:finance', Landmark],
  ['generic:weather', CloudSun],
  ['generic:terminal', Terminal],
  ['generic:package', Package],
  ['generic:tasks', CheckSquare],
  ['generic:workflow', Workflow],
  ['generic:design', Palette],
])

const BY_SLUG: ReadonlyMap<string, SimpleIcon> = new Map(
  Object.values(bundledMarks).map(icon => [icon.slug, icon]),
)

/** Brand colours darker or lighter than this luminance follow the text colour, so they read on both themes. */
const DARK_LIMIT = 0.16
const LIGHT_LIMIT = 0.86
/** Luminance a brand colour reaches on the dark theme; darker ones are mixed with white up to it. */
const DARK_THEME_LUMINANCE = 0.42

function luminance(hex: string): number {
  const channel = (from: number): number => Number.parseInt(hex.slice(from, from + 2), 16) / 255
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4)
}

/** Custom properties for the brand colour and the share of white it takes on the dark theme. */
function brandFill(hex: string, light: number): CSSProperties {
  const lift = Math.max(0, (DARK_THEME_LUMINANCE - light) / (1 - light))
  return { '--app-mark-fill': `#${hex}`, '--app-mark-lift': `${Math.round(lift * 100)}%` } as CSSProperties
}

/** Rendered size in pixels: 36 in directory rows and dialogs, 56 on an app page, 20 in text, 16 in menus. */
export type AppMarkSize = 56 | 36 | 20 | 16

/** Props of {@link AppMark}. */
export interface AppMarkProps {
  /** Product name; its first letter stands in when no mark is bundled. */
  readonly name: string
  /** simple-icons slug, or `generic:calendar`, `generic:contacts`, `generic:mail`, `generic:files`, `generic:model`. */
  readonly mark?: string | undefined
  /** Edge length; default 36. */
  readonly size?: AppMarkSize | undefined
  /** Extra class on the tile. */
  readonly className?: string | undefined
}

/**
 * Render the mark of one app. It is decoration beside the name, so it is hidden from assistive technology.
 * @param props - name, mark slug, size, and class.
 * @returns the mark tile.
 */
export function AppMark({ name, mark, size = 36, className }: AppMarkProps) {
  const icon = mark === undefined ? undefined : BY_SLUG.get(mark)
  const Glyph = mark === undefined ? undefined : GLYPHS.get(mark)
  const light = icon === undefined ? undefined : luminance(icon.hex)
  const neutral = light !== undefined && (light < DARK_LIMIT || light > LIGHT_LIMIT)
  return (
    <span className={clsx(css.mark, className)} data-size={size} data-app-mark={icon?.slug ?? ''} aria-hidden="true">
      {icon === undefined
        ? Glyph === undefined
          ? <span className={css.letter}>{(name.trim()[0] ?? '?').toUpperCase()}</span>
          : <Glyph />
        : (
          <svg className={css.brand} viewBox="0 0 24 24" focusable="false" style={neutral || light === undefined ? undefined : brandFill(icon.hex, light)}>
            <path d={icon.path} />
          </svg>
        )}
    </span>
  )
}
