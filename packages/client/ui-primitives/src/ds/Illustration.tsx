/** Illustration: line art for empty and failed pages. The front object is bright, layers behind it fade, one detail has the accent. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import css from './Illustration.module.css'

/** Every illustration variant in display order. */
export const ILLUSTRATION_VARIANTS = [
  'tasks', 'agents', 'automations', 'signals', 'docs', 'inbox-zero', 'search-none', 'offline', 'error', 'goals', 'people',
  'folder', 'trusted-folder', 'approvals', 'keys', 'apps', 'skills', 'calendar', 'messages', 'memory', 'history', 'trash',
  'code', 'computer', 'locked', 'missing',
] as const

/** Domain scenes supported by {@link Illustration}. */
export type IllustrationVariant = (typeof ILLUSTRATION_VARIANTS)[number]

/** Distance of an object from the viewer: 1 is the front object, 4 the faintest layer. */
type Depth = 1 | 2 | 3 | 4
const TONE: Record<Depth, string | undefined> = { 1: css.near, 2: css.mid, 3: css.far, 4: css.ghost }

/** Isometric planes: the ground, and the two upright faces that look right and left. */
const PLANES = { ground: '0.866 0.5 -0.866 0.5', right: '0.866 -0.5 0 1', left: '0.866 0.5 0 1' } as const

/** Place children on a plane; `x`, `y`, and `z` are scene units with the origin at the center of the ground. */
function On({ plane = 'ground', x = 0, y = 0, z = 0, children }: {
  plane?: keyof typeof PLANES
  x?: number
  y?: number
  z?: number
  children: ReactNode
}) {
  return <g transform={`matrix(${PLANES[plane]} ${(x - y) * 0.866} ${(x + y) * 0.5 - z})`}>{children}</g>
}

/** A rounded card lying at height `z`, `h` thick, with details drawn on its top face. */
function Slab({ x = 0, y = 0, z = 0, w = 72, d = 72, h = 4, r = 7, depth = 1, children }: {
  x?: number
  y?: number
  z?: number
  w?: number
  d?: number
  h?: number
  r?: number
  depth?: Depth
  children?: ReactNode
}) {
  const tone = clsx(css.face, TONE[depth])
  const face = <rect className={tone} x={-w / 2} y={-d / 2} width={w} height={d} rx={r} />
  // The outline between both faces touches the round corners where the projection is widest.
  const side = ((w + d) / 2 - 0.586 * r) * 0.866
  const [cx, cy, slope] = [(x - y) * 0.866, (x + y) * 0.5 - z, (w - d) * 0.25]
  return (
    <>
      <On x={x} y={y} z={z}>{face}</On>
      <path className={TONE[depth]} d={`M${cx - side} ${cy - slope}v${-h}M${cx + side} ${cy + slope}v${-h}`} />
      <On x={x} y={y} z={z + h}>{face}{children}</On>
    </>
  )
}

/** The fading layers under a front object, from the faintest at the bottom upwards. */
function Under({ w = 72, d = 72, step = 9 }: { w?: number; d?: number; step?: number }) {
  return <><Slab w={w} d={d} z={0} depth={4} /><Slab w={w} d={d} z={step} depth={3} /><Slab w={w} d={d} z={step * 2} depth={2} /></>
}

/** A sign on a lying face, turned so that it reads upright for the viewer. */
function Sign({ children }: { children: ReactNode }) {
  return <g transform="rotate(-45) scale(.9 1.12)">{children}</g>
}

/** The object that rises a little when the page appears. */
function Lift({ children }: { children: ReactNode }) {
  return <g className={css.lift}>{children}</g>
}

/** An upright sheet standing on the ground, facing left. */
function Sheet({ x = 0, y = 0, z = 0, w = 52, h = 66, depth = 1, dashed = false, children }: {
  x?: number
  y?: number
  z?: number
  w?: number
  h?: number
  depth?: Depth
  dashed?: boolean
  children?: ReactNode
}) {
  return (
    <On plane="left" x={x} y={y} z={z}>
      <rect className={clsx(css.face, dashed ? css.dashed : TONE[depth])} x={-w / 2} y={-h} width={w} height={h} rx={6} />
      {children}
    </On>
  )
}

