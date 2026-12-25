/** Workspace icon choices use the product glyph library and native Unicode emoji. */
import { useMemo } from 'react'
import emojiData from 'emoji-picker-react/data/emojis-en'
import {
  GlyphPicker, type GlyphPickerEmojiGroup, IconAgentPresetOutlineRegular, IconAlarmClockOutlineRegular,
  IconApiOutlineRegular, IconArchiveCheckOutlineRegular, IconArchiveOffOutlineRegular,
  IconArchiveOutlineRegular, IconBranchOutlineRegular, IconBrowseOutlineRegular, IconCheckCircleFillRegular,
  IconCheckCircleOutlineRegular, IconCheckOutlineRegular, IconChecklistOutlineRegular,
  IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular,
  IconChevronUpOutlineRegular, IconChevronsUpDownOutlineRegular, IconClockOutlineRegular,
  IconCloseCircleFillRegular, IconCloseFillRegular, IconCloseOutlineRegular, IconCodeOutlineRegular,
  IconCompactOutlineRegular, IconCompareSplitOutlineRegular, IconContextInjectionOutlineRegular,
  IconCopyOutlineRegular, IconCordisPluginOutlineRegular, IconDarkOutlineRegular, IconDataOutlineRegular,
  IconDatabaseOutlineRegular, IconDeliverDocRegular, IconDislikeFillRegular, IconDislikeOutlineRegular,
  IconDownloadOutlineRegular, IconEditOutlineRegular, IconEllipsisOutlineRegular, IconEnhanceOutlineRegular,
  IconFlatListOutlineRegular, IconFolderCloseRegular, IconFolderOpenOutlineRegular, IconFolderOpenRegular,
  IconFollowsystemOutlineRegular, IconFullscreenOutlineRegular, IconGaugeOutlineRegular,
  IconGlobeOutlineRegular, IconGoalOutlineRegular, IconInfoOutlineRegular, IconInspectOutlineRegular,
  IconLightOutlineRegular, IconLikeFillRegular, IconLikeOutlineRegular, IconLinkOutlineRegular,
  IconListPenOutlineRegular, IconLoadingOutlineRegular, IconMicrophoneOutlineRegular, IconNewChatOutlineRegular,
  IconNowrapFillRegular, IconPanelLeftOutlineRegular, IconPaperPlaneOutlineRegular, IconPaperclipOutlineRegular,
  IconPauseOutlineRegular, IconPersonalizationOutlineRegular, IconPinFillRegular, IconPinOutlineRegular,
  IconPlanOutlineRegular, IconPlayOutlineRegular, IconPluginPinwheelOutlineRegular, IconPlusOutlineRegular,
  IconProjectAddOutlineRegular, IconQuestionOutlineRegular, IconQueueOutlineRegular, IconRefreshOutlineRegular,
  IconRightUpOutlineRegular, IconSearchOutlineRegular, IconSendOutlineRegular, IconSettingsOutlineRegular,
  IconShareOutlineRegular, IconShieldOutlineRegular, IconSkillOutlineRegular, IconSparkleRegular,
  IconStopFillRegular, IconThinkOutlineRegular, IconTrashOutlineRegular, IconTreeCornerRegular,
  IconTriangleRightFillRegular, IconUnarchiveOutlineRegular, IconUserOutlineRegular, IconUsersOutlineRegular,
  IconWarningOutlineRegular, IconWarningTriangleOutlineRegular, IconWorkspaceTreeOutlineRegular,
  IconWrapFillRegular, IconWrapLinesOutlineRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceIconPicker.module.css'

const icons = {
  IconNewChatOutlineRegular,
  IconSearchOutlineRegular,
  IconGlobeOutlineRegular,
  IconSettingsOutlineRegular,
  IconPanelLeftOutlineRegular,
  IconEllipsisOutlineRegular,
  IconPlusOutlineRegular,
  IconCheckOutlineRegular,
  IconBranchOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
  IconTriangleRightFillRegular,
  IconChevronUpOutlineRegular,
  IconCloseOutlineRegular,
  IconCloseFillRegular,
  IconCloseCircleFillRegular,
  IconCopyOutlineRegular,
  IconRefreshOutlineRegular,
  IconLikeOutlineRegular,
  IconLikeFillRegular,
  IconDislikeOutlineRegular,
  IconDislikeFillRegular,
  IconShareOutlineRegular,
  IconDeliverDocRegular,
  IconEditOutlineRegular,
  IconThinkOutlineRegular,
  IconAgentPresetOutlineRegular,
  IconBrowseOutlineRegular,
  IconContextInjectionOutlineRegular,
  IconLinkOutlineRegular,
  IconRightUpOutlineRegular,
  IconEnhanceOutlineRegular,
  IconTrashOutlineRegular,
  IconWarningOutlineRegular,
  IconCheckCircleFillRegular,
  IconWarningTriangleOutlineRegular,
  IconUserOutlineRegular,
  IconUsersOutlineRegular,
  IconPaperPlaneOutlineRegular,
  IconStopFillRegular,
  IconPaperclipOutlineRegular,
  IconLoadingOutlineRegular,
  IconDownloadOutlineRegular,
  IconPlayOutlineRegular,
  IconPauseOutlineRegular,
  IconFullscreenOutlineRegular,
  IconCodeOutlineRegular,
  IconCordisPluginOutlineRegular,
  IconApiOutlineRegular,
  IconPersonalizationOutlineRegular,
  IconProjectAddOutlineRegular,
  IconFolderOpenOutlineRegular,
  IconFolderOpenRegular,
  IconFolderCloseRegular,
  IconTreeCornerRegular,
  IconLightOutlineRegular,
  IconDarkOutlineRegular,
  IconFollowsystemOutlineRegular,
  IconDataOutlineRegular,
  IconDatabaseOutlineRegular,
  IconClockOutlineRegular,
  IconGaugeOutlineRegular,
  IconSendOutlineRegular,
  IconQueueOutlineRegular,
  IconChecklistOutlineRegular,
  IconListPenOutlineRegular,
  IconGoalOutlineRegular,
  IconSparkleRegular,
  IconInspectOutlineRegular,
  IconSkillOutlineRegular,
  IconQuestionOutlineRegular,
  IconInfoOutlineRegular,
  IconPluginPinwheelOutlineRegular,
  IconAlarmClockOutlineRegular,
  IconArchiveOutlineRegular,
  IconWrapLinesOutlineRegular,
  IconNowrapFillRegular,
  IconWrapFillRegular,
  IconCompareSplitOutlineRegular,
  IconPlanOutlineRegular,
  IconCompactOutlineRegular,
  IconShieldOutlineRegular,
  IconCheckCircleOutlineRegular,
  IconUnarchiveOutlineRegular,
  IconPinOutlineRegular,
  IconPinFillRegular,
  IconFlatListOutlineRegular,
  IconWorkspaceTreeOutlineRegular,
  IconChevronsUpDownOutlineRegular,
  IconArchiveOffOutlineRegular,
  IconArchiveCheckOutlineRegular,
  IconSlidersTwoOutlineRegular: IconPersonalizationOutlineRegular,
  IconMicrophoneOutlineRegular,
}

/**
 * Render a saved glyph, emoji, or uploaded image without exposing its storage name.
 * @param props - stored icon and its requested visual size.
 * @returns the selected visual, or nothing for an absent icon.
 */
export function SpaceIconValue({ value, size = 20 }: { readonly value: string | null; readonly size?: number }) {
  if (value === null) return null
  if (value.startsWith('icon:')) {
    const name = value.slice(5)
    const entry = Object.entries(icons).find(([key]) => key === name)
    if (entry === undefined) return null
    const Glyph = entry[1]
    return <Glyph size={size} />
  }
  if (value.startsWith('data:image/') || /^https?:\/\//.test(value))
    return <img className={css.image} src={value} alt="" width={size} height={size} />
  if (/^[a-z][a-z0-9-]*$/.test(value))
    return <IconDeliverDocRegular size={size} />
  return <span className={css.emoji} style={{ fontSize: size }}>{value}</span>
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
 * Choose a product glyph or a native emoji in the shared icon picker.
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
  const glyphs = useMemo(() => Object.entries(icons).map(([name, Glyph]) => ({
    id: name,
    label: t('icon.named', { name: name.replace(/^Icon|Outline|Fill|Regular/g, '') }),
    keywords: name,
    glyph: <Glyph size={16} />,
  })), [t])
  return <GlyphPicker
    labels={{
      tabs: t('page.icon'), icons: t('icon.glyphs'), emoji: t('agent.emoji'),
      searchIcons: t('icon.searchIcons'), searchEmoji: t('icon.searchEmoji'), clear: t('icon.clear'),
      noIcons: t('icon.noIcons'), noEmoji: t('icon.noResults'), frequent: t('icon.category.suggested'),
      remove: t('page.removeIcon'), tones: SKIN_TONES.map(tone => t(`icon.skin.${tone}`)),
    }}
    emojiGroups={groups}
    icons={emojiOnly ? undefined : glyphs}
    selectedIcon={value?.startsWith('icon:') === true ? value.slice(5) : undefined}
    selectedEmoji={value ?? undefined}
    defaultTab={value !== null && !value.startsWith('icon:') ? 'emoji' : 'icons'}
    onSelectEmoji={onChange}
    onSelectIcon={(name) => { onChange(`icon:${name}`) }}
    onRemove={emojiOnly || value === null ? undefined : () => { onChange(null) }}
    upload={emojiOnly || onUpload === undefined ? undefined
      : { tab: t('icon.tab.upload'), button: { label: t('icon.uploadImage'), onClick: onUpload } }}
  />
}
