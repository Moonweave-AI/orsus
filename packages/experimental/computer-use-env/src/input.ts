/** Pointer and keyboard input as `xdotool` or `ydotool` command lines. @module */

import type { ResolvedConfig } from './config.ts'
import { ComputerEnvironmentError } from './errors.ts'

/** Pointer buttons the facade supports. */
export type PointerButton = 'left' | 'right' | 'middle'
/** Modifier names of the `cua` request. */
export type Modifier = 'command' | 'control' | 'option' | 'shift' | 'fn'
/** Command lines run in order; each must exit 0. */
export type Sequence = readonly (readonly string[])[]
/** Desktop point in pixels. */
export type Point = readonly [number, number]

const XDOTOOL_BUTTON: Record<PointerButton, string> = { left: '1', middle: '2', right: '3' }
const YDOTOOL_CLICK: Record<PointerButton, { down: string; up: string; both: string }> = {
  left: { down: '0x40', up: '0x80', both: '0xC0' },
  right: { down: '0x41', up: '0x81', both: '0xC1' },
  middle: { down: '0x42', up: '0x82', both: '0xC2' },
}
const XDOTOOL_MODIFIER: Record<Exclude<Modifier, 'fn'>, string> = { command: 'super', control: 'ctrl', option: 'alt', shift: 'shift' }
/** Linux input event codes of the keys `ydotool` can press. */
const KEY_CODES: Readonly<Record<string, number>> = {
  Escape: 1, BackSpace: 14, Tab: 15, Return: 28, Enter: 28, space: 57, Delete: 111, Home: 102, End: 107, Prior: 104, Next: 109,
  Page_Up: 104, Page_Down: 109, Up: 103, Left: 105, Right: 106, Down: 108, Insert: 110,
  ctrl: 29, shift: 42, alt: 56, super: 125,
  ...Object.fromEntries('qwertyuiop'.split('').map((key, index) => [key, 16 + index])),
  ...Object.fromEntries('asdfghjkl'.split('').map((key, index) => [key, 30 + index])),
  ...Object.fromEntries('zxcvbnm'.split('').map((key, index) => [key, 44 + index])),
  ...Object.fromEntries('1234567890'.split('').map((key, index) => [key, 2 + index])),
  ...Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`F${index + 1}`, 59 + index])),
  F11: 87, F12: 88,
}

/** Builds input command lines for the configured backend. */
export class InputCommands {
  /** @param config - resolved settings naming the backend and executables. */
  constructor(private readonly config: ResolvedConfig) {}

  private get tool(): string {
    return this.config.inputBackend === 'xdotool' ? this.config.xdotoolCommand : this.config.ydotoolCommand
  }

  private modifiers(modifiers: readonly Modifier[]): string[] {
    return modifiers.map((modifier) => {
      if (modifier === 'fn') throw new ComputerEnvironmentError('The fn modifier does not exist on this desktop.', 'COMPUTER_ENV_UNSUPPORTED')
      return XDOTOOL_MODIFIER[modifier]
    })
  }

  private code(key: string): number {
    const code = KEY_CODES[key] ?? KEY_CODES[key.toLowerCase()]
    if (code === undefined) throw new ComputerEnvironmentError(`Key "${key}" is not supported by the ydotool backend.`, 'COMPUTER_ENV_UNSUPPORTED')
    return code
  }

  private move(x: number, y: number, from?: Point): readonly string[] {
    return this.config.inputBackend === 'xdotool'
      ? [this.tool, ...this.glide(from, [x, y]), 'mousemove', String(Math.round(x)), String(Math.round(y))]
      : [this.tool, 'mousemove', '--absolute', '-x', String(Math.round(x)), '-y', String(Math.round(y))]
  }

  /**
   * `xdotool` chain arguments that move the pointer through eased intermediate points from `from` toward `to`, so the
   * display and the application under the pointer see continuous motion. A glide spaces points at least 2 pixels apart and
   * pauses about `pointerGlideStepMs` after each, so it takes `pointerGlideMs` for long distances and less for short ones.
   * The final `mousemove` to `to` is the caller's. Empty when gliding is off, the start is unknown, or the points are
   * within 2 pixels.
   */
  private glide(from: Point | undefined, to: Point): string[] {
    const { pointerGlideMs, pointerGlideStepMs } = this.config
    if (from === undefined || pointerGlideMs === 0) return []
    const dx = to[0] - from[0]
    const dy = to[1] - from[1]
    const distance = Math.hypot(dx, dy)
    if (distance <= 2) return []
    const fullSteps = Math.max(2, Math.ceil(pointerGlideMs / pointerGlideStepMs))
    const steps = Math.max(2, Math.min(fullSteps, Math.ceil(distance / 2)))
    const pause = String(pointerGlideMs / fullSteps / 1000)
    const chain: string[] = []
    for (let step = 1; step < steps; step += 1) {
      const eased = (1 - Math.cos(Math.PI * step / steps)) / 2
      chain.push('mousemove', String(Math.round(from[0] + dx * eased)), String(Math.round(from[1] + dy * eased)), 'sleep', pause)
    }
    return chain
  }

