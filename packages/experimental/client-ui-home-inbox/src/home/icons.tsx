/** Minimal Lucide-geometry SVG icons used by Home that are not exported by ui-primitives. */
import type { ReactNode } from 'react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'

interface IconProps {
  readonly size?: number
}

/** Visible eye icon (`Eye`). @param props - optional pixel size. @returns the SVG icon. */
export function IconEye({ size = 16 }: IconProps): ReactNode {
  return <kit.StrokeIcon size={size}>
    <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
    <circle cx="12" cy="12" r="3" />
  </kit.StrokeIcon>
}

/** Hidden eye-off icon (`EyeOff`). @param props - optional pixel size. @returns the SVG icon. */
export function IconEyeOff({ size = 16 }: IconProps): ReactNode {
  return <kit.StrokeIcon size={size}>
    <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
    <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
    <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
    <path d="m2 2 20 20" />
  </kit.StrokeIcon>
}

/** Counter-clockwise reset arrow icon (`RotateCcw`). @param props - optional pixel size. @returns the SVG icon. */
export function IconRotateCcw({ size = 16 }: IconProps): ReactNode {
  return <kit.StrokeIcon size={size}>
    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
    <path d="M3 3v5h5" />
  </kit.StrokeIcon>
}

/** Rocket icon (`Rocket`). @param props - optional pixel size. @returns the SVG icon. */
export function IconRocket({ size = 16 }: IconProps): ReactNode {
  return <kit.StrokeIcon size={size}>
    <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z" />
    <path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z" />
    <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0" />
    <path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" />
  </kit.StrokeIcon>
}

/** Upward submit arrow icon (`ArrowUp`). @param props - optional pixel size. @returns the SVG icon. */
export function IconArrowUpSend({ size = 16 }: IconProps): ReactNode {
  return <kit.StrokeIcon size={size}>
    <path d="m5 12 7-7 7 7" />
    <path d="M12 19V5" />
  </kit.StrokeIcon>
}

/** Spreadsheet table icon (`Table`). @param props - optional pixel size. @returns the SVG icon. */
export function IconTable({ size = 16 }: IconProps): ReactNode {
  return <kit.StrokeIcon size={size}>
    <path d="M12 3v18" />
    <rect width="18" height="18" x="3" y="3" rx="2" />
    <path d="M3 9h18" />
    <path d="M3 15h18" />
  </kit.StrokeIcon>
}

/** Finance card icon (`CreditCard`). @param props - optional pixel size. @returns the SVG icon. */
export function IconCreditCard({ size = 16 }: IconProps): ReactNode {
  return <kit.StrokeIcon size={size}>
    <rect width="20" height="14" x="2" y="5" rx="2" />
    <line x1="2" x2="22" y1="10" y2="10" />
  </kit.StrokeIcon>
}

/** Session bubble icon (`MessageCircle`). @param props - optional pixel size. @returns the SVG icon. */
export function IconMessageCircle({ size = 16 }: IconProps): ReactNode {
  return <kit.StrokeIcon size={size}>
    <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
  </kit.StrokeIcon>
}

/** Clock icon (`Clock`). @param props - optional pixel size. @returns the SVG icon. */
export function IconClock({ size = 16 }: IconProps): ReactNode {
  return <kit.StrokeIcon size={size}>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 6v6l4 2" />
  </kit.StrokeIcon>
}

/** Hourglass icon (`Hourglass`). @param props - optional pixel size. @returns the SVG icon. */
export function IconHourglass({ size = 16 }: IconProps): ReactNode {
  return <kit.StrokeIcon size={size}>
    <path d="M5 22h14" />
    <path d="M5 2h14" />
    <path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22" />
    <path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2" />
  </kit.StrokeIcon>
}

/** Finished circle icon (`CircleCheck`). @param props - optional pixel size. @returns the SVG icon. */
export function IconCheckCircle({ size = 16 }: IconProps): ReactNode {
  return <kit.StrokeIcon size={size}>
    <circle cx="12" cy="12" r="10" />
    <path d="m9 12 2 2 4-4" />
  </kit.StrokeIcon>
}

/** Agent icon (`Bot`). @param props - optional pixel size. @returns the SVG icon. */
export function IconAgent({ size = 16 }: IconProps): ReactNode {
  return <kit.StrokeIcon size={size}>
    <path d="M12 8V4H8" />
    <rect width="16" height="12" x="4" y="8" rx="2" />
    <path d="M2 14h2" />
    <path d="M20 14h2" />
    <path d="M15 13v2" />
    <path d="M9 13v2" />
  </kit.StrokeIcon>
}
