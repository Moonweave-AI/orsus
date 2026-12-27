/**
 * The one icon chooser of the product: a row of colours, a search field and a calm grid, with more groups on
 * request. Values are stored as `icon:lucide:<name>:<colour>`, an emoji, or an image address.
 */
import { useMemo, type ReactNode } from 'react'
import { GlyphPicker, type GlyphPickerEmojiGroup, type GlyphPickerUpload } from './GlyphPicker.tsx'
import { ICON_CATALOG, ICON_GROUP_IDS, type CatalogIcon, type IconGroupId } from './icon-catalog.ts'
import * as productIcons from './icons/index.tsx'
import { useLabCopy, type LabCopy } from './kit/shared/copy.ts'
import css from './IconPicker.module.css'

const STORED = 'icon:lucide:'

/** Colour names a stored icon can carry, in the order of the colour row. */
export const ICON_PAINTS = {
  default: 'var(--dsw-text-1)',
  red: 'var(--dsw-cat-rose)',
  orange: 'var(--dsw-cat-orange)',
  yellow: 'var(--dsw-cat-amber)',
  green: 'var(--dsw-cat-emerald)',
  blue: 'var(--dsw-cat-sky)',
  purple: 'var(--dsw-cat-violet)',
  pink: 'var(--dsw-cat-fuchsia)',
} as const
/** One colour name of the icon colour row. */
export type IconPaint = keyof typeof ICON_PAINTS

const COLOR_LABEL: Record<IconPaint, keyof LabCopy> = {
  default: 'iconColorDefault', red: 'iconColorRed', orange: 'iconColorOrange', yellow: 'iconColorYellow',
  green: 'iconColorGreen', blue: 'iconColorBlue', purple: 'iconColorPurple', pink: 'iconColorPink',
}
const GROUP_LABEL: Record<IconGroupId, keyof LabCopy> = {
  common: 'iconGroupCommon', work: 'iconGroupWork', code: 'iconGroupCode', people: 'iconGroupPeople',
  nature: 'iconGroupNature', objects: 'iconGroupObjects', places: 'iconGroupPlaces', signs: 'iconGroupSigns',
}

const BY_ID: ReadonlyMap<string, CatalogIcon> = new Map(ICON_GROUP_IDS.flatMap(group => ICON_CATALOG[group]).map(icon => [icon[0], icon]))

/**
 * Split a stored catalog icon into its name and colour.
 * @param value - stored icon value.
 * @returns the parts, or undefined when the value is not a catalog icon.
 */
export function parseIconValue(value: string | null | undefined): { readonly name: string; readonly color: string } | undefined {
  if (value?.startsWith(STORED) !== true) return undefined
  const [name = '', color = 'default'] = value.slice(STORED.length).split(':')
  return { name, color }
}

/**
 * Render a stored icon: a catalog glyph in its colour, a product glyph saved by name, an image or an emoji.
 * @param props - stored value, pixel size and what to show when there is nothing to draw.
 * @returns the visual, never the stored text.
 */
