/**
 * Lucide glyphs the lab kit uses, wrapped to the lab icon convention (square `size` in px, 1.5 stroke, `currentColor`).
 * One module owns the Lucide import so the kit components stay on {@link LabIcon}.
 */
import {
  AlertTriangle, Check as LCheck, ChevronDown as LChevronDown, ChevronRight as LChevronRight, ChevronUp as LChevronUp,
  Circle as LCircle, Copy as LCopy, File as LFile, FileText as LFileText, Folder as LFolder, FolderOpen as LFolderOpen,
  Info as LInfo, Lock as LLock, Maximize2 as LMaximize2, PanelRightClose as LPanelRightClose, Pin as LPin, Plus as LPlus,
  ShieldAlert as LShieldAlert, Undo2 as LUndo2, X as LX, XCircle as LXCircle, GripVertical as LGripVertical,
  Search as LSearch, ArrowLeft as LArrowLeft, ChevronLeft as LChevronLeft, Minus as LMinus, Ban as LBan, Eye as LEye,
  HelpCircle as LHelpCircle, Pencil as LPencil, ShieldCheck as LShieldCheck, ShieldQuestion as LShieldQuestion, ShieldX as LShieldX,
  type LucideIcon,
} from 'lucide-react'
import type { LabIcon } from './types.ts'

const wrap = (Icon: LucideIcon): LabIcon => function Glyph({ size = 16 }) { return <Icon size={size} strokeWidth={1.5} aria-hidden="true" /> }

/** Lab glyph set. */
export const Glyph = {
  alert: wrap(AlertTriangle), check: wrap(LCheck), chevronDown: wrap(LChevronDown), chevronRight: wrap(LChevronRight),
  chevronUp: wrap(LChevronUp), circle: wrap(LCircle), copy: wrap(LCopy), file: wrap(LFile), fileText: wrap(LFileText),
  folder: wrap(LFolder), folderOpen: wrap(LFolderOpen), info: wrap(LInfo), lock: wrap(LLock), maximize: wrap(LMaximize2),
  panelRightClose: wrap(LPanelRightClose), pin: wrap(LPin), plus: wrap(LPlus), shieldAlert: wrap(LShieldAlert),
  undo: wrap(LUndo2), x: wrap(LX), xCircle: wrap(LXCircle), grip: wrap(LGripVertical), search: wrap(LSearch), arrowLeft: wrap(LArrowLeft),
  chevronLeft: wrap(LChevronLeft), minus: wrap(LMinus), ban: wrap(LBan), eye: wrap(LEye), help: wrap(LHelpCircle), pencil: wrap(LPencil),
  shieldCheck: wrap(LShieldCheck), shieldQuestion: wrap(LShieldQuestion), shieldX: wrap(LShieldX),
} as const
