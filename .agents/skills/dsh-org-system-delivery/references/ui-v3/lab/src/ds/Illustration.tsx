/** Illustration: composed SVG scenes (moon / orbit motif) drawn from tokens only, for empty states, onboarding and errors. */
import { useId, type ReactNode } from 'react'
import { cx } from './cx.ts'
import css from './Illustration.module.css'

/** Domain scenes. */
export type IllustrationVariant =
  | 'tasks' | 'agents' | 'automations' | 'signals' | 'dashboards' | 'docs'
  | 'inbox-zero' | 'search-none' | 'offline' | 'error' | 'goals' | 'people'

/** Every variant, for catalogs and pickers. */
export const illustrationVariants: readonly IllustrationVariant[] = ['tasks', 'agents', 'automations', 'signals', 'dashboards', 'docs', 'inbox-zero', 'search-none', 'offline', 'error', 'goals', 'people']

const hue: Record<IllustrationVariant, string> = {
  tasks: 'indigo', agents: 'violet', automations: 'amber', signals: 'sky', dashboards: 'emerald', docs: 'orange',
  'inbox-zero': 'emerald', 'search-none': 'slate', offline: 'slate', error: 'rose', goals: 'fuchsia', people: 'teal',
}

function Glyph({ variant }: { variant: IllustrationVariant }): ReactNode {
  const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  switch (variant) {
    case 'tasks': return <g {...p}><rect x="-14" y="-15" width="28" height="30" rx="6" /><path d="m-7 -2 4 4 8 -9" /><path d="M-7 9h14" strokeOpacity=".5" /></g>
    case 'agents': return <g {...p}><rect x="-14" y="-10" width="28" height="22" rx="8" /><path d="M0 -10v-6" /><circle cx="0" cy="-18" r="2.2" fill="currentColor" /><circle cx="-6" cy="0" r="1.8" fill="currentColor" stroke="none" /><circle cx="6" cy="0" r="1.8" fill="currentColor" stroke="none" /><path d="M-5 6h10" /></g>
    case 'automations': return <g {...p}><path d="M3 -17 -9 3h10l-4 14 14 -21H4z" /></g>
    case 'signals': return <g {...p}><circle cx="0" cy="4" r="3" fill="currentColor" stroke="none" /><path d="M-8 -3a11 11 0 0 1 16 0" /><path d="M-14 -9a19 19 0 0 1 28 0" /></g>
    case 'dashboards': return <g {...p}><path d="M-14 14V-2M-5 14V-12M4 14V4M13 14V-6" strokeWidth="5" /></g>
    case 'docs': return <g {...p}><path d="M-11 -16h14l9 9v23H-11z" /><path d="M3 -16v9h9" /><path d="M-5 2h12M-5 9h8" strokeOpacity=".6" /></g>
    case 'inbox-zero': return <g {...p}><circle cx="0" cy="0" r="15" /><path d="m-7 0 5 5 10 -11" strokeWidth="3" /></g>
    case 'search-none': return <g {...p}><circle cx="-3" cy="-3" r="12" /><path d="m6 6 10 10" strokeWidth="3" /><path d="M-8 -3h10" strokeOpacity=".6" /></g>
    case 'offline': return <g {...p}><path d="M-14 8h22a7 7 0 0 0 1 -14 10 10 0 0 0 -19 -3 8 8 0 0 0 -4 17z" /><path d="m-12 -14 26 30" strokeWidth="3" /></g>
    case 'error': return <g {...p}><path d="M0 -16 16 12H-16z" /><path d="M0 -6v9" /><circle cx="0" cy="8.5" r="1.4" fill="currentColor" stroke="none" /></g>
    case 'goals': return <g {...p}><circle cx="0" cy="0" r="15" /><circle cx="0" cy="0" r="8" /><circle cx="0" cy="0" r="2" fill="currentColor" stroke="none" /></g>
    case 'people': return <g {...p}><circle cx="-6" cy="-6" r="6" /><path d="M-17 14a11 11 0 0 1 22 0" /><circle cx="9" cy="-3" r="4.5" strokeOpacity=".6" /><path d="M13 12a8 8 0 0 1 6 -2" strokeOpacity=".6" /></g>
  }
}

/**
 * Render a scene: soft gradient disc, two orbit rings, stars, a raised object tile with the variant glyph.
 * Decorative by default (aria-hidden); pass `label` to expose it as an image.
 * @param props.variant - which domain scene.
 * @param props.size - rendered width/height in px (default 140; designed on a 160 box).
 */
export function Illustration({ variant, size = 140, label, className }: { variant: IllustrationVariant; size?: number; label?: string; className?: string | undefined }) {
  const id = useId()
  const h = hue[variant]
  const celebrate = variant === 'inbox-zero'
  return (
    <svg className={cx(css.svg, className)} width={size} height={size} viewBox="0 0 160 160" style={{ '--ds-ill': `var(--dsx-cat-${h})`, '--ds-ill-text': `var(--dsx-cat-${h}-text)`, '--ds-ill-tint': `var(--dsx-cat-${h}-tint)` } as React.CSSProperties}
      {...(label !== undefined ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })} data-variant={variant}>
      <defs>
        <radialGradient id={`${id}-disc`} cx="50%" cy="38%" r="70%">
          <stop offset="0" stopColor="var(--ds-ill)" stopOpacity="0.30" />
          <stop offset="1" stopColor="var(--ds-ill)" stopOpacity="0.04" />
        </radialGradient>
        <linearGradient id={`${id}-moon`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--ds-ill)" stopOpacity="0.9" />
          <stop offset="1" stopColor="var(--dsx-cat-violet)" stopOpacity="0.9" />
        </linearGradient>
      </defs>
      <circle cx="80" cy="82" r="62" fill={`url(#${id}-disc)`} />
      <circle className={css.ring} cx="80" cy="82" r="62" />
      <ellipse className={css.orbit} cx="80" cy="82" rx="76" ry="26" transform="rotate(-24 80 82)" />
      <circle cx="141" cy="56" r="7" fill={`url(#${id}-moon)`} />
      <circle cx="19" cy="108" r="4" fill="var(--ds-ill)" fillOpacity="0.55" />
      <circle className={css.star} cx="30" cy="40" r="2" />
      <circle className={css.star} cx="128" cy="124" r="2.4" />
      <path className={css.spark} d="M118 28v8M114 32h8" />
      <path className={css.spark} d="M36 128v6M33 131h6" />
      {celebrate && <g className={css.confetti}><rect x="40" y="22" width="6" height="3" rx="1" transform="rotate(30 43 23)" /><rect x="112" y="18" width="3" height="6" rx="1" transform="rotate(-20 113 21)" /><circle cx="22" cy="74" r="2.4" /><rect x="136" y="92" width="6" height="3" rx="1" transform="rotate(50 139 93)" /><circle cx="96" cy="14" r="2" /></g>}
      <rect className={css.shadowTile} x="50" y="56" width="60" height="60" rx="16" />
      <rect className={css.tile} x="50" y="52" width="60" height="60" rx="16" />
      <g className={css.glyph} transform="translate(80 82)"><Glyph variant={variant} /></g>
    </svg>
  )
}
