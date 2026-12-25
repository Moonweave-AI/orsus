/**
 * Product icons. Each `Icon<Glyph>{Regular,Medium}` pair renders one Lucide glyph; the public
 * names and `IconProps` are stable so callers keep their imports. Lucide glyphs share one
 * 24-unit stroke family. The theme draws every line `--dsw-icon-stroke` wide at every size, so icons of
 * different sizes match; without the theme a glyph falls back to its own 1.5 or 2 units.
 * Sizes in use are 12, 14, 16 (controls) and 20 (tiles and page heads).
 * The glyph-to-Lucide mapping is tabulated in the package README.
 */
import type { LucideIcon } from 'lucide-react'
import {
  AlarmClock,
  AlignLeft,
  AppWindow,
  Archive,
  ArchiveRestore,
  ArchiveX,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Atom,
  AtSign,
  Ban,
  Bell,
  BookOpen,
  BookOpenText,
  Bot,
  Brain,
  Bug,
  CalendarDays,
  ChartColumn,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CircleX,
  ClipboardList,
  Clock,
  Cloud,
  Code,
  Columns2,
  Copy,
  Cpu,
  Database,
  Download,
  Ellipsis,
  Eye,
  EyeOff,
  Fan,
  FileInput,
  FileOutput,
  FileSearch,
  FileText,
  Filter,
  Folder,
  FolderGit2,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  FoldVertical,
  Gauge,
  GitBranch,
  GitCompare,
  GitPullRequest,
  Globe,
  History,
  House,
  Inbox,
  Info,
  Keyboard,
  Languages,
  Laptop,
  Link,
  List,
  ListChecks,
  ListFilter,
  ListOrdered,
  ListTree,
  LoaderCircle,
  Lock,
  Maximize,
  Maximize2,
  MessageCircleQuestion,
  MessagesSquare,
  Mic,
  Minimize2,
  Minus,
  Monitor,
  Moon,
  Network,
  NotebookPen,
  PackageCheck,
  Palette,
  PanelLeft,
  PanelRight,
  PanelRightClose,
  PanelRightOpen,
  Paperclip,
  Pause,
  Pencil,
  Pin,
  Play,
  Plus,
  Puzzle,
  RefreshCw,
  Scale,
  ScanSearch,
  Search,
  Send,
  SendHorizontal,
  Settings,
  Settings2,
  Share2,
  Shield,
  ShieldCheck,
  ShieldX,
  SlidersHorizontal,
  Sparkles,
  Square,
  SquarePen,
  SquareTerminal,
  Sun,
  Target,
  TestTube,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  TriangleAlert,
  User,
  Users,
  WandSparkles,
  Waypoints,
  Webhook,
  WifiOff,
  WrapText,
  Wrench,
  X,
  Zap,
} from 'lucide-react'
import type { IconProps } from './props.ts'

export type { IconProps } from './props.ts'

/**
 * Stroke width (px) of the legacy 16-unit hand-drawn artwork still used by permission,
 * reference, and link icons, Regular weight.
 */
export const ICON_REGULAR_STROKE = 1

/** Stroke width (px) of the legacy 16-unit hand-drawn artwork, Medium weight. */
export const ICON_MEDIUM_STROKE = 1.3

/** Stroke width of Regular Lucide-backed icons, in units of the 24-unit glyph. */
export const ICON_LUCIDE_REGULAR_STROKE = 1.5

/** Stroke width of Medium Lucide-backed icons, in units of the 24-unit glyph. */
export const ICON_LUCIDE_MEDIUM_STROKE = 2

/** Shared shield contour used by composite icons outside this module. */
export const SHIELD_OUTLINE_PATH = 'M6.80132 2.14853C7.70663 1.80917 8.70422 1.80919 9.60952 2.14859L14.1296 3.84317V7.11961C14.1296 11.6089 10.7615 13.5975 8.20543 14.5779C5.64931 13.5975 2.28052 11.6089 2.28052 7.11961V3.84317L6.80132 2.14853Z'

/**
 * Build one icon component from a Lucide glyph.
 * @param Glyph - Lucide component to render.
 * @param defaultSize - Edge in px used when the caller omits `size`; preserved per glyph from the former set.
 * @param strokeWidth - Stroke width in units of the 24-unit glyph.
 * @param filled - Fill the glyph with `currentColor` (active or solid-state glyphs).
 * @returns An icon component taking `size` and `className`.
 */
function lucideIcon(Glyph: LucideIcon, defaultSize: number, strokeWidth: number, filled: boolean) {
  return ({ size = defaultSize, className }: IconProps) => (
    <Glyph data-icon="" size={size} className={className} strokeWidth={strokeWidth} {...filled ? { fill: 'currentColor' } : {}} />
  )
}