export function IconValue({ value, size = 20, fallback = null }: {
  readonly value: string | null | undefined
  readonly size?: number
  readonly fallback?: ReactNode
}): ReactNode {
  if (value === null || value === undefined || value === '') return fallback
  const parsed = parseIconValue(value)
  if (parsed !== undefined) {
    const entry = BY_ID.get(parsed.name)
    if (entry === undefined) return fallback
    const Glyph = entry[1]
    const paint = Object.entries(ICON_PAINTS).find(([color]) => color === parsed.color && color !== 'default')?.[1]
    return <Glyph size={size} aria-hidden="true" style={paint === undefined ? undefined : { color: paint }} />
  }
  if (value.startsWith('icon:img:')) {
    const src = value.slice(9)
    return /^(?:https?:\/\/|data:image\/)/i.test(src)
      ? <img className={css.image} src={src} alt="" width={size} height={size} />
      : fallback
  }
  if (value.startsWith('icon:')) {
    const name = value.slice(5)
    const Glyph = Object.entries(productIcons).find(([key]) => key === name)?.[1]
    return typeof Glyph === 'function' ? <Glyph size={size} /> : fallback
  }
  if (value.startsWith('data:image/') || /^https?:\/\//.test(value)) return <img className={css.image} src={value} alt="" width={size} height={size} />
  // A bare lowercase word is a catalog name saved without a colour.
  if (/^[a-z][a-z0-9-]*$/.test(value)) {
    const Glyph = BY_ID.get(value)?.[1]
    return Glyph === undefined ? fallback : <Glyph size={size} aria-hidden="true" />
  }
  return <span className={css.emoji} style={{ fontSize: size }}>{value}</span>
}

/** Props of {@link IconPicker}. */
export interface IconPickerProps {
  /** Stored icon, or null for none. */
  readonly value: string | null | undefined
  /** Receives the new stored value; null removes the icon. */
  readonly onChange: (value: string | null) => void
  /** Emoji categories; without them only icons are offered. */
  readonly emojiGroups?: readonly GlyphPickerEmojiGroup[] | undefined
  /** Skin tone names for the emoji tab. */
  readonly tones?: readonly string[] | undefined
  /** Image upload tab. */
  readonly upload?: GlyphPickerUpload | undefined
  /** Offer no Remove button. */
  readonly required?: boolean | undefined
}

/**
 * Choose an icon and its colour. Place it inside the owner's popover.
 * @param props - current value, change callback and optional emoji or upload tabs.
 * @returns the picker panel.
 */
export function IconPicker({ value, onChange, emojiGroups, tones, upload, required }: IconPickerProps): ReactNode {
  const copy = useLabCopy()
  const zh = copy.iconLang === 'zh'
  const icons = useMemo(() => ICON_GROUP_IDS.flatMap(group => ICON_CATALOG[group].map(([id, Glyph, en, words]) => ({
    id,
    group,
    label: (zh ? words : en).split(' ')[0] ?? id,
    keywords: `${id} ${en} ${words}`,
    glyph: <Glyph size={20} />,
  }))), [zh])
  const current = parseIconValue(value)
  const emoji = value !== null && value !== undefined && !value.startsWith('icon:') ? value : undefined
  return (
    <GlyphPicker
      labels={{
        tabs: copy.iconTabs, icons: copy.iconTabIcons, emoji: copy.iconTabEmoji, searchIcons: copy.iconSearch,
        searchEmoji: copy.iconSearchEmoji, clear: copy.iconClear, noIcons: copy.iconNone, noEmoji: copy.iconNoEmoji,
        frequent: copy.iconFrequent, remove: copy.iconRemove, moreIcons: copy.iconMore, fewerIcons: copy.iconLess, tones,
      }}
      icons={icons}
      iconGroups={ICON_GROUP_IDS.map(id => ({ id, label: copy[GROUP_LABEL[id]] }))}
      emojiGroups={emojiGroups ?? []}
      hideEmoji={emojiGroups === undefined}
      colors={{
        label: copy.iconColor,
        initial: current !== undefined && current.color in ICON_PAINTS ? current.color : 'default',
        options: (Object.keys(ICON_PAINTS) as IconPaint[]).map(id => ({ id, label: copy[COLOR_LABEL[id]], paint: ICON_PAINTS[id] })),
      }}
      selectedIcon={current?.name}
      selectedColor={current?.color}
      selectedEmoji={emoji}
      defaultTab={upload !== undefined && value?.startsWith('icon:img:') === true ? 'upload'
        : emoji === undefined || emojiGroups === undefined ? 'icons' : 'emoji'}
      onSelectEmoji={onChange}
      onSelectIcon={(name, color) => { onChange(`${STORED}${name}:${color}`) }}
      onRemove={required === true || value === null || value === undefined ? undefined : () => { onChange(null) }}
      upload={upload}
    />
  )
}
