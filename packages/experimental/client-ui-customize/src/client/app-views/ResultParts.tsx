/**
 * Structured row renderers for `items` and `messages` result views plus the validated external link anchor and shared
 * state resolver.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/app-views/ResultParts
 */

import type { MouseEvent, ReactNode } from 'react'
import { Check, ChevronRight, ExternalLink } from 'lucide-react'
import { Avatar, Tag, useMarkdownDelegate, type TagTone } from '@moonweaveai/orsus-client-ui-primitives'
import type { ResultView, StateField, StateTone } from '@moonweaveai/orsus-experimental-integrations'
import { formatShortTime, readField, readTags, readText, safeResultUrl, type JsonObject } from './fields.ts'
import { pickLocalText, type AppViewsT } from './locales.ts'
import css from './app-views.module.css'

/** Optional per-row controls supplied by `LiveViews` when a `LiveView` declares an `action`. */
export interface RowActionRenderers {
  /** Control placed at the trailing edge of one row. */
  readonly renderEnd: (row: JsonObject, index: number) => ReactNode
  /** Optional inline confirmation or failure notice rendered directly below one row. */
  readonly renderBelow: (row: JsonObject, index: number) => ReactNode
}

/** Resolved display form of a {@link StateField} on one row. */
export type ResolvedRowState =
  | { readonly kind: 'none' }
  | { readonly kind: 'tick'; readonly done: boolean; readonly label: string }
  | { readonly kind: 'tag'; readonly tone: StateTone; readonly label: string }

/**
 * Resolve one row's {@link StateField} into a boolean tick, a toned tag, or none.
 * @param row - untrusted row record.
 * @param state - declared state mapping, when present.
 * @param zh - whether Simplified Chinese is active.
 * @returns resolved tick, tag, or `none`.
 */
export function resolveRowState(row: JsonObject, state: StateField | undefined, zh: boolean): ResolvedRowState {
  if (state === undefined) return { kind: 'none' }
  const raw = readField(row, state.field)
  if (raw === undefined) return { kind: 'none' }
  if (typeof raw === 'boolean') {
    const entry = state.values[String(raw)]
    return {
      kind: 'tick',
      done: raw,
      label: entry === undefined ? '' : pickLocalText(entry.label, zh),
    }
  }
  if (typeof raw !== 'string' && typeof raw !== 'number') return { kind: 'none' }
  const key = String(raw).trim()
  if (key === '') return { kind: 'none' }
  const mapped = Object.hasOwn(state.values, key) ? state.values[key] : undefined
  if (mapped === undefined) return { kind: 'tag', tone: 'neutral', label: key }
  return { kind: 'tag', tone: mapped.tone, label: pickLocalText(mapped.label, zh) }
}

/**
 * Render an already-validated external URL using the product's link delegate (`onOpen`, `MarkdownDelegate`, or a new
 * tab with `noopener noreferrer`).
 * @param props - validated `href`, optional `onOpen`, class name, and link content.
 * @returns safe anchor element.
 */
export function SafeExternalLink({ href, onOpen, className, children }: {
  readonly href: string
  readonly onOpen?: ((url: string) => void) | undefined
  readonly className?: string | undefined
  readonly children: ReactNode
}): ReactNode {
  const { openExternalLink } = useMarkdownDelegate()
  const handleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (onOpen !== undefined) {
      event.preventDefault()
      onOpen(href)
    } else if (openExternalLink !== undefined) {
      event.preventDefault()
      openExternalLink(href)
    }
  }
  return (
    <a className={className ?? css.safeLink} href={href} target="_blank" rel="noopener noreferrer" onClick={handleClick}>
      {children}
    </a>
  )
}

/**
 * Map the tone of a state to the tone of a tag.
 * @param tone - declared tone.
 * @returns the tag tone.
 */
export function mapTagTone(tone: StateTone): TagTone {
  switch (tone) {
    case 'good': return 'success'
    case 'active': return 'info'
    case 'warning': return 'warning'
    case 'bad': return 'danger'
    case 'neutral': return 'neutral'
  }
}

/** A detail of a row in words; issue and pull request numbers carry the `#` people write before them. */
function detailText(row: JsonObject, field: string): string | undefined {
  const text = readText(row, field)
  return text !== undefined && (field === 'number' || field === 'iid') && /^\d+$/.test(text) ? `#${text}` : text
}

/**
 * Render the `items` form: state as tick or tag, title, up to three quiet details, tags, person avatar, date, and
 * optional grouping.
 * @param props - `items` view spec, rows, locale helpers, link settings, and optional row actions.
 * @returns grouped or flat list of item rows.
 */