/** Regular IconNewChatOutline: Lucide `SquarePen`. */
export const IconNewChatOutlineRegular = lucideIcon(SquarePen, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconNewChatOutline: Lucide `SquarePen`. */
export const IconNewChatOutlineMedium = lucideIcon(SquarePen, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconSearchOutline: Lucide `Search`. */
export const IconSearchOutlineRegular = lucideIcon(Search, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconSearchOutline: Lucide `Search`. */
export const IconSearchOutlineMedium = lucideIcon(Search, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconGlobeOutline: Lucide `Globe`. */
export const IconGlobeOutlineRegular = lucideIcon(Globe, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconGlobeOutline: Lucide `Globe`. */
export const IconGlobeOutlineMedium = lucideIcon(Globe, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconMonitorOutline: Lucide `Monitor`. */
export const IconMonitorOutlineRegular = lucideIcon(Monitor, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconMonitorOutline: Lucide `Monitor`. */
export const IconMonitorOutlineMedium = lucideIcon(Monitor, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconLaptopOutline: Lucide `Laptop`. */
export const IconLaptopOutlineRegular = lucideIcon(Laptop, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconLaptopOutline: Lucide `Laptop`. */
export const IconLaptopOutlineMedium = lucideIcon(Laptop, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconCloudOutline: Lucide `Cloud`. */
export const IconCloudOutlineRegular = lucideIcon(Cloud, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconCloudOutline: Lucide `Cloud`. */
export const IconCloudOutlineMedium = lucideIcon(Cloud, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconSettingsOutline: Lucide `Settings`. */
export const IconSettingsOutlineRegular = lucideIcon(Settings, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconSettingsOutline: Lucide `Settings`. */
export const IconSettingsOutlineMedium = lucideIcon(Settings, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconPanelRightOutline: Lucide `PanelRight`. */
export const IconPanelRightOutlineRegular = lucideIcon(PanelRight, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconPanelRightOutline: Lucide `PanelRight`. */
export const IconPanelRightOutlineMedium = lucideIcon(PanelRight, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconMaximizeOutline: Lucide `Maximize2`. */
export const IconMaximizeOutlineRegular = lucideIcon(Maximize2, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconMaximizeOutline: Lucide `Maximize2`. */
export const IconMaximizeOutlineMedium = lucideIcon(Maximize2, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconMinimizeOutline: Lucide `Minimize2`. */
export const IconMinimizeOutlineRegular = lucideIcon(Minimize2, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconMinimizeOutline: Lucide `Minimize2`. */
export const IconMinimizeOutlineMedium = lucideIcon(Minimize2, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconPanelLeftOutline: Lucide `PanelLeft`. */
export const IconPanelLeftOutlineRegular = lucideIcon(PanelLeft, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconPanelLeftOutline: Lucide `PanelLeft`. */
export const IconPanelLeftOutlineMedium = lucideIcon(PanelLeft, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconPanelRightCloseOutline: Lucide `PanelRightClose`. */
export const IconPanelRightCloseOutlineRegular = lucideIcon(PanelRightClose, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconPanelRightCloseOutline: Lucide `PanelRightClose`. */
export const IconPanelRightCloseOutlineMedium = lucideIcon(PanelRightClose, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconPanelRightOpenOutline: Lucide `PanelRightOpen`. */
export const IconPanelRightOpenOutlineRegular = lucideIcon(PanelRightOpen, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconPanelRightOpenOutline: Lucide `PanelRightOpen`. */
export const IconPanelRightOpenOutlineMedium = lucideIcon(PanelRightOpen, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconEllipsisOutline: Lucide `Ellipsis`. */
export const IconEllipsisOutlineRegular = lucideIcon(Ellipsis, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Regular IconCheckCheckOutline: Lucide `CheckCheck`. */
export const IconCheckCheckOutlineRegular = lucideIcon(CheckCheck, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconCheckCheckOutline: Lucide `CheckCheck`. */
export const IconCheckCheckOutlineMedium = lucideIcon(CheckCheck, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconShieldCheckOutline: Lucide `ShieldCheck`. */
export const IconShieldCheckOutlineRegular = lucideIcon(ShieldCheck, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconShieldCheckOutline: Lucide `ShieldCheck`. */
export const IconShieldCheckOutlineMedium = lucideIcon(ShieldCheck, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconListFilterOutline: Lucide `ListFilter`. */
export const IconListFilterOutlineRegular = lucideIcon(ListFilter, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconListFilterOutline: Lucide `ListFilter`. */
export const IconListFilterOutlineMedium = lucideIcon(ListFilter, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconBookOpenOutline: Lucide `BookOpen`. */
export const IconBookOpenOutlineRegular = lucideIcon(BookOpen, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconBookOpenOutline: Lucide `BookOpen`. */
export const IconBookOpenOutlineMedium = lucideIcon(BookOpen, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconFilterOutline: Lucide `Filter`. */
export const IconFilterOutlineRegular = lucideIcon(Filter, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconFilterOutline: Lucide `Filter`. */
export const IconFilterOutlineMedium = lucideIcon(Filter, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Medium IconEllipsisOutline: Lucide `Ellipsis`. */
export const IconEllipsisOutlineMedium = lucideIcon(Ellipsis, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconPlusOutline: Lucide `Plus`. */
export const IconPlusOutlineRegular = lucideIcon(Plus, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconPlusOutline: Lucide `Plus`. */
export const IconPlusOutlineMedium = lucideIcon(Plus, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconCheckOutline: Lucide `Check`. */
export const IconCheckOutlineRegular = lucideIcon(Check, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconCheckOutline: Lucide `Check`. */
export const IconCheckOutlineMedium = lucideIcon(Check, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconBranchOutline: Lucide `GitBranch`. */
export const IconBranchOutlineRegular = lucideIcon(GitBranch, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconBranchOutline: Lucide `GitBranch`. */
export const IconBranchOutlineMedium = lucideIcon(GitBranch, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconChevronDownOutline: Lucide `ChevronDown`. */
export const IconChevronDownOutlineRegular = lucideIcon(ChevronDown, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconChevronDownOutline: Lucide `ChevronDown`. */
export const IconChevronDownOutlineMedium = lucideIcon(ChevronDown, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconArrowLeftOutline: Lucide `ArrowLeft`. */
export const IconArrowLeftOutlineRegular = lucideIcon(ArrowLeft, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconArrowLeftOutline: Lucide `ArrowLeft`. */
export const IconArrowLeftOutlineMedium = lucideIcon(ArrowLeft, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconChevronLeftOutline: Lucide `ChevronLeft`. */
export const IconChevronLeftOutlineRegular = lucideIcon(ChevronLeft, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconChevronLeftOutline: Lucide `ChevronLeft`. */
export const IconChevronLeftOutlineMedium = lucideIcon(ChevronLeft, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconChevronRightOutline: Lucide `ChevronRight`. */
export const IconChevronRightOutlineRegular = lucideIcon(ChevronRight, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconChevronRightOutline: Lucide `ChevronRight`. */
export const IconChevronRightOutlineMedium = lucideIcon(ChevronRight, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconTriangleRightFill: Lucide `Play` filled. */
export const IconTriangleRightFillRegular = lucideIcon(Play, 14, ICON_LUCIDE_REGULAR_STROKE, true)

/** Medium IconTriangleRightFill: Lucide `Play` filled. */
export const IconTriangleRightFillMedium = lucideIcon(Play, 14, ICON_LUCIDE_MEDIUM_STROKE, true)

/** Regular IconChevronUpOutline: Lucide `ChevronUp`. */
export const IconChevronUpOutlineRegular = lucideIcon(ChevronUp, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconChevronUpOutline: Lucide `ChevronUp`. */
export const IconChevronUpOutlineMedium = lucideIcon(ChevronUp, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconCloseOutline: Lucide `X`. */
export const IconCloseOutlineRegular = lucideIcon(X, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconCloseOutline: Lucide `X`. */
export const IconCloseOutlineMedium = lucideIcon(X, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconCloseFill: Lucide `X`. */
export const IconCloseFillRegular = lucideIcon(X, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconCloseFill: Lucide `X`. */
export const IconCloseFillMedium = lucideIcon(X, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconCloseCircleFill: Lucide `CircleX`. */
export const IconCloseCircleFillRegular = lucideIcon(CircleX, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconCloseCircleFill: Lucide `CircleX`. */
export const IconCloseCircleFillMedium = lucideIcon(CircleX, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconCopyOutline: Lucide `Copy`. */
export const IconCopyOutlineRegular = lucideIcon(Copy, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconCopyOutline: Lucide `Copy`. */
export const IconCopyOutlineMedium = lucideIcon(Copy, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconRefreshOutline: Lucide `RefreshCw`. */
export const IconRefreshOutlineRegular = lucideIcon(RefreshCw, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconRefreshOutline: Lucide `RefreshCw`. */
export const IconRefreshOutlineMedium = lucideIcon(RefreshCw, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconLikeOutline: Lucide `ThumbsUp`. */
export const IconLikeOutlineRegular = lucideIcon(ThumbsUp, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconLikeOutline: Lucide `ThumbsUp`. */
export const IconLikeOutlineMedium = lucideIcon(ThumbsUp, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconLikeFill: Lucide `ThumbsUp` filled. */
export const IconLikeFillRegular = lucideIcon(ThumbsUp, 16, ICON_LUCIDE_REGULAR_STROKE, true)

/** Medium IconLikeFill: Lucide `ThumbsUp` filled. */
export const IconLikeFillMedium = lucideIcon(ThumbsUp, 16, ICON_LUCIDE_MEDIUM_STROKE, true)

/** Regular IconDislikeOutline: Lucide `ThumbsDown`. */
export const IconDislikeOutlineRegular = lucideIcon(ThumbsDown, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconDislikeOutline: Lucide `ThumbsDown`. */
export const IconDislikeOutlineMedium = lucideIcon(ThumbsDown, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconDislikeFill: Lucide `ThumbsDown` filled. */
export const IconDislikeFillRegular = lucideIcon(ThumbsDown, 16, ICON_LUCIDE_REGULAR_STROKE, true)

/** Medium IconDislikeFill: Lucide `ThumbsDown` filled. */
export const IconDislikeFillMedium = lucideIcon(ThumbsDown, 16, ICON_LUCIDE_MEDIUM_STROKE, true)

/** Regular IconShareOutline: Lucide `Share2`. */
export const IconShareOutlineRegular = lucideIcon(Share2, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconShareOutline: Lucide `Share2`. */
export const IconShareOutlineMedium = lucideIcon(Share2, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconDeliverDoc: Lucide `FileOutput`. */
export const IconDeliverDocRegular = lucideIcon(FileOutput, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconDeliverDoc: Lucide `FileOutput`. */
export const IconDeliverDocMedium = lucideIcon(FileOutput, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconEditOutline: Lucide `Pencil`. */
export const IconEditOutlineRegular = lucideIcon(Pencil, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconEditOutline: Lucide `Pencil`. */
export const IconEditOutlineMedium = lucideIcon(Pencil, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconThinkOutline: Lucide `Atom`. */
export const IconThinkOutlineRegular = lucideIcon(Atom, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconThinkOutline: Lucide `Atom`. */
export const IconThinkOutlineMedium = lucideIcon(Atom, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconAgentPresetOutline: Lucide `Bot`. */
export const IconAgentPresetOutlineRegular = lucideIcon(Bot, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconAgentPresetOutline: Lucide `Bot`. */
export const IconAgentPresetOutlineMedium = lucideIcon(Bot, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconBrowseOutline: Lucide `AppWindow`. */
export const IconBrowseOutlineRegular = lucideIcon(AppWindow, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconBrowseOutline: Lucide `AppWindow`. */
export const IconBrowseOutlineMedium = lucideIcon(AppWindow, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconContextInjectionOutline: Lucide `FileInput`. */
export const IconContextInjectionOutlineRegular = lucideIcon(FileInput, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconContextInjectionOutline: Lucide `FileInput`. */
export const IconContextInjectionOutlineMedium = lucideIcon(FileInput, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconLinkOutline: Lucide `Link`. */
export const IconLinkOutlineRegular = lucideIcon(Link, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconLinkOutline: Lucide `Link`. */
export const IconLinkOutlineMedium = lucideIcon(Link, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconRightOutline: Lucide `ArrowRight`. */
export const IconRightOutlineRegular = lucideIcon(ArrowRight, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconRightOutline: Lucide `ArrowRight`. */
export const IconRightOutlineMedium = lucideIcon(ArrowRight, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconRightUpOutline: Lucide `ArrowUpRight`. */
export const IconRightUpOutlineRegular = lucideIcon(ArrowUpRight, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconRightUpOutline: Lucide `ArrowUpRight`. */
export const IconRightUpOutlineMedium = lucideIcon(ArrowUpRight, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconEnhanceOutline: Lucide `WandSparkles`. */
export const IconEnhanceOutlineRegular = lucideIcon(WandSparkles, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconEnhanceOutline: Lucide `WandSparkles`. */
export const IconEnhanceOutlineMedium = lucideIcon(WandSparkles, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconTrashOutline: Lucide `Trash2`. */
export const IconTrashOutlineRegular = lucideIcon(Trash2, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconTrashOutline: Lucide `Trash2`. */
export const IconTrashOutlineMedium = lucideIcon(Trash2, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconWarningOutline: Lucide `CircleAlert`. */
export const IconWarningOutlineRegular = lucideIcon(CircleAlert, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconWarningOutline: Lucide `CircleAlert`. */
export const IconWarningOutlineMedium = lucideIcon(CircleAlert, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconCheckCircleFill: Lucide `CircleCheck`. */
export const IconCheckCircleFillRegular = lucideIcon(CircleCheck, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconCheckCircleFill: Lucide `CircleCheck`. */
export const IconCheckCircleFillMedium = lucideIcon(CircleCheck, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconWarningTriangleOutline: Lucide `TriangleAlert`. */
export const IconWarningTriangleOutlineRegular = lucideIcon(TriangleAlert, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconWarningTriangleOutline: Lucide `TriangleAlert`. */
export const IconWarningTriangleOutlineMedium = lucideIcon(TriangleAlert, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconUserOutline: Lucide `User`. */
export const IconUserOutlineRegular = lucideIcon(User, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconUserOutline: Lucide `User`. */
export const IconUserOutlineMedium = lucideIcon(User, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconUsersOutline: Lucide `Users`. */
export const IconUsersOutlineRegular = lucideIcon(Users, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconUsersOutline: Lucide `Users`. */
export const IconUsersOutlineMedium = lucideIcon(Users, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconPaperPlaneOutline: Lucide `Send`. */
export const IconPaperPlaneOutlineRegular = lucideIcon(Send, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconPaperPlaneOutline: Lucide `Send`. */
export const IconPaperPlaneOutlineMedium = lucideIcon(Send, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconStopFill: Lucide `Square` filled. */
export const IconStopFillRegular = lucideIcon(Square, 16, ICON_LUCIDE_REGULAR_STROKE, true)

/** Medium IconStopFill: Lucide `Square` filled. */
export const IconStopFillMedium = lucideIcon(Square, 16, ICON_LUCIDE_MEDIUM_STROKE, true)

/** Regular IconPaperclipOutline: Lucide `Paperclip`. */
export const IconPaperclipOutlineRegular = lucideIcon(Paperclip, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconPaperclipOutline: Lucide `Paperclip`. */
export const IconPaperclipOutlineMedium = lucideIcon(Paperclip, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconLoadingOutline: Lucide `LoaderCircle`. */
export const IconLoadingOutlineRegular = lucideIcon(LoaderCircle, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconLoadingOutline: Lucide `LoaderCircle`. */
export const IconLoadingOutlineMedium = lucideIcon(LoaderCircle, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconDownloadOutline: Lucide `Download`. */
export const IconDownloadOutlineRegular = lucideIcon(Download, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconDownloadOutline: Lucide `Download`. */
export const IconDownloadOutlineMedium = lucideIcon(Download, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconPlayOutline: Lucide `Play`. */
export const IconPlayOutlineRegular = lucideIcon(Play, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconPlayOutline: Lucide `Play`. */
export const IconPlayOutlineMedium = lucideIcon(Play, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconPauseOutline: Lucide `Pause`. */
export const IconPauseOutlineRegular = lucideIcon(Pause, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconPauseOutline: Lucide `Pause`. */
export const IconPauseOutlineMedium = lucideIcon(Pause, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconFullscreenOutline: Lucide `Maximize`. */
export const IconFullscreenOutlineRegular = lucideIcon(Maximize, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconFullscreenOutline: Lucide `Maximize`. */
export const IconFullscreenOutlineMedium = lucideIcon(Maximize, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconCodeOutline: Lucide `Code`. */
export const IconCodeOutlineRegular = lucideIcon(Code, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconCodeOutline: Lucide `Code`. */
export const IconCodeOutlineMedium = lucideIcon(Code, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconCordisPluginOutline: Lucide `Puzzle`. */
export const IconCordisPluginOutlineRegular = lucideIcon(Puzzle, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconCordisPluginOutline: Lucide `Puzzle`. */
export const IconCordisPluginOutlineMedium = lucideIcon(Puzzle, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconWifiOffOutline: Lucide `WifiOff`. */
export const IconWifiOffOutlineRegular = lucideIcon(WifiOff, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconWifiOffOutline: Lucide `WifiOff`. */
export const IconWifiOffOutlineMedium = lucideIcon(WifiOff, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconFileSearchOutline: Lucide `FileSearch`. */
export const IconFileSearchOutlineRegular = lucideIcon(FileSearch, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconFileSearchOutline: Lucide `FileSearch`. */
export const IconFileSearchOutlineMedium = lucideIcon(FileSearch, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconTerminalOutline: Lucide `SquareTerminal`. */
export const IconTerminalOutlineRegular = lucideIcon(SquareTerminal, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconTerminalOutline: Lucide `SquareTerminal`. */
export const IconTerminalOutlineMedium = lucideIcon(SquareTerminal, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconApiOutline: Lucide `Webhook`. */
export const IconApiOutlineRegular = lucideIcon(Webhook, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconApiOutline: Lucide `Webhook`. */
export const IconApiOutlineMedium = lucideIcon(Webhook, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconPersonalizationOutline: Lucide `SlidersHorizontal`. */
export const IconPersonalizationOutlineRegular = lucideIcon(SlidersHorizontal, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconPersonalizationOutline: Lucide `SlidersHorizontal`. */
export const IconPersonalizationOutlineMedium = lucideIcon(SlidersHorizontal, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconProjectAddOutline: Lucide `FolderPlus`. */
export const IconProjectAddOutlineRegular = lucideIcon(FolderPlus, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconProjectAddOutline: Lucide `FolderPlus`. */
export const IconProjectAddOutlineMedium = lucideIcon(FolderPlus, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconFolderOpenOutline: Lucide `FolderOpen`. */
export const IconFolderOpenOutlineRegular = lucideIcon(FolderOpen, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconFolderOpenOutline: Lucide `FolderOpen`. */
export const IconFolderOpenOutlineMedium = lucideIcon(FolderOpen, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconFolderOpen: Lucide `FolderOpen`. */
export const IconFolderOpenRegular = lucideIcon(FolderOpen, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconFolderOpen: Lucide `FolderOpen`. */
export const IconFolderOpenMedium = lucideIcon(FolderOpen, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconFolderClose: Lucide `Folder`. */
export const IconFolderCloseRegular = lucideIcon(Folder, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconFolderClose: Lucide `Folder`. */
export const IconFolderCloseMedium = lucideIcon(Folder, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

interface WeightedIconProps extends IconProps {
  strokeWidth: number
}

const IconTreeCornerArtwork = ({ size = 10, className, strokeWidth }: WeightedIconProps) => (
  <svg width={(size * 8) / 10} height={size} className={className} viewBox="0 0 9 11" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" strokeWidth={strokeWidth}>
    <path d="M0.5 0V7C0.5 7.79565 0.81607 8.55871 1.37868 9.12132C1.94129 9.68393 2.70435 10 3.5 10H8.5" stroke="currentColor" />
  </svg>
)

/** Regular IconTreeCorner: the tree-branch elbow, kept from the former hand-drawn set because Lucide has no elbow without an arrow. */
export const IconTreeCornerRegular = (props: IconProps) => (
  <IconTreeCornerArtwork {...props} strokeWidth={ICON_LUCIDE_REGULAR_STROKE} />
)

/** Medium IconTreeCorner: the tree-branch elbow, kept from the former hand-drawn set because Lucide has no elbow without an arrow. */
export const IconTreeCornerMedium = (props: IconProps) => (
  <IconTreeCornerArtwork {...props} strokeWidth={ICON_LUCIDE_MEDIUM_STROKE} />
)

/** Regular IconLightOutline: Lucide `Sun`. */
export const IconLightOutlineRegular = lucideIcon(Sun, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconLightOutline: Lucide `Sun`. */
export const IconLightOutlineMedium = lucideIcon(Sun, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconDarkOutline: Lucide `Moon`. */
export const IconDarkOutlineRegular = lucideIcon(Moon, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconDarkOutline: Lucide `Moon`. */
export const IconDarkOutlineMedium = lucideIcon(Moon, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconFollowsystemOutline: Lucide `Monitor`. */
export const IconFollowsystemOutlineRegular = lucideIcon(Monitor, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconFollowsystemOutline: Lucide `Monitor`. */
export const IconFollowsystemOutlineMedium = lucideIcon(Monitor, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconDataOutline: Lucide `ChartColumn`. */
export const IconDataOutlineRegular = lucideIcon(ChartColumn, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconDataOutline: Lucide `ChartColumn`. */
export const IconDataOutlineMedium = lucideIcon(ChartColumn, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconDatabaseOutline: Lucide `Database`. */
export const IconDatabaseOutlineRegular = lucideIcon(Database, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconDatabaseOutline: Lucide `Database`. */
export const IconDatabaseOutlineMedium = lucideIcon(Database, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconClockOutline: Lucide `Clock`. */
export const IconClockOutlineRegular = lucideIcon(Clock, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconClockOutline: Lucide `Clock`. */
export const IconClockOutlineMedium = lucideIcon(Clock, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconHistoryOutline: Lucide `History`. */
export const IconHistoryOutlineRegular = lucideIcon(History, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconHistoryOutline: Lucide `History`. */
export const IconHistoryOutlineMedium = lucideIcon(History, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconGaugeOutline: Lucide `Gauge`. */
export const IconGaugeOutlineRegular = lucideIcon(Gauge, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconGaugeOutline: Lucide `Gauge`. */
export const IconGaugeOutlineMedium = lucideIcon(Gauge, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconSendOutline: Lucide `SendHorizontal`. */
export const IconSendOutlineRegular = lucideIcon(SendHorizontal, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconSendOutline: Lucide `SendHorizontal`. */
export const IconSendOutlineMedium = lucideIcon(SendHorizontal, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconQueueOutline: Lucide `ListOrdered`. */
export const IconQueueOutlineRegular = lucideIcon(ListOrdered, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconQueueOutline: Lucide `ListOrdered`. */
export const IconQueueOutlineMedium = lucideIcon(ListOrdered, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconChecklistOutline: Lucide `ListChecks`. */
export const IconChecklistOutlineRegular = lucideIcon(ListChecks, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconChecklistOutline: Lucide `ListChecks`. */
export const IconChecklistOutlineMedium = lucideIcon(ListChecks, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconHomeOutline: Lucide `House`. */
export const IconHomeOutlineRegular = lucideIcon(House, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconHomeOutline: Lucide `House`. */
export const IconHomeOutlineMedium = lucideIcon(House, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconInboxOutline: Lucide `Inbox`. */
export const IconInboxOutlineRegular = lucideIcon(Inbox, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconInboxOutline: Lucide `Inbox`. */
export const IconInboxOutlineMedium = lucideIcon(Inbox, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconMessagesOutline: Lucide `MessagesSquare`. */
export const IconMessagesOutlineRegular = lucideIcon(MessagesSquare, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconMessagesOutline: Lucide `MessagesSquare`. */
export const IconMessagesOutlineMedium = lucideIcon(MessagesSquare, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconFolderKanbanOutline: Lucide `FolderKanban`. */
export const IconFolderKanbanOutlineRegular = lucideIcon(FolderKanban, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconFolderKanbanOutline: Lucide `FolderKanban`. */
export const IconFolderKanbanOutlineMedium = lucideIcon(FolderKanban, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconCalendarOutline: Lucide `CalendarDays`. */
export const IconCalendarOutlineRegular = lucideIcon(CalendarDays, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconCalendarOutline: Lucide `CalendarDays`. */
export const IconCalendarOutlineMedium = lucideIcon(CalendarDays, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconNetworkOutline: Lucide `Network`. */
export const IconNetworkOutlineRegular = lucideIcon(Network, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconNetworkOutline: Lucide `Network`. */
export const IconNetworkOutlineMedium = lucideIcon(Network, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconListPenOutline: Lucide `NotebookPen`. */
export const IconListPenOutlineRegular = lucideIcon(NotebookPen, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconListPenOutline: Lucide `NotebookPen`. */
export const IconListPenOutlineMedium = lucideIcon(NotebookPen, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconMemoryOutline: Lucide `Brain`. */
export const IconMemoryOutlineRegular = lucideIcon(Brain, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconMemoryOutline: Lucide `Brain`. */
export const IconMemoryOutlineMedium = lucideIcon(Brain, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconModelOutline: Lucide `Cpu`. */
export const IconModelOutlineRegular = lucideIcon(Cpu, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconModelOutline: Lucide `Cpu`. */
export const IconModelOutlineMedium = lucideIcon(Cpu, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconClusterOutline: Lucide `Waypoints`. */
export const IconClusterOutlineRegular = lucideIcon(Waypoints, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconClusterOutline: Lucide `Waypoints`. */
export const IconClusterOutlineMedium = lucideIcon(Waypoints, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconAutomationOutline: Lucide `Zap`. */
export const IconAutomationOutlineRegular = lucideIcon(Zap, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconAutomationOutline: Lucide `Zap`. */
export const IconAutomationOutlineMedium = lucideIcon(Zap, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconAppearanceOutline: Lucide `Palette`. */
export const IconAppearanceOutlineRegular = lucideIcon(Palette, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconAppearanceOutline: Lucide `Palette`. */
export const IconAppearanceOutlineMedium = lucideIcon(Palette, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconLanguageOutline: Lucide `Languages`. */
export const IconLanguageOutlineRegular = lucideIcon(Languages, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconLanguageOutline: Lucide `Languages`. */
export const IconLanguageOutlineMedium = lucideIcon(Languages, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconNotificationOutline: Lucide `Bell`. */
export const IconNotificationOutlineRegular = lucideIcon(Bell, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconNotificationOutline: Lucide `Bell`. */
export const IconNotificationOutlineMedium = lucideIcon(Bell, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconKeyboardOutline: Lucide `Keyboard`. */
export const IconKeyboardOutlineRegular = lucideIcon(Keyboard, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconKeyboardOutline: Lucide `Keyboard`. */
export const IconKeyboardOutlineMedium = lucideIcon(Keyboard, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconMinusOutline: Lucide `Minus`. */
export const IconMinusOutlineRegular = lucideIcon(Minus, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconMinusOutline: Lucide `Minus`. */
export const IconMinusOutlineMedium = lucideIcon(Minus, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconEyeOutline: Lucide `Eye`. */
export const IconEyeOutlineRegular = lucideIcon(Eye, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconEyeOutline: Lucide `Eye`. */
export const IconEyeOutlineMedium = lucideIcon(Eye, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconEyeOffOutline: Lucide `EyeOff`. */
export const IconEyeOffOutlineRegular = lucideIcon(EyeOff, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconEyeOffOutline: Lucide `EyeOff`. */
export const IconEyeOffOutlineMedium = lucideIcon(EyeOff, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconCrossCircleOutline: Lucide `CircleX`. */
export const IconCrossCircleOutlineRegular = lucideIcon(CircleX, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconCrossCircleOutline: Lucide `CircleX`. */
export const IconCrossCircleOutlineMedium = lucideIcon(CircleX, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconShieldCrossOutline: Lucide `ShieldX`. */
export const IconShieldCrossOutlineRegular = lucideIcon(ShieldX, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconShieldCrossOutline: Lucide `ShieldX`. */
export const IconShieldCrossOutlineMedium = lucideIcon(ShieldX, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconArrowUpOutline: Lucide `ArrowUp`. */
export const IconArrowUpOutlineRegular = lucideIcon(ArrowUp, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconArrowUpOutline: Lucide `ArrowUp`. */
export const IconArrowUpOutlineMedium = lucideIcon(ArrowUp, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconWrenchOutline: Lucide `Wrench`. */
export const IconWrenchOutlineRegular = lucideIcon(Wrench, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconWrenchOutline: Lucide `Wrench`. */
export const IconWrenchOutlineMedium = lucideIcon(Wrench, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconBugOutline: Lucide `Bug`. */
export const IconBugOutlineRegular = lucideIcon(Bug, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconBugOutline: Lucide `Bug`. */
export const IconBugOutlineMedium = lucideIcon(Bug, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconTestTubeOutline: Lucide `TestTube`. */
export const IconTestTubeOutlineRegular = lucideIcon(TestTube, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconTestTubeOutline: Lucide `TestTube`. */
export const IconTestTubeOutlineMedium = lucideIcon(TestTube, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconGoalOutline: Lucide `Target`. */
export const IconGoalOutlineRegular = lucideIcon(Target, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconGoalOutline: Lucide `Target`. */
export const IconGoalOutlineMedium = lucideIcon(Target, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconSparkle: Lucide `Sparkles`. */
export const IconSparkleRegular = lucideIcon(Sparkles, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconSparkle: Lucide `Sparkles`. */
export const IconSparkleMedium = lucideIcon(Sparkles, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconInspectOutline: Lucide `ScanSearch`. */
export const IconInspectOutlineRegular = lucideIcon(ScanSearch, 12, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconInspectOutline: Lucide `ScanSearch`. */
export const IconInspectOutlineMedium = lucideIcon(ScanSearch, 12, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconSkillOutline: Lucide `BookOpenText`. */
export const IconSkillOutlineRegular = lucideIcon(BookOpenText, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconSkillOutline: Lucide `BookOpenText`. */
export const IconSkillOutlineMedium = lucideIcon(BookOpenText, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconQuestionOutline: Lucide `CircleHelp`. */
export const IconQuestionOutlineRegular = lucideIcon(CircleHelp, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconQuestionOutline: Lucide `CircleHelp`. */
export const IconQuestionOutlineMedium = lucideIcon(CircleHelp, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconInfoOutline: Lucide `Info`. */
export const IconInfoOutlineRegular = lucideIcon(Info, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconInfoOutline: Lucide `Info`. */
export const IconInfoOutlineMedium = lucideIcon(Info, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconPluginPinwheelOutline: Lucide `Fan`. */
export const IconPluginPinwheelOutlineRegular = lucideIcon(Fan, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconPluginPinwheelOutline: Lucide `Fan`. */
export const IconPluginPinwheelOutlineMedium = lucideIcon(Fan, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconAlarmClockOutline: Lucide `AlarmClock`. */
export const IconAlarmClockOutlineRegular = lucideIcon(AlarmClock, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconAlarmClockOutline: Lucide `AlarmClock`. */
export const IconAlarmClockOutlineMedium = lucideIcon(AlarmClock, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconArchiveOutline: Lucide `Archive`. */
export const IconArchiveOutlineRegular = lucideIcon(Archive, 20, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconArchiveOutline: Lucide `Archive`. */
export const IconArchiveOutlineMedium = lucideIcon(Archive, 20, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconWrapLinesOutline: Lucide `WrapText`. */
export const IconWrapLinesOutlineRegular = lucideIcon(WrapText, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconWrapLinesOutline: Lucide `WrapText`. */
export const IconWrapLinesOutlineMedium = lucideIcon(WrapText, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconNowrapFill: Lucide `AlignLeft`. */
export const IconNowrapFillRegular = lucideIcon(AlignLeft, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconNowrapFill: Lucide `AlignLeft`. */
export const IconNowrapFillMedium = lucideIcon(AlignLeft, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconWrapFill: Lucide `WrapText`. */
export const IconWrapFillRegular = lucideIcon(WrapText, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconWrapFill: Lucide `WrapText`. */
export const IconWrapFillMedium = lucideIcon(WrapText, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconCompareSplitOutline: Lucide `Columns2`. */
export const IconCompareSplitOutlineRegular = lucideIcon(Columns2, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconCompareSplitOutline: Lucide `Columns2`. */
export const IconCompareSplitOutlineMedium = lucideIcon(Columns2, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconPlanOutline: Lucide `ClipboardList`. */
export const IconPlanOutlineRegular = lucideIcon(ClipboardList, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconPlanOutline: Lucide `ClipboardList`. */
export const IconPlanOutlineMedium = lucideIcon(ClipboardList, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconCompactOutline: Lucide `FoldVertical`. */
export const IconCompactOutlineRegular = lucideIcon(FoldVertical, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconCompactOutline: Lucide `FoldVertical`. */
export const IconCompactOutlineMedium = lucideIcon(FoldVertical, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconLockOutline: Lucide `Lock`. */
export const IconLockOutlineRegular = lucideIcon(Lock, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconLockOutline: Lucide `Lock`. */
export const IconLockOutlineMedium = lucideIcon(Lock, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconFolderGitOutline: Lucide `FolderGit2`. */
export const IconFolderGitOutlineRegular = lucideIcon(FolderGit2, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconFolderGitOutline: Lucide `FolderGit2`. */
export const IconFolderGitOutlineMedium = lucideIcon(FolderGit2, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconGitCompareOutline: Lucide `GitCompare`. */
export const IconGitCompareOutlineRegular = lucideIcon(GitCompare, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconGitCompareOutline: Lucide `GitCompare`. */
export const IconGitCompareOutlineMedium = lucideIcon(GitCompare, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconShieldOutline: Lucide `Shield`. */
export const IconShieldOutlineRegular = lucideIcon(Shield, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconShieldOutline: Lucide `Shield`. */
export const IconShieldOutlineMedium = lucideIcon(Shield, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconCheckCircleOutline: Lucide `CircleCheck`. */
export const IconCheckCircleOutlineRegular = lucideIcon(CircleCheck, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconCheckCircleOutline: Lucide `CircleCheck`. */
export const IconCheckCircleOutlineMedium = lucideIcon(CircleCheck, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconUnarchiveOutline: Lucide `ArchiveRestore`. */
export const IconUnarchiveOutlineRegular = lucideIcon(ArchiveRestore, 20, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconUnarchiveOutline: Lucide `ArchiveRestore`. */
export const IconUnarchiveOutlineMedium = lucideIcon(ArchiveRestore, 20, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconPinOutline: Lucide `Pin`. */
export const IconPinOutlineRegular = lucideIcon(Pin, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconPinOutline: Lucide `Pin`. */
export const IconPinOutlineMedium = lucideIcon(Pin, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconPinFill: Lucide `Pin` filled. */
export const IconPinFillRegular = lucideIcon(Pin, 16, ICON_LUCIDE_REGULAR_STROKE, true)

/** Medium IconPinFill: Lucide `Pin` filled. */
export const IconPinFillMedium = lucideIcon(Pin, 16, ICON_LUCIDE_MEDIUM_STROKE, true)

/** Regular IconFlatListOutline: Lucide `List`. */
export const IconFlatListOutlineRegular = lucideIcon(List, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconFlatListOutline: Lucide `List`. */
export const IconFlatListOutlineMedium = lucideIcon(List, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconWorkspaceTreeOutline: Lucide `ListTree`. */
export const IconWorkspaceTreeOutlineRegular = lucideIcon(ListTree, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconWorkspaceTreeOutline: Lucide `ListTree`. */
export const IconWorkspaceTreeOutlineMedium = lucideIcon(ListTree, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconChevronsUpDownOutline: Lucide `ChevronsUpDown`. */
export const IconChevronsUpDownOutlineRegular = lucideIcon(ChevronsUpDown, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconChevronsUpDownOutline: Lucide `ChevronsUpDown`. */
export const IconChevronsUpDownOutlineMedium = lucideIcon(ChevronsUpDown, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconArchiveOffOutline: Lucide `ArchiveX`. */
export const IconArchiveOffOutlineRegular = lucideIcon(ArchiveX, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconArchiveOffOutline: Lucide `ArchiveX`. */
export const IconArchiveOffOutlineMedium = lucideIcon(ArchiveX, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconArchiveCheckOutline: Lucide `PackageCheck`. */
export const IconArchiveCheckOutlineRegular = lucideIcon(PackageCheck, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconArchiveCheckOutline: Lucide `PackageCheck`. */
export const IconArchiveCheckOutlineMedium = lucideIcon(PackageCheck, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconSlidersTwoOutline: Lucide `Settings2`. */
export const IconSlidersTwoOutlineRegular = lucideIcon(Settings2, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconSlidersTwoOutline: Lucide `Settings2`. */
export const IconSlidersTwoOutlineMedium = lucideIcon(Settings2, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconMicrophoneOutline: Lucide `Mic`. */
export const IconMicrophoneOutlineRegular = lucideIcon(Mic, 16, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconMicrophoneOutline: Lucide `Mic`. */
export const IconMicrophoneOutlineMedium = lucideIcon(Mic, 16, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconMentionOutline: Lucide `AtSign`. */
export const IconMentionOutlineRegular = lucideIcon(AtSign, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconMentionOutline: Lucide `AtSign`. */
export const IconMentionOutlineMedium = lucideIcon(AtSign, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconDocumentOutline: Lucide `FileText`. */
export const IconDocumentOutlineRegular = lucideIcon(FileText, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconDocumentOutline: Lucide `FileText`. */
export const IconDocumentOutlineMedium = lucideIcon(FileText, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconPullRequestOutline: Lucide `GitPullRequest`. */
export const IconPullRequestOutlineRegular = lucideIcon(GitPullRequest, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconPullRequestOutline: Lucide `GitPullRequest`. */
export const IconPullRequestOutlineMedium = lucideIcon(GitPullRequest, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconAgentQuestionOutline: Lucide `MessageCircleQuestion`. */
export const IconAgentQuestionOutlineRegular = lucideIcon(MessageCircleQuestion, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconAgentQuestionOutline: Lucide `MessageCircleQuestion`. */
export const IconAgentQuestionOutlineMedium = lucideIcon(MessageCircleQuestion, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconBanOutline: Lucide `Ban`. */
export const IconBanOutlineRegular = lucideIcon(Ban, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconBanOutline: Lucide `Ban`. */
export const IconBanOutlineMedium = lucideIcon(Ban, 14, ICON_LUCIDE_MEDIUM_STROKE, false)

/** Regular IconDecisionOutline: Lucide `Scale`. */
export const IconDecisionOutlineRegular = lucideIcon(Scale, 14, ICON_LUCIDE_REGULAR_STROKE, false)

/** Medium IconDecisionOutline: Lucide `Scale`. */
export const IconDecisionOutlineMedium = lucideIcon(Scale, 14, ICON_LUCIDE_MEDIUM_STROKE, false)
