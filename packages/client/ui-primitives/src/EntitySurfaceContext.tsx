/**
 * Shell-wide polymorphic entity surface context and zero-Cordis visual shells for Tier 1 inline chips,
 * Tier 2 hover cards, and Tier 3 live embed cards.
 * Mounted once at `AppFrame`; when absent (isolated stories/unit tests), components fall back gracefully
 * without altering stock Markdown DOM output.
 * @module @moonweaveai/orsus-client-ui-primitives/EntitySurfaceContext
 */

import { createContext, Fragment, useContext } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import clsx from 'clsx'
import { scanEntityRefs } from '@moonweaveai/orsus-entity-ref/types'
import { ReferenceIconRegular, type ReferenceIconKind } from './ReferenceIcon.tsx'
import css from './EntitySurface.module.css'

/** Minimal entity reference accepted by {@link EntityChip} and {@link EntityEmbedCard}. */
export interface EntitySurfaceRef {
  readonly kind: string
  readonly id: string
  readonly spaceId?: string | undefined
  readonly anchor?: string | undefined
  readonly label?: string | undefined
}

/** Semantic status tone used by chips and cards. */
export type EntityStatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

/** Props for {@link EntityChip} (Tier 1 inline pill). */
export interface EntityChipProps extends EntitySurfaceRef {
  readonly size?: 'sm' | 'md' | undefined
  readonly className?: string | undefined
  readonly interactive?: boolean | undefined
}

/** Props for {@link EntityEmbedCard} (Tier 3 standalone live embed card). */
export interface EntityEmbedCardProps extends EntitySurfaceRef {
  readonly className?: string | undefined
}

/** Host adapter provided once by `AppFrame` and backed by `entity.chip` / `entity.embed` slots. */
export interface EntitySurfaceHost {
  renderChip(props: EntityChipProps): ReactNode
  renderEmbed(props: EntityEmbedCardProps): ReactNode
  open?(ref: EntitySurfaceRef, mode?: 'peek' | 'main'): void
}

/** Shell-wide React context supplying the active polymorphic entity surface host. */
export const EntitySurfaceContext = createContext<EntitySurfaceHost | null>(null)

/**
 * Read the active {@link EntitySurfaceHost}, or `null` when mounted outside the app shell.
 * @returns active entity surface host or null.
 */
export function useEntitySurface(): EntitySurfaceHost | null {
  return useContext(EntitySurfaceContext)
}

const KNOWN_ICON_KINDS = new Set<ReferenceIconKind>([
  'session', 'file', 'folder', 'doc', 'db', 'task', 'project', 'milestone',
  'goal', 'run', 'person', 'agent', 'team', 'role', 'group', 'message',
  'block', 'schedule', 'automation', 'label', 'entity',
])

/**
 * Test whether any searchable text of an entity contains a typed query, ignoring letter case.
 * @param query - typed text; surrounding whitespace is ignored and a blank query matches every entity.
 * @param fields - searchable texts of the entity; `undefined` for an absent one.
 * @returns whether the entity matches.
 */
export function matchesEntityQuery(query: string, fields: readonly (string | undefined)[]): boolean {
  const needle = query.trim().toLowerCase()
  if (needle === '') return true
  return fields.some(field => field !== undefined && field.toLowerCase().includes(needle))
}

/**
 * Normalize an arbitrary entity kind string to a known {@link ReferenceIconKind}.
 * @param kind - entity kind name.
 * @returns matching icon kind or `'entity'`.
 */
export function entityIconKindOf(kind: string): ReferenceIconKind {
  const lower = kind.trim().toLowerCase() as ReferenceIconKind
  return KNOWN_ICON_KINDS.has(lower) ? lower : 'entity'
}

/** Props for {@link EntityPillShell}. */
export interface EntityPillShellProps {
  readonly kind: string
  readonly title: string
  readonly badge?: string | undefined
  readonly statusTone?: EntityStatusTone | undefined
  readonly deleted?: boolean | undefined
  readonly size?: 'sm' | 'md' | undefined
  readonly className?: string | undefined
  readonly onClick?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined
  readonly ariaLabel?: string | undefined
  readonly leading?: ReactNode | undefined
  readonly trailing?: ReactNode | undefined
}

/**
 * Tier 1 inline entity pill shell (20–22px inline-flex, `--dsw-*` tokens, font-weight <= 500).
 * @param props - visual fields and click handler.
 * @returns inline entity pill button or span.
 */