  /**
   * Move the pointer.
   * @param x - desktop x in pixels.
   * @param y - desktop y in pixels.
   * @param from - pointer position the glide starts at; `undefined` jumps.
   * @returns the command lines.
   */
  hover(x: number, y: number, from?: Point): Sequence {
    return [this.move(x, y, from)]
  }

  /**
   * Click at a desktop point.
   * @param x - desktop x in pixels.
   * @param y - desktop y in pixels.
   * @param button - pointer button.
   * @param count - 1 or 2 clicks.
   * @param modifiers - keys held during the click.
   * @param from - pointer position the glide starts at; `undefined` jumps.
   * @returns the command lines.
   */
  click(x: number, y: number, button: PointerButton, count: 1 | 2, modifiers: readonly Modifier[], from?: Point): Sequence {
    const held = this.modifiers(modifiers)
    if (this.config.inputBackend === 'xdotool') {
      return [[this.tool, ...this.glide(from, [x, y]), ...held.flatMap(key => ['keydown', key]), 'mousemove', String(Math.round(x)), String(Math.round(y)),
        'click', '--repeat', String(count), '--delay', '80', XDOTOOL_BUTTON[button], ...held.flatMap(key => ['keyup', key])]]
    }
    const codes = YDOTOOL_CLICK[button]
    return [
      this.move(x, y),
      ...held.map(key => [this.tool, 'key', `${this.code(key)}:1`]),
      ...Array.from({ length: count }, () => [this.tool, 'click', codes.both]),
      ...held.map(key => [this.tool, 'key', `${this.code(key)}:0`]),
    ]
  }

  /**
   * Type literal text.
   * @param text - characters to type.
   * @returns the command lines.
   */
  type(text: string): Sequence {
    return this.config.inputBackend === 'xdotool'
      ? [[this.tool, 'type', '--delay', String(this.config.typeDelayMs), '--', text]]
      : [[this.tool, 'type', '--key-delay', String(this.config.typeDelayMs), '--', text]]
  }

  /**
   * Press a key chord.
   * @param key - key name (`Return`, `a`, `F5`).
   * @param modifiers - keys held while it is pressed.
   * @returns the command lines.
   */
  key(key: string, modifiers: readonly Modifier[]): Sequence {
    const held = this.modifiers(modifiers)
    if (this.config.inputBackend === 'xdotool') return [[this.tool, 'key', '--', [...held, key].join('+')]]
    const main = this.code(key)
    const codes = held.map(name => this.code(name))
    return [[this.tool, 'key', ...codes.map(code => `${code}:1`), `${main}:1`, `${main}:0`, ...[...codes].reverse().map(code => `${code}:0`)]]
  }

  /**
   * Scroll with the wheel at a point.
   * @param x - desktop x in pixels.
   * @param y - desktop y in pixels.
   * @param deltaX - lines to the right; negative scrolls left.
   * @param deltaY - lines down; negative scrolls up.
   * @param from - pointer position the glide starts at; `undefined` jumps.
   * @returns the command lines.
   */
  scroll(x: number, y: number, deltaX: number, deltaY: number, from?: Point): Sequence {
    if (this.config.inputBackend === 'ydotool') {
      return [this.move(x, y), [this.tool, 'mousemove', '--wheel', '-x', String(deltaX), '-y', String(-deltaY)]]
    }
    const wheel = (delta: number, negative: string, positive: string): string[][] => delta === 0 ? []
      : [[this.tool, 'click', '--repeat', String(Math.abs(delta)), delta < 0 ? negative : positive]]
    return [this.move(x, y, from), ...wheel(deltaY, '4', '5'), ...wheel(deltaX, '6', '7')]
  }

  /**
   * Drag between two desktop points.
   * @param from - start point.
   * @param to - end point.
   * @param button - pointer button.
   * @param modifiers - keys held during the drag.
   * @param pointer - pointer position the glide to `from` starts at; `undefined` jumps there. The drag itself always glides.
   * @returns the command lines.
   */
  drag(from: Point, to: Point, button: PointerButton, modifiers: readonly Modifier[], pointer?: Point): Sequence {
    const held = this.modifiers(modifiers)
    if (this.config.inputBackend === 'xdotool') {
      const number = XDOTOOL_BUTTON[button]
      return [[this.tool, ...this.glide(pointer, from), ...held.flatMap(key => ['keydown', key]), 'mousemove', String(Math.round(from[0])), String(Math.round(from[1])),
        'mousedown', number, ...this.glide(from, to), 'mousemove', String(Math.round(to[0])), String(Math.round(to[1])), 'mouseup', number,
        ...held.flatMap(key => ['keyup', key])]]
    }
    const codes = YDOTOOL_CLICK[button]
    return [
      this.move(from[0], from[1]), ...held.map(key => [this.tool, 'key', `${this.code(key)}:1`]),
      [this.tool, 'click', codes.down], this.move(to[0], to[1]), [this.tool, 'click', codes.up],
      ...held.map(key => [this.tool, 'key', `${this.code(key)}:0`]),
    ]
  }
}
