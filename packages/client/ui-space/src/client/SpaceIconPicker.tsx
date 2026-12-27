/** Space icons: the shared icon picker with the Unicode emoji catalog. */
import { useMemo } from 'react'
import emojiData from 'emoji-picker-react/data/emojis-en'
import {
  GlyphPicker, type GlyphPickerEmojiGroup, IconDeliverDocRegular, IconPicker, IconValue,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceTranslate } from './SpacePage.tsx'

/**
 * Render a saved glyph, emoji, or uploaded image without exposing its storage name.
 * @param props - stored icon and its requested visual size.
 * @returns the selected visual, or nothing for an absent icon.
 */
export function SpaceIconValue({ value, size = 20 }: { readonly value: string | null; readonly size?: number }) {
  // A bare word the catalog does not draw is an old page-kind name.
  return <IconValue value={value} size={size}
    fallback={value === null || !/^[a-z][a-z0-9-]*$/.test(value) ? null : <IconDeliverDocRegular size={size} />} />
}

const EMOJI_CATEGORIES = [
  'smileys_people', 'animals_nature', 'food_drink', 'travel_places', 'activities', 'objects', 'symbols', 'flags',
] as const
const SKIN_TONES = ['neutral', 'light', 'mediumLight', 'medium', 'mediumDark', 'dark'] as const

const fromUnified = (unified: string): string =>
  String.fromCodePoint(...unified.split('-').map(code => Number.parseInt(code, 16)))

function emojiGroups(t: SpaceTranslate): GlyphPickerEmojiGroup[] {
  return EMOJI_CATEGORIES.flatMap((category) => {
    const entries = emojiData.emojis[category]
    if (entries === undefined) return []
    return [{
      id: category,
      label: t(`icon.category.${category}`),
      items: entries.map(entry => ({
        emoji: fromUnified(entry.u),
        name: entry.n.at(-1),
        keywords: entry.n.join(' '),
        tones: entry.v?.map(fromUnified),
      })),
    }]
  })
}

/**
 * Choose an icon with its colour or a native emoji in the shared icon picker.
 * @param props - current icon, localized copy, selection callback, and optional upload action.
 * @returns picker content suitable for the shared portaled Menu.
 */
export function SpaceIconPicker({ value, t, onChange, onUpload, emojiOnly = false }: {
  readonly value: string | null
  readonly t: SpaceTranslate
  readonly onChange: (value: string | null) => void
  readonly onUpload?: () => void
  /** Restrict insertion into text to Unicode emoji; omit icon replacement actions. */
  readonly emojiOnly?: boolean
}) {
  const groups = useMemo(() => emojiGroups(t), [t])
  const tones = SKIN_TONES.map(tone => t(`icon.skin.${tone}`))
  if (!emojiOnly) {
    return <IconPicker value={value} onChange={onChange} emojiGroups={groups} tones={tones}
      upload={onUpload === undefined ? undefined
        : { tab: t('icon.tab.upload'), button: { label: t('icon.uploadImage'), onClick: onUpload } }} />
  }
  return <GlyphPicker
    labels={{
      tabs: t('page.icon'), icons: t('icon.glyphs'), emoji: t('agent.emoji'),
      searchIcons: t('icon.searchIcons'), searchEmoji: t('icon.searchEmoji'), clear: t('icon.clear'),
      noIcons: t('icon.noIcons'), noEmoji: t('icon.noResults'), frequent: t('icon.category.suggested'),
      remove: t('page.removeIcon'), tones,
    }}
    emojiGroups={groups}
    selectedEmoji={value ?? undefined}
    onSelectEmoji={onChange}
  />
}