export function ItemsView({ view, rows, t, zh, baseUrl, onOpen, rowActions }: {
  readonly view: Extract<ResultView, { readonly kind: 'items' }>
  readonly rows: readonly JsonObject[]
  readonly t: AppViewsT
  readonly zh: boolean
  readonly baseUrl?: string | undefined
  readonly onOpen?: ((url: string) => void) | undefined
  readonly rowActions?: RowActionRenderers | undefined
}): ReactNode {
  const indexed = rows.map((row, index) => ({ row, index }))
  const groups: { readonly name: string | undefined; readonly items: typeof indexed }[] = []
  if (view.group === undefined) {
    groups.push({ name: undefined, items: indexed })
  } else {
    const byName = new Map<string, typeof indexed>()
    for (const entry of indexed) {
      const groupName = readText(entry.row, view.group) ?? ''
      const bucket = byName.get(groupName)
      if (bucket === undefined) byName.set(groupName, [entry])
      else bucket.push(entry)
    }
    for (const [name, items] of byName) {
      groups.push({ name: name === '' ? undefined : name, items })
    }
  }

  return (
    <div>
      {groups.map((group, groupIdx) => (
        <div key={group.name ?? `group-${String(groupIdx)}`} className={css.groupBlock}>
          {group.name !== undefined && (
            <h3 className={css.groupHead}>
              <span>{group.name}</span>
              <span className={css.groupCount}>{group.items.length}</span>
            </h3>
          )}
          <ul className={css.itemList}>
            {group.items.map(({ row, index }) => {
              const title = readText(row, view.title) ?? ''
              const details = (view.details ?? []).slice(0, 3)
                .map(field => detailText(row, field))
                .filter((part): part is string => part !== undefined)
              const state = resolveRowState(row, view.state, zh)
              const person = readText(row, view.person)
              const when = view.at === undefined ? undefined : formatShortTime(readField(row, view.at), t)
              const tags = readTags(row, view.tags)
              const href = view.url === undefined ? undefined : safeResultUrl(readField(row, view.url), baseUrl)
              const done = state.kind === 'tick' && state.done
              const titleClass = `${css.itemTitle ?? ''}${done ? ` ${css.itemTitleDone ?? ''}` : ''}`
              return (
                <li key={index} className={css.itemEntry}>
                  <div className={css.itemRow}>
                    {state.kind === 'tick' && (
                      <span
                        className={`${css.tick ?? ''}${state.done ? ` ${css.tickDone ?? ''}` : ''}`}
                        role="img"
                        aria-label={state.label === '' ? t(state.done ? 'view.done' : 'view.todo') : state.label}
                      >
                        {state.done && <Check size={12} aria-hidden="true" />}
                      </span>
                    )}
                    <div className={css.itemMain}>
                      {title !== '' && (
                        href === undefined
                          ? <div className={titleClass}>{title}</div>
                          : <div className={titleClass}><SafeExternalLink href={href} onOpen={onOpen}>{title}</SafeExternalLink></div>
                      )}
                      {details.length > 0 && <div className={css.itemDetails}>{details.join(' · ')}</div>}
                    </div>
                    <div className={css.itemTrail}>
                      {tags.map((tag, tagIdx) => <Tag key={`${tag}-${String(tagIdx)}`} tone="neutral">{tag}</Tag>)}
                      {state.kind === 'tag' && <Tag tone={mapTagTone(state.tone)}>{state.label}</Tag>}
                      {person !== undefined && <Avatar kind="human" name={person} size={20} />}
                      {when !== undefined && <span className={css.itemTime}>{when}</span>}
                      {rowActions?.renderEnd(row, index)}
                    </div>
                  </div>
                  {rowActions?.renderBelow(row, index)}
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </div>
  )
}

/**
 * Render the `messages` form: channel/topic place headers, author avatar and name, timestamp, and plain message text.
 * @param props - `messages` view spec, rows, translator, and link settings.
 * @returns message list grouped by consecutive place runs.
 */
export function MessagesView({ view, rows, t, baseUrl, onOpen }: {
  readonly view: Extract<ResultView, { readonly kind: 'messages' }>
  readonly rows: readonly JsonObject[]
  readonly t: AppViewsT
  readonly baseUrl?: string | undefined
  readonly onOpen?: ((url: string) => void) | undefined
}): ReactNode {
  let previousPlace: string | undefined
  return (
    <div>
      {rows.map((row, index) => {
        const place = readText(row, view.place)
        const showPlace = place !== undefined && place !== previousPlace
        previousPlace = place
        const author = readText(row, view.author)
        const text = readText(row, view.text)
        const when = view.at === undefined ? undefined : formatShortTime(readField(row, view.at), t)
        const href = view.url === undefined ? undefined : safeResultUrl(readField(row, view.url), baseUrl)
        const placeParts = place?.split(/\s*[›>]\s*/).filter(part => part !== '') ?? []
        return (
          <div key={index}>
            {showPlace && (
              <div className={css.placeHead}>
                {placeParts.map((part, partIdx) => (
                  <span key={partIdx} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    {partIdx > 0 && <ChevronRight size={12} aria-hidden="true" />}
                    <span>{part}</span>
                  </span>
                ))}
              </div>
            )}
            <div className={css.messageRow}>
              {author !== undefined && <Avatar kind="human" name={author} size={24} />}
              <div className={css.messageBody}>
                <div className={css.messageMeta}>
                  {author !== undefined && <span className={css.messageAuthor}>{author}</span>}
                  {when !== undefined && <span className={css.itemTime}>{when}</span>}
                  {href !== undefined && (
                    <SafeExternalLink href={href} onOpen={onOpen} className={css.safeLinkAccent}>
                      <ExternalLink size={12} aria-hidden="true" />
                      <span>{t('view.open')}</span>
                    </SafeExternalLink>
                  )}
                </div>
                {text !== undefined && <div className={css.messageText}>{text}</div>}
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
