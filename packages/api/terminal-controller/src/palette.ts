/** Colors that a program set for one terminal, which a serialized screen leaves out. */
import type { Terminal } from '@xterm/headless'

const BEL = '\u0007'
const OSC = '\u001B]'
/** Foreground, background and cursor; the reset command of each is 100 higher. */
const SPECIAL = [10, 11, 12] as const
/** The color forms that xterm accepts in these commands. */
const COLOR = /^(?:#(?:[\da-f]{3}){1,4}|rgb:[\da-f]{1,4}(?:\/[\da-f]{1,4}){2})$/iu

/** Records color commands of the output, so a view that attaches later shows the same colors. */
export class TerminalPalette {
  private readonly indexed = new Map<string, string>()
  private readonly special = new Map<number, string>()
  /** A view can still hold colors that the program has reset since, so its replay starts from the defaults. */
  private used = false

  /**
   * Observe complete color commands without consuming them.
   * @param screen - Host emulator that parses all output.
   */
  constructor(screen: Terminal) {
    const observe = (code: number, change: (data: string) => void): void => {
      screen.parser.registerOscHandler(code, (data) => { change(data); return false })
    }
    observe(4, (data) => {
      const parts = data.split(';')
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const [index = '', color = ''] = parts.slice(i, i + 2)
        if (/^\d{1,3}$/u.test(index) && Number(index) < 256 && COLOR.test(color)) this.set(this.indexed, String(Number(index)), color)
      }
    })
    observe(104, (data) => {
      if (data === '') this.indexed.clear()
      else for (const index of data.split(';')) this.indexed.delete(String(Number(index)))
    })
    for (const [offset, code] of SPECIAL.entries()) {
      observe(code, (data) => {
        for (const [i, color] of data.split(';').entries()) {
          const target = SPECIAL.at(offset + i)
          if (target !== undefined && COLOR.test(color)) this.set(this.special, target, color)
        }
      })
      observe(code + 100, () => { this.special.delete(code) })
    }
  }

  /**
   * Describe the current colors to a view that joins later.
   * @returns terminal commands that set them; empty while the program never set one.
   */
  replay(): string {
    if (!this.used) return ''
    const commands = ['104', ...SPECIAL.map(code => String(code + 100)),
      ...[...this.indexed].map(([index, color]) => `4;${index};${color}`),
      ...[...this.special].map(([code, color]) => `${code};${color}`)]
    return commands.map(command => `${OSC}${command}${BEL}`).join('')
  }

  private set<Key>(colors: Map<Key, string>, key: Key, color: string): void {
    this.used = true
    colors.set(key, color)
  }
}
