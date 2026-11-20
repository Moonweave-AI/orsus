/** Funnel: stage columns joined by tapering connectors, with value, share of the first stage and step conversion. */
import { useId, useState, type KeyboardEvent } from 'react'
import { useFormat, useT } from '../../i18n/index.ts'
import { ChartShell } from './Frame.tsx'
import { seriesColor } from './palette.ts'
import { fit, roundedBar } from './scales.ts'
import type { ChartCommon, ValueFormat } from './types.ts'
import css from './charts.module.css'

/** One funnel stage. */
export interface FunnelStage { id: string; label: string; value: number }

/** Props of {@link Funnel}. */
export interface FunnelProps extends ChartCommon {
  stages: readonly FunnelStage[]
  color?: string | undefined
  format?: ValueFormat | undefined
}

const TOP = 44
const BOTTOM = 28

/** Funnel chart for pipelines (for example hiring: applied, screened, interview, offer, hired). */
export function Funnel({ stages, color, format, height = 260, ariaLabel, className, loading, emptyLabel }: FunnelProps) {
  const gid = useId().replace(/:/g, '')
  const t = useT()
  const f = useFormat()
  const [active, setActive] = useState<number | null>(null)
  const fmt = format ?? ((v: number) => f.num(v))
  const pct = (v: number): string => f.num(v, { style: 'percent', maximumFractionDigits: 0 })
  const c = seriesColor(0, color)
  const first = stages[0]?.value ?? 0
  const share = (i: number): number => (first === 0 ? 0 : (stages[i] as FunnelStage).value / first)
  const step = (i: number): number => (i === 0 ? 1 : (stages[i - 1] as FunnelStage).value === 0 ? 0 : (stages[i] as FunnelStage).value / (stages[i - 1] as FunnelStage).value)
  const summary = ariaLabel ?? t('charts.summary', { kind: t('charts.kind.funnel'), points: stages.length, series: stages.map((s) => `${s.label} ${fmt(s.value)}`).join('; ') })
  const n = stages.length
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(n - 1, (a ?? -1) + 1)) }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, (a ?? n) - 1)) }
    else if (e.key === 'Escape') setActive(null)
  }
  const geo = (W: number) => {
    const col = W / Math.max(1, n)
    const bw = Math.min(col * 0.56, 96)
    const base = height - BOTTOM
    const barH = (i: number): number => Math.max(2, share(i) * (base - TOP))
    return { col, bw, base, barH, x: (i: number): number => col * i + (col - bw) / 2 }
  }
  return (
    <ChartShell height={height} ariaLabel={summary} loading={loading} empty={n === 0 || first === 0} emptyLabel={emptyLabel} className={className}
      onKey={onKey} onFocusPlot={() => { setActive(0) }} onBlurPlot={() => { setActive(null) }} onLeave={() => { setActive(null) }}
      live={active === null ? undefined : `${stages[active]?.label ?? ''}: ${fmt(stages[active]?.value ?? 0)}`}
      tip={(W) => {
        if (active === null) return null
        const g = geo(W)
        const s = stages[active] as FunnelStage
        const rows = [{ label: t('charts.funnel.first', { pct: pct(share(active)) }), value: fmt(s.value), color: c }]
        if (active > 0) rows.push({ label: t('charts.funnel.step', { pct: pct(step(active)) }), value: '', color: 'transparent' })
        return { x: g.x(active) + g.bw, y: g.base - g.barH(active) / 2, title: s.label, rows }
      }}
      table={{ caption: summary, head: [t('charts.funnel.stage'), t('charts.value'), t('charts.share')], rows: stages.map((s, i) => [s.label, fmt(s.value), pct(share(i))]) }}>
      {(W) => {
        const g = geo(W)
        return (
          <svg className={css.svg} width={W} height={height} viewBox={`0 0 ${W} ${height}`} aria-hidden="true" onPointerLeave={() => { setActive(null) }}>
            <defs>
              <linearGradient id={`${gid}b`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={c} /><stop offset="1" stopColor={c} stopOpacity="0.72" /></linearGradient>
              <linearGradient id={`${gid}c`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={c} stopOpacity="0.2" /><stop offset="1" stopColor={c} stopOpacity="0.02" /></linearGradient>
            </defs>
            {stages.map((s, i) => {
              const x = g.x(i)
              const h = g.barH(i)
              const nxt = stages[i + 1] !== undefined ? g.barH(i + 1) : null
              return (
                <g key={s.id} className={css.funnelCol} data-dim={active !== null && active !== i || undefined} onPointerEnter={() => { setActive(i) }}>
                  <rect className={css.track} x={x} y={TOP} width={g.bw} height={g.base - TOP} rx={6} />
                  {nxt !== null && <path className={css.fadeIn} style={{ '--i': i } as React.CSSProperties} d={`M${x + g.bw} ${g.base - h}L${g.x(i + 1)} ${g.base - nxt}V${g.base}H${x + g.bw}Z`} fill={`url(#${gid}c)`} />}
                  <path className={css.grow} style={{ '--i': i } as React.CSSProperties} d={roundedBar(x, g.base - h, g.bw, h, 6)} fill={`url(#${gid}b)`} />
                  <text className={css.valueLabels} x={x + g.bw / 2} y={g.base - h - 22} textAnchor="middle">{fmt(s.value)}</text>
                  <text className={css.axis} x={x + g.bw / 2} y={g.base - h - 8} textAnchor="middle">{i === 0 ? '100%' : pct(share(i))}</text>
                  <text className={css.axis} x={x + g.bw / 2} y={height - 8} textAnchor="middle">{fit(s.label, g.col)}</text>
                </g>
              )
            })}
          </svg>
        )
      }}
    </ChartShell>
  )
}
