/**
 * `DraftBlock`: renders how a pending or completed change looks before approval (`message`, `mail`, `entry`, `event`).
 * Without a `DraftView` (or when input fields are missing) it renders the exact preview text; `"Show exact text"` is
 * always available.
 * @module @moonweaveai/orsus-experimental-client-ui-customize/app-views/DraftBlock
 */

import { useMemo, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { DraftView } from '@moonweaveai/orsus-experimental-integrations'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { readText, tintOf } from './fields.ts'
import { useAppViewsLocale, type AppViewsT } from './locales.ts'
import css from './app-views.module.css'

/** Props of {@link DraftBlock}. */
export interface DraftBlockProps {
  /** Optional structured preview form declared by the app for this write operation. */
  readonly draft?: DraftView | undefined
  /** Input payload passed to the operation. */
  readonly input: JsonValue
  /** Exact plain-text summary produced by `prepare()` (or synthesized from arguments). */
  readonly preview: string
  /** App accent hex (`#rrggbb`), softened through {@link tintOf}. */
  readonly accent?: string | undefined
  /** Optional translator override. */
  readonly t?: AppViewsT | undefined
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/
const BIDI_SPLIT_RE = /([\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069])/g
const BIDI_CHAR_RE = /^[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]$/

/** Unicode notation of an invisible direction mark, such as `<U+202E>`; the same in every language. */
function codePointName(mark: string): string {
  return `<U+${mark.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}>`
}

function renderBidiNodes(value: string): ReactNode {
  if (!/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/.test(value)) return value
  return value.split(BIDI_SPLIT_RE).map((part, idx) => (
    BIDI_CHAR_RE.test(part)
      ? <span key={idx} className={css.bidiBadge}>{codePointName(part)}</span>
      : part
  ))
}

function BdiText({ text, className }: { readonly text: string; readonly className?: string | undefined }): ReactNode {
  return <bdi className={className}>{renderBidiNodes(text)}</bdi>
}

function parseEventBadge(startRaw: string | undefined, endRaw: string | undefined, zh: boolean, t: AppViewsT): {
  readonly dow?: string | undefined
  readonly dayNum?: string | undefined
  readonly timeLine: string
} {
  if (startRaw === undefined) return { timeLine: '' }
  const locale = zh ? 'zh-CN' : 'en-US'
  if (DATE_ONLY_RE.test(startRaw)) {
    const ms = Date.parse(`${startRaw}T00:00:00`)
    if (Number.isNaN(ms)) return { timeLine: startRaw }
    const dt = new Date(ms)
    const dow = new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(dt).toUpperCase()
    const dayNum = String(dt.getDate())
    return { dow, dayNum, timeLine: `${startRaw} · ${t('view.allDay')}` }
  }
  const startMs = Date.parse(startRaw)
  if (Number.isNaN(startMs)) {
    return { timeLine: endRaw === undefined ? startRaw : `${startRaw} – ${endRaw}` }
  }
  const startDt = new Date(startMs)
  const dow = new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(startDt).toUpperCase()
  const dayNum = String(startDt.getDate())
  const timeFmt = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false })
  const startClock = timeFmt.format(startDt)
  if (endRaw === undefined) return { dow, dayNum, timeLine: startClock }
  const endMs = Date.parse(endRaw)
  const endClock = Number.isNaN(endMs) ? endRaw : timeFmt.format(new Date(endMs))
  return { dow, dayNum, timeLine: `${startClock} – ${endClock}` }
}