/** Text lines on a face; each entry is x, y, and length. */
function Lines({ at, depth = 3 }: { at: readonly (readonly [number, number, number])[]; depth?: Depth }) {
  return <>{at.map(([x, y, length]) => <path key={`${x} ${y}`} className={TONE[depth]} d={`M${x} ${y}h${length}`} />)}</>
}

/** A person as a playing piece: a rounded body with a head. */
function Piece({ x, y, depth = 1 }: { x: number; y: number; depth?: Depth }) {
  const tone = clsx(css.face, TONE[depth])
  return (
    <g transform={`translate(${(x - y) * 0.866} ${(x + y) * 0.5})`}>
      <path className={tone} d="M-13 0v-15a13 13 0 0 1 26 0V0a13 6.5 0 0 1-26 0z" />
      <circle className={tone} cx="0" cy="-38" r="9.5" />
    </g>
  )
}

/** An upright folder with its tab, facing left. */
function Folder({ x = 0, y = 0, z = 0, depth = 1, children }: { x?: number; y?: number; z?: number; depth?: Depth; children?: ReactNode }) {
  return (
    <On plane="left" x={x} y={y} z={z}>
      <path className={clsx(css.face, TONE[depth])} d="M-32 -46a5 5 0 0 1 5 -5h15l7 8h32a5 5 0 0 1 5 5V-5a5 5 0 0 1 -5 5h-54a5 5 0 0 1 -5 -5z" />
      {children}
    </On>
  )
}

/** A cube standing on the ground. */
function Cube({ x = 0, y = 0, z = 0, size = 28, depth = 1 }: { x?: number; y?: number; z?: number; size?: number; depth?: Depth }) {
  const tone = clsx(css.face, TONE[depth])
  const half = size / 2
  return (
    <>
      <On plane="left" x={x - half} y={y + half} z={z}><rect className={tone} y={-size} width={size} height={size} rx={3} /></On>
      <On plane="right" x={x + half} y={y + half} z={z}><rect className={tone} y={-size} width={size} height={size} rx={3} /></On>
      <On x={x} y={y} z={z + size}><rect className={tone} x={-half} y={-half} width={size} height={size} rx={3} /></On>
    </>
  )
}

const SHIELD = 'M0 -22 18 -15V0c0 12 -8 19 -18 23C-10 19 -18 12 -18 0V-15z'

