/** Program colors survive in the replay that a later view receives. */
import { Terminal } from '@xterm/headless'
import { afterEach, expect, it } from 'vitest'
import { TerminalPalette } from '../src/palette.ts'

const screens: Terminal[] = []
afterEach(() => { for (const screen of screens.splice(0)) screen.dispose() })

function fixture() {
  const screen = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  screens.push(screen)
  const palette = new TerminalPalette(screen)
  const osc = (...commands: string[]): Promise<void> => new Promise((resolve) => {
    screen.write(commands.map(command => `\u001B]${command}\u0007`).join(''), resolve)
  })
  const colors = (): string[] => palette.replay().split('\u0007').filter(part => part !== '').map(part => part.slice(2))
  return { palette, osc, colors }
}

const resets = ['104', '110', '111', '112']

it('replays the colors that a program set and leaves out what it reset', async () => {
  const { palette, osc, colors } = fixture()
  expect(palette.replay()).toBe('')
  await osc('4;1;#009900;255;rgb:99/00/99', '10;#112233;#ddeeff;#990099')
  expect(colors()).toEqual([...resets, '4;1;#009900', '4;255;rgb:99/00/99', '10;#112233', '11;#ddeeff', '12;#990099'])
  await osc('104;1', '111')
  expect(colors()).toEqual([...resets, '4;255;rgb:99/00/99', '10;#112233', '12;#990099'])
  // A view that still shows an earlier color starts from the defaults.
  await osc('104', '110', '112')
  expect(colors()).toEqual(resets)
})

it('ignores color questions, unknown entries and values that xterm refuses', async () => {
  const { palette, osc } = fixture()
  await osc('4;1;?;256;#ffffff;x;#ffffff;2;red;3', '10;?', '12;#112233;#445566;', '11;rgb:1/2')
  expect(palette.replay().split('\u0007').filter(part => part.includes('#'))).toEqual(['\u001B]12;#112233'])
})