function renderStructuredDraft(draft: DraftView, input: JsonValue, zh: boolean, t: AppViewsT): ReactNode | null {
  switch (draft.kind) {
    case 'message': {
      const targets = draft.to.map(field => readText(input, field)).filter((val): val is string => val !== undefined)
      const text = readText(input, draft.text)
      if (text === undefined && targets.length === 0) return null
      return (
        <div className={css.draftSurface}>
          {targets.length > 0 && (
            <div className={css.draftCrumbs}>
              {targets.map((target, idx) => (
                <span key={idx} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  {idx > 0 && <ChevronRight size={12} aria-hidden="true" />}
                  <BdiText text={target} className={idx === targets.length - 1 ? css.draftCrumbStrong : undefined} />
                </span>
              ))}
            </div>
          )}
          {text !== undefined && <div className={css.draftText}><BdiText text={text} /></div>}
        </div>
      )
    }
    case 'mail': {
      const to = readText(input, draft.to)
      const subject = readText(input, draft.subject)
      const text = readText(input, draft.text)
      if (to === undefined && subject === undefined && text === undefined) return null
      return (
        <div className={css.draftSurface}>
          {to !== undefined && (
            <div className={css.draftCrumbs}>
              <span>{t('draft.to')}:</span>
              <BdiText text={to} className={css.draftCrumbStrong} />
            </div>
          )}
          {subject !== undefined && <div className={css.draftTitle}><BdiText text={subject} /></div>}
          {text !== undefined && <div className={css.draftText}><BdiText text={text} /></div>}
        </div>
      )
    }
    case 'entry': {
      const place = readText(input, draft.place)
      const title = readText(input, draft.title)
      const text = readText(input, draft.text)
      const details = (draft.details ?? []).map(field => readText(input, field)).filter((val): val is string => val !== undefined)
      if (title === undefined && text === undefined) return null
      return (
        <div className={css.draftSurface}>
          {place !== undefined && <div className={css.draftCrumbs}><BdiText text={place} /></div>}
          {title !== undefined && <div className={css.draftTitle}><BdiText text={title} /></div>}
          {text !== undefined && <div className={css.draftText}><BdiText text={text} /></div>}
          {details.length > 0 && (
            <div className={css.itemDetails}>
              {details.map((item, idx) => <span key={idx}>{idx > 0 && ' · '}<BdiText text={item} /></span>)}
            </div>
          )}
        </div>
      )
    }
    case 'event': {
      const title = readText(input, draft.title)
      const startRaw = readText(input, draft.start)
      const endRaw = readText(input, draft.end)
      const place = readText(input, draft.place)
      if (title === undefined && startRaw === undefined) return null
      const badge = parseEventBadge(startRaw, endRaw, zh, t)
      const meta = [badge.timeLine, place].filter((part): part is string => part !== undefined && part !== '')
      return (
        <div className={`${css.draftSurface ?? ''} ${css.draftEvent ?? ''}`}>
          {badge.dow !== undefined && badge.dayNum !== undefined && (
            <div className={css.dayTile} aria-hidden="true">
              <span className={css.dayDow}>{badge.dow}</span>
              <span className={css.dayNum}>{badge.dayNum}</span>
            </div>
          )}
          <div className={css.itemMain}>
            {title !== undefined && <div className={css.draftTitle}><BdiText text={title} /></div>}
            {meta.length > 0 && <div className={css.itemDetails}><BdiText text={meta.join(' · ')} /></div>}
          </div>
        </div>
      )
    }
  }
}

function buildExactText(preview: string, input: JsonValue, emptyLabel: string): string {
  const serialized = typeof input === 'string' ? input : JSON.stringify(input, null, 2)
  const trimmedPreview = preview.trim()
  if (trimmedPreview !== '' && serialized !== '' && serialized !== '{}' && serialized !== 'null') {
    return trimmedPreview.includes(serialized) ? trimmedPreview : `${trimmedPreview}\n\n${serialized}`
  }
  if (trimmedPreview !== '') return trimmedPreview
  return serialized.trim() === '' ? emptyLabel : serialized
}

/**
 * Render a change preview card before approval (`message`, `mail`, `entry`, or `event`), falling back to the exact
 * preview text when no `DraftView` applies and always offering `"Show exact text"`.
 * @param props - optional `DraftView`, operation `input`, `preview` text, and app `accent`.
 * @returns the rendered draft block.
 */
export function DraftBlock(props: DraftBlockProps): ReactNode {
  const { draft, input, preview, accent } = props
  const { t, zh } = useAppViewsLocale(props.t)
  const [showExact, setShowExact] = useState(false)
  const style = useMemo(() => tintOf(accent), [accent])
  const structured = draft === undefined ? null : renderStructuredDraft(draft, input, zh, t)
  const directPreview = preview.trim() !== ''
    ? preview
    : (typeof input === 'string' ? input : JSON.stringify(input, null, 2)) || t('draft.empty')
  const exactFull = useMemo(() => buildExactText(preview, input, t('draft.empty')), [preview, input, t])

  return (
    <div className={`${css.root ?? ''} ${css.draftWrap ?? ''}`} style={style}>
      {structured ?? (
        <div className={css.draftSurface}>
          <div className={css.draftText}><BdiText text={directPreview} /></div>
        </div>
      )}
      <div className={css.exactBar}>
        <Button
          size="xs"
          variant="ghost"
          aria-expanded={showExact}
          onClick={() => { setShowExact(current => !current) }}
        >
          {t('draft.showExact')}
        </Button>
      </div>
      {showExact && <pre className={css.exactPre}>{renderBidiNodes(exactFull)}</pre>}
    </div>
  )
}
