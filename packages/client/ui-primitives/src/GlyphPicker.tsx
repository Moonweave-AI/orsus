/**
 * Shared icon picker panel: line tabs for icons, emoji and upload, placed by the owner inside its popover.
 * The panel stores nothing but the recently used emoji; the owner encodes and saves every choice.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type UIEvent } from 'react'
import clsx from 'clsx'
import { Shuffle, Trash2, Upload } from 'lucide-react'
import { Button } from './Button.tsx'
import { Input } from './Input.tsx'
import { SearchField } from './ds/SearchField.tsx'
import { Tabs } from './ds/Tabs.tsx'
import { isComposingKey } from './keyboard-composition.ts'
import { scrollOnMainThread } from './main-thread-scroll.ts'
import css from './GlyphPicker.module.css'

/** Tab of {@link GlyphPicker}. */
export type GlyphPickerTab = 'icons' | 'emoji' | 'upload'

/** One icon offered on the icons tab. */
export interface GlyphPickerIcon {
  /** Id reported by `onSelectIcon`. */
  readonly id: string
  /** Caller-localized accessible name. */
  readonly label: string
  /** Text the search field matches, ignoring case. */
  readonly keywords: string
  /** 18px glyph drawn in the current text colour. */
  readonly glyph: ReactNode
  /** Group the icon belongs to when the owner gives `iconGroups`. */
  readonly group?: string | undefined
}

/** One emoji offered on the emoji tab. */
export interface GlyphPickerEmoji {
  /** Emoji without a skin tone. */
  readonly emoji: string
  /** Text the search field matches, ignoring case. */
  readonly keywords: string
  /** Tooltip; defaults to the emoji. */
  readonly name?: string | undefined
  /** The five skin tone variants, light to dark. */
  readonly tones?: readonly string[] | undefined
}

/** A headed emoji category. */
export interface GlyphPickerEmojiGroup {
  /** Stable key. */
  readonly id: string
  /** Caller-localized heading. */
  readonly label: string
  /** Emoji in display order. */
  readonly items: readonly GlyphPickerEmoji[]
}

/** One icon tint. */
export interface GlyphPickerColor {
  /** Stored colour name. */
  readonly id: string
  /** Caller-localized accessible name. */
  readonly label: string
  /** CSS colour, normally a theme variable. */
  readonly paint: string
}

/** Caller-localized text every picker shows. */
export interface GlyphPickerLabels {
  /** Accessible name of the tab list. */
  readonly tabs: string
  /** Icons tab and icon grid name. */
  readonly icons: string
  /** Emoji tab name. */
  readonly emoji: string
  /** Icon search name and placeholder. */
  readonly searchIcons: string
  /** Emoji search name and placeholder. */
  readonly searchEmoji: string
  /** Search clear button name. */
  readonly clear: string
  /** Sentence shown when no icon matches. */
  readonly noIcons: string
  /** Sentence shown when no emoji matches. */
  readonly noEmoji: string
  /** Heading of the recently used emoji. */
  readonly frequent: string
  /** Remove button. */
  readonly remove: string
  /** Button that shows every icon group; used with `iconGroups`. */
  readonly moreIcons?: string | undefined
  /** Button that goes back to the first group. */
  readonly fewerIcons?: string | undefined
  /** Names of the default and five skin tones; without them no tone control is shown. */
  readonly tones?: readonly string[] | undefined
}

/** Content of the upload tab. */
export interface GlyphPickerUpload {
  /** Tab name. */
  readonly tab: string
  /** Muted help text. */
  readonly hint?: string | undefined
  /** A button whose action the owner performs, such as opening its own file input. */
  readonly button?: { readonly label: string; readonly onClick: () => void } | undefined
  /** An image file input owned by the panel. */
  readonly file?: { readonly label: string; readonly onFile: (file: File) => void } | undefined
  /** An image address field; accepts `http(s)` and `data:image/` addresses. */
  readonly link?: {
    readonly label: string
    readonly apply: string
    readonly invalid: string
    readonly initial?: string | undefined
    readonly onLink: (url: string) => void
  } | undefined
}

