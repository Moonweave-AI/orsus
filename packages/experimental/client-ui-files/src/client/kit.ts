/* oxlint-disable @stylistic/max-len -- Markup and handlers ported from the design lab stay single-expression lines. */
/** The lab kit parts this page uses, under the names the lab markup writes. */

import { lab } from '@moonweaveai/cantilune-client-ui-primitives'

/** Design lab primitives re-exported for Files views. */
export const { Button, IconButton, I, Skeleton, SkeletonRows, ErrorState, EmptyState, Segmented, Chip, Check, Menu, ContextMenu, Picker, SelectMenu, PageFrame, ApprovalBanner, AgentAvatar, BrandMark, Collapse, Tooltip } = lab
/** Menu entry type re-exported from the design lab kit. */
export type MenuEntry = lab.MenuEntry
/** Option item type re-exported from the design lab kit. */
export type Opt<T extends string = string> = lab.Opt<T>
