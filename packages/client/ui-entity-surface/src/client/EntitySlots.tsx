/**
 * Polymorphic Tier 1 inline chip + Tier 2 HoverCard preview slot (`entity.chip`)
 * and Tier 3 live embed card slot (`entity.embed`).
 * @module @moonweaveai/orsus-client-ui-entity-surface/client/EntitySlots
 */

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import {
  EntityEmbedShell,
  EntityHoverFrame,
  EntityPillShell,
  EntityRichText,
  EntitySkeletonPill,
  HoverCard,
  type EntityChipProps,
  type EntityEmbedCardProps,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { EntityRegistryService, EntityRouterService } from './registry.ts'

const SKELETON_DELAY_MS = 120
const HOVER_OPEN_DELAY_MS = 220

/** Localized labels passed into entity surface slot renderers. */
export interface EntitySurfaceLabels {
  readonly deleted: string
  readonly missing: string
  readonly clickToPeek: string
  readonly open: string
  readonly peek: string
}

function useDelayedFlag(active: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!active) {
      setShown(false)
      return
    }
    const timer = setTimeout(() => { setShown(true) }, delayMs)
    return () => { clearTimeout(timer) }
  }, [active, delayMs])
  return shown
}

/** Props injected into the `entity.chip` slot renderer. */
export interface EntityChipSlotProps extends EntityChipProps {
  readonly registry: EntityRegistryService
  readonly router: EntityRouterService
  readonly labels: EntitySurfaceLabels
}

/**
 * Tier 1 inline chip + Tier 2 HoverCard preview slot component.
 * @param props - entity reference props plus registry, router, and localized labels.
 * @returns interactive entity pill with hover preview.
 */
export function EntityChipSlot({
  kind, id, spaceId, anchor, label, size, className, interactive = true, registry, router, labels,
}: EntityChipSlotProps): ReactNode {
  useSyncExternalStore(
    cb => registry.subscribe(cb),
    () => registry.getVersion(),
  )
  const ref = { kind, id, spaceId, anchor, label }
  const snapshot = registry.readSnapshot(ref)
  const adapter = registry.getAdapter(kind)
  const showSkeleton = useDelayedFlag(snapshot.status === 'loading' && (label === undefined || label.trim() === ''), SKELETON_DELAY_MS)

  const openEntity = useCallback((mode: 'peek' | 'main' = 'peek') => {
    router.open(ref, mode)
  }, [router, kind, id, spaceId, anchor, label])

  const onClick = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    openEntity(event.metaKey || event.ctrlKey ? 'main' : 'peek')
  }, [openEntity])

  if (showSkeleton) {
    return <EntitySkeletonPill className={className} />
  }

  const renderProps = { ref, snapshot, open: openEntity }
  const isDeleted = snapshot.status === 'deleted'
  const displayTitle = snapshot.status === 'ready'
    ? snapshot.title
    : (label?.trim() || snapshot.title)

  const customChip = adapter?.renderChip?.(renderProps)
  const chip = customChip !== undefined && customChip !== null
    ? customChip
    : (
      <EntityPillShell
        kind={snapshot.icon ?? kind}
        title={displayTitle}
        badge={isDeleted ? labels.deleted : snapshot.badge}
        statusTone={isDeleted ? undefined : snapshot.statusTone}
        deleted={isDeleted}
        size={size}
        className={className}
        onClick={interactive ? onClick : undefined}
      />
    )

  if (!interactive) return chip

  const customHover = adapter?.renderHover?.(renderProps)
  const hoverContent = customHover !== undefined && customHover !== null
    ? customHover
    : (
      <EntityHoverFrame
        kind={snapshot.icon ?? kind}
        title={displayTitle}
        subtitle={isDeleted ? labels.deleted : snapshot.subtitle}
        badge={snapshot.badge}
        statusTone={isDeleted ? undefined : snapshot.statusTone}
        footer={<span>{labels.clickToPeek}</span>}
      >
        {snapshot.excerpt !== undefined && snapshot.excerpt !== ''
          ? <EntityRichText text={snapshot.excerpt} interactive={false} />
          : undefined}
      </EntityHoverFrame>
    )

  return (
    <HoverCard
      anchor={chip}
      content={hoverContent}
      openDelayMs={HOVER_OPEN_DELAY_MS}
      inline
      flush
    />
  )
}

/** Props injected into the `entity.embed` slot renderer. */
export interface EntityEmbedSlotProps extends EntityEmbedCardProps {
  readonly registry: EntityRegistryService
  readonly router: EntityRouterService
  readonly labels: EntitySurfaceLabels
}

/**
 * Tier 3 standalone live embed card slot component.
 * @param props - entity reference props plus registry, router, and localized labels.
 * @returns standalone live entity card.
 */
export function EntityEmbedSlot({
  kind, id, spaceId, anchor, label, className, registry, router, labels,
}: EntityEmbedSlotProps): ReactNode {
  useSyncExternalStore(
    cb => registry.subscribe(cb),
    () => registry.getVersion(),
  )
  const ref = { kind, id, spaceId, anchor, label }
  const snapshot = registry.readSnapshot(ref)
  const adapter = registry.getAdapter(kind)

  const openEntity = useCallback((mode: 'peek' | 'main' = 'peek') => {
    router.open(ref, mode)
  }, [router, kind, id, spaceId, anchor, label])

  const renderProps = { ref, snapshot, open: openEntity }
  const customEmbed = adapter?.renderEmbed?.(renderProps)
  if (customEmbed !== undefined && customEmbed !== null) return customEmbed

  const isDeleted = snapshot.status === 'deleted'
  const displayTitle = snapshot.status === 'ready'
    ? snapshot.title
    : (label?.trim() || snapshot.title)

  return (
    <EntityEmbedShell
      kind={snapshot.icon ?? kind}
      title={displayTitle}
      subtitle={isDeleted ? labels.deleted : snapshot.subtitle}
      badge={isDeleted ? labels.deleted : snapshot.badge}
      statusTone={isDeleted ? undefined : snapshot.statusTone}
      deleted={isDeleted}
      className={className}
      onOpen={(event) => {
        event.preventDefault()
        openEntity(event.metaKey || event.ctrlKey ? 'main' : 'peek')
      }}
    >
      {snapshot.excerpt !== undefined && snapshot.excerpt !== ''
        ? <EntityRichText text={snapshot.excerpt} interactive={false} />
        : undefined}
    </EntityEmbedShell>
  )
}
