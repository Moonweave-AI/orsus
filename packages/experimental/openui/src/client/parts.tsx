/** Renderers of the parts that show content. Forms are in `fields.tsx`, charts in `charts.tsx`. */

import { createContext, Fragment, useContext, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Button, IconRightUpOutlineRegular, IconCalendarOutlineRegular, IconCheckCircleOutlineRegular,
  IconChecklistOutlineRegular, IconClockOutlineRegular, IconDatabaseOutlineRegular, IconGlobeOutlineRegular,
  IconUsersOutlineRegular, ProgressTrack, Spark, StatCard, useMarkdownDelegate,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { StatCardProps } from '@moonweaveai/orsus-client-ui-primitives'
import type { ComponentRenderProps } from '@openuidev/react-lang'
import { useFormName, useIsStreaming, useTriggerAction } from '@openuidev/react-lang'
import { LIMITS } from '../schema.ts'
import { useBlock } from './context.ts'
import { childKey, list, number, record, text, webUrl } from './values.ts'
import css from './interface.module.css'

/** Props every part renderer receives. */
export type PartProps = ComponentRenderProps

/** Current nesting depth of parts inside one block. */
export const Depth = createContext(0)
/**
 * Draw child parts with keys that survive streaming, to the nesting limit.
 * @param props.values - a list of parsed values.
 * @param props.renderNode - the renderer's draw function.
 * @returns the drawn children, cut at the item limit with a note.
 */
export function Children({ values, renderNode }: { values: unknown; renderNode: PartProps['renderNode'] }): ReactNode {
  const { t } = useBlock()
  const depth = useContext(Depth)
  if (depth >= LIMITS.depth) return null
  const { items, cut } = list(values)
  return (
    <Depth.Provider value={depth + 1}>
      {items.map((child, index) => (
        <Fragment key={childKey(child, index)}>{renderNode(child)}</Fragment>
      ))}
      {cut > 0 && <span className={css.note}>{t('block.cut', { count: cut })}</span>}
    </Depth.Provider>
  )
}

/** A column, or a wrapping row. */
export function Stack({ props, renderNode }: PartProps): ReactNode {
  return (
    <div className={props.direction === 'row' ? css.row : css.column}>
      <Children values={props.children} renderNode={renderNode} />
    </div>
  )
}

/** Equal columns that fold on narrow screens. */
export function Grid({ props, renderNode }: PartProps): ReactNode {
  const columns = number(props.columns) ?? Math.min(4, Math.max(1, list(props.children).items.length))
  return (
    <div className={css.grid} data-columns={Math.min(4, Math.max(1, Math.round(columns)))}>
      <Children values={props.children} renderNode={renderNode} />
    </div>
  )
}

/** A titled section. It draws no box of its own: the block is the only box. */
export function Card({ props, renderNode }: PartProps): ReactNode {
  const title = text(props.title)
  return (
    <section className={css.column}>
      {title !== '' && <h4 className={css.section}>{title}</h4>}
      <Children values={props.children} renderNode={renderNode} />
    </section>
  )
}

/** A short title. */
export function Heading({ props }: PartProps): ReactNode {
  return <h4 className={props.size === 'section' ? css.section : css.title}>{text(props.text)}</h4>
}

/** Plain text. */
export function Text({ props }: PartProps): ReactNode {
  return <p className={props.tone === 'muted' ? `${css.text} ${css.muted}` : css.text}>{text(props.text, LIMITS.text)}</p>
}

const ICONS = {
  trend: IconRightUpOutlineRegular, list: IconChecklistOutlineRegular, people: IconUsersOutlineRegular,
  clock: IconClockOutlineRegular, calendar: IconCalendarOutlineRegular, data: IconDatabaseOutlineRegular,
  globe: IconGlobeOutlineRegular, check: IconCheckCircleOutlineRegular,
} as const

/** Longest the first count of a figure takes, in milliseconds. */
const COUNT_MS = 420

/**
 * Count the digits of a figure up once when it first arrives.
 * @param value - the figure as written.
 * @param enabled - false for stored answers and reduced motion.
 * @returns the text to show now.
 */
function useCountUp(value: string, enabled: boolean): string {
  const [progress, setProgress] = useState(() => (
    enabled && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1))
  const [first] = useState(progress)
  useEffect(() => {
    if (first === 1) return
    let frame = 0
    let start: number | undefined
    const step = (now: number) => {
      start ??= now
      const done = Math.min(1, (now - start) / COUNT_MS)
      setProgress(1 - (1 - done) ** 3)
      if (done < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => { cancelAnimationFrame(frame) }
  }, [first])
  if (progress === 1) return value
  // The first run of digits counts; grouping and decimals follow the written figure.
  return value.replace(/\d[\d,]*(\.\d+)?/, (digits, decimals: string | undefined) => {
    const places = decimals === undefined ? 0 : decimals.length - 1
    return (Number(digits.replaceAll(',', '')) * progress).toLocaleString('en-US', {
      minimumFractionDigits: places, maximumFractionDigits: places, useGrouping: digits.includes(','),
    })
  })
}

/** A written figure such as "1,782 calls": the words after the number are its unit. */
const UNIT = /^([^\d\s]*\d[\d.,]*%?[KMBkmb]?)\s+(\S.*)$/

/** A written change such as "+12% vs last week": sign, amount, and what it is compared with. */
const CHANGE = /^\s*([+\-−▲▼↑↓])\s*([\d.,]+\s*%?)\s*(.*)$/

/** Split the written change into the chip and the quiet words after it. */
function changeOf(change: string, tone: string): Pick<StatCardProps, 'change' | 'note'> {
  if (change === '') return {}
  const sentiment = tone === 'good' ? 'positive' : tone === 'bad' ? 'negative' : 'neutral'
  const match = CHANGE.exec(change)
  if (match === null) {
    return sentiment === 'neutral' ? { note: change } : { change: { trend: 'flat', text: change, sentiment, label: change } }
  }
  const [, sign = '', amount = '', rest = ''] = match
  const trend = '+▲↑'.includes(sign) ? 'up' : 'down'
  return { change: { trend, text: amount, sentiment, label: change }, ...(rest === '' ? {} : { note: rest }) }
}

/** One figure card with its change against before and a small line of earlier values. */
export function Stat({ props }: PartProps): ReactNode {
  const { t, entrance } = useBlock()
  const label = text(props.label)
  const value = useCountUp(text(props.value), entrance)
  const unit = UNIT.exec(value)
  const trend = list(props.trend, LIMITS.points).items.map(entry => number(entry) ?? 0)
  const Icon = Object.entries(ICONS).find(([name]) => name === props.icon)?.[1]
  return (
    <StatCard
      icon={Icon === undefined ? undefined : <Icon />}
      label={label}
      parts={[unit === null ? { value } : { value: unit[1] ?? value, unit: unit[2] }]}
      {...changeOf(text(props.change), text(props.tone))}
    >
      {trend.length > 1 ? (
        <Spark
          form="line"
          label={t('stat.history', { label })}
          points={trend.map(entry => ({ value: entry, text: entry.toLocaleString('en-US') }))}
        />
      ) : undefined}
    </StatCard>
  )
}

/** A share from 0 to 100. */
export function Progress({ props }: PartProps): ReactNode {
  const value = Math.round(Math.min(100, Math.max(0, number(props.value) ?? 0)))
  const label = text(props.label)
  const detail = text(props.detail)
  return (
    <div className={css.field}>
      <span className={css.between}><span>{label}</span><span className={css.meta}>{detail === '' ? `${value}%` : detail}</span></span>
      <ProgressTrack value={value / 100} label={label} valueText={detail === '' ? `${value}%` : detail} />
    </div>
  )
}

/** One thing that needs attention. */
export function Callout({ props }: PartProps): ReactNode {
  const title = text(props.title)
  const tone = text(props.tone) || 'info'
  return (
    <div className={css.callout} data-tone={tone} role="note">
      {title !== '' && <strong>{title}</strong>}
      <span>{text(props.text, LIMITS.text)}</span>
    </div>
  )
}

/** Ordered steps with their state. */
export function Steps({ props }: PartProps): ReactNode {
  const { t } = useBlock()
  return (
    <ol className={css.steps}>
      {list(props.items).items.map((item, index) => {
        const { title, detail, state } = record(item)
        const known = state === 'done' || state === 'current' ? state : 'todo'
        const more = text(detail, LIMITS.text)
        return (
          <li key={index} className={css.step} data-state={known} aria-current={known === 'current' ? 'step' : undefined}>
            <span className={css.marker} aria-hidden="true">{known === 'done' ? '✓' : index + 1}</span>
            <span className={css.stepText}>
              <span>{text(title)}<span className={css.hidden}>{` (${t(`steps.${known}`)})`}</span></span>
              {more !== '' && <span className={css.meta}>{more}</span>}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

/** A bulleted or numbered list. */
export function List({ props, renderNode }: PartProps): ReactNode {
  const { t } = useBlock()
  const depth = useContext(Depth)
  if (depth >= LIMITS.depth) return null
  const { items, cut } = list(props.items)
  const Tag = props.ordered === true ? 'ol' : 'ul'
  return (
    <Depth.Provider value={depth + 1}>
      <Tag className={css.list}>
        {items.map((item, index) => (
          <li key={childKey(item, index)}>{typeof item === 'object' ? renderNode(item) : text(item, LIMITS.text)}</li>
        ))}
      </Tag>
      {cut > 0 && <span className={css.note}>{t('block.cut', { count: cut })}</span>}
    </Depth.Provider>
  )
}

/** A short status word. */
export function Badge({ props }: PartProps): ReactNode {
  return (
    <span className={css.badge}>
      <span className={css.dot} data-tone={text(props.tone) || 'neutral'} aria-hidden="true" />
      {text(props.label)}
    </span>
  )
}

/** A picture from a checked address; other addresses show the description. */
export function Picture({ props }: PartProps): ReactNode {
  const { holdRemoteImages } = useMarkdownDelegate()
  const [shownUrl, setShownUrl] = useState<string | null>(null)
  const url = webUrl(props.url)
  const alt = text(props.alt)
  if (url === undefined) return <span className={css.meta}>{alt}</span>
  if (holdRemoteImages !== undefined && shownUrl !== url) {
    return (
      <Button type="button" size="xs" variant="secondary" onClick={() => { setShownUrl(url) }}>
        {holdRemoteImages(new URL(url).host, alt)}
      </Button>
    )
  }
  return <img className={css.image} src={url} alt={alt} loading="lazy" referrerPolicy="no-referrer" />
}

/** A link to a checked address; other addresses show the label. */
export function Link({ props }: PartProps): ReactNode {
  const { openUrl } = useBlock()
  const url = webUrl(props.url)
  const label = text(props.label)
  if (url === undefined) return <span>{label}</span>
  return (
    <a
      className={css.link}
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
        event.preventDefault()
        openUrl(url)
      }}
    >
      {label}
    </a>
  )
}

type ButtonPlan =
  | { readonly kind: 'default' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'single'; readonly action: Readonly<Record<string, unknown>>; readonly openHost?: string | undefined }

function inspectButtonAction(raw: unknown): ButtonPlan {
  if (raw === undefined || raw === null) return { kind: 'default' }
  if (typeof raw !== 'object' || Array.isArray(raw)) return { kind: 'refused' }
  const act = record(raw)
  if ('steps' in act) {
    if (!Array.isArray(act.steps) || act.steps.length !== 1) return { kind: 'refused' }
    const step = record(act.steps[0])
    if (step.type === 'open_url') {
      const url = webUrl(step.url)
      return { kind: 'single', action: act, ...(url === undefined ? {} : { openHost: new URL(url).host }) }
    }
    if (step.type === 'continue_conversation' || step.type === 'custom_action') return { kind: 'single', action: act }
    return { kind: 'refused' }
  }
  if (act.type === 'open_url') {
    const url = webUrl(act.url ?? record(act.params).url)
    return { kind: 'single', action: act, ...(url === undefined ? {} : { openHost: new URL(url).host }) }
  }
  return { kind: 'single', action: act }
}

/** A button. What it does is decided by the block when it is pressed. */
export function ActionButton({ props }: PartProps): ReactNode {
  const { t, canSay, refuse } = useBlock()
  const trigger = useTriggerAction()
  const formName = useFormName()
  const streaming = useIsStreaming()
  const label = text(props.label)
  const variant = props.variant === 'primary' || props.variant === 'ghost' ? props.variant : 'secondary'
  const plan = inspectButtonAction(props.action)
  const openHost = plan.kind === 'single' ? plan.openHost : undefined
  const description = openHost === undefined ? undefined : t('action.opens', { host: openHost })
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      icon={openHost === undefined ? undefined : <IconRightUpOutlineRegular aria-hidden="true" />}
      title={description}
      aria-description={description}
      disabled={streaming || !canSay}
      onClick={() => {
        if (plan.kind === 'refused') {
          refuse()
          return
        }
        void trigger(label, formName, plan.kind === 'single' ? plan.action : undefined)
      }}
    >
      {label}
    </Button>
  )
}