function Scene({ variant }: { variant: IllustrationVariant }): ReactNode {
  switch (variant) {
    case 'tasks': return (
      <>
        <Under />
        <Lift>
          <Slab z={40}>
            <rect className={css.accent} x={-26} y={-23} width={12} height={12} rx={2.5} /><path className={css.accent} d="m-23 -17 2.5 2.5 4.5 -5" />
            <rect className={css.near} x={-26} y={-3} width={12} height={12} rx={2.5} />
            <Lines depth={2} at={[[-6, -17, 30], [-6, 3, 22], [-26, 23, 40]]} />
          </Slab>
        </Lift>
      </>
    )
    case 'agents': return (
      <>
        <Slab w={84} d={84} depth={4} /><Slab w={84} d={84} z={9} depth={3} />
        <Lift>
          <Cube z={16} size={42} />
          <On plane="left" x={-21} y={21} z={16}><path className={css.accent} d="M14 -27v6M28 -27v6" /><path className={css.near} d="M14 -11h14" /></On>
          <path className={css.mid} d="M0 -58v-13" /><circle className={clsx(css.face, css.accent)} cx="0" cy="-75" r="4" />
        </Lift>
      </>
    )
    case 'automations': return (
      <>
        <Under />
        <Lift><Slab z={40}><path className={css.accent} d="M5 -26 -16 4H-1l-4 22 21 -30H1z" /></Slab></Lift>
      </>
    )
    case 'signals': return (
      <>
        <Slab depth={4}><circle className={css.ghost} r="28" /></Slab>
        <On z={16}><circle className={css.far} r="28" /></On><On z={28}><circle className={css.mid} r="19" /></On>
        <Lift><path className={css.near} d="M0 -8v-34" /><On z={44}><circle className={clsx(css.face, css.accent)} r="8" /></On></Lift>
      </>
    )
    case 'docs': return (
      <>
        <Sheet x={26} y={-30} depth={4} /><Sheet x={13} y={-15} depth={3} /><Sheet depth={2} />
        <Lift><Sheet x={-17} y={19} z={3}><path className={css.accent} d="M-17 -52h16" /><Lines depth={2} at={[[-17, -39, 34], [-17, -28, 34], [-17, -17, 21]]} /></Sheet></Lift>
      </>
    )
    case 'inbox-zero': return (
      <>
        <Slab w={80} d={80} depth={4} /><Slab w={80} d={80} z={9} depth={3} />
        <Slab w={80} d={80} z={18} h={9} depth={1}><rect className={css.mid} x={-31} y={-31} width={62} height={62} rx={5} /><path className={css.mid} d="M-31 7h16l6 10h18l6 -10h16" /></Slab>
        <Lift><path className={css.accent} d="m-15 -47 10 10 20 -22" /></Lift>
      </>
    )
    case 'search-none': return (
      <>
        <Slab depth={4} /><Slab z={9} depth={3} />
        <Slab z={18} depth={2}><Lines at={[[-26, -22, 34], [-26, -8, 48], [-26, 6, 26], [-26, 20, 40]]} /></Slab>
        <Lift><On x={2} y={2} z={48}><circle className={clsx(css.face, css.near)} r="19" /><path className={css.near} d="M19 0h24" /><path className={css.accent} d="M-9 3a11 11 0 0 1 8 -13" /></On></Lift>
      </>
    )
    case 'offline': return (
      <>
        <Slab x={30} y={-18} w={44} d={58} depth={3}><Lines depth={4} at={[[-13, -16, 26], [-13, -2, 17]]} /></Slab>
        <On z={5}><path className={css.accentDashed} d="M-9 4h18" /></On>
        <Lift><Slab x={-30} y={16} z={8} w={44} d={58}><Lines depth={2} at={[[-13, -16, 26], [-13, -2, 17]]} /></Slab></Lift>
      </>
    )
    case 'error': return (
      <>
        <Under />
        <Lift><Slab z={40}><Sign><path className={css.danger} d="M0 -21 23 17h-46zM0 -7V5M0 11v.5" /></Sign></Slab></Lift>
      </>
    )
    case 'goals': return (
      <>
        <Slab w={84} d={84} depth={4} />
        <Slab w={84} d={84} z={9} depth={2}><circle className={css.far} r="33" /><circle className={css.mid} r="21" /><circle className={css.near} r="8" /></Slab>
        <Lift><path className={css.near} d="M0 -13v-54" /><path className={clsx(css.face, css.accent)} d="M0 -67l27 9 -27 9z" /></Lift>
      </>
    )
    case 'people': return (
      <>
        <Slab w={90} d={90} depth={4} /><Slab w={90} d={90} z={9} depth={3} />
        <g transform="translate(0 -13)"><Piece x={-6} y={-28} depth={3} /><Piece x={-28} y={-2} depth={2} /><Lift><Piece x={12} y={10} /></Lift></g>
      </>
    )
    case 'folder': return (
      <>
        <Folder x={24} y={-28} depth={4} /><Folder x={8} y={-9} depth={3} />
        <Lift><Folder x={-10} y={12} z={3}><Lines depth={2} at={[[-21, -28, 24], [-21, -17, 36]]} /></Folder></Lift>
      </>
    )
    case 'trusted-folder': return (
      <>
        <Folder x={26} y={-30} depth={4} /><Folder x={11} y={-12} depth={3} />
        <Folder x={-5} y={7} depth={2}><Lines at={[[-21, -30, 22]]} /></Folder>
        <Lift><On plane="left" x={6} y={34} z={16}><g transform="scale(1.12)"><path className={clsx(css.face, css.near)} d={SHIELD} /><path className={css.accent} d="m-8 0 6 6 11 -12" /></g></On></Lift>
      </>
    )
    case 'approvals': return (
      <>
        <Under />
        <Lift><Slab z={40}><Sign><path className={css.near} d={SHIELD} /><path className={css.accent} d="m-8 0 6 6 11 -12" /></Sign></Slab></Lift>
      </>
    )
    case 'keys': return (
      <>
        <Under />
        <Lift><Slab z={40}><circle className={css.near} cx="-14" cy="0" r="12" /><circle className={css.accent} cx="-14" cy="0" r="3.5" /><path className={css.near} d="M-2 0h28v9M17 0v7" /></Slab></Lift>
      </>
    )
    case 'apps': return (
      <>
        <Slab w={84} d={84} depth={4} />
        <Cube x={-19} y={-19} z={5} depth={3} /><Cube x={19} y={-19} z={5} depth={2} /><Cube x={-19} y={19} z={5} depth={2} />
        <On x={19} y={19} z={5}><rect className={css.accentDashed} x={-14} y={-14} width={28} height={28} rx={3} /></On>
        <Lift><Cube x={19} y={19} z={30} /></Lift>
      </>
    )
    case 'skills': return (
      <>
        <Under />
        <Lift><Slab z={40}><path className={css.accent} transform="rotate(45)" d="M0 -27c2 17 10 25 27 27 -17 2 -25 10 -27 27 -2 -17 -10 -25 -27 -27 17 -2 25 -10 27 -27z" /></Slab></Lift>
      </>
    )
    case 'calendar': return (
      <>
        <Under />
        <Lift>
          <Slab z={40}>
            <path className={css.mid} d="M-36 -19h72M-12 -19v55M12 -19v55M-36 0h72M-36 18h72" /><path className={css.near} d="M-18 -32v7M18 -32v7" />
            <rect className={css.accentFill} x={-9} y={3} width={18} height={12} rx={2.5} />
          </Slab>
        </Lift>
      </>
    )
    case 'messages': return (
      <>
        <On plane="left" x={22} y={-26}><path className={clsx(css.face, css.far)} d="M-30 -58a7 7 0 0 1 7 -7h46a7 7 0 0 1 7 7v25a7 7 0 0 1 -7 7H-8l-11 11v-11h-4a7 7 0 0 1 -7 -7z" /></On>
        <Lift>
          <On plane="left" x={-10} y={14} z={2}>
            <path className={clsx(css.face, css.near)} d="M-32 -50a7 7 0 0 1 7 -7h50a7 7 0 0 1 7 7v28a7 7 0 0 1 -7 7h-9v12L4 -15h-29a7 7 0 0 1 -7 -7z" />
            <path className={css.accent} d="M-13 -36v.5M0 -36v.5M13 -36v.5" strokeWidth="3" />
          </On>
        </Lift>
      </>
    )
    case 'memory': return (
      <>
        <Slab w={90} d={90} depth={4} />
        <On z={8}><path className={css.far} d="M-28 -26 4 4M30 -20 4 4M-22 28 4 4" /><circle className={clsx(css.face, css.mid)} cx="-28" cy="-26" r="7" /><circle className={clsx(css.face, css.mid)} cx="30" cy="-20" r="9" /><circle className={clsx(css.face, css.mid)} cx="-22" cy="28" r="8" /></On>
        <path className={css.mid} d="M0 -4v-26" />
        <Lift><On x={2} y={2} z={36}><circle className={clsx(css.face, css.near)} r="17" /><circle className={css.accent} r="6" /></On></Lift>
      </>
    )
    case 'history': return (
      <>
        {([[0, 4], [9, 3], [18, 2]] as const).map(([z, depth]) => <On key={z} z={z}><circle className={clsx(css.face, TONE[depth])} r="38" /></On>)}
        <Lift><On z={40}><circle className={clsx(css.face, css.near)} r="38" /><path className={css.mid} d="M0 -32v5M0 27v5M-32 0h5M27 0h5" /><Sign><path className={css.accent} d="M0 -21V0l13 8" /></Sign></On></Lift>
      </>
    )
    case 'trash': return (
      <>
        <Slab w={76} d={76} depth={4} />
        <Slab w={56} d={56} z={5} h={42} depth={2} />
        <Lift><Slab w={66} d={66} z={56} h={5}><path className={css.accent} d="M-11 0h22" /></Slab></Lift>
      </>
    )
    case 'code': return (
      <>
        <Under />
        <Lift><Slab z={40}><Sign><path className={css.near} d="M-13 -12 -25 0l12 12M13 -12 25 0 13 12" /><path className={css.accent} d="M5 -16 -5 16" /></Sign></Slab></Lift>
      </>
    )
    case 'computer': return (
      <>
        <Slab w={90} d={64} x={6} y={6} depth={4} />
        <Slab w={34} d={24} x={4} y={4} z={5} h={3} depth={2} /><path className={css.mid} d="M-5 -5v-14M5 1v-14" />
        <Lift>
          <Sheet x={0} y={2} z={17} w={78} h={52}><path className={css.accent} d="m-24 -36 9 7 -9 7" /><Lines depth={2} at={[[-8, -21, 18]]} /></Sheet>
        </Lift>
      </>
    )
    case 'locked': return (
      <>
        <Under />
        <Lift><Slab z={40}><Sign><rect className={css.near} x={-17} y={-4} width={34} height={23} rx={5} /><path className={css.near} d="M-10 -4v-6a10 10 0 0 1 20 0v6" /><path className={css.accent} d="M0 5v5" /></Sign></Slab></Lift>
      </>
    )
    case 'missing': return (
      <>
        <Sheet x={24} y={-28} depth={4} /><Sheet x={10} y={-12} depth={3} />
        <Lift><Sheet x={-9} y={11} z={3} dashed><path className={css.accent} d="M-7 -43a7.5 7.5 0 1 1 11 6.5c-3 1.7 -4 3 -4 6.5M0 -22v.5" /></Sheet></Lift>
      </>
    )
  }
}