/** Props of {@link GlyphPicker}. */
export interface GlyphPickerProps {
  /** Localized text. */
  readonly labels: GlyphPickerLabels
  /** Emoji categories. */
  readonly emojiGroups: readonly GlyphPickerEmojiGroup[]
  /** Leave the emoji tab out. */
  readonly hideEmoji?: boolean | undefined
  /** Called with the chosen emoji, including its skin tone. */
  readonly onSelectEmoji: (emoji: string) => void
  /** Icons; without them there is no icons tab. */
  readonly icons?: readonly GlyphPickerIcon[] | undefined
  /** Headed icon groups. Only the first is shown, unheaded, until the person asks for more or searches. */
  readonly iconGroups?: readonly { readonly id: string; readonly label: string }[] | undefined
  /** Called with the chosen icon and colour name (empty without `colors`). */
  readonly onSelectIcon?: ((id: string, color: string) => void) | undefined
  /** Tint palette and the initially chosen colour. */
  readonly colors?: { readonly label: string; readonly initial: string; readonly options: readonly GlyphPickerColor[] } | undefined
  /** Id of the icon the current value uses. */
  readonly selectedIcon?: string | undefined
  /** Colour name the current value uses; marks the icon only while that colour is chosen. */
  readonly selectedColor?: string | undefined
  /** Emoji the current value uses. */
  readonly selectedEmoji?: string | undefined
  /** Initially shown tab; an unavailable tab falls back to the first one. */
  readonly defaultTab?: GlyphPickerTab | undefined
  /** Shows the Remove button when given. */
  readonly onRemove?: (() => void) | undefined
  /** Shows a random-choice button when given. */
  readonly shuffle?: { readonly label: string; readonly onShuffle: (tab: 'icons' | 'emoji') => void } | undefined
  /** Upload tab. */
  readonly upload?: GlyphPickerUpload | undefined
  /** Extra class on the root. */
  readonly className?: string | undefined
}

const RECENT_KEY = 'orsus.glyphPicker.recentEmoji'
const RECENT_MAX = 24
const EMOJI_COLUMNS = 12
const ICON_COLUMNS = 8
/** Emoji cells rendered before the list is scrolled further. */
const PAGE = 360
const HANDS = ['✋', '✋🏻', '✋🏼', '✋🏽', '✋🏾', '✋🏿']

function readRecent(): readonly string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
    return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === 'string').slice(0, RECENT_MAX) : []
  } catch (error) {
    void error // Unreadable or blocked storage means no history.
    return []
  }
}

function remember(emoji: string): void {
  const next = [emoji, ...readRecent().filter(item => item !== emoji)].slice(0, RECENT_MAX)
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)) } catch (error) { void error } // History is optional.
}

/** Move focus between the cells of the grids under `root`, keeping the column when crossing grids. */
function moveInGrid(event: KeyboardEvent<HTMLDivElement>): void {
  const grids = [...event.currentTarget.querySelectorAll('[data-grid]')].map(grid => [...grid.querySelectorAll('button')])
  const cells = grids.flat()
  const target = event.target as HTMLButtonElement
  const g = grids.findIndex(row => row.includes(target))
  const grid = grids[g]
  if (grid === undefined) return
  const at = cells.indexOf(target)
  const i = grid.indexOf(target)
  const COLUMNS = Number(event.currentTarget.querySelector('[data-grid]')?.getAttribute('data-columns') ?? EMOJI_COLUMNS)
  const column = i % COLUMNS
  let next: HTMLButtonElement | undefined
  if (event.key === 'ArrowRight') next = cells[at + 1]
  else if (event.key === 'ArrowLeft') next = cells[at - 1]
  else if (event.key === 'Home') next = cells[0]
  else if (event.key === 'End') next = cells.at(-1)
  else if (event.key === 'ArrowDown') {
    const below = grids[g + 1]
    next = grid[i + COLUMNS]
      ?? (i - column + COLUMNS < grid.length ? grid.at(-1) : below?.[Math.min(column, below.length - 1)])
  } else if (event.key === 'ArrowUp') {
    const above = grids[g - 1]
    next = grid[i - COLUMNS]
      ?? (above === undefined ? undefined : above[Math.min(above.length - 1 - (above.length - 1) % COLUMNS + column, above.length - 1)])
  } else return
  event.preventDefault()
  next?.focus()
}

/**
 * Render the picker panel. Arrow keys, Home and End move within a grid and Enter chooses;
 * closing on Escape belongs to the owning popover.
 * @param props - localized labels, choices, current selection and callbacks.
 * @returns the panel content.
 */
