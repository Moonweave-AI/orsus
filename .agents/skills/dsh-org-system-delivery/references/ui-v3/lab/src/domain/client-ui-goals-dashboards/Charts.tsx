/**
 * Dashboard charts (P24): line, bar, donut and heatmap as plain SVG. Hairline gridlines, 12px tabular axis labels,
 * direct value labels instead of legends, series colours from the accent / agent / info / warn / success tokens.
 * Lands in `client-ui-goals-dashboards` (Dashboards). Decorative graphics carry a text summary through `aria-label`.
 */
import { useId } from 'react'
import { useFormat, useT } from '../../i18n/index.ts'
import css from './Charts.module.css'

const SERIES = ['var(--dsx-accent-fill)', 'var(--dsx-agent-ring)', 'var(--dsx-info-dot)', 'var(--dsx-warn-dot)', 'var(--dsx-success-dot)']
const W = 560
const H = 200
const PAD = { l: 36, r: 56, t: 14, b: 26 }

const niceMax = (v: number): number => { const p = 10 ** Math.floor(Math.log10(Math.max(v, 1))); return Math.ceil(v / p) * p }
/** Currency symbols lead the number; other units trail it. */
const withUnit = (n: string, unit: string): string => (unit === '$' ? '$' + n : n + unit)
const compact = (n: number, lang: 'en' | 'zh'): string => new Intl.NumberFormat(lang === 'zh' ? 'zh-CN' : 'en', { notation: 'compact', maximumFractionDigits: 1 }).format(n)

/** Axis labels for the last N days ending today, spaced to avoid overlap. */
function useDayLabels(n: number): string[] {
  const f = useFormat()
  return Array.from({ length: n }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - (n - 1 - i)); return f.date(d, 'monthDay') })
}

function Axes({ max, ticks = 4, lang }: { max: number; ticks?: number; lang: 'en' | 'zh' }) {
  return (
    <g className={css.grid}>
      {Array.from({ length: ticks + 1 }, (_, i) => { const y = PAD.t + ((H - PAD.t - PAD.b) * i) / ticks; return <g key={i}><line x1={PAD.l} x2={W - PAD.r} y1={y} y2={y} /><text x={PAD.l - 6} y={y + 4} textAnchor="end">{compact(max - (max * i) / ticks, lang)}</text></g> })}
    </g>
  )
}

export function LineChart({ data, labels, unit = '', prior }: { data: readonly number[]; labels?: readonly string[] | undefined; unit?: string; prior?: readonly number[] }) {
  const f = useFormat()
  const t = useT()
  const id = useId()
  const days = useDayLabels(data.length)
  const lab = labels ?? days
  const max = niceMax(Math.max(...data, ...(prior ?? [0])))
  const x = (i: number): number => PAD.l + (i / Math.max(1, data.length - 1)) * (W - PAD.l - PAD.r)
  const y = (v: number): number => PAD.t + (1 - v / max) * (H - PAD.t - PAD.b)
  const line = data.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ')
  const last = data.length - 1
  const hi = data.indexOf(Math.max(...data))
  const step = Math.ceil(data.length / 6)
  return (
    <svg className={css.svg} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('charts.line', { from: f.num(data[0] ?? 0), to: f.num(data[last] ?? 0), max: f.num(Math.max(...data)) })}>
      <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={SERIES[0]} stopOpacity="0.14" /><stop offset="1" stopColor={SERIES[0]} stopOpacity="0" /></linearGradient></defs>
      <Axes max={max} lang={f.lang} />
      {prior && <path d={prior.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ')} className={css.prior} />}
      <path d={`${line} L${x(last)} ${H - PAD.b} L${x(0)} ${H - PAD.b} Z`} fill={`url(#${id})`} />
      <path d={line} className={css.line} stroke={SERIES[0]} />
      {lab.map((l, i) => ((i % step === 0 && last - i >= step) || i === last) && <text key={i} className={css.axis} x={x(i)} y={H - 8} textAnchor={i === 0 ? 'start' : i === last ? 'end' : 'middle'}>{l}</text>)}
      <circle cx={x(last)} cy={y(data[last] ?? 0)} r="3.5" fill={SERIES[0]} />
      <text className={css.direct} x={x(last) + 8} y={y(data[last] ?? 0) + 4}>{withUnit(f.num(data[last] ?? 0), unit)}</text>
      {hi !== last && <g><circle cx={x(hi)} cy={y(data[hi] ?? 0)} r="3" fill="var(--dsx-surface)" stroke={SERIES[0]} strokeWidth="1.5" /><text className={css.note} x={x(hi)} y={y(data[hi] ?? 0) - 8} textAnchor="middle">{f.num(data[hi] ?? 0)}</text></g>}
    </svg>
  )
}

export function BarChart({ data, labels, unit = '' }: { data: readonly number[]; labels?: readonly string[] | undefined; unit?: string }) {
  const f = useFormat()
  const t = useT()
  const days = useDayLabels(data.length)
  const lab = labels ?? days
  const max = niceMax(Math.max(...data))
  const slot = (W - PAD.l - PAD.r) / data.length
  const bw = Math.min(28, slot * 0.6)
  const step = Math.ceil(data.length / 8)
  const top = data.indexOf(Math.max(...data))
  return (
    <svg className={css.svg} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('charts.bar', { n: data.length, max: f.num(Math.max(...data)) })}>
      <Axes max={max} lang={f.lang} />
      {data.map((v, i) => {
        const h = (v / max) * (H - PAD.t - PAD.b)
        const cx = PAD.l + slot * i + slot / 2
        return (
          <g key={i}>
            <rect x={cx - bw / 2} y={H - PAD.b - h} width={bw} height={h} rx="3" fill={SERIES[0]} opacity={i === top ? 1 : 0.55}><title>{`${lab[i] ?? ''}: ${withUnit(f.num(v), unit)}`}</title></rect>
            {(data.length <= 8 || i === top) && <text className={css.value} x={cx} y={H - PAD.b - h - 5} textAnchor="middle">{withUnit(f.num(v), unit)}</text>}
            {i % step === 0 && <text className={css.axis} x={cx} y={H - 8} textAnchor="middle">{lab[i]}</text>}
          </g>
        )
      })}
    </svg>
  )
}

