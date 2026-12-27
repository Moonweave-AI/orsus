/** The mark of a command-line agent, wherever one is named: menus, rows, tabs, chips and property lists. */
import { useId } from 'react'
import { Terminal } from 'lucide-react'
import { cliMarks } from './cli-marks.ts'
import type { IconProps } from './icons/props.ts'
import { OrsusMark } from './OrsusMark.tsx'

/**
 * Render one agent's mark; a program without a known mark, such as a command the person added, shows a terminal.
 * @param props.id - agent id from the CLI agent catalog, or `orsus`.
 * @param props.size - square edge in px. Defaults to 16.
 * @param props.className - class of the svg.
 * @returns a decorative svg; the agent's name stands beside it.
 */
export function CliMark({ id, size = 16, className }: { readonly id: string } & IconProps) {
  const gradient = useId()
  if (id === 'orsus') return <OrsusMark size={size} className={className} />
  const art = Object.hasOwn(cliMarks, id) ? cliMarks[id] : undefined
  if (art === undefined) return <Terminal size={size} className={className} aria-hidden="true" data-cli-mark="terminal" />
  const { box = 24, origin = 0, paths, colors } = art
  const fill = colors.length > 1 ? `url(#${gradient})` : colors[0] ?? 'currentColor'
  return (
    <svg className={className} width={size} height={size} viewBox={`${origin} ${origin} ${box} ${box}`} aria-hidden="true" data-cli-mark={id}>
      {colors.length > 1 && (
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            {colors.map((color, index) => <stop key={color} offset={index / (colors.length - 1)} stopColor={color} />)}
          </linearGradient>
        </defs>
      )}
      {paths.map(path => <path key={path} d={path} fill={fill} fillRule="evenodd" />)}
    </svg>
  )
}