export function GlyphPicker(props: GlyphPickerProps): ReactNode {
  const { labels, icons, emojiGroups, colors, upload, shuffle, onRemove } = props
  const tabs = [
    ...icons === undefined ? [] : [{ id: 'icons', label: labels.icons }],
    ...props.hideEmoji === true ? [] : [{ id: 'emoji', label: labels.emoji }],
    ...upload === undefined ? [] : [{ id: 'upload', label: upload.tab }],
  ]
  const firstTab = icons === undefined ? 'emoji' : 'icons'
  const [chosenTab, setTab] = useState<string>(props.defaultTab ?? firstTab)
  const tab = tabs.some(item => item.id === chosenTab) ? chosenTab : firstTab
  const [query, setQuery] = useState('')
  const [color, setColor] = useState(colors?.initial ?? '')
  const [tone, setTone] = useState(0)
  const [tonesOpen, setTonesOpen] = useState(false)
  const [limit, setLimit] = useState(PAGE)
  const [recent] = useState(readRecent)
  const [expanded, setExpanded] = useState(() => props.iconGroups !== undefined
    && props.selectedIcon !== undefined
    && icons?.find(icon => icon.id === props.selectedIcon)?.group !== props.iconGroups[0]?.id)
  const [url, setUrl] = useState(upload?.link?.initial ?? '')
  const [urlError, setUrlError] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => scrollRef.current === null ? undefined : scrollOnMainThread(scrollRef.current), [tab])

  useEffect(() => {
    // A portaled menu stays hidden until it is placed, and hidden fields refuse focus.
    const frame = requestAnimationFrame(() => { rootRef.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus() })
    return () => { cancelAnimationFrame(frame) }
  }, [])

  const q = query.trim().toLowerCase()
  const paint = colors?.options.find(option => option.id === color)?.paint

  const chooseEmoji = (emoji: string): void => {
    remember(emoji)
    props.onSelectEmoji(emoji)
  }

  const link = upload?.link
  const applyUrl = (onLink: (address: string) => void): void => {
    const trimmed = url.trim()
    const valid = /^https?:\/\/.+/i.test(trimmed) || /^data:image\//i.test(trimmed)
    setUrlError(!valid)
    if (valid) onLink(trimmed)
  }

  const onSearchKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    // An owning menu walks its rows with these keys; in the field they belong to the caret.
    if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) event.stopPropagation()
    if (isComposingKey(event.nativeEvent)) return
    if (event.key === 'Enter') event.preventDefault()
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      rootRef.current?.querySelector<HTMLButtonElement>('[data-grid] button')?.focus()
    }
  }

  const onScroll = (event: UIEvent<HTMLDivElement>): void => {
    const el = event.currentTarget
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - el.clientHeight) setLimit(value => value + PAGE)
  }

  const search = (label: string, extra?: ReactNode): ReactNode => (
    <div className={css.searchRow} onKeyDown={onSearchKey}>
      <SearchField
        className={css.search} value={query} ariaLabel={label} clearLabel={labels.clear}
        onChange={(next) => { setQuery(next); setLimit(PAGE) }}
      />
      {extra}
    </div>
  )

  const emojiGrid = (id: string, label: string, items: readonly GlyphPickerEmoji[]): ReactNode => (
    <div key={id} className={css.section}>
      <div className={css.heading}>{label}</div>
      <div className={css.grid} data-grid="" role="group" aria-label={label}>
        {items.map((item) => {
          const shown = item.tones?.[tone - 1] ?? item.emoji
          return (
            <button
              key={shown} type="button" className={css.cell} title={item.name ?? shown} aria-label={shown}
              aria-pressed={props.selectedEmoji === shown} onClick={() => { chooseEmoji(shown) }}
            >
              {shown}
            </button>
          )
        })}
      </div>
    </div>
  )

  const emojiBody = (): ReactNode => {
    let room = limit
    const sections: ReactNode[] = []
    if (q === '' && recent.length > 0) sections.push(emojiGrid('recent', labels.frequent, recent.map(emoji => ({ emoji, keywords: '' }))))
    for (const group of emojiGroups) {
      if (room <= 0) break
      const items = q === '' ? group.items
        : group.items.filter(item => item.emoji.includes(q) || item.keywords.toLowerCase().includes(q))
      if (items.length === 0) continue
      sections.push(emojiGrid(group.id, group.label, items.slice(0, room)))
      room -= items.length
    }
    return sections.length === 0 ? <p className={css.empty}>{labels.noEmoji}</p> : sections
  }

  const iconGroups = props.iconGroups
  const iconGrid = (id: string, label: string, items: readonly GlyphPickerIcon[], headed: boolean): ReactNode => (
    <div key={id} className={css.section}>
      {headed && <div className={css.heading}>{label}</div>}
      <div className={css.grid} data-grid="" data-columns={iconGroups === undefined ? undefined : ICON_COLUMNS} role="group" aria-label={label}>
        {items.map(icon => (
          <button
            key={icon.id} type="button" className={css.cell} title={icon.label} aria-label={icon.label}
            aria-pressed={props.selectedIcon === icon.id && (props.selectedColor ?? color) === color}
            style={{ color: paint }} onClick={() => { props.onSelectIcon?.(icon.id, color) }}
          >
            {icon.glyph}
          </button>
        ))}
      </div>
    </div>
  )

  const toneNames = labels.tones
  const hasTones = toneNames !== undefined && emojiGroups.some(group => group.items.some(item => item.tones !== undefined))
  const matches = icons?.filter(icon => icon.keywords.toLowerCase().includes(q)) ?? []

  return (
    <div ref={rootRef} className={clsx(css.root, props.className)}>
      {(tabs.length > 1 || onRemove !== undefined || shuffle !== undefined) && (
        <div className={css.head}>
          <Tabs
            variant="line" className={css.tabs} tabs={tabs} value={tab} ariaLabel={labels.tabs}
            onChange={(id) => { setTab(id); setQuery(''); setLimit(PAGE) }}
          />
          {shuffle !== undefined && tab !== 'upload' && (
            <Button
              size="sm" variant="ghost" aria-label={shuffle.label} title={shuffle.label}
              icon={<Shuffle size={16} strokeWidth={1.5} />}
              onClick={() => { shuffle.onShuffle(tab === 'icons' ? 'icons' : 'emoji') }}
            />
          )}
          {onRemove !== undefined && (
            <Button size="sm" variant="ghost" icon={<Trash2 size={16} strokeWidth={1.5} />} onClick={onRemove}>{labels.remove}</Button>
          )}
        </div>
      )}

      {tab === 'icons' && (
        <>
          {colors !== undefined && (
            <div className={css.colors} role="radiogroup" aria-label={colors.label}>
              {colors.options.map(option => (
                <button
                  key={option.id} type="button" role="radio" className={css.color} aria-checked={color === option.id}
                  aria-label={option.label} title={option.label} onClick={() => { setColor(option.id) }}
                >
                  <span className={css.dot} style={{ background: option.paint }} />
                </button>
              ))}
            </div>
          )}
          {search(labels.searchIcons)}
          <div key="icons" ref={scrollRef} className={css.scroll} onKeyDown={moveInGrid}>
            {matches.length === 0 ? <p className={css.empty}>{labels.noIcons}</p> : iconGroups === undefined || q !== ''
              ? iconGrid('all', labels.icons, matches, false)
              : iconGroups.slice(0, expanded ? undefined : 1).map(group => iconGrid(
                group.id, group.label, matches.filter(icon => icon.group === group.id), expanded,
              ))}
            {iconGroups !== undefined && q === '' && iconGroups.length > 1 && (
              <Button size="xs" variant="ghost" className={css.more} aria-expanded={expanded}
                onClick={() => { setExpanded(value => !value) }}>
                {expanded ? labels.fewerIcons : labels.moreIcons}
              </Button>
            )}
          </div>
        </>
      )}

      {tab === 'emoji' && (
        <>
          {search(labels.searchEmoji, hasTones && (
            <button
              type="button" className={css.cell} aria-label={toneNames[tone]} title={toneNames[tone]}
              aria-expanded={tonesOpen} onClick={() => { setTonesOpen(value => !value) }}
            >
              {HANDS[tone]}
            </button>
          ))}
          {hasTones && tonesOpen && (
            <div className={css.tones} role="radiogroup">
              {HANDS.map((hand, index) => (
                <button
                  key={hand} type="button" role="radio" className={css.cell} aria-checked={tone === index}
                  aria-label={toneNames[index]} title={toneNames[index]}
                  onClick={() => { setTone(index); setTonesOpen(false) }}
                >
                  {hand}
                </button>
              ))}
            </div>
          )}
          <div key="emoji" ref={scrollRef} className={css.scroll} onKeyDown={moveInGrid} onScroll={onScroll}>{emojiBody()}</div>
        </>
      )}

      {tab === 'upload' && upload !== undefined && (
        <div className={css.upload}>
          {upload.file !== undefined && (
            <>
              <input
                ref={fileRef} type="file" accept="image/*" hidden aria-label={upload.file.label}
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file !== undefined) upload.file?.onFile(file)
                }}
              />
              <Button
                variant="secondary" size="sm" icon={<Upload size={16} strokeWidth={1.5} />}
                onClick={() => { fileRef.current?.click() }}
              >
                {upload.file.label}
              </Button>
            </>
          )}
          {upload.button !== undefined && (
            <Button variant="secondary" size="sm" icon={<Upload size={16} strokeWidth={1.5} />} onClick={upload.button.onClick}>
              {upload.button.label}
            </Button>
          )}
          {upload.hint !== undefined && <span className={css.hint}>{upload.hint}</span>}
          {link !== undefined && (
            <div className={css.urlRow}>
              <Input
                type="url" value={url} placeholder={link.label} aria-label={link.label}
                onChange={(event) => { setUrl(event.target.value); setUrlError(false) }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || isComposingKey(event.nativeEvent)) return
                  event.preventDefault()
                  applyUrl(link.onLink)
                }}
              />
              <Button variant="primary" size="sm" onClick={() => { applyUrl(link.onLink) }}>{link.apply}</Button>
            </div>
          )}
          {urlError && <span className={css.error} role="alert">{link?.invalid}</span>}
        </div>
      )}
    </div>
  )
}
