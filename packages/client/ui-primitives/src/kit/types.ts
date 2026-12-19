/** Shared types of the lab primitives. */
import type { ReactNode } from 'react'

/** A product icon component: square `size` in px, color from `currentColor`. */
export type LabIcon = (props: { size?: number }) => ReactNode

/** Forced visual states the design lab uses to render every state at once in its gallery. */
export type LabForcedState =
  | 'hover' | 'active' | 'focus' | 'disabled' | 'loading' | 'error' | 'selected' | 'dragging' | 'blocked' | 'drop'
  | undefined
