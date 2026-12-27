import type { ReactNode } from 'react'
import {
  Bot, CalendarDays, CheckSquare, Clock, Database, FileText, Flag, FolderKanban, Hash, Layers, MessageSquare,
  Play, Shield, Tag, Target, User, Users, Zap,
} from 'lucide-react'
import { CliMark } from './CliMark.tsx'
import { ICON_MEDIUM_STROKE, ICON_REGULAR_STROKE } from './icons/index.tsx'
import type { IconProps } from './icons/props.ts'
import {
  BrowseOutlineArtwork, ChatLinesOutlineArtwork, FolderCloseArtwork,
} from './icons/shared-artwork.tsx'

/** A command-line agent by its id; its glyph is the program's own mark. */
export type CliReferenceKind = `cli-${string}`

/** Reference domains with distinct composer, chip, card, and transcript glyphs. */
export type ReferenceIconKind =
  | 'session' | 'file' | 'folder'
  | 'doc' | 'db' | 'task' | 'project' | 'milestone' | 'goal' | 'run'
  | 'person' | 'agent' | 'team' | 'role' | 'group' | 'message'
  | 'block' | 'schedule' | 'automation' | 'label' | 'entity'
  | CliReferenceKind

/** Props shared by inline reference glyphs. */
export interface ReferenceIconProps extends IconProps {
  kind: ReferenceIconKind
}

interface WeightedReferenceIconProps extends ReferenceIconProps {
  strokeWidth: number
}

/**
 * Render the icon that identifies one inline reference domain.
 * @param props - Reference kind, optional size, and optional CSS class.
 * @returns The corresponding decorative SVG glyph: in the text colour, or a command-line agent's own mark.
 */
function ReferenceIconArtwork({ kind, size = 16, className, strokeWidth }: WeightedReferenceIconProps): ReactNode {
  switch (kind) {
    case 'session': return <ChatLinesOutlineArtwork size={size} className={className} strokeWidth={strokeWidth} />
    case 'file': return <BrowseOutlineArtwork size={size} className={className} strokeWidth={strokeWidth} />
    case 'folder': return <FolderCloseArtwork size={size} className={className} strokeWidth={strokeWidth} />
    case 'doc': return <FileText size={size} className={className} strokeWidth={strokeWidth} />
    case 'db': return <Database size={size} className={className} strokeWidth={strokeWidth} />
    case 'task': return <CheckSquare size={size} className={className} strokeWidth={strokeWidth} />
    case 'project': return <FolderKanban size={size} className={className} strokeWidth={strokeWidth} />
    case 'milestone': return <Flag size={size} className={className} strokeWidth={strokeWidth} />
    case 'goal': return <Target size={size} className={className} strokeWidth={strokeWidth} />
    case 'run': return <Play size={size} className={className} strokeWidth={strokeWidth} />
    case 'person': return <User size={size} className={className} strokeWidth={strokeWidth} />
    case 'agent': return <Bot size={size} className={className} strokeWidth={strokeWidth} />
    case 'team': return <Users size={size} className={className} strokeWidth={strokeWidth} />
    case 'role': return <Shield size={size} className={className} strokeWidth={strokeWidth} />
    case 'group': return <Hash size={size} className={className} strokeWidth={strokeWidth} />
    case 'message': return <MessageSquare size={size} className={className} strokeWidth={strokeWidth} />
    case 'block': return <CalendarDays size={size} className={className} strokeWidth={strokeWidth} />
    case 'schedule': return <Clock size={size} className={className} strokeWidth={strokeWidth} />
    case 'automation': return <Zap size={size} className={className} strokeWidth={strokeWidth} />
    case 'label': return <Tag size={size} className={className} strokeWidth={strokeWidth} />
    case 'entity': return <Layers size={size} className={className} strokeWidth={strokeWidth} />
    default: return <CliMark id={kind.slice('cli-'.length)} size={size} className={className} />
  }
}

/**
 * Render a regular one-pixel reference icon.
 * @param props - Reference kind, size, and optional class.
 * @returns The regular decorative reference glyph.
 */
export function ReferenceIconRegular(props: ReferenceIconProps): ReactNode {
  return <ReferenceIconArtwork {...props} strokeWidth={ICON_REGULAR_STROKE} />
}

/**
 * Render a medium 1.3px reference icon.
 * @param props - Reference kind, size, and optional class.
 * @returns The medium decorative reference glyph.
 */
export function ReferenceIconMedium(props: ReferenceIconProps): ReactNode {
  return <ReferenceIconArtwork {...props} strokeWidth={ICON_MEDIUM_STROKE} />
}