export function EntityPillShell({
  kind,
  title,
  badge,
  statusTone,
  deleted = false,
  size = 'md',
  className,
  onClick,
  ariaLabel,
  leading,
  trailing,
}: EntityPillShellProps): ReactNode {
  const content = (
    <>
      <span className={css.pillIcon} aria-hidden="true">
        {leading ?? <ReferenceIconRegular kind={entityIconKindOf(kind)} size={size === 'sm' ? 12 : 13} />}
      </span>
      {statusTone !== undefined && <span className={clsx(css.statusDot, css[`tone_${statusTone}`])} aria-hidden="true" />}
      {badge !== undefined && badge !== '' && <span className={css.pillBadge}>{badge}</span>}
      <span className={clsx(css.pillLabel, deleted && css.deletedLabel)}>{title}</span>
      {trailing !== undefined && <span className={css.pillTrailing}>{trailing}</span>}
    </>
  )
  const cls = clsx(css.pill, size === 'sm' && css.pillSm, deleted && css.pillDeleted, className)
  if (onClick !== undefined) {
    return (
      <button
        type="button"
        className={cls}
        onClick={onClick}
        aria-label={ariaLabel ?? title}
        data-entity-chip=""
        data-entity-kind={kind}
      >
        {content}
      </button>
    )
  }
  return (
    <span className={cls} data-entity-chip="" data-entity-kind={kind}>
      {content}
    </span>
  )
}

/** Delayed anti-flicker loading skeleton pill (only shown after 120ms pending hydration). */
export function EntitySkeletonPill({ className }: { readonly className?: string | undefined }): ReactNode {
  return <span className={clsx(css.skeletonPill, className)} aria-hidden="true" />
}

/** Props for {@link EntityHoverFrame}. */
export interface EntityHoverFrameProps {
  readonly kind: string
  readonly title: string
  readonly subtitle?: string | undefined
  readonly badge?: string | undefined
  readonly statusTone?: EntityStatusTone | undefined
  readonly children?: ReactNode | undefined
  readonly footer?: ReactNode | undefined
}

/**
 * Tier 2 hover preview card layout frame.
 * @param props - header metadata, optional body, and optional footer actions.
 * @returns hover card frame.
 */
export function EntityHoverFrame({
  kind, title, subtitle, badge, statusTone, children, footer,
}: EntityHoverFrameProps): ReactNode {
  const body = typeof children === 'string'
    ? <EntityRichText text={children} interactive={false} />
    : children
  return (
    <div className={css.hoverCard} data-entity-hover="" data-entity-kind={kind}>
      <div className={css.hoverHeader}>
        <span className={css.hoverIcon} aria-hidden="true">
          <ReferenceIconRegular kind={entityIconKindOf(kind)} size={15} />
        </span>
        <div className={css.hoverTitles}>
          <div className={css.hoverTitleRow}>
            {statusTone !== undefined && <span className={clsx(css.statusDot, css[`tone_${statusTone}`])} />}
            <span className={css.hoverTitle}>{title}</span>
            {badge !== undefined && badge !== '' && <span className={css.metaBadge}>{badge}</span>}
          </div>
          {subtitle !== undefined && subtitle !== '' && (
            <div className={css.hoverSubtitle}>
              <EntityRichText text={subtitle} interactive={false} />
            </div>
          )}
        </div>
      </div>
      {body !== undefined && <div className={css.hoverBody}>{body}</div>}
      {footer !== undefined && <div className={css.hoverFooter}>{footer}</div>}
    </div>
  )
}

/** Props for {@link EntityEmbedShell}. */
export interface EntityEmbedShellProps {
  readonly kind: string
  readonly title: string
  readonly subtitle?: string | undefined
  readonly badge?: string | undefined
  readonly statusTone?: EntityStatusTone | undefined
  readonly deleted?: boolean | undefined
  readonly className?: string | undefined
  readonly actions?: ReactNode | undefined
  readonly children?: ReactNode | undefined
  readonly onOpen?: ((event: MouseEvent<HTMLElement>) => void) | undefined
}

/**
 * Tier 3 standalone live embed card shell.
 * @param props - card header metadata, optional live preview body, and open handler.
 * @returns embed card container.
 */
export function EntityEmbedShell({
  kind, title, subtitle, badge, statusTone, deleted = false, className, actions, children, onOpen,
}: EntityEmbedShellProps): ReactNode {
  const body = typeof children === 'string'
    ? <EntityRichText text={children} interactive={false} />
    : children
  return (
    <div
      className={clsx(css.embedCard, deleted && css.embedDeleted, className)}
      data-entity-embed=""
      data-entity-kind={kind}
    >
      <div className={css.embedHeader}>
        <button
          type="button"
          className={css.embedHeaderButton}
          onClick={onOpen}
          disabled={onOpen === undefined}
        >
          <span className={css.embedIcon} aria-hidden="true">
            <ReferenceIconRegular kind={entityIconKindOf(kind)} size={16} />
          </span>
          <span className={css.embedMeta}>
            <span className={css.embedTitleRow}>
              {statusTone !== undefined && <span className={clsx(css.statusDot, css[`tone_${statusTone}`])} />}
              <span className={clsx(css.embedTitle, deleted && css.deletedLabel)}>{title}</span>
              {badge !== undefined && badge !== '' && <span className={css.metaBadge}>{badge}</span>}
            </span>
            {subtitle !== undefined && subtitle !== '' && (
              <span className={css.embedSubtitle}>
                <EntityRichText text={subtitle} interactive={false} />
              </span>
            )}
          </span>
        </button>
        {actions !== undefined && <div className={css.embedActions}>{actions}</div>}
      </div>
      {body !== undefined && <div className={css.embedBody}>{body}</div>}
    </div>
  )
}

