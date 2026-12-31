/**
 * Cordis-free React primitives styled only through `--dsw-*` tokens.
 */

export type { CodeToolbarLabels } from './CodeToolbar.tsx'
export { StateDot } from './StateDot.tsx'
export type { StateDotState } from './StateDot.tsx'
export { DisclosureRow } from './DisclosureRow.tsx'
export type { DisclosureRowProps } from './DisclosureRow.tsx'
export { TextShimmer } from './TextShimmer.tsx'
export type { TextShimmerProps } from './TextShimmer.tsx'
export { Dialog, ConfirmDialog } from './Dialog.tsx'
export type { DialogDirty, DialogProps, DialogSize, DialogSteps, DialogTabs } from './Dialog.tsx'
export type { DiscardLabels } from './DiscardQuestion.tsx'
export { CreateDialog, SettingsDialog } from './CreateDialog.tsx'
export type { DangerItem, SettingsDialogProps } from './CreateDialog.tsx'
export { PropertyPill } from './PropertyPill.tsx'
export { QuietField, QuietArea } from './QuietField.tsx'
export { SettingRow } from './SettingRow.tsx'
export { Slider } from './kit/Slider.tsx'
export type { SliderProps } from './kit/Slider.tsx'
export { SettingSection, SettingCard, SettingItem } from './kit/SettingCard.tsx'
export type { SettingSectionProps, SettingCardProps, SettingItemProps } from './kit/SettingCard.tsx'
export { ActivityGlyph, activityOfMethod } from './ActivityGlyph.tsx'
export type { AgentActivityKind } from './ActivityGlyph.tsx'
export { StepList, StepPicture } from './StepList.tsx'
export type { StepListItem, StepPictureLabels } from './StepList.tsx'
export { Button } from './Button.tsx'
export type { ButtonProps, ButtonVariant } from './Button.tsx'
export { IconButton } from './IconButton.tsx'
export type { IconButtonGlyph, IconButtonProps } from './IconButton.tsx'
export { Pill } from './Pill.tsx'
export { SegmentedTabs } from './SegmentedTabs.tsx'
export type { SegmentedTab } from './SegmentedTabs.tsx'
export { Tag } from './Tag.tsx'
export type { TagTone } from './Tag.tsx'
export { PathLabel } from './PathLabel.tsx'
export { Switch } from './Switch.tsx'
export { SegmentedControl } from './SegmentedControl.tsx'
export type { SegmentedControlOption } from './SegmentedControl.tsx'
export { Checkbox } from './Checkbox.tsx'
export { Input } from './Input.tsx'
export { InlineEditor } from './InlineEditor.tsx'
export { Menu, MenuItemButton } from './Menu.tsx'
export { MenuSurface } from './MenuSurface.tsx'
export type { MenuSurfaceProps } from './MenuSurface.tsx'
export { GlyphPicker } from './GlyphPicker.tsx'
export type {
  GlyphPickerColor, GlyphPickerEmoji, GlyphPickerEmojiGroup, GlyphPickerIcon, GlyphPickerLabels, GlyphPickerProps,
  GlyphPickerTab, GlyphPickerUpload,
} from './GlyphPicker.tsx'
export { IconPicker, IconValue, ICON_PAINTS, parseIconValue, type IconPickerProps, type IconPaint } from './IconPicker.tsx'
export { MenuGroup, observeStickyMenuGroups } from './MenuGroup.tsx'
export type { MenuItemButtonProps, MenuEntry, MenuItem, MenuSeparator, MenuLabel } from './Menu.tsx'
export { useAnchoredMaxHeight } from './useAnchoredMaxHeight.ts'
export { useAnchoredPosition } from './useAnchoredPosition.ts'
export type { AnchoredPositionOptions } from './useAnchoredPosition.ts'
export { isDomElement, isDomNode, isHtmlElement, OverlayDocumentProvider, useOverlayDocument, windowOf } from './overlay-document.ts'
export { useDismissOnOutsidePointer } from './useDismissOnOutsidePointer.ts'
export { HoverCard } from './HoverCard.tsx'
export { HoverCardGroup } from './HoverCardGroup.tsx'
export { keyHint, ShortcutKeys } from './ShortcutKeys.tsx'
export { isComposingKey, observeComposition } from './keyboard-composition.ts'
export { useUnmountSave, type UnmountSave } from './useUnmountSave.ts'
export { useRowWindow, type RowWindow, type RowWindowOptions, type RowWindowSegment } from './row-window.ts'
export { fromSpreadsheetText, toSpreadsheetText } from './spreadsheet-text.ts'
export { focusWithoutRing } from './focus.ts'
export { folderNameOfTrimmed, formatReadTime } from './folder-read.ts'
export { useContentMark, useContentMarks, watchContent, type ContentMark, type ContentWatch } from './content-mark.ts'
export {
  closeTopModal, isBehindModal, modalSelector, openPageClose, popupSelector, useClosablePage, useModalLayer,
} from './useModalLayer.ts'
export { DialogTrailContext, type DialogTrail } from './DialogTrailContext.ts'
export { PagePanelSeatContext } from './PagePanelSeatContext.ts'
export { RightPanelContext, type RightPanelHost } from './RightPanelContext.ts'
export { SidePeekContext, type SidePeekEnvironment } from './SidePeekContext.ts'
export {
  EntityChip,
  EntityEmbedCard,
  EntityEmbedShell,
  EntityHoverFrame,
  EntityPillShell,
  EntityRichText,
  EntitySkeletonPill,
  EntitySurfaceContext,
  entityIconKindOf,
  matchesEntityQuery,
  useEntitySurface,
} from './EntitySurfaceContext.tsx'
export type {
  EntityChipProps,
  EntityEmbedCardProps,
  EntityEmbedShellProps,
  EntityHoverFrameProps,
  EntityPillShellProps,
  EntityRichTextProps,
  EntityStatusTone,
  EntitySurfaceHost,
  EntitySurfaceRef,
} from './EntitySurfaceContext.tsx'
export { Modal } from './Modal.tsx'
export { Sheet } from './Sheet.tsx'
export { AgentCapabilityEditor } from './AgentCapabilityEditor.tsx'
export { HoldToConfirm } from './HoldToConfirm.tsx'
export { ConflictNotice } from './ConflictNotice.tsx'
export { RiskConfirmation } from './RiskConfirmation.tsx'
export type { RiskConfirmationProps } from './RiskConfirmation.tsx'
export { ConnectionIndicator } from './ConnectionIndicator.tsx'
export type { ConnectionIndicatorState } from './ConnectionIndicator.tsx'
export { OrsusMark } from './OrsusMark.tsx'
export type { OrsusMarkProps } from './OrsusMark.tsx'
export { BrandMark } from './avatar/Bot.tsx'
export type { BrandMarkProps } from './avatar/Bot.tsx'
export { BrandWordmark } from './BrandWordmark.tsx'
export type { BrandWordmarkProps } from './BrandWordmark.tsx'
export {
  PermissionIconAutoReviewMedium, PermissionIconAutoReviewRegular,
  PermissionIconFullAccessMedium, PermissionIconFullAccessRegular,
  PermissionIconReadOnlyMedium, PermissionIconReadOnlyRegular,
  PermissionIconWorkspaceWriteMedium, PermissionIconWorkspaceWriteRegular,
} from './PermissionIcon.tsx'
export { ReferenceIconMedium, ReferenceIconRegular } from './ReferenceIcon.tsx'
export type { CliReferenceKind, ReferenceIconKind, ReferenceIconProps } from './ReferenceIcon.tsx'
export { LinkIconMedium, LinkIconRegular, classifyLinkPath } from './LinkIcon.tsx'
export type { LinkIconKind, LinkIconProps } from './LinkIcon.tsx'
export { FileTypeIcon, classifyFileType, fileExtension } from './FileTypeIcon.tsx'
export type {
  CodeFileType, FileType, FileTypeIconProps, FileTypeKind, FileTypeProjectContext,
} from './FileTypeIcon.tsx'
export { UserTextRun, ReferenceChip, type UserTextRunProps, type ReferenceChipProps } from './user-text.tsx'
export { Tooltip } from './Tooltip.tsx'
export type { TooltipSide } from './Tooltip.tsx'
export { pointerModality } from './input-modality.ts'
export { Toast } from './Toast.tsx'
export { NoticeCard, type NoticeCardProps, type NoticeVariant } from './NoticeCard.tsx'
export { ErrorBar, type ErrorBarProps } from './ErrorBar.tsx'
export { ReadOnlyNotice, type ReadOnlyKind, type ReadOnlyNoticeProps } from './ReadOnlyNotice.tsx'
export { ViewOnlyBar, ViewOnlyRequestButton, type ViewOnlyBarProps, type ViewOnlyRequest } from './ViewOnlyBar.tsx'
export { fileSizeText } from './file-size.ts'
export { writeClipboard } from './clipboard.ts'
export {
  formatPublishedDate, formatTransferSpeed, isUpdateBusy, isWebUrl, parseHostUpdateStatus, updateProgressPercent,
  type HostUpdateStatus,
} from './release-update.ts'
export { SettingsForm } from './settings-form/SettingsForm.tsx'
export type { SettingsFormLabels, SettingsFormProps } from './settings-form/SettingsForm.tsx'
export { SettingsSecretField, SettingsValueField } from './settings-form/fields.tsx'
export type { SettingsFieldProps } from './settings-form/fields.tsx'
export { SettingsFormModel, settingsNumberField, settingsTextField } from './settings-form/form-model.ts'
export type {
  SettingsFieldSpec, SettingsFieldState, SettingsFieldWrite, SettingsFormActions, SettingsFormPathOp, SettingsFormScope,
  SettingsFormScopeSnapshot, SettingsFormShell, SettingsSecretSpec,
} from './settings-form/form-model.ts'
export { CODE_HIGHLIGHT_EXTENSIONS, languageForPath, useCodeHighlighter } from './code-highlighting.ts'
export type { CodeHighlighter, HighlightSpan } from './code-highlighting.ts'
export { clockTime, localDayOf, relativeTime, relativeTimeFormat } from './relative-time.ts'
export { rankByName } from './rank-by-name.ts'
export { isAppleDevice, isDarwinDesktop } from './darwin-desktop.ts'
export type { RelativeTime, RelativeTimeUnit } from './relative-time.ts'
export { JsonTree } from './JsonTree.tsx'
export type { JsonTreeProps, JsonTreeLabels } from './JsonTree.tsx'
export { TerminalBlock, DEFAULT_TERMINAL_MAX_LINES } from './TerminalBlock.tsx'
export { CommandText } from './CommandText.tsx'
export type { CommandTextProps } from './CommandText.tsx'
export type { TerminalBlockProps, TerminalBlockLabels } from './TerminalBlock.tsx'
export { ReadBlock, DEFAULT_READ_MAX_LINES } from './ReadBlock.tsx'
export type { ReadBlockProps, ReadBlockLine, ReadBlockLabels } from './ReadBlock.tsx'
export { DiffBlock, DEFAULT_DIFF_MAX_LINES, diffTotals } from './DiffBlock.tsx'
export type { DiffBlockProps, DiffHunk, DiffBlockLabels } from './DiffBlock.tsx'
export {
  DiffSplitLine,
  DiffUnifiedLine,
  FileDiff,
  hunkHeader,
  hunkRows,
  MAX_DIFF_LINE_CHARS,
  MAX_RENDERED_LINES,
  renderedHunks,
  splitRows,
  useDiffHighlights,
} from './FileDiff.tsx'
export type {
  DiffHunkHighlights, DiffLineExtras, DiffRow, FileDiffData, FileDiffHunk, FileDiffLabels, FileDiffState, SplitRow,
} from './FileDiff.tsx'
export { SearchBlock, DEFAULT_SEARCH_MAX_LINES } from './SearchBlock.tsx'
export type {
  SearchBlockProps, SearchMatchesBlockProps, SearchPathsBlockProps, SearchFileGroup, SearchBlockLineMatch,
  SearchBlockLabels,
} from './SearchBlock.tsx'
export { WebBlock } from './WebBlock.tsx'
export type {
  WebBlockProps, WebSearchBlockProps, WebFetchBlockProps, WebSourceView, WebBlockLabels,
} from './WebBlock.tsx'
export { CodeBlock } from './markdown/CodeBlock.tsx'
export { figureValue } from './markdown/figure-value.ts'
export type { CodeBlockProps } from './markdown/CodeBlock.tsx'
export { JsonBlock } from './markdown/JsonBlock.tsx'
export { MarkdownDelegateProvider, useMarkdownDelegate } from './markdown/MarkdownDelegate.tsx'
export type {
  MarkdownDelegate,
  MarkdownDelegateProviderProps,
  MarkdownExternalLinkHandler,
  MarkdownUrlFilter,
} from './markdown/MarkdownDelegate.tsx'
export { IntelligentMarkdown, MarkdownText } from './markdown/MarkdownText.tsx'
export type {
  IntelligentMarkdownProps,
  MarkdownCodeLabels,
  MarkdownFence,
  MarkdownFenceRenderer,
  MarkdownFileMentions,
  MarkdownLabels,
  MarkdownPathImages,
  MarkdownTextProps,
} from './markdown/MarkdownText.tsx'
export {
  InlineCitationPill,
  IntelligentArtifactBlock,
  IntelligentWidgetBlock,
  ResearchListCards,
  sanitizeSvgMarkup,
  tryParseResearchList,
} from './markdown/IntelligentWidgets.tsx'
export type {
  InlineCitationPillProps,
  IntelligentArtifactBlockProps,
  IntelligentWidgetBlockProps,
  ResearchListCardsProps,
  ResearchListItem,
} from './markdown/IntelligentWidgets.tsx'
export {
  defaultIntelligentMarkdownLabels,
  intelligentUiEn,
  intelligentUiZh,
  resolveDomainBrand,
  resolveIntelligentUiLabels,
} from './markdown/locales.ts'
export type { DomainBrandInfo, IntelligentUiLabels } from './markdown/locales.ts'
export {
  INTELLIGENT_UI_FENCE_LANGS,
  analyzeStreamingMarkdown,
  healStreamingMarkdown,
} from './markdown/streamdown.ts'
export type { StreamingMarkdownAnalysis } from './markdown/streamdown.ts'
export { parseGfm } from './markdown/parse.ts'
export { extractMarkdownPlainText } from './markdown/plain-text.ts'
export type { MarkdownPlainTextMode, MarkdownPlainTextOptions } from './markdown/plain-text.ts'
export * from './icons/index.tsx'
export { conceptIcons, type IconConcept } from './ds/concept-icons.ts'
export {
  PluginArtworkTerminal, PluginArtworkLoop, PluginArtworkSubagent, PluginArtworkSearch, PluginArtworkDefault,
} from './plugin-artwork.tsx'
export { GuideArtworkBrowser, GuideArtworkFiles } from './guide-artwork.tsx'
export { ImageLightbox } from './ImageLightbox.tsx'
export type { ImageLightboxLabels } from './ImageLightbox.tsx'
export { AppMark } from './AppMark.tsx'
export { CharacterScene } from './CharacterScene.tsx'
export type { CharacterSceneProps, SceneGuest, SceneEyes, SceneTile } from './CharacterScene.tsx'
export { drawPicture, PictureChoice, PicturePreview } from './avatar/PictureChoice.tsx'
export type { AccountPicture, PictureCopyKey, PictureValue } from './avatar/PictureChoice.tsx'
export { CharacterStage } from './CharacterStage.tsx'
export type { CharacterStageProps } from './CharacterStage.tsx'
export type { AppMarkProps, AppMarkSize } from './AppMark.tsx'
export { CliMark } from './CliMark.tsx'
export { ProviderMark } from './ProviderMark.tsx'
export type { ProviderMarkName } from './ProviderMark.tsx'