/** Left, top, width, and height of what each scene draws, measured from its rendered pixels. */
const EXTENT: Record<IllustrationVariant, readonly [number, number, number, number]> = {
  tasks: [-60, -80, 121, 115], agents: [-70, -81, 141, 122], automations: [-61, -80, 121, 115],
  signals: [-60, -52, 120, 87], docs: [-55, -80, 128, 92], 'inbox-zero': [-68, -66, 135, 105],
  'search-none': [-60, -61, 120, 96], offline: [-82, -44, 166, 75], error: [-61, -80, 121, 115],
  goals: [-70, -69, 140, 110], people: [-75, -79, 151, 123], folder: [-49, -69, 123, 84],
  'trusted-folder': [-43, -68, 120, 100], approvals: [-60, -80, 121, 115], keys: [-61, -80, 121, 115],
  apps: [-70, -66, 140, 107], skills: [-60, -80, 121, 115], calendar: [-61, -80, 121, 115],
  messages: [-50, -81, 119, 87], memory: [-75, -48, 151, 92], history: [-48, -69, 95, 97],
  trash: [-63, -94, 126, 131], code: [-60, -80, 121, 115], computer: [-65, -87, 129, 131],
  locked: [-60, -80, 121, 115], missing: [-41, -80, 110, 91],
}

/**
 * Render an isometric line-art scene for an empty or failed page.
 * @param props - Variant, size in px of the square scene, optional accessible label, class name, and `trim`, which
 * keeps the scale but leaves out the margins, so that the drawing lines up with text.
 * @returns SVG illustration element.
 */
export function Illustration({ variant, size = 112, label, className, trim = false }: {
  variant: IllustrationVariant
  size?: number
  label?: string
  className?: string | undefined
  trim?: boolean
}) {
  const [left, top, width, height] = trim ? EXTENT[variant] : [-80, -98, 160, 160]
  return (
    <svg
      className={clsx(css.svg, className)}
      width={Math.round(width * size / 160)}
      height={Math.round(height * size / 160)}
      viewBox={`${left} ${top} ${width} ${height}`}
      {...(label !== undefined ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      data-variant={variant}
    >
      <Scene variant={variant} />
    </svg>
  )
}