export function Donut({ data, labels, unit = '' }: { data: readonly number[]; labels?: readonly string[] | undefined; unit?: string }) {
  const f = useFormat()
  const t = useT()
  const total = data.reduce((a, b) => a + b, 0) || 1
  const R = 62
  const C = 2 * Math.PI * R
  let acc = 0
  const lab = labels ?? data.map((_, i) => String.fromCharCode(65 + i))
  return (
    <div className={css.donut} role="img" aria-label={t('charts.donut', { n: data.length, top: lab[data.indexOf(Math.max(...data))] ?? '' })}>
      <svg viewBox="0 0 160 160" className={css.donutSvg}>
        <circle cx="80" cy="80" r={R} fill="none" stroke="var(--dsx-sunken)" strokeWidth="18" />
        {data.map((v, i) => { const len = (v / total) * C; const el = <circle key={i} cx="80" cy="80" r={R} fill="none" stroke={SERIES[i % SERIES.length]} strokeWidth="18" strokeDasharray={`${Math.max(0, len - 2)} ${C}`} strokeDashoffset={-acc} transform="rotate(-90 80 80)"><title>{`${lab[i]}: ${f.num(v)}${unit}`}</title></circle>; acc += len; return el })}
        <text x="80" y="78" textAnchor="middle" className={css.donutTotal}>{withUnit(compact(total, f.lang), unit)}</text>
        <text x="80" y="96" textAnchor="middle" className={css.axis}>{t('charts.total')}</text>
      </svg>
      <ul className={css.legend}>
        {data.map((v, i) => <li key={i}><i style={{ '--c': SERIES[i % SERIES.length] } as React.CSSProperties} /><span className={css.legendName}>{lab[i]}</span><b>{withUnit(f.num(v), unit)}</b><span className={css.pct}>{Math.round((v / total) * 100)}%</span></li>)}
      </ul>
    </div>
  )
}

export function Heatmap({ data, unit = '' }: { data: readonly number[]; unit?: string }) {
  const f = useFormat()
  const t = useT()
  const cols = Math.ceil(data.length / 7)
  const max = Math.max(...data, 1)
  const cell = 22
  const gap = 4
  const left = 34
  const wd = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(f.lang === 'zh' ? 'zh-CN' : 'en', { weekday: 'short' }).format(new Date(2024, 0, 1 + i)))
  const peak = data.indexOf(max)
  return (
    <div className={css.heat}>
      <svg viewBox={`0 0 ${left + cols * (cell + gap)} ${7 * (cell + gap) + 18}`} role="img" aria-label={t('charts.heat', { max: f.num(max) })} className={css.svg}>
        {wd.map((d, r) => <text key={r} className={css.axis} x={left - 6} y={r * (cell + gap) + cell / 2 + 4} textAnchor="end">{r % 2 === 0 ? d : ''}</text>)}
        {data.map((v, i) => { const c = Math.floor(i / 7); const r = i % 7; return <rect key={i} x={left + c * (cell + gap)} y={r * (cell + gap)} width={cell} height={cell} rx="4" fill="var(--dsx-accent-fill)" opacity={0.08 + 0.92 * (v / max)} stroke={i === peak ? 'var(--dsx-text-1)' : 'none'} strokeWidth="1.5"><title>{`${wd[r]}: ${f.num(v)}${unit}`}</title></rect> })}
        {Array.from({ length: cols }, (_, c) => <text key={c} className={css.axis} x={left + c * (cell + gap) + cell / 2} y={7 * (cell + gap) + 12} textAnchor="middle">{t('charts.week', { n: c + 1 })}</text>)}
      </svg>
      <div className={css.heatKey}><span>{t('charts.less')}</span><i /><span>{t('charts.more')}</span><b>{t('charts.peak', { v: f.num(max) + unit })}</b></div>
    </div>
  )
}