export { renderTexToReact } from './markdown/katex.tsx'
export { formatUiPrimitiveText, uiPrimitivesEn, uiPrimitivesZh } from './locales.ts'
export type { UiPrimitivesKey } from './locales.ts'
export { Avatar, AvatarStack, initialsOf } from './ds/Avatar.tsx'
export type { AgentAvatarState, AvatarPerson, AvatarProps, AvatarSize, AvatarStatus } from './ds/Avatar.tsx'
export { StatusChip, STATUS_CHIP_STATUSES } from './ds/StatusChip.tsx'
export type { StatusChipStatus } from './ds/StatusChip.tsx'
export { TaskStatusIcon } from './ds/TaskStatusIcon.tsx'
export type { TaskStatusIconStatus } from './ds/TaskStatusIcon.tsx'
export { Illustration, ILLUSTRATION_VARIANTS } from './ds/Illustration.tsx'
export type { IllustrationVariant } from './ds/Illustration.tsx'
export { EmptyState } from './ds/EmptyState.tsx'
export { ErrorState } from './ds/ErrorState.tsx'
export { SKELETON_DELAY_MS, Skeleton, SkeletonRows } from './ds/Skeleton.tsx'
export { PageFrame, type PageFrameProps } from './ds/PageFrame.tsx'
export { PageHeader, type PageHeaderProps } from './ds/PageHeader.tsx'
export { Tabs, type TabItem, type TabsProps } from './ds/Tabs.tsx'
export { FilterChips, type FilterChipOption, type FilterChipsProps } from './ds/FilterChips.tsx'
export { Select, type SelectOption, type SelectProps } from './ds/Select.tsx'
export { SearchField, type SearchFieldProps } from './ds/SearchField.tsx'
export { ChangeChip, Figure, type ChangeChipProps, type FigurePart, type FigureProps } from './ds/Figure.tsx'
export { StatCard, StatRow, TrayCard, type StatCardProps, type TrayCardProps } from './ds/StatCard.tsx'
export {
  layeredGraph, type LayeredGraphEdge, type LayeredGraphLayout, type LayeredGraphLine, type LayeredGraphNode,
  type LayeredGraphOptions, type LayeredGraphPosition,
} from './ds/layered-graph.ts'
export { Spark, type SparkPoint, type SparkProps } from './ds/Spark.tsx'
export {
  countWriting, durationParts, durationWriting, figureDays, WeekCard, weekFigure,
  type DayAmount, type DurationParts, type FigureEntry, type FigureWriting, type WeekCardProps, type WeekFigure, type WeekFigureWords,
} from './ds/WeekFigure.tsx'
export { HourGrid, RankBars, sharesOf, SplitBar, StrokeMeter, strokesOf, type GridRow, type RankRow, type SharePart, type SharesProps } from './ds/Shares.tsx'
export { CATEGORY_HUES, categoryHueOf, hueStyle, IconTile, type CategoryHue, type IconTileProps } from './ds/IconTile.tsx'
export { ProgressTrack, type ProgressTrackProps } from './ds/ProgressTrack.tsx'
export { TrendChart, trendValueAt, type TrendChartProps, type TrendMark, type TrendPoint, type TrendTick } from './ds/TrendChart.tsx'
export { Card, type CardProps } from './ds/Card.tsx'
export { ListRow, type ListRowProps } from './ds/ListRow.tsx'
export { TreeRow, useTreeKeys, type TreeRowProps } from './ds/TreeRow.tsx'
/**
 * Shared UI kit primitives (Badge, Count, Chip, Segmented, Field, Spin; IconButton and ErrorState re-exported for kit callers)
 * and the shared kit (Avatar, Bot, Input, Select, Switch, menus, trees, decision and approval
 * cards, resizable panes, right panel, fields, editors); the product's own atoms keep their names beside them.
 */
export * as kit from './kit/index.ts'
export { CLI_AGENT_TOOLS, cliFailureEn, cliFailureWords, cliFailureZh } from './cli-failure.ts'
export type { CliFailureKey, CliFailureWords } from './cli-failure.ts'
export { TOOL_TITLE_KEYS, pluginDisplayName, toolDisplayName, toolTitlesEn, toolTitlesZh } from './tool-titles.ts'
export type { ToolTitleKey } from './tool-titles.ts'
