/** Shared shortcut keycaps; callers supply the effective platform presentation. */
import { isAppleDevice } from './darwin-desktop.ts'
import css from './ShortcutKeys.module.css'
import clsx from 'clsx'

/**
 * Render one command's keycaps without owning binding defaults or localized copy.
 * @param props - effective key labels, presentation variant and optional interaction styling.
 * @returns unboxed keys by default, or tooltip keycaps with plus-separated combinations grouped together.
 */
export function ShortcutKeys({ keys, variant = 'plain', className }: { keys: readonly string[]; variant?: 'plain' | 'tooltip'; className?: string | undefined }) {
  return <span className={clsx(css.keys, variant === 'tooltip' && css.tooltip, variant === 'tooltip' && keys.includes('+') && css.joined, className)}>{keys.map((key, index) => <kbd key={index} className={key === '+' ? css.separator : css.key}>{key}</kbd>)}</span>
}

const modifierNames: Readonly<Record<string, string>> = { '⌘': 'Ctrl', '⌃': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift' }

/**
 * Name a fixed key combination for the visiting device. Its handlers accept Ctrl wherever they accept Command.
 * @param mac - the combination in macOS symbols, such as `⌘↵`; text without a modifier symbol is returned unchanged.
 * @returns the macOS symbols on Apple devices, otherwise names joined with plus signs, such as `Ctrl+Enter`.
 */
export function keyHint(mac: string): string {
  const keys = Array.from(mac)
  const key = keys.findIndex(symbol => modifierNames[symbol] === undefined)
  if (key < 1 || isAppleDevice()) return mac
  const rest = keys.slice(key).join('')
  return [...keys.slice(0, key).map(symbol => modifierNames[symbol]), rest === '↵' ? 'Enter' : rest].join('+')
}