/**
 * The chip props a scanned text reference carries.
 * @param ref - reference found in text.
 * @returns the reference identity and label.
 */
export function chipRef(ref: EntitySurfaceRef): EntitySurfaceRef {
  return { kind: ref.kind, id: ref.id, spaceId: ref.spaceId, anchor: ref.anchor, label: ref.label }
}

/**
 * Polymorphic inline entity chip (`Tier 1` + `Tier 2` hover preview).
 * Delegates to the shell-provided `EntitySurfaceContext` when mounted in the app; renders a clean fallback pill
 * in isolated environments.
 * @param props - entity kind, id, optional spaceId/anchor/label/size.
 * @returns rendered entity chip.
 */
export function EntityChip(props: EntityChipProps): ReactNode {
  const host = useEntitySurface()
  if (host !== null) {
    const rendered = host.renderChip(props)
    if (rendered !== null && rendered !== undefined) return rendered
  }
  const fallbackTitle = props.label?.trim() || `${props.kind}:${props.id.slice(0, 8)}`
  return (
    <EntityPillShell
      kind={props.kind}
      title={fallbackTitle}
      size={props.size}
      className={props.className}
      onClick={props.interactive !== false && host?.open !== undefined ? (e) => { host.open?.(props, e.metaKey || e.ctrlKey ? 'main' : 'peek') } : undefined}
    />
  )
}

/** Props of {@link EntityRichText}. */
export interface EntityRichTextProps {
  /** Source text that may contain `[label](orsus://...)` links, bare `orsus://<kind>/<id>` URIs, wikilinks, or shorthand refs. */
  readonly text: string
  /** Whether rendered entity chips allow click navigation and hover previews (default `true`; pass `false` inside HoverCards). */
  readonly interactive?: boolean | undefined
  /** Chip size forwarded to {@link EntityChip} (default `'sm'`). */
  readonly size?: 'sm' | 'md' | undefined
  /** Whether to also match built-in shorthand prefixes such as `CAN-42` (default `true`). */
  readonly includeShorthand?: boolean | undefined
  /** Optional class name applied to a wrapping `<span>` when supplied. */
  readonly className?: string | undefined
}

/**
 * Render prose with embedded Orsus entity references converted into inline {@link EntityChip} pills.
 * Preserves unmatched text verbatim and respects code spans and backslash escapes.
 * @param props - source text, interactivity flag, chip size, shorthand toggle, and optional class name.
 * @returns rendered text and entity chips.
 */
export function EntityRichText({
  text,
  interactive = true,
  size = 'sm',
  includeShorthand = true,
  className,
}: EntityRichTextProps): ReactNode {
  if (text === '') return className === undefined ? null : <span className={className} />
  const matches = scanEntityRefs(text, { includeShorthand })
  if (matches.length === 0) {
    return className === undefined ? text : <span className={className}>{text}</span>
  }
  const parts: ReactNode[] = []
  let cursor = 0
  for (let idx = 0; idx < matches.length; idx += 1) {
    const match = matches[idx]
    if (match === undefined) continue
    if (match.start > cursor) {
      parts.push(<Fragment key={`t-${idx}`}>{text.slice(cursor, match.start)}</Fragment>)
    }
    parts.push(
      <EntityChip
        key={`e-${idx}-${match.ref.kind}-${match.ref.id}`}
        {...chipRef(match.ref)}
        size={size}
        interactive={interactive}
      />,
    )
    cursor = match.end
  }
  if (cursor < text.length) {
    parts.push(<Fragment key="t-end">{text.slice(cursor)}</Fragment>)
  }
  return className === undefined ? <>{parts}</> : <span className={className}>{parts}</span>
}

/**
 * Polymorphic standalone live entity embed card (`Tier 3`).
 * Delegates to the shell-provided `EntitySurfaceContext` when mounted in the app; renders a clean fallback card
 * in isolated environments.
 * @param props - entity kind, id, optional spaceId/anchor/label.
 * @returns rendered entity embed card.
 */
export function EntityEmbedCard(props: EntityEmbedCardProps): ReactNode {
  const host = useEntitySurface()
  if (host !== null) {
    const rendered = host.renderEmbed(props)
    if (rendered !== null && rendered !== undefined) return rendered
  }
  const fallbackTitle = props.label?.trim() || `${props.kind}:${props.id.slice(0, 8)}`
  return (
    <EntityEmbedShell
      kind={props.kind}
      title={fallbackTitle}
      className={props.className}
      onOpen={host?.open !== undefined ? (e) => { host.open?.(props, e.metaKey || e.ctrlKey ? 'main' : 'peek') } : undefined}
    />
  )
}
